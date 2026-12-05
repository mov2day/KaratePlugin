import * as assert from 'assert';
import * as path from 'path';
import { RUN_BUNDLE_FILE, karateSupportsRecorder, planRecorder } from '../../services/recorder/RunRecorder';
import { failedSteps, parseRunBundle, passRateLabel } from '../../services/recorder/RunBundle';
import { buildInspectorModel, inspectorFiles } from '../../services/recorder/InspectorModel';
import { renderInspectorHtml } from '../../services/recorder/RunInspectorHtml';

const bundleJson = JSON.stringify({
    schema: 'karate-run-bundle/1',
    karateVersion: '2.1.4',
    startedAt: 1,
    finishedAt: 2,
    env: 'dev',
    complete: true,
    summary: { scenariosPassed: 1, scenariosFailed: 1 },
    runtimes: [
        {
            id: 'r1', name: 'checkout', file: '/p/main.feature', line: 2, tags: ['@smoke'], depth: 0, called: false, status: 'failed',
            failure: { location: '/p/main.feature:19', line: 19, message: 'boom' },
            steps: [
                { line: 18, text: "def s = karate.callSingle('auth.feature')", status: 'failed', error: 'callSingle failed', exchanges: [], variables: { a: 1 } }
            ]
        },
        {
            id: 'r2', name: '', file: '/p/auth.feature', line: 2, tags: [], depth: 1, called: true, parent: 'r1', calledFromLine: 19, status: 'failed',
            steps: [
                {
                    line: 6, file: '/p/auth.feature', text: 'status 200', status: 'failed', error: 'expected 200, actual 401',
                    exchanges: [{ request: { method: 'POST', url: 'http://x/badlogin', headers: { Authorization: '••••••' } }, response: { status: 401, headers: {}, body: '{}', bodyState: 'ok' } }]
                }
            ]
        },
        { id: 'r3', name: 'ok', file: '/p/main.feature', tags: [], depth: 0, called: false, status: 'passed', steps: [] }
    ]
});

suite('Run recorder', () => {
    suite('planRecorder', () => {
        const base = { enabled: true, extensionPath: '/ext', karateVersion: '2.1.4', outputDirectory: '/out/run1', userKarateArgs: [] as string[], exists: () => true };

        test('attaches Karate\'s own --listener and tells it where to write', () => {
            const plan = planRecorder({ ...base, environment: 'dev', maxBodyChars: 1000 });
            assert.strictEqual(plan.bundlePath, path.join('/out/run1', RUN_BUNDLE_FILE));
            assert.deepStrictEqual(plan.launch?.karateArgs, ['--listener', 'KarateRecorderListener']);
            assert.deepStrictEqual(plan.launch?.classpath, [path.join('/ext', 'resources', 'workbench', 'host')]);
            assert.ok(plan.launch?.systemProperties.includes(`-DkarateRecorder.out=${plan.bundlePath}`));
            assert.ok(plan.launch?.systemProperties.includes('-DkarateRecorder.maxBody=1000'));
            assert.ok(plan.launch?.systemProperties.includes('-DkarateRecorder.env=dev'));
        });

        test('is skipped, not failed, when it cannot apply', () => {
            assert.match(planRecorder({ ...base, enabled: false }).skipReason ?? '', /turned off/);
            assert.match(planRecorder({ ...base, karateVersion: '1.5.0.RC3' }).skipReason ?? '', /2\.1/);
            assert.match(planRecorder({ ...base, karateVersion: 'custom' }).skipReason ?? '', /2\.1/);
            assert.match(planRecorder({ ...base, userKarateArgs: ['--listener', 'My'] }).skipReason ?? '', /--listener/);
            assert.match(planRecorder({ ...base, userKarateArgs: ['--listener=My'] }).skipReason ?? '', /--listener/);
            assert.match(planRecorder({ ...base, exists: () => false }).skipReason ?? '', /not built/);
            for (const plan of [planRecorder({ ...base, enabled: false }), planRecorder({ ...base, exists: () => false })]) {
                assert.strictEqual(plan.launch, undefined);
            }
        });

        test('needs Karate 2.1 or newer', () => {
            for (const ok of ['2.1.0', '2.1.4', '2.2.0', '3.0.0', '2.10.1']) { assert.ok(karateSupportsRecorder(ok), ok); }
            for (const no of ['2.0.9', '1.5.0.RC3', 'custom', '', 'x.y']) { assert.ok(!karateSupportsRecorder(no), no); }
        });
    });

    suite('run bundle', () => {
        test('parses a bundle and keeps the call structure', () => {
            const bundle = parseRunBundle(bundleJson)!;
            assert.ok(bundle);
            assert.strictEqual(bundle.complete, true);
            assert.strictEqual(bundle.summary.scenariosFailed, 1);
            assert.strictEqual(bundle.runtimes.length, 3);
            assert.strictEqual(bundle.runtimes[1].parent, 'r1');
            assert.strictEqual(bundle.runtimes[1].calledFromLine, 19);
            assert.strictEqual(bundle.runtimes[1].steps[0].exchanges[0].response?.status, 401);
        });

        test('rejects anything that is not a version 1 bundle and never throws', () => {
            for (const text of ['', 'not json', '[]', '{}', JSON.stringify({ schema: 'karate-run-bundle/2', runtimes: [] }), JSON.stringify({ schema: 'karate-run-bundle/1' })]) {
                assert.strictEqual(parseRunBundle(text), undefined, text);
            }
        });

        test('tolerates partial and malformed entries instead of inventing data', () => {
            const bundle = parseRunBundle(JSON.stringify({
                schema: 'karate-run-bundle/1', complete: false,
                runtimes: [{ id: 'r1', steps: [{ text: 'x', status: 'failed', exchanges: [{ nope: true }, { request: { method: 'GET', url: 'u', headers: {} } }] }] }, 7, { noId: true }]
            }))!;
            assert.strictEqual(bundle.complete, false);
            assert.strictEqual(bundle.runtimes.length, 1);
            const exchanges = bundle.runtimes[0].steps[0].exchanges;
            assert.strictEqual(exchanges.length, 1);
            assert.strictEqual(exchanges[0].response, undefined, 'a missing response stays missing');
        });

        test('lists failed steps with their location and the chain of calls that led to them', () => {
            const failures = failedSteps(parseRunBundle(bundleJson)!);
            assert.strictEqual(failures.length, 2);
            const inner = failures.find(f => f.runtime.id === 'r2')!;
            assert.strictEqual(inner.location, '/p/auth.feature:6');
            assert.deepStrictEqual(inner.callChain.map(c => [c.scenario, c.file, c.line]), [['checkout', '/p/main.feature', 19]]);
            assert.strictEqual(failures.find(f => f.runtime.id === 'r1')!.callChain.length, 0);
        });

        test('call chains cannot loop forever on a malformed bundle', () => {
            const bundle = parseRunBundle(JSON.stringify({
                schema: 'karate-run-bundle/1',
                runtimes: [
                    { id: 'a', parent: 'b', steps: [{ text: 's', status: 'failed', exchanges: [] }] },
                    { id: 'b', parent: 'a', steps: [] }
                ]
            }))!;
            assert.strictEqual(failedSteps(bundle)[0].callChain.length, 1);
        });
    });

    suite('passRateLabel', () => {
        test('never shows 100% when something failed', () => {
            assert.strictEqual(passRateLabel(199, 1), '99.5%');
            assert.strictEqual(passRateLabel(9999, 1), '99.9%');
            assert.notStrictEqual(passRateLabel(100000, 1), '100%');
        });
        test('is exact without failures and honest without scenarios', () => {
            assert.strictEqual(passRateLabel(5, 0), '100%');
            assert.strictEqual(passRateLabel(1, 2), '33.3%');
            assert.strictEqual(passRateLabel(0, 0), 'n/a');
        });
    });

    suite('Run Inspector model', () => {
        const model = () => buildInspectorModel(parseRunBundle(bundleJson)!);

        test('lists failed scenarios first and nests called features under the calling step', () => {
            const m = model();
            assert.deepStrictEqual(m.scenarios.map(s => s.title), ['checkout', 'ok']);
            const rows = m.scenarios[0].rows;
            assert.deepStrictEqual(rows.map(r => [r.kind, r.depth]), [['step', 0], ['call', 1], ['step', 1]]);
            assert.match(rows[1].label, /called auth\.feature/);
            assert.strictEqual(rows[2].requests, 1);
        });

        test('selects the innermost failing step and keeps its call chain', () => {
            const scenario = model().scenarios[0];
            const failure = scenario.rows.find(r => r.key === scenario.failureKey)!;
            assert.strictEqual(failure.file, '/p/auth.feature');
            assert.strictEqual(failure.line, 6);
            assert.deepStrictEqual(failure.callChain, [{ scenario: 'checkout', file: '/p/main.feature', line: 19 }]);
        });

        test('places a feature called twice from one line under the matching occurrence', () => {
            const call = (id: string, at: number) => ({ id, parent: 'a', called: true, calledFromLine: 4, file: '/p/h.feature', status: 'passed', steps: [{ text: id, status: 'passed', startedAt: at, exchanges: [] }] });
            const m = buildInspectorModel(parseRunBundle(JSON.stringify({
                schema: 'karate-run-bundle/1',
                runtimes: [
                    { id: 'a', file: '/p/m.feature', status: 'passed', steps: [{ line: 4, text: 'first', status: 'passed', startedAt: 10, exchanges: [] }, { line: 4, text: 'second', status: 'passed', startedAt: 20, exchanges: [] }] },
                    call('b', 11), call('c', 21)
                ]
            }))!);
            assert.deepStrictEqual(m.scenarios[0].rows.filter(r => r.kind === 'step').map(r => r.label), ['first', 'b', 'second', 'c']);
        });

        test('keeps the failure message when no step was recorded as failing', () => {
            const m = buildInspectorModel(parseRunBundle(JSON.stringify({
                schema: 'karate-run-bundle/1', runtimes: [{ id: 'a', status: 'failed', failure: { message: 'config failed' }, steps: [] }]
            }))!);
            assert.strictEqual(m.scenarios[0].failureMessage, 'config failed');
        });

        test('summarises honestly and only allows opening files the recording names', () => {
            const m = model();
            assert.strictEqual(m.summary.passRate, '50%');
            const files = inspectorFiles(m);
            assert.ok(files.has('/p/main.feature') && files.has('/p/auth.feature'));
            assert.ok(!files.has('/etc/passwd'));
        });
    });

    suite('Run Inspector page', () => {
        test('locks down the page and never writes recorded data as HTML', () => {
            const html = renderInspectorHtml('abc', 'vscode-resource:');
            assert.match(html, /default-src 'none'/);
            assert.match(html, /script-src 'nonce-abc'/);
            assert.ok(!/innerHTML|insertAdjacentHTML|document\.write|eval\(/.test(html));
        });

        test('ships a script that parses', () => {
            const script = /<script nonce="abc">([\s\S]*?)<\/script>/.exec(renderInspectorHtml('abc', 'x'))![1];
            assert.doesNotThrow(() => new Function(script));
        });
    });
});
