const assert = require('node:assert/strict');
const fs = require('node:fs'),
    path = require('node:path'),
    os = require('node:os');
const Module = require('node:module'),
    load = Module._load;
Module._load = function (x, ...args) {
    if (x === 'vscode') return { window: { createOutputChannel: () => ({}) } };
    return load.call(this, x, ...args);
};
const { ResultParser } = require('../out/services/execution/ResultParser');
Module._load = load;
const { recordRun } = require('../out/core/RunEvidence');
const { measurements, distributions } = require('../out/core/Performance');
const { evaluate } = require('../out/core/Quality');
const { scenarioManifest } = require('../out/core/ScenarioManifest');
const hash = (s) => require('node:crypto').createHash('sha256').update(s).digest('hex');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kw review '));
const server = require('node:http').createServer((req, res) => {
    if (req.url === '/held') return;
    hits++;
    res.writeHead(404, { 'Content-Type': 'application/json', 'Set-Cookie': 'token=PRIVATE' });
    res.end('{"reason":"PRIVATE"}');
});
let hits = 0;
const file = 'orders.feature';
function collect(result, source, operations = []) {
    const ids = scenarioManifest([{ rootId: 'root', relativePath: file, text: source }]).ids.map(([, f, line, row]) =>
        hash(JSON.stringify([f, row ?? line])),
    );
    return recordRun(result, 'review', ids, false, () => file, hash, 0, operations);
}
async function main() {
    const damaged = path.join(root, 'damaged');
    fs.mkdirSync(damaged);
    const ordinary = 'Feature: probe\nScenario: test\n* match true == true';
    fs.writeFileSync(path.join(root, file), ordinary);
    for (const states of [
        [],
        ['passed', 'skipped'],
        ['passed', null],
        ['skipped'],
        ['failed', 'skipped'],
        ['failed', null],
    ]) {
        const steps = states.map((status) => ({ name: 'match', line: 3, result: { status } }));
        fs.writeFileSync(
            path.join(damaged, 'orders.json'),
            JSON.stringify([{ uri: file, elements: [{ line: 2, steps }] }]),
        );
        const result = ResultParser.parseCucumberJson(damaged, root);
        const record = collect(result, ordinary);
        assert.equal(result.summary.passed, 0);
        assert.equal(evaluate(record.evidence).exit, states.includes('failed') ? 1 : 2);
    }
    const longer = 'Feature: probe\nScenario: test\n* def x = 1\n* match x == 1';
    fs.writeFileSync(path.join(root, file), longer);
    fs.writeFileSync(
        path.join(damaged, 'orders.json'),
        JSON.stringify([
            {
                uri: file,
                elements: [{ line: 2, steps: [{ line: 3, name: 'def x = 1', result: { status: 'passed' } }] }],
            },
        ]),
    );
    const truncated = ResultParser.parseCucumberJson(damaged, root, false, new Map([[path.join(root, file), longer]]));
    assert.equal(evaluate(collect(truncated, longer).evidence).exit, 2);
    console.log('Partial report negative controls passed');
    if (!process.env.KARATE_TEST_JAR) return;
    const run = async (source, dir, ...args) => {
        fs.writeFileSync(path.join(root, file), source);
        const output = path.join(root, dir);
        const exec = require('node:util').promisify(require('node:child_process').execFile);
        await exec(
            'java',
            [
                '-cp',
                path.resolve(process.env.KARATE_TEST_JAR),
                'com.intuit.karate.Main',
                file,
                '--threads',
                '4',
                '-f',
                'html,cucumber:json',
                '--output',
                output,
                ...args,
            ],
            { cwd: root, timeout: 30000 },
        );
        return ResultParser.parseCucumberJson(path.join(output, 'cucumber-json'), root);
    };
    const same = [
        'Feature: duplicate rows',
        'Scenario Outline: same',
        "* match '<id>' == 'a|b'",
        '@region=EU',
        'Examples:',
        '|id|',
        '|a\\|b|',
        '|a\\|b|',
        '@region=US',
        'Examples:',
        '|id|',
        '|a\\|b|',
    ].join('\r\n');
    const full = await run(same, 'full');
    assert.deepEqual(
        full.features[0].scenarios.map((x) => x.line).sort((a, b) => a - b),
        [7, 8, 12],
    );
    assert.equal(collect(full, same).incomplete, false);
    const tagged = await run(same, 'us', '--tags', '@region=US');
    assert.deepEqual(
        tagged.features[0].scenarios.map((x) => x.line),
        [12],
    );
    const html = path.join(root, 'full', 'feature-html', 'orders.html');
    fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('"exampleIndex":1', '"exampleIndex":0'));
    assert.equal(
        collect(ResultParser.parseCucumberJson(path.join(root, 'full', 'cucumber-json'), root), same).incomplete,
        true,
    );
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const source = [
        'Feature: latency',
        'Scenario Outline: shipment',
        "Given url 'http://127.0.0.1:" + server.address().port + "'",
        "And path 'shipments', <id>",
        'When method get',
        'Then status 404',
        'Examples:',
        '|id|',
        ...Array.from({ length: 25 }, (_, i) => '|' + i + '|'),
    ].join('\n');
    const result = await run(source, 'latency');
    assert.equal(hits, 25);
    function checkPerformance(result, provenance = 'karate-http') {
        const record = collect(result, source, ['GET /shipments/{id}']);
        assert.equal(record.incomplete, false);
        assert.equal(record.samples.length, 25);
        assert.equal(
            record.samples.every(
                (s) =>
                    s.status === 404 &&
                    s.verdict === 'passed' &&
                    s.outcome === 'success' &&
                    s.provenance === provenance,
            ),
            true,
        );
        assert.doesNotMatch(JSON.stringify(record), /PRIVATE|shipments|127\.0\.0\.1/);
        const rows = measurements(record.samples);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].values.length, 25);
        const p95 = distributions(record.samples)[0].p95;
        const input = {
            ...record.evidence,
            operations: rows,
            budgets: [{ metric: 'p95', service: rows[0].service, ceiling: p95 }],
        };
        assert.equal(evaluate(input).exit, 0);
        assert.equal(evaluate({ ...input, operations: [] }).exit, 2);
    }
    checkPerformance(result);
    const { attachRecordedTimings, resolveRecordedRows } = require('../out/services/recorder/RecordedTiming');
    const { readRunBundle } = require('../out/services/recorder/RunBundle');
    const exec = require('node:util').promisify(require('node:child_process').execFile);
    await exec(process.execPath, [path.join(__dirname, 'build-workbench-host.cjs')]);
    const host = path.resolve(__dirname, '../resources/workbench/host');
    const bundlePath = path.join(root, 'run.json');
    await exec(
        'java',
        [
            '-DkarateRecorder.out=' + bundlePath,
            '-cp',
            [host, path.resolve(process.env.KARATE_TEST_JAR)].join(path.delimiter),
            'com.intuit.karate.Main',
            '--listener',
            'KarateRecorderListener',
            file,
            '--threads',
            '4',
            '-f',
            'html,cucumber:json',
            '--output',
            path.join(root, 'recorded'),
        ],
        { cwd: root, timeout: 30000 },
    );
    const bundle = readRunBundle(bundlePath);
    const reviewed = new Map([[path.join(root, file), source]]);
    assert.equal(hits, 50);
    assert.deepEqual(
        resolveRecordedRows(bundle, reviewed)
            .runtimes.map((r) => r.line)
            .sort((a, b) => a - b),
        Array.from({ length: 25 }, (_, i) => i + 9),
    );
    const recorded = ResultParser.parseCucumberJson(
        path.join(root, 'recorded', 'cucumber-json'),
        root,
        false,
        reviewed,
    );
    // Drop ephemeral attachments, as when HTTP logging is unavailable.
    const withoutTimings = structuredClone(recorded);
    for (const s of withoutTimings.features[0].scenarios) for (const step of s.steps) delete step.httpResponse;
    for (const damaged of [
        { ...bundle, complete: false },
        { ...bundle, runtimes: [...bundle.runtimes, ...bundle.runtimes] },
    ]) {
        attachRecordedTimings(withoutTimings, damaged, reviewed);
        assert.equal(collect(withoutTimings, source).samples.length, 0);
    }
    attachRecordedTimings(withoutTimings, bundle, reviewed);
    checkPerformance(withoutTimings, 'recorder');
    console.log('Recorder fallback verified 25 row-specific timings, duplicate and incomplete bundles rejected');
    for (const tool of (
        process.env.KW_TEST_BUILD_RUNNERS ??
        (process.env.GITHUB_ACTIONS === 'true' && process.platform === 'linux' ? 'mvn,gradle' : '')
    )
        .split(',')
        .filter(Boolean)) {
        assert.ok(['mvn', 'gradle'].includes(tool));
        const count = hits;
        const { cwd, dir } = await require('./review-build-runners.cjs')(tool, root, source);
        assert.equal(hits - count, 25);
        checkPerformance(ResultParser.parseCucumberJson(dir, cwd, false, new Map([[path.join(cwd, file), source]])));
        console.log(tool + ' verified 25 HTTP samples, outline identities and p95 gate');
    }
    const held = [
        'Feature: Timeouts',
        'Scenario: held request',
        '* configure readTimeout = 150',
        "Given url 'http://127.0.0.1:" + server.address().port + "/held'",
        'When method get',
        'Then status 200',
    ].join('\n');
    await assert.rejects(run(held, 'timeout'), (e) => e.code === 1);
    const timeout = collect(ResultParser.parseCucumberJson(path.join(root, 'timeout', 'cucumber-json'), root), held);
    assert.equal(timeout.samples.length, 1);
    assert.equal(timeout.samples[0].outcome, 'timeout');
    assert.equal(timeout.samples[0].duration, undefined);
    assert.equal(distributions(timeout.samples)[0].failed, 1);
    assert.equal(evaluate(timeout.evidence).exit, 1);
    console.log('Timed-out request counted as failure without fabricated latency');
    console.log('Karate parallel outline, filtered tags, escaped cells, 25 expected 404s and p95 gate passed');
}
main()
    .catch((e) => {
        console.error(e);
        process.exitCode = 1;
    })
    .finally(() => {
        server.close();
        server.closeAllConnections();
        fs.rmSync(root, { recursive: true, force: true });
    });
