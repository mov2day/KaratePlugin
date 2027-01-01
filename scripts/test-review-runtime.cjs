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
    function checkPerformance(result) {
        const record = collect(result, source, ['GET /shipments/{id}']);
        assert.equal(record.incomplete, false);
        assert.equal(record.samples.length, 25);
        assert.equal(
            record.samples.every(
                (s) =>
                    s.status === 404 &&
                    s.verdict === 'passed' &&
                    s.outcome === 'success' &&
                    s.provenance === 'karate-http',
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
