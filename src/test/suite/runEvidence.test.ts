import * as assert from 'assert';
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CiFailureExtractor } from '../../services/ci/CiFailureExtractor';
import { addLastGreenComparisons, buildInspectorModel, editorLine, findScenario, replayTarget } from '../../services/recorder/InspectorModel';
import { parseFeature, scenarioAtLine, stepAtLine } from '../../services/workbench/GherkinSteps';
import { mockFromRun } from '../../services/recorder/MockFromRun';
import { shouldOfferRecording } from '../../services/recorder/RecordingOffer';
import { RunBundle, parseRunBundle } from '../../services/recorder/RunBundle';
import { compareRuns, comparisonMarkdown, findLastGreen } from '../../services/recorder/RunDiff';
import { runEvidence } from '../../services/recorder/RunEvidence';
import { bestPathMatch, listRecordings, pruneRecordings } from '../../services/recorder/RunHistory';
import { planBuildToolRecorder } from '../../services/recorder/RunRecorder';

interface Options { status?: 'passed' | 'failed'; body?: object | string; bodyState?: string; code?: number; url?: string; startedAt?: number; complete?: boolean }

function run(options: Options = {}): RunBundle {
    const status = options.status ?? 'passed';
    const body = options.body ?? { total: 90, discount: 10, id: 'a', token: '••••••' };
    return parseRunBundle(JSON.stringify({
        schema: 'karate-run-bundle/1', startedAt: options.startedAt ?? 100, finishedAt: 200, complete: options.complete ?? true,
        summary: { scenariosPassed: status === 'passed' ? 1 : 0, scenariosFailed: status === 'failed' ? 1 : 0 },
        runtimes: [{
            id: 'r1', name: 'checkout', file: '/ci/work/features/shop.feature', line: 3, tags: [], depth: 0, called: false, status,
            steps: [
                { line: 5, text: 'method post', status: 'passed', exchanges: [{
                    request: { method: 'POST', url: options.url ?? 'http://one.test/cart?x=1', headers: {}, bodyState: 'ok', body: '{"qty":2}' },
                    response: { status: options.code ?? 200, headers: {}, contentType: 'application/json', bodyState: options.bodyState ?? 'ok', body: typeof body === 'string' ? body : JSON.stringify(body) }
                }] },
                { line: 6, text: 'match response.discount == 10', status, exchanges: [], error: status === 'failed' ? 'not equal' : undefined, variables: status === 'failed' ? { qty: 2 } : undefined }
            ]
        }]
    }))!;
}

suite('Recorded run comparison', () => {
    test('finds the newest earlier run in which the scenario passed', () => {
        const now = run({ status: 'failed', startedAt: 500 });
        const green = findLastGreen(now, 'r1', [run({ status: 'failed', startedAt: 400 }), run({ startedAt: 300 }), run({ startedAt: 200 })]);
        assert.strictEqual(green?.bundle.startedAt, 300);
        assert.strictEqual(findLastGreen(now, 'r1', [run({ startedAt: 900 })]), undefined, 'later runs are not a baseline');
    });

    test('shows the changed fields, marks volatile ones and ignores a different host', () => {
        const model = buildInspectorModel(run({ status: 'failed', startedAt: 500, url: 'http://two.test/cart?x=1', body: { total: 100, discount: 0, id: 'b', token: '••••••' } }));
        addLastGreenComparisons(model, run({ status: 'failed', startedAt: 500, url: 'http://two.test/cart?x=1', body: { total: 100, discount: 0, id: 'b', token: '••••••' } }), [run()]);
        const comparison = model.scenarios[0].comparison!;
        const differences = comparison.exchanges[0].differences;
        assert.deepStrictEqual(differences.map(d => [d.path, d.before, d.after, !!d.volatile]), [
            ['response.total', '90', '100', false], ['response.discount', '10', '0', false], ['response.id', 'a', 'b', true]
        ]);
        assert.strictEqual(comparison.meaningful, 2);
        assert.deepStrictEqual(comparison.exchanges[0].notComparable, ['1 masked response value(s)']);
    });

    test('never calls missing evidence equal', () => {
        const rows = compareRuns(run(), run({ bodyState: 'truncated' }));
        assert.strictEqual(rows[0].outcome, 'inconclusive');
        assert.strictEqual(compareRuns(run({ body: { a: 1 } }), run({ body: { a: 1 } }))[0].outcome, 'no change observed');
        assert.strictEqual(compareRuns(run({ body: { a: 1 } }), run({ body: { a: 1 }, complete: false }))[0].outcome, 'inconclusive');
    });

    test('separates new failures, existing failures, fixes and changes needing review', () => {
        assert.strictEqual(compareRuns(run(), run({ status: 'failed' }))[0].outcome, 'newly failing');
        assert.strictEqual(compareRuns(run({ status: 'failed' }), run({ status: 'failed' }))[0].outcome, 'still failing');
        assert.strictEqual(compareRuns(run({ status: 'failed' }), run())[0].outcome, 'fixed');
        assert.strictEqual(compareRuns(run({ body: { total: 1 } }), run({ body: { total: 2 } }))[0].outcome, 'changed, needs review');
        const markdown = comparisonMarkdown(compareRuns(run({ body: { note: 'a|b' } }), run({ body: { note: 'c' } })), { baseline: 'x', candidate: 'y' });
        assert.match(markdown, /a\\\|b/);
        assert.match(markdown, /only the 1 scenario/);
    });
});

suite('Recorded run reuse', () => {
    test('builds a mock with specific routes, a fallback and honest notes', () => {
        const mock = mockFromRun(run());
        assert.strictEqual(mock.routes, 1);
        assert.match(mock.feature, /Scenario: pathMatches\('\/cart'\) && methodIs\('post'\) && paramValue\('x'\) == '1'/);
        assert.match(mock.feature, /def responseStatus = 404/);
        assert.strictEqual(mock.masked, true);
        const none = mockFromRun(run({ bodyState: 'binary' }));
        assert.strictEqual(none.routes, 0);
        assert.match(none.skipped[0], /binary/);
    });

    test('summarises failures for agents with the request that preceded them', () => {
        const evidence = runEvidence(run({ status: 'failed' })) as { failures: Array<{ location: string; lastRequest: { status: number } }> };
        assert.match(evidence.failures[0].location, /shop\.feature:6$/);
        assert.strictEqual(evidence.failures[0].lastRequest.status, 200);
        const big = runEvidence(run({ status: 'failed', body: 'x'.repeat(50000) }));
        assert.ok(JSON.stringify(big).length < 12000);
    });

    test('replays from the top-level feature, also for a failure inside a called feature', () => {
        const model = buildInspectorModel(parseRunBundle(JSON.stringify({
            schema: 'karate-run-bundle/1', runtimes: [
                { id: 'a', file: '/p/m.feature', status: 'failed', steps: [{ line: 9, text: 'call', status: 'failed', startedAt: 1, exchanges: [] }] },
                { id: 'b', file: '/p/auth.feature', parent: 'a', called: true, calledFromLine: 9, status: 'failed', steps: [{ line: 4, text: 'status 200', status: 'failed', startedAt: 2, exchanges: [] }] }
            ]
        }))!);
        const inner = model.scenarios[0];
        assert.deepStrictEqual(replayTarget(model, inner.id, inner.failureKey!), { feature: '/p/m.feature', featureLine: 9, file: '/p/auth.feature', line: 4 });
        assert.strictEqual(replayTarget(model, inner.id, 'nope'), undefined);
    });

    test('matches a path recorded on a CI runner to the local file, and refuses a tie', () => {
        assert.strictEqual(bestPathMatch('/home/runner/work/x/src/test/a/shop.feature', ['/me/x/src/test/a/shop.feature', '/me/x/src/test/b/shop.feature']), '/me/x/src/test/a/shop.feature');
        assert.strictEqual(bestPathMatch('C:\\ci\\a\\shop.feature', ['/me/a/shop.feature']), '/me/a/shop.feature');
        assert.strictEqual(bestPathMatch('/ci/shop.feature', ['/me/a/shop.feature', '/me/b/shop.feature']), undefined);
        assert.strictEqual(bestPathMatch('/ci/shop.feature', ['/me/other.feature']), undefined);
    });

    test('keeps only the newest recordings and leaves reports alone', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-keep-'));
        try {
            for (let i = 1; i <= 4; i++) {
                fs.mkdirSync(path.join(root, `run${i}`));
                fs.writeFileSync(path.join(root, `run${i}`, 'run-bundle.json'), '{}');
                fs.writeFileSync(path.join(root, `run${i}`, 'report.html'), 'x');
                fs.utimesSync(path.join(root, `run${i}`, 'run-bundle.json'), i * 1000, i * 1000);
            }
            assert.strictEqual(pruneRecordings(root, 2), 2);
            assert.deepStrictEqual(listRecordings(root).map(r => path.basename(path.dirname(r.path))), ['run4', 'run3']);
            assert.ok(fs.existsSync(path.join(root, 'run1', 'report.html')));
        } finally { fs.rmSync(root, { recursive: true, force: true }); }
    });

    test('reads recordings out of a CI artifact zip', function () {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-zip-'));
        try {
            fs.mkdirSync(path.join(root, 'in', 'deep'), { recursive: true });
            fs.writeFileSync(path.join(root, 'in', 'deep', 'run-bundle.json'), JSON.stringify({ schema: 'karate-run-bundle/1', runtimes: [], pad: 'y'.repeat(5000) }));
            fs.writeFileSync(path.join(root, 'in', 'other.json'), '{}');
            if (childProcess.spawnSync('zip', ['-qr', path.join(root, 'a.zip'), '.'], { cwd: path.join(root, 'in') }).status !== 0) { this.skip(); }
            const entries = new CiFailureExtractor().zipEntries(fs.readFileSync(path.join(root, 'a.zip')), 'run-bundle.json');
            assert.strictEqual(entries.length, 1);
            assert.ok(parseRunBundle(entries[0].text));
            assert.deepStrictEqual(new CiFailureExtractor().zipEntries(Buffer.from('not a zip'), 'run-bundle.json'), []);
        } finally { fs.rmSync(root, { recursive: true, force: true }); }
    });

    test('plans Maven and Gradle recording and respects a project\'s own boot file', () => {
        const base = { enabled: true, extensionPath: '/ext', projectRoot: '/proj', outputDirectory: '/proj/target/karate-plugin-runs/1' };
        const exists = (file: string) => file.startsWith(path.join('/ext'));
        const maven = planBuildToolRecorder({ ...base, tool: 'maven', exists });
        assert.ok(maven.args[0].startsWith('-Dmaven.test.additionalClasspath='));
        const gradle = planBuildToolRecorder({ ...base, tool: 'gradle', exists });
        assert.deepStrictEqual(gradle.args.slice(0, 1), ['--init-script']);
        assert.match(gradle.initScript!.content, /doFirst/);
        const own = planBuildToolRecorder({ ...base, tool: 'maven', exists: () => true });
        assert.match(own.skipReason!, /its own karate-boot\.js/);
        assert.deepStrictEqual(own.args, []);
    });

    test('offers recording only after a failure, once, and never against the user\'s choice', () => {
        const state = { status: 'failed', notSetUp: true, turnedOff: false, dismissed: false, offeredThisSession: false };
        assert.ok(shouldOfferRecording(state));
        for (const change of [{ status: 'success' }, { notSetUp: false }, { turnedOff: true }, { dismissed: true }, { offeredThisSession: true }]) {
            assert.ok(!shouldOfferRecording({ ...state, ...change }), JSON.stringify(change));
        }
    });
});

suite('Replay and result lens', () => {
    test('hands Workbench the failing step, not the one after it', () => {
        const feature = ['Feature: f', '  Scenario: s', "    * url 'http://x'", '    * method get', '    * status 500', "    * method delete"].join('\n');
        // Karate reports line 5 (counting from 1) for the failing "status 500".
        const parsed = parseFeature(feature);
        const line = editorLine(5)!;
        const hit = stepAtLine(scenarioAtLine(parsed, line)!, line)!;
        assert.match(hit.step.text, /status 500/);
        assert.strictEqual(editorLine(undefined), undefined);
        assert.strictEqual(editorLine(0), undefined);
    });

    test('opens the Inspector on the scenario behind a result lens', () => {
        const model = buildInspectorModel(run());
        assert.strictEqual(findScenario(model, { file: '/ci/work/features/shop.feature', line: 3 }), 'r1');
        assert.strictEqual(findScenario(model, { name: 'checkout' }), 'r1');
        assert.strictEqual(findScenario(model, { file: '/other.feature', name: 'checkout' }), undefined);
    });
});
