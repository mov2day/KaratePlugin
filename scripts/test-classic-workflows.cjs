const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluate, reports, latency, flakiness } = require('../out/core/Quality');
const { impacted, Queue } = require('../out/core/Planner');
const { pairwise, synthetic } = require('../out/core/Data');
const { LocalMock, mockRoutes } = require('../out/services/LocalMock');
const pass = { version: 1, expected: ['a'], actual: [{ id: 'a', outcome: 'passed' }] };
test('gates distinguish incomplete evidence, failures and infrastructure', () => {
    assert.equal(evaluate(pass).exit, 0);
    assert.equal(evaluate({ ...pass, actual: [] }).exit, 2);
    assert.throws(() => evaluate({ ...pass, expected: ['b'] }));
    assert.throws(() => evaluate({ ...pass, limits: { typo: 1 } }));
    const failed = { ...pass, actual: [{ id: 'a', outcome: 'failed' }] };
    assert.equal(evaluate(failed).exit, 1);
    assert.equal(evaluate({ ...failed, limits: { coverage: 80 } }).exit, 2);
    assert.equal(evaluate({ ...failed, infrastructure: true }).exit, 3);
    const output = reports({ ...failed, secret: 'PRIVATE', limits: { p95: 200 } });
    for (const text of [output.json, output.html, output.junit]) {
        assert.match(text, /failures/);
        assert.match(text, /incomplete/);
        assert.doesNotMatch(text, /PRIVATE/);
    }
});
test('nearest rank, threshold equality, sample minimum and cohort isolation', () => {
    assert.deepEqual(latency(Array.from({ length: 100 }, (_, i) => i + 1)), {
        count: 100,
        median: 50,
        p95: 95,
        p99: 99,
    });
    const input = {
        ...pass,
        samples: Array(20).fill(250),
        cohort: 'A',
        baseline: { cohort: 'A', samples: Array(20).fill(200) },
        limits: { p95: 250, regression: 25 },
    };
    const r = evaluate(input);
    assert.deepEqual([r.exit, r.delta, r.regression], [0, 50, 25]);
    assert.equal(evaluate({ ...input, limits: { p95: 249 } }).exit, 1);
    assert.equal(evaluate({ ...input, cohort: 'B' }).exit, 2);
    assert.equal(evaluate({ ...input, samples: [250] }).exit, 2);
    assert.equal(evaluate({ ...input, baseline: { cohort: 'A', samples: Array(20).fill(0) } }).exit, 2);
    assert.equal(flakiness(['passed', 'failed', 'passed', 'passed', 'passed']).suspect, true);
    assert.equal(flakiness(['passed', 'failed', 'passed']).suspect, false);
});
test('mutation denominators cannot improve by losing a survivor', () => {
    const set = (n) =>
        Array.from({ length: 10 }, (_, i) => ({
            id: String(i),
            result: i < n ? 'killed' : i === 9 ? 'inconclusive' : 'survived',
        }));
    const input = {
        ...pass,
        mutations: set(7),
        cohort: 'A',
        baseline: { cohort: 'A', samples: [], mutations: set(6) },
        limits: { drop: 0 },
    };
    assert.equal(evaluate(input).score.toFixed(2), '77.78');
    assert.equal(evaluate({ ...input, mutations: set(6) }).score.toFixed(2), '66.67');
    input.mutations[7].result = 'inconclusive';
    assert.equal(evaluate(input).exit, 2);
});
test('former and transitive callers, cycles, dynamic fallback', () => {
    const current = [
        { file: 'a', calls: ['b'], runnable: true },
        { file: 'b', calls: ['a'] },
        { file: 'c', calls: [], runnable: true },
    ];
    assert.deepEqual(
        impacted(current, [{ file: 'b', calls: ['old'] }], ['old']).map((t) => t.file),
        ['a'],
    );
    current[0].unknown = true;
    assert.equal(impacted(current, [], ['a']).length, 2);
});
test('cancellation frees pending jobs without blocking independent roots', async () => {
    const q = new Queue(),
        cancel = new AbortController(),
        live = new AbortController();
    let finish;
    const running = q.enqueue(
        'x',
        live.signal,
        () =>
            new Promise((resolve) => {
                finish = resolve;
            }),
    );
    const queued = q.enqueue('x', cancel.signal, () => assert.fail());
    assert.equal(await q.enqueue('y', live.signal, async () => 42), 42);
    cancel.abort();
    await assert.rejects(queued);
    finish();
    await running;
    assert.equal(await q.enqueue('x', live.signal, async () => 1), 1);
});
test('synthetic constraints and pair coverage', () => {
    const schema = { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } };
    assert.deepEqual(synthetic(schema, 42), synthetic(schema, 42));
    assert.throws(() => synthetic({ type: 'integer', minimum: 3, maximum: 1 }, 2));
    assert.throws(() => synthetic({ type: 'object', properties: { a: { $ref: '#/properties/a' } } }, 1));
    const factors = { a: [1, 2], b: [3, 4], c: [true, false] };
    const result = pairwise(factors, [{ a: 1, b: 3 }]);
    assert.equal(result.total, 11);
    assert.equal(result.missing.length, 0);
    assert.equal(pairwise(factors, [], 1).missing.length, 9);
});
test('loopback CRUD, precedence, isolated state, scoped fault and cleanup', async (t) => {
    const route = (status) => ({ responses: { [status]: {} } });
    const routes = mockRoutes({
        paths: {
            '/items': {
                post: {
                    ...route(201),
                    requestBody: {
                        required: true,
                        content: { 'application/json': { schema: { type: 'object', required: ['id'] } } },
                    },
                },
            },
            '/items/{id}': { get: route(200), delete: route(204), put: route(200) },
            '/items/me': { get: route(202) },
        },
    });
    const a = new LocalMock(routes),
        b = new LocalMock(routes);
    t.after(() => {
        a.dispose();
        b.dispose();
    });
    const url = await a.start(),
        other = await b.start();
    const write = (method, path, body) =>
        fetch(url + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await write('POST', '/items', {})).status, 400);
    assert.equal((await write('POST', '/items', { id: 1 })).status, 201);
    assert.equal((await fetch(url + '/items/me')).status, 202);
    assert.equal((await fetch(url + '/unknown')).status, 404);
    assert.equal(await (await fetch(other + '/items/1')).json(), null);
    a.inject({ route: 'GET /items/{id}', ordinal: 2, action: '429' });
    assert.deepEqual(await (await fetch(url + '/items/1')).json(), { id: 1 });
    assert.equal((await fetch(url + '/items/1')).status, 429);
    assert.equal((await fetch(url + '/items/1')).status, 200);
    await write('PUT', '/items/1', { id: 2 });
    assert.deepEqual(await (await fetch(url + '/items/1')).json(), { id: 2 });
    assert.equal((await fetch(url + '/items/1', { method: 'DELETE' })).status, 204);
    assert.equal((await fetch(url + '/items/1')).status, 404);
    a.reset();
    assert.equal((await fetch(url + '/items/1')).status, 200);
});
const { proposals, rewrite, dependencies, loadScripts } = require('../out/core/Maintenance');
test('maintenance preserves Unicode, quoted numerics and null; dynamic expressions stay put', () => {
    const row = '* def data = {"city":"東京","n":"007","x":null}';
    const source = ['Feature: data', 'Scenario: first', row, '* print data', 'Scenario: second', row].join('\r\n');
    const [proposal] = proposals(source, 'fixture');
    assert.deepEqual(JSON.parse(proposal.content), { city: '東京', n: '007', x: null });
    assert.equal(rewrite(source, proposal).split("read('this:fixture-data.json')").length, 3);
    assert.deepEqual(proposals(source.replaceAll('city', 'token'), 'fixture'), []);
    assert.deepEqual(proposals(source.replaceAll('007', '#(id)'), 'fixture'), []);
    assert.deepEqual(dependencies(source)[0].edges, [{ from: 3, to: 4, binding: 'data' }]);
    const setup = source.replaceAll(row, '* def a = 1\n* def b = 2');
    assert.equal(proposals(setup, 'fixture')[0].kind, 'helper');
});
test('load exporters share route and status and omit unsupported scenarios', () => {
    const source =
        "Feature: demo\nScenario: supported\nGiven path 'orders'\nWhen method get\nThen status 200\nScenario: custom\n* def t = Java.type('a')";
    const scripts = loadScripts(source);
    assert.deepEqual(scripts.omitted, [6]);
    for (const text of [scripts.k6, scripts.gatling]) {
        assert.match(text, /\/orders/);
        assert.match(text, /200/);
        assert.doesNotMatch(text, /Java.type/);
    }
});
const { recordRun, retain, investigate } = require('../out/core/RunEvidence');
test('evidence stores references, isolates cohorts and retains pinned failures', () => {
    const hash = (s) => require('crypto').createHash('sha256').update(s).digest('hex');
    const expected = [1, 2].map((n) => hash(JSON.stringify(['a.feature', n])));
    const runs = [false, true, false, true, false, true].map((failed, i) =>
        recordRun(
            {
                id: String(i),
                timestamp: i,
                status: failed ? 'failed' : 'success',
                summary: { totalScenarios: 2, failed: failed ? 2 : 0 },
                features: [
                    {
                        absolutePath: 'a.feature',
                        scenarios: [1, 2].map((line) => ({
                            line,
                            status: failed ? 'failed' : 'passed',
                            steps: [
                                {
                                    status: failed ? 'failed' : 'passed',
                                    httpRequest: { url: 'http://local/login?PRIVATE' },
                                    httpResponse: { status: 401 },
                                    errorMessage: 'PRIVATE',
                                },
                            ],
                        })),
                    },
                ],
            },
            'A',
            expected,
            false,
            (s) => s,
            hash,
        ),
    );
    const unique = retain([...runs, ...runs], 6);
    assert.equal(unique.length, 6);
    assert.doesNotMatch(JSON.stringify(unique), /PRIVATE/);
    const analysis = investigate(unique, unique[0]);
    assert.equal(analysis.clusters[0].count, 2);
    assert.equal(analysis.suspects.length, 2);
    assert.equal(investigate(unique, { ...unique[0], cohort: 'B' }).baseline, null);
    unique[0].pinned = true;
    assert.equal(retain(unique, 31 * 86400000).length, 1);
    assert.equal(evaluate({ ...pass, incomplete: true }).exit, 2);
});
test('row targeting needs exactly one successful row with its own line', () => {
    const { exactReport } = require('../out/services/execution/ExampleProbe');
    const row = { line: 7, steps: [{ result: { status: 'passed' } }] };
    assert.equal(exactReport([{ elements: [row] }], 7), true);
    assert.equal(exactReport([{ elements: [row, row] }], 7), false);
    assert.equal(exactReport([{ elements: [row] }], 2), false);
    assert.equal(exactReport([], 7), false);
});
test('profile validation rejects conflicts and keeps legacy settings unchanged', () => {
    const { profiles } = require('../out/core/Profile');
    const base = { name: 'Local', environment: 'dev' };
    assert.equal(profiles([base], '', 'auto')[0].parallel, 1);
    assert.deepEqual(base, { name: 'Local', environment: 'dev' });
    assert.throws(() => profiles([base, base], '', 'auto'));
    assert.throws(() => profiles([base], 'qa', 'auto'));
    assert.throws(() => profiles([{ ...base, timeoutSeconds: -1 }], '', 'auto'));
});
test('journal handles interruption, redirects and later edits conservatively', () => {
    const { prepare, restorePlan } = require('../out/core/Patch');
    const files = [
        { path: 'data.json', before: null, after: '{}' },
        { path: 'a.feature', before: 'old', after: 'new' },
    ];
    const group = prepare(files);
    assert.deepEqual(restorePlan(group, (f) => (f === 'data.json' ? '{}' : 'old')).restore, [files[0]]);
    assert.deepEqual(restorePlan(group, (f) => (f === 'data.json' ? '{}' : 'later')).conflicts, ['a.feature']);
    assert.throws(() => prepare([{ ...files[0], path: '../data.json' }]));
    assert.throws(() => prepare([...files, files[0]]));
    assert.throws(() => restorePlan({ ...group, version: 2 }, () => null));
});
test('shared resources serialize across roots, priority and dependency order are preserved', async () => {
    const q = new Queue(2),
        signal = new AbortController().signal;
    const order = [];
    let release;
    const run = (key, priority) =>
        q.enqueue(
            key,
            signal,
            async () => {
                order.push(key);
            },
            { resources: ['db'], priority },
        );
    const a = q.enqueue(
        'first',
        signal,
        () =>
            new Promise((resolve) => {
                release = resolve;
            }),
        { resources: ['db'] },
    );
    const low = run('low', 1),
        high = run('high', 5);
    const after = q.enqueue(
        'dependent',
        signal,
        async () => {
            order.push('dependent');
        },
        { dependsOn: [low] },
    );
    await q.enqueue('independent', signal, async () => {
        order.push('free');
    });
    assert.deepEqual(order, ['free']);
    release();
    await Promise.all([a, high, low, after]);
    assert.deepEqual(order, ['free', 'high', 'low', 'dependent']);
    await assert.rejects(q.enqueue('bad', signal, async () => assert.fail(), { dependsOn: [Promise.reject(Error())] }));
});
test('operation summaries separate sources, missing samples, timeouts and warm-ups', () => {
    const { distributions, trends, recommendations } = require('../out/core/Performance');
    const sample = { source: 'remote', operation: 'a', outcome: 'success', duration: 250 };
    const mixed = distributions([
        sample,
        { ...sample, source: 'loopback' },
        { ...sample, warmup: true },
        { ...sample, outcome: 'timeout', duration: undefined },
    ]);
    assert.equal(mixed.length, 2);
    assert.deepEqual([mixed[0].count, mixed[0].missing, mixed[0].failed, mixed[0].warmups], [1, 1, 1, 1]);
    const now = { id: 'a2', timestamp: 3, cohort: 'A', samples: Array(20).fill(sample), evidence: pass, failures: [] };
    const before = { ...now, id: 'a1', timestamp: 1, samples: Array(20).fill({ ...sample, duration: 200 }) };
    const result = trends([now, { ...before, cohort: 'B', timestamp: 2 }, before], now);
    assert.deepEqual([result.baseline, result.excluded, result.operations[0].percent], ['a1', 1, 25]);
    const survivor = { id: 'm', result: 'survived' };
    assert.equal(recommendations({ ...now, evidence: { mutations: [survivor, survivor] } }).length, 1);
});
test('local ranking counts unique callers and comparable survivors, with contract-specific expiry', () => {
    const {recommendations, activeDismissals, dismissalScope} = require('../out/core/Performance');
    const run = {id:'a', timestamp:5, cohort:'qa', contract:'one', evidence:{mutations:[{id:'m',result:'survived'}]},
        failures:['x','y','x'].map((scenario,i)=>({scenario,key:i===2?'single':'shared',category:'Assertion'}))};
    const prior = {...run,id:'b',timestamp:3};
    const rows = recommendations(run,[run,prior,prior,{...prior,id:'c',contract:'two'}]);
    assert.deepEqual(rows.map(r=>r.key),['shared','single','mutation:m']);
    assert.equal(rows[0].affectedScenarios,2);
    assert.equal(rows[2].count,2);
    assert.notEqual(dismissalScope('A',run),dismissalScope('A',{...run,contract:'two'}));
    assert.deepEqual(activeDismissals(JSON.parse('{"old":1,"active":3}'),1),{active:3});
});
test('decimal boundaries retain precision and expose collateral validation failures', () => {
    const { partitions } = require('../out/core/Data');
    const data = partitions({ type: 'number', minimum: 1.25, maximum: 1.5 }, 42, 2);
    assert.deepEqual(
        data.cases.slice(0, 3).map((c) => c.value),
        [1.24, 1.25, 1.26],
    );
    assert.deepEqual(data.cases[0].violations, ['/minimum']);
    assert.throws(() => partitions({ type: 'number', minimum: 1.25 }, 42, 1));
});
test('mock seed reset, collision and response validation', async (t) => {
    const { renderMock } = require('../out/services/LocalMock');
    const schema = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] };
    const routes = mockRoutes({
        paths: { '/items/{id}': { get: { responses: { 200: { content: { 'application/json': { schema } } } } } } },
    });
    assert.match(renderMock(routes), /pathMatches/);
    const a = new LocalMock(routes),
        b = new LocalMock(routes);
    t.after(() => {
        a.dispose();
        b.dispose();
    });
    const url = await a.start();
    await assert.rejects(b.start(Number(new URL(url).port)), { code: 'EADDRINUSE' });
    await b.start();
    a.seedState({ '/items/2': { id: 2 } });
    a.snapshot()['/items/2'].id = 3;
    a.reset();
    assert.deepEqual(await (await fetch(url + '/items/2')).json(), { id: 2 });
    a.seedState({ '/items/2': { id: 'bad' } });
    assert.equal((await fetch(url + '/items/2')).status, 422);
});
test('approval is single-use, versioned and bound to scope and effect', async () => {
    const { ActionPolicy } = require('../out/core/ActionPolicy');
    const policy = new ActionPolicy((r) => r === 'root');
    policy.register('write', 'apply');
    const intent = { action: 'write', effect: 'apply', root: 'root', target: 'a', version: 1 };
    const grant = await policy.approve(intent, async () => true);
    for (const override of [{ version: 0 }, { effect: 'preview' }, { action: 'unregistered' }, { root: 'other' }]) {
        assert.throws(() => policy.dispatch({ ...intent, ...override }, grant, () => 42));
    }
    assert.throws(() => policy.dispatch(intent, undefined, () => 42));
    assert.equal(
        policy.dispatch(intent, grant, () => 42),
        42,
    );
    assert.throws(() => policy.dispatch(intent, grant, () => 42));
    const other = await policy.approve(intent, async () => true);
    assert.throws(() => policy.dispatch({ ...intent, target: 'b' }, other, () => 42));
});
test('advisory budgets retain evidence and decision identity across reports', () => {
    const evidence = { ...pass, samples: Array(20).fill(222), limits: { p95: 200 }, warnings: ['p95'] };
    const result = reports(evidence);
    const parsed = JSON.parse(result.json);
    assert.equal(result.exit, 0);
    for (const report of [result.json, result.html, result.junit]) {
        assert.ok(
            report.includes(parsed.decisionId) && report.includes(parsed.evidenceId) && report.includes('warning'),
        );
    }
    const required = evaluate({ ...evidence, warnings: [] });
    assert.equal(required.exit, 1);
    assert.equal(required.evidenceId, parsed.evidenceId);
    assert.notEqual(required.decisionId, parsed.decisionId);
    assert.throws(() => evaluate({ ...evidence, warnings: ['failures'] }));
});
test('export is atomic per scenario and preserves JSON types and response IDs', () => {
    const source = [
        'Feature: shipment',
        'Scenario: create and get',
        "Given path 'orders'",
        'And request {"qty":2,"code":"007","x":null}',
        'When method post',
        'Then status 201',
        '* def order = response.id',
        "Given path 'orders', order",
        'When method get',
        'Then status 200',
    ].join('\n');
    const output = loadScripts(source);
    assert.equal(output.requests.length, 2);
    assert.deepEqual(JSON.parse(output.requests[0].body), { qty: 2, code: '007', x: null });
    assert.equal(output.requests[0].extractId, output.requests[1].useId);
    assert.match(output.gatling, /saveAs/);
    assert.match(output.k6, /encodeURIComponent/);
    assert.equal(loadScripts(source + '\n* eval unknown()').requests.length, 0);
    assert.equal(loadScripts(source.replace('qty', 'password')).requests.length, 0);
});
test('project duplicate groups separate exact and approximate blocks without exposing literals', () => {
    const {duplicateBlocks} = require('../out/core/DuplicateScanner');
    const unit = (file, id, status = 200) => ({file, source: [
        'Feature: test', '@region=PRIVATE', 'Scenario: lookup', '* path "orders", ' + id, '* method get',
        '* status ' + status, '* def a = response.id', '* def b = response.name'
    ].join('\n')});
    const rows = duplicateBlocks([unit('a',1),unit('b',2),unit('c',1),unit('d',3,404),unit('e','next()')]);
    assert.deepEqual(rows.exact.map(g=>g.map(x=>x.file)), [['a','c']]);
    assert.equal(rows.approximate.length,1);
    assert.deepEqual(rows.approximate[0].map(x=>x.file).sort(), ['a','b','c']);
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|orders|response/);
});
test('project snapshots bind operations and assertions to rows without persisting payloads', () => {
    const { projectIndex, impactSnapshot, previousImpact } = require('../out/core/ProjectIndex');
    const hash = (s) => require('crypto').createHash('sha256').update(s).digest('hex');
    const input = {
        file: 'a.feature',
        source: 'Feature: test\nScenario: one\n* print "PRIVATE"\nScenario: two\n* match 1 == 1',
        dependencies: [{ line: 3 }],
        operations: [{ line: 3, scope: 2, key: 'GET /a' }],
        assertions: [{ line: 5, scope: 4 }],
    };
    const snapshot = projectIndex('A', [input], null, hash);
    assert.deepEqual(
        snapshot.features[0].scenarios.map((x) => x.operations),
        [['GET /a'], []],
    );
    const graph = JSON.parse(JSON.stringify(impactSnapshot(snapshot, hash)));
    assert.deepEqual(previousImpact(graph, 'A', hash), graph.nodes);
    assert.equal(previousImpact(graph, 'B', hash)[0].unknown, true);
    assert.equal(previousImpact({...graph, version: 2}, 'A', hash)[0].file, '');
    graph.nodes[0].callers[0].id = 'orphan';
    graph.checksum = hash(JSON.stringify(['A', graph.revision, graph.nodes]));
    assert.equal(previousImpact(graph, 'A', hash)[0].file, '');
    const { impacted } = require('../out/core/Planner');
    const current = ['a','b'].map(file => ({file, runnable:true, calls:[], unknown:false}));
    assert.equal(impacted(current, previousImpact(graph, 'A', hash), ['a']).length, 2);
    assert.deepEqual(snapshot.features[0].scenarios[1].assertions, [5]);
    assert.deepEqual(snapshot.features[0].unresolved, [3]);
    assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE/);
    assert.notEqual(snapshot.revision, projectIndex('B', [input], null, hash).revision);
    assert.notEqual(snapshot.revision, projectIndex('A', [input], 'new', hash).revision);
});
test('coverage projection keeps stale and unknown operations out of the numerator', () => {
    const { coverageView } = require('../out/services/ProjectSnapshot');
    const op = { key: 'GET /a', fingerprint: 'v1', line: 1 };
    const active = { spec: 'spec', data: { hash: 'contract', operations: [op, { ...op, key: 'GET /b' }] } };
    const facts = {
        index: { units: new Map([['a.feature', {}]]), roots: new Map([['a.feature', 'A']]) },
        active: () => active,
    };
    const stored = {
        'GET /a': {
            schemaVersion: 1,
            recordingId: 'id',
            contractFingerprint: 'contract',
            operationFingerprint: 'v1',
            observedAt: 1,
            evidenceStatus: 'current',
        },
    };
    const ctx = { workspaceState: { get: () => stored } };
    assert.equal(coverageView(ctx, facts, 'A').covered, 1);
    assert.equal(coverageView(ctx, facts, 'B'), undefined);
    op.fingerprint = 'v2';
    const rows = coverageView(ctx, facts, 'A');
    assert.equal(rows.covered, 0);
    assert.deepEqual(
        rows.rows.map((r) => r.state),
        ['stale', 'unknown'],
    );
});
test('environment bindings and one-run tag filters preserve saved profile', () => {
    const { resolveTags, profiles, environments } = require('../out/core/Profile');
    const config = { name: 'Local', environment: 'dev', tags: ['smoke'] };
    const profile = profiles([config], '', 'cli')[0];
    assert.deepEqual(resolveTags(' regression,@smoke,regression'), ['@regression', '@smoke']);
    assert.throws(() => resolveTags('a,b;'));
    assert.deepEqual(profile.tags, ['smoke']);
    const row = { alias: 'Local', environment: 'dev', requiredVariables: ['DEMO_NAME'] };
    assert.throws(() => environments([row, { ...row, alias: 'local' }]));
    assert.equal(environments([{ ...row, environment: 'prod' }]).get('local').production, true);
    assert.throws(() => environments([{ ...row, requiredVariables: ['BAD=SECRET'] }]));
});
test('service budgets resolve per operation, with mandatory missing and advisory measurements', () => {
    const service = 'sha256:' + 'a'.repeat(64);
    const operation = 'b'.repeat(64);
    const other = 'c'.repeat(64);
    const row = { service, operation, values: Array(20).fill(250) };
    const rule = { service, metric: 'p95', ceiling: 200 };
    const input = {
        ...pass,
        cohort: 'A',
        operations: [row, { ...row, operation: other, values: Array(20).fill(200) }],
        budgets: [
            rule,
            { ...rule, operation, ceiling: 250 },
            { ...rule, operation, metric: 'regression', ceiling: 25 },
        ],
        baseline: { cohort: 'A', samples: [], operations: [{ ...row, values: Array(20).fill(200) }] },
    };
    const result = evaluate(input);
    assert.equal(result.exit, 0);
    assert.deepEqual(
        result.rules.slice(2).map((r) => r.actual),
        [200, 250, 25],
    );
    assert.equal(evaluate({ ...input, budgets: [rule] }).exit, 1);
    assert.equal(evaluate({ ...input, budgets: [{ ...rule, warning: true }] }).exit, 0);
    assert.equal(evaluate({ ...input, budgets: [{ ...rule, minimum: 21 }] }).exit, 2);
    assert.equal(evaluate({ ...input, operations: [] }).exit, 2);
    assert.equal(evaluate({ ...input, cohort: 'B' }).exit, 2);
    assert.throws(() => evaluate({ ...input, budgets: [rule, rule] }));
    assert.throws(() => evaluate({ ...input, budgets: [{ ...rule, service: '<secret>' }] }));
});
test('warmup policy is scoped per operation, excluding failed and unknown-source measurements', () => {
    const { measurements } = require('../out/core/Performance');
    const { profiles } = require('../out/core/Profile');
    assert.throws(() => profiles([{ name: 'test', environment: 'dev', warmupRequests: -1 }], '', 'cli'));
    const steps = ['/a', '/b', '/a', '/b', '/a', 'relative'].map((url, i) => ({
        httpRequest: { method: 'GET', url: i === 5 ? url : 'https://example.test' + url },
        httpResponse: { status: i === 4 ? 500 : 200, duration: i },
    }));
    const r = recordRun(
        {
            id: 'run',
            summary: { totalScenarios: 1, failed: 0 },
            features: [{ relativePath: 'x', scenarios: [{ line: 1, status: 'passed', steps }] }],
        },
        'A',
        ['["x",1]'],
        false,
        (s) => s,
        (s) => s,
        1,
    );
    assert.deepEqual(
        measurements(r.samples).map((m) => m.values),
        [[2], [3]],
    );
});
test('data manifest links returned bindings, stops at shadowing and reports cycles without values', () => {
    const { dataFlow } = require('../out/core/DataFlow');
    const main = {
        file: 'main.feature',
        source: [
            'Feature: example',
            'Scenario: use helper',
            "* def order = call read('create.feature') { name: 'PRIVATE' }",
            '* path order.id',
            '* def order = {}',
            '* path order.id',
            '* def other = read(dynamicPath)',
        ].join('\n'),
        links: [{ line: 3, target: 'create.feature' }, { line: 7 }],
    };
    const helper = {
        file: 'create.feature',
        source: [
            'Feature: create',
            'Scenario: create',
            '* method post',
            '* def id = response.id',
            "* call read('main.feature')",
        ].join('\n'),
        links: [{ line: 5, target: 'main.feature' }],
    };
    const graph = dataFlow(main.file, [main, helper], ['free.json']);
    assert.deepEqual(graph.calls[0].outputs, [{ producer: 4, consumer: 4, binding: 'id' }]);
    assert.equal(graph.calls[1].cycle, true);
    assert.deepEqual(graph.unresolved, [{ file: main.file, line: 7 }]);
    assert.deepEqual(graph.possiblyUnused, ['free.json']);
    assert.doesNotMatch(JSON.stringify(graph), /PRIVATE|dynamicPath/);
    const outline = 'Feature: demo\nScenario Outline: example\n* path orderId\nExamples:\n| orderId |\n| 101 |\n';
    assert.deepEqual(dependencies(outline)[0].edges, [{ from: 5, to: 3, binding: 'orderId' }]);
});
test('pending subscribers share execution and cancellation belongs to the final subscriber', async () => {
    const { SharedQueue } = require('../out/core/Planner');
    const scheduler = new Queue(1),
        jobs = new SharedQueue(scheduler);
    let release,
        started = 0;
    const blocker = scheduler.enqueue('root', new AbortController().signal, () => new Promise((r) => (release = r)));
    await Promise.resolve();
    const seen = [];
    const submit = (id, controller, observer) =>
        jobs.submit(
            'root',
            id,
            controller.signal,
            (msg) => seen.push(observer + msg),
            async (signal, notify) => {
                started++;
                notify(' started');
                assert.equal(signal.aborted, false);
                return started;
            },
        );
    const first = new AbortController(),
        second = new AbortController(),
        third = new AbortController(),
        gone = new AbortController();
    const a = submit('A', first, 'first'),
        b = submit('A', second, 'second'),
        c = submit('A', third, 'third'),
        d = submit('B', gone, 'gone');
    first.abort();
    gone.abort();
    await Promise.all([assert.rejects(a, /cancel/i), assert.rejects(d, /cancel/i)]);
    release();
    await blocker;
    assert.deepEqual(await Promise.all([b, c]), [1, 1]);
    assert.deepEqual(seen, ['second started', 'third started']);
    assert.equal(await submit('A', second, 'later'), 2);
    let begin;
    const active = new Promise((r) => (begin = r));
    const x = new AbortController(),
        y = new AbortController();
    let stopped = false;
    const launch = (controller) =>
        jobs.submit(
            'root',
            'mutable',
            controller.signal,
            () => {},
            (signal) =>
                new Promise((resolve) => {
                    signal.addEventListener('abort', () => {
                        stopped = true;
                        resolve(0);
                    });
                    begin();
                }),
        );
    const firstJob = launch(x),
        secondJob = launch(y);
    await active;
    x.abort();
    await assert.rejects(firstJob, /cancel/i);
    assert.equal(stopped, false);
    y.abort();
    await assert.rejects(secondJob, /cancel/i);
    assert.equal(stopped, true);
});
test('mock compiler prefers a validated example and rejects ambiguous or invalid inputs', () => {
    const make = (media) =>
        mockRoutes({
            paths: { '/orders': { get: { responses: { 200: { content: { 'application/json': media } } } } } },
        });
    const schema = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] };
    assert.deepEqual(make({ schema, example: { id: 99 } })[0].body, { id: 99 });
    assert.equal(make({ examples: { first: { value: false } } })[0].body, false);
    assert.throws(() => make({ schema, example: { id: 'wrong' } }));
    assert.throws(() => make({ example: { password: 'PRIVATE' } }));
    assert.throws(() => make({ examples: { first: { value: 1 }, second: { value: 2 } } }));
    assert.throws(() => mockRoutes({ paths: { '/x': { get: { responses: { 200: {}, 204: {} } } } } }));
});
test('a session can schedule distinct one-shot faults without interfering with another tenant', async (t) => {
    const routes = mockRoutes({ paths: { '/orders': { get: { responses: { 200: {} } } } } });
    const a = new LocalMock(routes),
        b = new LocalMock(routes);
    t.after(() => {
        a.dispose();
        b.dispose();
    });
    const url = await a.start(),
        other = await b.start();
    const fault = { route: 'GET /orders', action: '429', ordinal: 1 };
    a.inject(fault);
    a.inject({ ...fault, action: 'delay', ordinal: 2 });
    assert.throws(() => a.inject(fault));
    assert.equal((await fetch(other + '/orders')).status, 200);
    const first = await fetch(url + '/orders');
    assert.equal(first.status, 429);
    assert.equal(first.headers.get('retry-after'), '1');
    assert.equal(a.pendingFaults[0].ordinal, 1);
    await assert.rejects(fetch(url + '/orders', { signal: AbortSignal.timeout(500) }), { name: 'TimeoutError' });
    assert.deepEqual(a.pendingFaults, []);
    assert.equal((await fetch(url + '/orders')).status, 200);
    a.inject(fault);
    a.reset();
    assert.equal((await fetch(url + '/orders')).status, 200);
    a.dispose();
    await assert.rejects(a.start());
});
const setupSource = [
    'Feature: repeated setup',
    ...[1, 2].flatMap((id) => [
        'Scenario: order ' + id,
        '* def orderId = ' + id,
        '* def region = "DE"',
        '* match orderId == ' + id,
        '* match region == "DE"',
    ]),
].join('\n');
test('maintenance separates parameterized and identical setup, refuses shadowing and dynamic XML', () => {
    const [proposal] = proposals(setupSource, 'orders');
    assert.equal(proposal.kind, 'parameterized');
    assert.match(proposal.content, /__arg.inputA/);
    const updated = rewrite(setupSource, proposal);
    assert.equal(updated.match(/call read/g).length, 2);
    assert.match(updated, /"inputA":2/);
    assert.deepEqual(
        proposals(setupSource.replaceAll('* match region', '* def orderId = 3\n* match region'), 'orders'),
        [],
    );
    assert.deepEqual(proposals(setupSource.replace('orderId = 1', 'orderId = nextId()'), 'orders'), []);
    const xml = setupSource.replaceAll('* def region = "DE"', '* def region = <name>東京</name>');
    assert.equal(proposals(xml, 'orders')[0].kind, 'xml');
    assert.deepEqual(proposals(xml.replaceAll('東京', '#(region)'), 'orders'), []);
});
test(
    'Karate executes both callers before and after parameterized setup extraction',
    { skip: !process.env.KARATE_TEST_JAR },
    () => {
        const fs = require('node:fs'),
            path = require('node:path');
        const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'kw setup '));
        try {
            const [proposal] = proposals(setupSource, 'orders');
            for (const [name, source] of [
                ['original', setupSource],
                ['changed', rewrite(setupSource, proposal)],
            ]) {
                if (name === 'changed') fs.writeFileSync(path.join(cwd, 'orders-setup.feature'), proposal.content);
                fs.writeFileSync(path.join(cwd, 'orders.feature'), source);
                const result = require('node:child_process').spawnSync(
                    'java',
                    [
                        '-cp',
                        path.resolve(process.env.KARATE_TEST_JAR),
                        'com.intuit.karate.Main',
                        '--workdir',
                        cwd,
                        '--output',
                        path.join(cwd, name),
                        '-f',
                        'cucumber:json',
                        path.join(cwd, 'orders.feature'),
                    ],
                    { cwd, encoding: 'utf8', timeout: 60000 },
                );
                assert.equal(result.status, 0, result.stdout + result.stderr);
                const folder = path.join(cwd, name);
                const scenarios = fs
                    .readdirSync(folder, { recursive: true })
                    .filter((file) => file.endsWith('.json') && file.includes('cucumber-json'))
                    .flatMap((file) => JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8')))
                    .flatMap((feature) => feature.elements ?? [])
                    .filter((s) => s.name?.startsWith('order '));
                assert.deepEqual(scenarios.map((s) => s.name).sort(), ['order 1', 'order 2']);
                for (const scenario of scenarios) {
                    assert.ok(scenario.steps.length >= 4);
                    assert.ok(scenario.steps.every((step) => step.result?.status === 'passed'));
                }
            }
        } finally {
            fs.rmSync(cwd, { recursive: true, force: true });
        }
    },
);
test('recorder and CI compare attempts without duplicating failures or changing gates', () => {
    const { compareObservations, linkRecorder } = require('../out/core/Corroboration');
    const failures = Array.from({ length: 30 }, (_, i) => ({
        scenario: String(i),
        category: 'Authentication',
        key: 'login',
    }));
    const record = {
        id: 'run',
        cohort: 'A',
        timestamp: 1,
        failures,
        evidence: {
            version: 1,
            expected: failures.map((f) => f.scenario),
            actual: failures.map((f) => ({ id: f.scenario, outcome: 'failed' })),
        },
    };
    const original = reports(record.evidence);
    record.recorder = linkRecorder(
        record,
        {
            complete: true,
            runtimes: [
                { called: false, file: 'a', line: 1, status: 'failed', error: 'PRIVATE' },
                { called: true, file: 'secret', line: 3, status: 'failed' },
            ],
        },
        () => '0',
    );
    const row = { scenario: '0', outcome: 'failed', attempt: 1, detail: 'PRIVATE' };
    const input = {
        version: 1,
        run: 'run',
        cohort: 'A',
        complete: true,
        observations: [row, row, { ...row, attempt: 2, outcome: 'passed' }],
    };
    const ci = compareObservations(record, 'ci', input);
    assert.equal(ci.complete, false);
    assert.equal(ci.rows.length, 2);
    const report = investigate([record], record, {}, ci);
    assert.equal(report.clusters[0].count, 30);
    assert.equal(report.clusters[0].confidence, 'low');
    assert.equal(report.clusters[0].contradictions, 1);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|secret/);
    assert.equal(investigate([record], record, { 0: 'split' }).clusters.length, 2);
    assert.throws(() => compareObservations(record, 'ci', { ...input, cohort: 'B' }));
    assert.throws(() =>
        compareObservations(record, 'ci', { ...input, observations: [row, { ...row, outcome: 'passed' }] }),
    );
    assert.deepEqual(reports(record.evidence), original);
});
test('migration restarts after interruption, keeps original files and refuses future schemas', (t) => {
    const { WorkspaceEntityStore } = require('../out/services/workspace/WorkspaceEntityStore');
    const fs = require('node:fs'),
        path = require('node:path');
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'kw migration '));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = new WorkspaceEntityStore(root);
    const legacy = path.join(root, '.karate-test-history');
    fs.mkdirSync(legacy);
    const bytes = JSON.stringify({ id: 'old', timestamp: 42, summary: {} });
    for (const file of ['a.json', 'b.json']) fs.writeFileSync(path.join(legacy, file), bytes);
    assert.throws(
        () =>
            store.migrateLegacyHistory((i) => {
                if (i === 2) throw Error('interrupted');
            }),
        /interrupted/,
    );
    const id = store.list('runs')[0].id;
    const target = path.join(store.rootPath, 'runs', id + '.json');
    const edited = JSON.stringify({ ...store.list('runs')[0], note: 'local' });
    fs.writeFileSync(target, edited);
    assert.equal(store.migrateLegacyHistory().migrated, 2);
    assert.equal(fs.readFileSync(target, 'utf8'), edited);
    assert.equal(fs.readFileSync(path.join(store.rootPath, 'backups', 'history-v1', 'a.json'), 'utf8'), bytes);
    assert.equal(fs.readFileSync(path.join(legacy, 'a.json'), 'utf8'), bytes);
    const manifest = path.join(store.rootPath, 'manifest.json');
    fs.writeFileSync(manifest, '{"schemaVersion":999}');
    assert.throws(() => store.migrateLegacyHistory(), /Unsupported/);
    assert.equal(fs.readFileSync(manifest, 'utf8'), '{"schemaVersion":999}');
});
test('base aliases require explicit sources and refuse credentials or a missing loopback session', () => {
    const { resolveBase, environments } = require('../out/core/Profile');
    assert.equal(
        resolveBase('BASE', false, undefined, { BASE: 'https://example.test/api' }),
        'https://example.test/api',
    );
    assert.equal(resolveBase(undefined, true, 'http://127.0.0.1:8000'), 'http://127.0.0.1:8000/');
    for (const url of ['https://user:pass@example.test', 'https://example.test/?token=PRIVATE', 'file:///tmp']) {
        assert.throws(() => resolveBase('BASE', false, undefined, { BASE: url }));
    }
    assert.throws(() => resolveBase(undefined, true, undefined));
    assert.throws(() => resolveBase(undefined, true, 'http://example.test'));
    assert.throws(() => environments([{ alias: 'qa', environment: 'qa', baseUrlVariable: 'BASE', mock: true }]));
});
test('quality charts separate cohorts, omit arbitrary text and expose unknown values', () => {
    const { qualityView } = require('../out/core/QualityView');
    const cohort = 'b'.repeat(64);
    const entry = { id: 'a', timestamp: 42, cohort, evidence: { ...pass, cohort }, failures: [], samples: [] };
    const history = [
        {
            scopeId: 'a'.repeat(64),
            at: new Date(42).toISOString(),
            killed: 6,
            total: 9,
            inconclusive: 1,
            detail: 'PRIVATE',
        },
    ];
    const html = qualityView([entry, { ...entry, incomplete: true }], history);
    assert.match(html, /66.7%/);
    assert.match(html, /100.0%/);
    assert.match(html, /Excluded records · 1/);
    assert.match(html, /Unknown/);
    assert.doesNotMatch(html, /PRIVATE|<script/);
});
test('nested XML and repeated static Examples preserve literal text and reject unsafe substitutions', () => {
    const setup = setupSource.replaceAll(
        '* def region = "DE"',
        '* def region = <data><id>007</id><city>東京</city></data>',
    );
    assert.equal(proposals(setup, 'orders')[0].kind, 'xml');
    assert.deepEqual(proposals(setup.replaceAll('</city>', '</mismatch>'), 'orders'), []);
    const rows = [
        'Feature: data',
        ...['one', 'two'].flatMap((label) => [
            'Scenario Outline: ' + label,
            '* match city == "東京"',
            'Examples:',
            '| city | code |',
            '| 東京 | 007 |',
        ]),
    ].join('\n');
    const [proposal] = proposals(rows, 'orders');
    assert.equal(proposal.kind, 'examples');
    assert.deepEqual(JSON.parse(proposal.content), [{ city: '東京', code: '007' }]);
    assert.equal(rewrite(rows, proposal).match(/read\('this:orders-data.json'\)/g).length, 2);
    assert.deepEqual(proposals(rows.replaceAll('007', '#(id)'), 'orders'), []);
    assert.deepEqual(proposals(rows.replaceAll('code', 'password'), 'orders'), []);
});
test('explicit schema variants still validate against the original union and typed Examples preserve null', () => {
    const { karateExamples } = require('../out/core/Data');
    const schema = {
        oneOf: [
            { type: 'integer', minimum: 2 },
            { type: 'string', minLength: 3 },
        ],
    };
    assert.throws(() => synthetic(schema, 1));
    assert.equal(synthetic(schema, 1, schema, 0), 2);
    assert.equal(typeof synthetic(schema, 1, schema, 1), 'string');
    const ambiguous = { oneOf: [{ type: 'number' }, { type: 'integer' }] };
    assert.throws(() => synthetic(ambiguous, 1, ambiguous, 1));
    assert.equal(
        karateExamples([{ id: '007', count: 2, n: null }]),
        'Examples:\n| id! | count! | n! |\n| "007" | 2 | null |',
    );
    assert.throws(() => karateExamples([{ name: '#(x)' }]));
});
test('a table line alone never proves exact example targeting', () => {
    const { verifiedProbe, exampleHeader } = require('../out/services/execution/ExampleProbe');
    const source = [
        'Feature: row',
        'Scenario Outline: same name',
        '* match <id> == 2',
        'Examples:',
        '| id |',
        '| 1 |',
        '| 2 |',
    ].join('\n');
    const element = {
        line: 4,
        keyword: 'Scenario Outline',
        steps: [{ name: 'match 2 == 2', result: { status: 'passed' } }],
    };
    assert.equal(exampleHeader(source, 7), 4);
    assert.throws(() => exampleHeader(source, 5));
    assert.equal(verifiedProbe([{ elements: [element] }]), true);
    assert.equal(verifiedProbe([{ elements: [element, element] }]), false);
    element.steps[0].name = 'match 1 == 2';
    assert.equal(verifiedProbe([{ elements: [element] }]), false);
});
test('reservations are atomic, immutable, separated for replay and released after failure', async () => {
    const { ResourcePool } = require('../out/core/ActionPolicy');
    const pool = new ResourcePool({ execution: 1, replay: 1, edit: 2, paths: 2 });
    const request = { kind: 'execution', target: 'a', ids: ['one'], paths: [] };
    let release;
    const wait = new Promise((resolve) => {
        release = resolve;
    });
    const running = pool.use(request, async (batch) => {
        await wait;
        assert.deepEqual(batch.ids, ['one']);
        assert.throws(() => batch.ids.push('other'));
    });
    request.ids.push('later');
    await assert.rejects(pool.use(request, async () => assert.fail()));
    await pool.use({ ...request, kind: 'replay' }, async () => {});
    const edit = { ...request, kind: 'edit', paths: ['create', 'remove'] };
    const editing = pool.use(edit, async () => wait);
    await assert.rejects(pool.use({ ...edit, paths: ['change'] }, async () => assert.fail()));
    release();
    await Promise.all([editing, running]);
    await assert.rejects(
        pool.use(edit, async () => {
            throw Error('interrupted');
        }),
        /interrupted/,
    );
    await pool.use(edit, async () => {});
});
test('offline runtime checks re-evaluate the selected JAR and disclose only recognized Java versions', () => {
    const { inspectRuntime, wrapperVersion } = require('../out/core/RuntimeDoctor');
    const gradle = 'distributionUrl=https://PRIVATE@localhost/gradle-8.8-bin.zip';
    assert.equal(wrapperVersion('gradle',gradle),'8.8');
    assert.equal(wrapperVersion('maven',gradle),undefined);
    assert.equal(wrapperVersion('gradle',gradle+'\n'+gradle),undefined);
    assert.equal(wrapperVersion('maven','distributionUrl=/apache-maven-3.9.9-bin.zip'),'3.9.9');
    const facts = {
        java: '',
        jarVersion: '2.1.4',
        configuredVersion: '1.5.0',
        jarAvailable: false,
        tools: ['pom.xml', 'build.gradle.kts'],
        runner: 'auto',
    };
    const offline = inspectRuntime(facts);
    assert.equal(offline.major, undefined);
    assert.match(offline.notes.join(' '), /offline/);
    assert.match(offline.notes.join(' '), /Both build/);
    const old = inspectRuntime({ ...facts, java: 'java version "1.8.0_382"' });
    assert.equal(old.major, 8);
    assert.match(old.notes.join(' '), /Java 21/);
    const corrected = inspectRuntime({
        ...facts,
        jarAvailable: true,
        configuredVersion: '2.1.4',
        runner: 'cli',
        java: 'Picked up JAVA_TOOL_OPTIONS: PRIVATE\nopenjdk version "21.0.4"',
    });
    assert.deepEqual(corrected, { major: 21, notes: [] });
});
test('multi-module approvals preserve completed observations and stop on changed or expanded targets', async () => {
    const { executeModules } = require('../out/services/execution/ModuleBatch');
    const path = require('node:path');
    const root = path.resolve('project');
    const steps = ['cli', 'maven'].map((strategy) => ({
        strategy,
        folder: path.join(root, strategy),
        targets: [path.join(root, strategy, 'same.feature')],
    }));
    const common = { type: 'features', target: steps.flatMap((s) => s.targets) };
    const calls = [];
    async function run(options) {
        calls.push(options.buildTool);
        return {
            options,
            status: 'success',
            summary: { totalScenarios: 1, passed: 1 },
            features: [{ absolutePath: options.target[0], relativePath: 'same.feature', scenarios: [] }],
        };
    }
    const result = await executeModules(root, steps, common, () => true, run);
    assert.deepEqual(calls, ['cli', 'maven']);
    assert.equal(result.summary.passed, 2);
    assert.deepEqual(
        result.features.map((f) => f.relativePath),
        steps.map((s) => path.join(s.strategy, 'same.feature')),
    );
    calls.length = 0;
    const partial = await executeModules(root, steps, common, () => !calls.length, run);
    assert.equal(partial.status, 'error');
    assert.equal(partial.summary.passed, 1);
    assert.deepEqual(calls, ['cli']);
    await assert.rejects(executeModules(root, steps, { ...common, target: ['extra'] }, () => true, run));
    assert.deepEqual(calls, ['cli']);
});
test('editor and CLI reject mistyped policies and malformed baselines, even outside the selected cohort', () => {
    const { externalReports } = require('../out/core/Quality');
    for (const invalid of [
        { limit: { coverage: 90 } },
        { coverage: { total: 1, covered: 1, current: 'true' } },
        { baseline: { cohort: 'other', samples: [-1] } },
        { mutations: null },
        { samples: null },
        { actual: [{ id: 'a', outcome: 'passed', payload: 'private' }] },
    ]) {
        assert.throws(() => externalReports({ ...pass, ...invalid }));
    }
    assert.equal(externalReports(pass).exit, 0);
});
test('service identity is required for baseline and operation budget comparisons', () => {
    const { trends } = require('../out/core/Performance');
    const a = 'a'.repeat(64),
        b = 'b'.repeat(64),
        operation = 'c'.repeat(64);
    const values = Array(20).fill(100);
    const operations = [a, b].map((service) => ({ service, operation, values }));
    const input = {
        ...pass,
        operations,
        budgets: [{ service: b, metric: 'regression', ceiling: 1 }],
        cohort: 'A',
        baseline: { cohort: 'A', samples: [], operations: [operations[0]] },
    };
    assert.equal(evaluate(input).exit, 2);
    const record = {
        id: 'now',
        timestamp: 2,
        cohort: 'A',
        failures: [],
        evidence: pass,
        samples: values.map((duration) => ({ service: a, operation, duration, source: 'remote', outcome: 'success' })),
    };
    const baseline = {
        ...record,
        id: 'previous',
        timestamp: 1,
        samples: record.samples.map((s) => ({ ...s, service: b })),
    };
    assert.equal(trends([record, baseline], record).operations[0].percent, null);
    assert.equal(trends([record, { ...baseline, evidence: { ...pass, actual: [] } }], record).baseline, null);
});
test('mock validates path, query, header and cookies before consuming a fault', async (t) => {
    const mock = new LocalMock(
        mockRoutes({
            paths: {
                '/items/{id}': {
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
                    get: {
                        parameters: [
                            { name: 'filter', in: 'query', required: true, schema: { type: 'boolean' } },
                            {
                                name: 'X-Region',
                                in: 'header',
                                required: true,
                                schema: { type: 'string', enum: ['us'] },
                            },
                            { name: 'tenant', in: 'cookie', required: true, schema: { type: 'string', minLength: 1 } },
                        ],
                        responses: { 200: {} },
                    },
                },
            },
        }),
    );
    t.after(() => mock.dispose());
    const base = await mock.start();
    assert.equal(await mock.healthy(), true);
    mock.inject({ route: 'GET /items/{id}', ordinal: 1, action: '503' });
    const headers = { 'X-Region': 'us', Cookie: 'tenant=a' };
    for (const path of [
        '/items/0?filter=true',
        '/items/2',
        '/items/1?filter=yes',
        '/items/1?filter=true&filter=false',
    ]) {
        assert.equal((await fetch(base + path, { headers })).status, 400);
    }
    const url = base + '/items/1?filter=false';
    assert.equal((await fetch(url)).status, 400);
    assert.equal((await fetch(url, { headers })).status, 503);
    assert.equal((await fetch(url, { headers })).status, 200);
    mock.dispose();
    assert.equal(await mock.healthy(), false);
});
test('workspace mutation joins are root-specific, private, and preserve the denominator', () => {
    const { replayRecord, replayGate } = require('../out/core/MutationEvidence');
    const capture = (root, time, change) =>
        replayRecord(
            root,
            'a'.repeat(64),
            [
                {
                    file: 'PRIVATE',
                    line: 10,
                    report: {
                        limited: false,
                        skipped: [],
                        rows: ['Killed', change].map((outcome) => ({
                            outcome,
                            path: 'PRIVATE',
                            operation: 'same',
                            category: 'same',
                        })),
                    },
                },
            ],
            true,
            true,
            time,
        );
    const before = capture('A', 1, 'Survived'),
        other = capture('B', 2, 'Killed'),
        after = capture('A', 3, 'Killed');
    assert.doesNotMatch(JSON.stringify(before), /PRIVATE/);
    assert.equal(evaluate(replayGate([other], after)).exit, 2);
    assert.equal(evaluate(replayGate([before, other], after)).exit, 0);
    assert.equal(evaluate(replayGate([before], capture('A', 3, 'Inconclusive'))).exit, 2);
    assert.equal(
        evaluate(replayGate([before], { ...after, evidence: { ...after.evidence, incomplete: true } })).exit,
        2,
    );
});
test('synthetic intersections, nullable types, exclusive endpoints and collection boundaries',()=>{
    const {partitions}=require('../out/core/Data');
    const schema={type:'object',allOf:[
        {properties:{id:{type:['integer','null'],exclusiveMinimum:3,multipleOf:2}},required:['id']},
        {properties:{region:{const:'eu'}},required:['region']}
    ]};
    assert.deepEqual(synthetic(schema,42),{id:4,region:'eu'});
    assert.throws(()=>synthetic({type:'integer',exclusiveMinimum:2,exclusiveMaximum:3},42));
    const data=partitions({type:'object',properties:{list:{type:'array',items:{type:'integer'},minItems:2,maxItems:3},code:{type:'string',minLength:2,maxLength:4}},required:['code','list']},2,0);
    assert.deepEqual(data.cases.filter(c=>c.rule==='minItems').map(c=>c.valid),[false,true,true]);
    assert.deepEqual(data.cases.filter(c=>c.rule==='maxLength').map(c=>c.valid),[true,true,false]);
    assert.match(synthetic({type:'string',format:'uri'},42),/^https:\/\/example\.invalid/);
});
test('call inputs link producers to helper use until shadowing, without exposing values',()=>{
    const {dataFlow}=require('../out/core/DataFlow');
    const from={file:'a.feature',source:"Feature: a\nScenario: a\n* def item = 'PRIVATE'\n* def r = call read('b.feature') { order: item }",links:[{line:4,target:'b.feature'}]};
    const to={file:'b.feature',source:"Feature: b\nScenario: b\n* path order\n* def order = 123\n* path order",links:[]};
    const flow=dataFlow(from.file,[from,to],[]);
    assert.deepEqual(flow.calls[0].inputs,[{producer:3,consumer:3,binding:'order'}]);
    assert.doesNotMatch(JSON.stringify(flow),/PRIVATE/);
});
test('operation identity prefers literal paths and rejects route collisions and wrong verbs', () => {
    const { routeIdentity,readKarateTiming,exchangeFor }=require('../out/core/HttpEvidence');
    const url=new URL('https://example.test/shipments/me?private=value');
    const templates=['GET /shipments/{id}','GET /{resource}/me'];
    assert.equal(routeIdentity(url,'GET',templates),undefined);
    assert.equal(routeIdentity(url,'GET',[...templates,'GET /shipments/me']),'GET /shipments/me');
    assert.equal(routeIdentity(url,'POST',templates),undefined);
    assert.equal(routeIdentity(url,'GET',[templates[0]]),templates[0]);
    const step={text:'method get',duration:30};
    readKarateTiming(step,[{mime_type:'text/plain',data:Buffer.from('response time in milliseconds: 0').toString('base64')}]);
    assert.equal(exchangeFor(step),undefined);
});
test('recorder warm-up uses execution order and excludes setup from budgets and private table labels',()=>{
    const {runtimeHttp,setupHttp}=require('../out/core/HttpEvidence');
    const {measurements}=require('../out/core/Performance');
    const {qualityView}=require('../out/core/QualityView');
    const steps=[1,4,2,3].map(at=>{
        const s={line:at,status:'passed'};
        runtimeHttp.set(s,{url:'https://example.test/items',method:'GET',status:200,duration:at,startedAt:at,provenance:'recorder'});
        return s;
    });
    setupHttp.add(steps[0]);
    const entry=recordRun({id:'run',timestamp:42,status:'success',summary:{totalScenarios:1,failed:0},features:[
        {relativePath:'x',scenarios:[{line:1,status:'passed',steps}]}
    ]},'scope',['["x",1]'],false,s=>s,s=>s,1);
    assert.deepEqual(entry.samples.map(s=>s.warmup),[false,false,true,false]);
    assert.deepEqual(measurements(entry.samples)[0].values,[4,3]);
    entry.samples[0].provenance='<script>PRIVATE';
    const html=qualityView([entry],[]);
    assert.match(html,/HTTP samples · last 4 of 4/);
    assert.match(html,/setup or helper/);
    assert.doesNotMatch(html,/PRIVATE|example.test|<script/);
});

test('data flow tracks dotted call inputs, quoted fields and every Examples block, without payloads',()=>{
    const {argumentReferences,dataFlow}=require('../out/core/DataFlow');
    const {dependencies}=require('../out/core/Maintenance');
    const args=`{ "order": shipment.id, 'unused': 'PRIVATE,VALUE' }`;
    assert.deepEqual([...argumentReferences(args)],[['order','shipment']]);
    assert.equal(argumentReferences('{ item: a, item: b }'),undefined);
    assert.equal(argumentReferences('{ item: evaluate() }'),undefined);
    const from={file:'a.feature',source:"Feature: a\nScenario: a\n* def shipment = {id: 123}\n* call read('b.feature') "+args,links:[{line:4,target:'b.feature'}]};
    const to={file:'b.feature',source:"Feature: b\nScenario: b\n* path order\n* def order = 42\n* path order",links:[]};
    const flow=dataFlow(from.file,[from,to],[]);
    assert.deepEqual(flow.calls[0].inputs,[{producer:3,consumer:3,binding:'order'}]);
    assert.doesNotMatch(JSON.stringify(flow),/PRIVATE|VALUE|123/);
    const outline="Feature: demo\nScenario Outline: example\n* path '<orderId>'\nExamples:\n| orderId |\n| 101 |\n@region=EU\nExamples:\n| orderId |\n| 102 |";
    assert.deepEqual(dependencies(outline)[0].edges.map(e=>e.from),[5,9]);
});

test('patch preview binds the before and after digests, affected callers, project and rollback',()=>{
    const {patchPreview,prepare}=require('../out/core/Patch');
    const hash=text=>require('node:crypto').createHash('sha256').update(text).digest('hex');
    const journal=prepare([{path:'data.json',before:null,after:'"PRIVATE"'},{path:'caller.feature',before:'old',after:'new'}]);
    const preview=patchPreview('one','revision',journal,['b','a','a'],hash);
    assert.deepEqual(preview.scenarios,['a','b']);
    assert.equal(preview.paths[0].action,'create');
    assert.equal(preview.paths[1].before,hash('old'));
    assert.equal(preview.paths[1].after,hash('new'));
    assert.doesNotMatch(JSON.stringify(preview),/PRIVATE/);
    assert.notEqual(patchPreview('two','revision',journal,['a','b'],hash).rollback,preview.rollback);
    assert.notEqual(patchPreview('one','revision',journal,['a'],hash).group,preview.group);
    assert.throws(()=>patchPreview('one','revision',{...journal,phase:'restoring'},['b'],hash));
});

test('all exported gate formats include a common opaque cohort identifier',()=>{
    const {externalReports}=require('../out/core/Quality');
    const reports=externalReports({version:1,cohort:'PRIVATE',expected:['id'],actual:[{id:'id',outcome:'passed'}]});
    const {cohort}=JSON.parse(reports.json);
    assert.match(cohort,/^[a-f0-9]{64}$/);
    for(const text of [reports.json,reports.html,reports.junit]){
        assert.ok(text.includes(cohort));
        assert.doesNotMatch(text,/PRIVATE/);
    }
});

test('Data Studio preserves intersected references and nested branch selections across a dataset',()=>{
    const {synthetic,dataset,partitions,VariantRequired}=require('../out/core/Data');
    const schema={
        $schema:'https://json-schema.org/draft/2020-12/schema',
        $defs:{price:{type:'number',minimum:0.3,multipleOf:0.1},
            product:{type:'object',required:['amount'],properties:{amount:{$ref:'#/$defs/price'}}}},
        type:'object',required:['items'],properties:{items:{type:'array',minItems:2,items:{
            oneOf:[{allOf:[{$ref:'#/$defs/product'},{properties:{amount:{maximum:0.4}}}]},{type:'string'}]
        }}}
    };
    assert.throws(()=>synthetic(schema,1),e=>e instanceof VariantRequired && e.field==='$/items/*');
    const choices=new Map([['$/items/*',0]]);
    const result=dataset(schema,'3 rows seed 10',choices);
    assert.deepEqual(result,dataset(schema,'3 rows seed 10',choices));
    assert.deepEqual(result.rows[0],{items:[{amount:0.3},{amount:0.3}]});
    assert.equal(typeof synthetic(schema,1,schema,new Map([['$/items/*',1]])).items[0],'string');
    const cases=partitions(schema,1,1,choices).cases;
    assert.ok(cases.some(c=>c.field==='items/*/amount' && c.rule==='minimum' && c.violations.includes('/items/0/amount/minimum')));
    assert.ok(cases.some(c=>c.field==='items/*/amount' && c.rule==='maximum' && c.valid));
    assert.throws(()=>synthetic({allOf:[{type:'number',minimum:5},{minimum:0,maximum:4}]},42));
    assert.throws(()=>synthetic({allOf:[{$ref:'#'}]},1),/Cycle/);
});

test('call bindings trace embedded references, indexed Examples and bracket outputs without running expressions',()=>{
    const {dataFlow,argumentReferences}=require('../out/core/DataFlow');
    const main={file:'main.feature',source:[
        'Feature: demo','Scenario: demo',"* def items = [{id:'PRIVATE'}]",
        "* def result = call read('create.feature') { order: '#(items[0].id)' }",
        "* path result['tracking']","* path result[compute()]"
    ].join('\n'),links:[{line:4,target:'create.feature'}]};
    const helper={file:'create.feature',source:[
        'Feature: demo','Scenario: demo',"* request { id: '#(order)' }","* method post","* def tracking = response.id"
    ].join('\n'),links:[]};
    const flow=dataFlow(main.file,[main,helper],[]);
    assert.deepEqual(flow.calls[0].inputs,[{producer:3,consumer:3,binding:'order'}]);
    assert.deepEqual(flow.calls[0].outputs,[{producer:5,consumer:5,binding:'tracking'}]);
    assert.deepEqual(flow.unresolved,[{file:main.file,line:6}]);
    assert.equal(argumentReferences("{ a: '#(eval(secret))' }"),undefined);
    assert.doesNotMatch(JSON.stringify(flow),/PRIVATE|compute/);
});

test('mock choices pin status, named example, response branch and vendor JSON media',async t=>{
    const {MockChoiceRequired,renderMock}=require('../out/services/LocalMock');
    const mime='application/vnd.shipment+json';
    const schema={type:'object',required:['id'],properties:{id:{type:'integer'}}};
    const media={schema,examples:{a:{value:{id:1}},b:{value:{id:2}}}};
    const post={requestBody:{required:true,content:{[mime]:{schema}}},responses:{
        200:{content:{'application/json':{example:null}}},
        201:{content:{'application/json':{example:null},[mime]:media}}
    }};
    const spec={openapi:'3.1.0',paths:{'/items':{post},'/sample':{get:{responses:{
        200:{content:{[mime]:{schema:{oneOf:[{type:'integer'},{type:'boolean'}]}}}}
    }}}}};
    const choices=new Map();
    for(const subject of ['success status','response media type','response example','response variant for $']){
        assert.throws(()=>mockRoutes(spec,choices),error=>{
            assert.ok(error instanceof MockChoiceRequired);
            assert.equal(error.subject,subject);
            choices.set(error.id,1);
            return true;
        });
    }
    const routes=mockRoutes(spec,choices);
    assert.equal(typeof routes.find(r=>r.key==='GET /sample').body,'boolean');
    assert.match(renderMock(routes),/application\/vnd.shipment\+json/);
    const mock=new LocalMock(routes);
    t.after(()=>mock.dispose());
    const base=await mock.start();
    const send=(type,id)=>fetch(base+'/items',{method:'POST',headers:{'content-type':type},body:JSON.stringify({id})});
    assert.equal((await send('application/json',5)).status,415);
    assert.equal((await send(mime,'invalid')).status,400);
    const result=await send(mime+'; charset=utf-8',5);
    assert.equal(result.status,201);
    assert.equal(result.headers.get('content-type'),mime);
    assert.deepEqual(await result.json(),{id:2});
    assert.throws(()=>mockRoutes({paths:{'/blocked':{get:{responses:{200:{content:{[mime]:{schema:false,example:42}}}}}}}}));
});

test('parallel warm-ups require a provable cutoff even when every duration is available',()=>{
    const {runtimeHttp}=require('../out/core/HttpEvidence');
    const {measurements,distributions}=require('../out/core/Performance');
    const values=times=>{
        const steps=times.map((startedAt,i)=>{
            const step={status:'passed'};
            runtimeHttp.set(step,{startedAt,duration:i+1,status:200,url:'https://example.test/items',method:'GET',provenance:'recorder'});
            return step;
        });
        return recordRun({options:{parallel:4},id:'run',timestamp:42,status:'success',summary:{totalScenarios:1,failed:0},features:[
            {relativePath:'x',scenarios:[{line:1,status:'passed',steps}]}
        ]},'scope',['["x",1]'],false,s=>s,s=>s,1).samples;
    };
    for(const times of [[1,1,2],[undefined,3,2]]) {
        const samples=values(times);
        assert.ok(samples.every(s=>s.order==='unknown'));
        assert.deepEqual(measurements(samples)[0].values,[]);
        assert.equal(distributions(samples)[0].count,0);
    }
    assert.deepEqual(measurements(values([4,1,4]))[0].values,[1,3]);
});

test('performance comparisons require the same project and inputs even for identical cohort labels',()=>{
    const {trends}=require('../out/core/Performance');
    const selected={id:'now',timestamp:5,cohort:'A',snapshot:{root:'a'},revision:'rev',inputs:'one',evidence:pass,failures:[]};
    const prior={...selected,id:'prior',timestamp:3};
    for (const change of [{snapshot:{root:'b'}},{revision:'other'},{inputs:'changed'},{timestamp:5}]) {
        assert.equal(trends([{...prior,...change,pinned:true}],selected).baseline,null);
    }
    const older={...prior,id:'old',timestamp:1};
    assert.equal(trends([older,prior],selected).baseline,'prior');
    assert.equal(trends([{...older,pinned:true},prior],selected).baseline,'old');
});

test('inline mutation hints separate errors and skipped checks from caught and surviving changes',()=>{
    const {mutationHints}=require('../out/services/workbench/MutationTesting');
    const hints=mutationHints({methods:[3,7],coverage:[{line:4,kills:0,errors:1}],skipped:[5,5,12],
        rows:[{outcome:'Survived',detail:{value:'PRIVATE'}},{outcome:'Inconclusive'}]},10);
    assert.deepEqual(hints,[
        {line:4,label:'0 caught · 1 replay errors'},
        {line:5,label:'Skipped during replay'},
        {line:3,label:'1 survived · 1 inconclusive'}
    ]);
});

test('retry evidence orders attempts by source, rejects gaps and never invents recorder chronology',()=>{
    const {compareObservations,linkRecorder}=require('../out/core/Corroboration');
    const record={id:'run',cohort:'A',evidence:pass};
    const input={version:1,run:'run',cohort:'A',complete:true,observations:[
        {scenario:'a',attempt:2,outcome:'passed'},{scenario:'a',attempt:1,outcome:'failed'}
    ]};
    const ci=compareObservations(record,'ci',input);
    assert.deepEqual(ci.rows.map(r=>r.outcome),['failed','passed']);
    assert.equal(ci.complete,true);
    input.observations[0].attempt=3;
    assert.equal(compareObservations(record,'ci',input).complete,false);
    const attempt=(status,startedAt)=>({called:false,line:2,file:'demo.feature',status,steps:[{startedAt}]});
    const link=(a,b)=>linkRecorder(record,{complete:true,runtimes:[attempt('passed',a),attempt('failed',b)]},()=> 'a');
    assert.deepEqual(link(20,10).rows,ci.rows);
    assert.equal(link(10,10).complete,false);
    assert.deepEqual(link(undefined,10).rows,[]);
});

test('history rejects malformed timing evidence, duplicate inputs and invalid retention flags',()=>{
    const r={version:1,id:'saved',timestamp:1,cohort:'A',incomplete:false,failures:[],evidence:{...pass,cohort:'A'}};
    const sample={operation:'op',source:'remote',outcome:'success',status:200,duration:1};
    const file={id:'a',kind:'feature',digest:'digest'};
    const snapshot={version:1,root:'root',selection:'set',engine:'cli',runtime:'v2',files:[file]};
    assert.equal(retain([{...r,samples:[sample],snapshot}],3,'root').length,1);
    for(const patch of [{samples:[{...sample,order:'invented'}]},{samples:[{...sample,status:999}]},
        {snapshot:{...snapshot,files:[file,file]}},{pinned:'false'},{investigation:1}]){
        assert.throws(()=>retain([{...r,...patch}],3,'root'));
    }
});

test('explicit missing bindings outrank unrelated feature edits and contrary attempts lower confidence',()=>{
    const {changesSincePass}=require('../out/core/ClassicEvidence');
    const hash=s=>require('crypto').createHash('sha256').update(s).digest('hex');
    const id=hash(JSON.stringify(['a.feature',1]));
    const failing=recordRun({id:'b',timestamp:2,status:'failed',summary:{totalScenarios:1,failed:1},features:[
        {relativePath:'a.feature',scenarios:[{line:1,status:'failed',steps:[
            {keyword:'*',line:4,status:'failed',errorMessage:'Missing required environment variable PRIVATE_MARKER'}
        ]}]}
    ]},'a',[id],false,s=>s,hash);
    failing.snapshot={root:'root',selection:'set',files:['x','y','z'].map(id=>({kind:'feature',id,digest:id}))};
    const previous={id:'a',timestamp:1,cohort:'a',evidence:{...pass,cohort:'a',expected:[id],actual:[{id,outcome:'passed'}]},
        snapshot:{root:'root',selection:'set',files:[]}};
    assert.equal(changesSincePass([],failing),undefined);
    assert.equal(changesSincePass([previous],failing).leads[0].cause,'Configuration');
    const ci={source:'ci',complete:true,rows:[{scenario:id,outcome:'passed',attempt:1}]};
    const analysis=changesSincePass([previous],failing,ci);
    assert.equal(analysis.leads.find(l=>l.cause==='Configuration').confidence,'low');
    assert.doesNotMatch(JSON.stringify([failing,analysis]),/PRIVATE_MARKER/);
});

test('mutation gate requires exact scenario and method ownership',()=>{
    const {digest}=require('../out/services/language/Contracts');
    const {runGate}=require('../out/core/ClassicEvidence');
    const {replayRecord}=require('../out/core/MutationEvidence');
    const run=recordRun({id:'run',timestamp:10,status:'success',summary:{totalScenarios:1,failed:0},
        features:[{relativePath:'orders.feature',scenarios:[{line:2,status:'passed',steps:[
            {text:'method get',line:4,status:'passed'}]}]}]},'scope',[digest('["orders.feature",2]')],false,x=>x,digest);
    run.snapshot={root:'root'};run.revision='rev';
    const capture={file:'orders.feature',scenarioLine:2,line:4,verb:'get',report:{skipped:[],limited:false,
        rows:[{path:'response.id',operation:'delete',category:'Structural',outcome:'Killed'}]}};
    const check=entries=>{
        const replay={...replayRecord('root','a'.repeat(64),entries,true,true,5),root:'root',revision:'rev'};
        return evaluate(runGate([],run,[replay],{limits:{mutation:100}})).exit;
    };
    assert.equal(check([capture]),0);
    const tied = ['Killed','Survived'].map(outcome => {
        const report = {...capture.report,rows:[{...capture.report.rows[0],outcome}]};
        return {...replayRecord('root','a'.repeat(64),[{...capture,report}],true,true,5),root:'root',revision:'rev'};
    });
    for (const pair of [tied,[...tied].reverse()]) {
        assert.equal(evaluate(runGate([],run,pair,{limits:{mutation:100}})).exit,2);
        const {replayGate}=require('../out/core/MutationEvidence');
        assert.equal(replayGate(pair,{...pair[0],timestamp:6}).baseline,undefined);
    }
    for(const delta of [{file:'other.feature'},{scenarioLine:3},{line:5},{verb:'post'},{verb:undefined}])
        assert.equal(check([{...capture,...delta}]),2);
    assert.equal(check([capture,{...capture,line:7}]),2);
    assert.equal(check([capture,capture]),2);
});

test('server-assigned mock identity round-trips the submitted representation and isolates sessions',async t=>{
    const route=(code,body)=>({responses:{[code]:{content:{'application/json':{example:body}}}}});
    const routes=mockRoutes({paths:{'/orders':{post:route(201,{id:999,state:'created'})},
        '/orders/{id}':{get:route(200,{id:999,state:'default'}),patch:route(200,{}),delete:{responses:{204:{}}}}}});
    const a=new LocalMock(routes),b=new LocalMock(routes);
    t.after(()=>{a.dispose();b.dispose()});
    const base=await a.start(),other=await b.start();
    const send=(method,url,state)=>fetch(url,{method,headers:{'content-type':'application/json'},body:JSON.stringify({state})});
    const created=await send('POST',base+'/orders','shipped');
    assert.equal(created.status,201);
    const key='/orders/'+(await created.json()).id;
    const read=async root=>(await fetch(root+key)).json();
    assert.deepEqual(await read(base),{id:999,state:'shipped'});
    assert.equal((await read(other)).state,'default');
    assert.equal((await send('POST',base+'/orders','duplicate')).status,409);
    await send('PATCH',base+key,'updated');
    assert.equal((await read(base)).state,'updated');
    await fetch(base+key,{method:'DELETE'});
    assert.equal((await fetch(base+key)).status,404);
    a.reset();assert.equal((await read(base)).state,'default');
});

test('scoped request extraction preserves real GET count, parameters and both outputs',{skip:!process.env.KARATE_TEST_JAR},async t=>{
    const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
    const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'kw-get-'));
    const hits=[];
    const server=http.createServer((req,res)=>{
        hits.push(req.url);res.setHeader('content-type','application/json');
        res.end(JSON.stringify({id:req.url.split('/').pop(),state:'ready'}));
    });
    t.after(()=>{server.close();fs.rmSync(dir,{recursive:true,force:true})});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const source=['Feature: shipments','Background:',"* url 'http://127.0.0.1:"+server.address().port+"'",
        ...[1,2].flatMap(n=>['Scenario: order '+n,"Given path 'orders', "+n,'When method get','Then status 200',
            '* def id = response.id','* def state = response.state',"* match id == '"+n+"'","* match state == 'ready'"])].join('\n');
    const proposal=proposals(source,'orders').find(p=>p.kind==='request');
    assert.ok(proposal);
    const updated=rewrite(source,proposal);
    assert.ok(require('../out/core/Maintenance').compareTransform(source,updated,proposal).equivalent);
    for(const bad of [source.replace('200','404'),source.replace('method get','method post'),source.replace('orders\', 1','orders\', nextId()')])
        assert.equal(proposals(bad,'orders').length,0);
    for(const [i,text] of [source,updated].entries()){
        fs.writeFileSync(path.join(dir,'orders.feature'),text);
        if(i) fs.writeFileSync(path.join(dir,'orders-setup.feature'),proposal.content);
        await require('node:util').promisify(require('node:child_process').execFile)('java',
            ['-cp',path.resolve(process.env.KARATE_TEST_JAR),'com.intuit.karate.Main','--workdir',dir,'--output',path.join(dir,'run'+i),path.join(dir,'orders.feature')],{cwd:dir,timeout:60000});
        assert.deepEqual(hits.splice(0).sort(),['/orders/1','/orders/2']);
    }
});

test('cancellation and timeout clean up a detached host group after leader exit',{skip:process.platform!=='linux'},async t=>{
    const {WorkbenchSession}=require('../out/services/workbench/WorkbenchSession');
    const fs=require('node:fs'),path=require('node:path');
    const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'kw-tree-'));
    const wait=ms=>new Promise(r=>setTimeout(r,ms));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    for(const mode of ['cancel','timeout']){
        const host=path.join(dir,mode),file=host+'.pid';
        fs.writeFileSync(host,`#!/usr/bin/env node
const code="process.on('SIGTERM',()=>{});require('fs').writeFileSync("+JSON.stringify(${JSON.stringify(file)})+",String(process.pid));setInterval(()=>{},1000)";
require('child_process').spawn(process.execPath,['-e',code],{stdio:'ignore'});
setInterval(()=>{},1000);
`,{mode:0o755});
        const session=WorkbenchSession.launch({javaPath:host,hostDir:dir,classpath:[],workDir:dir});
        let pid;
        try {
            for(let i=0;i<100 && !fs.existsSync(file);i++) await wait(50);
            pid=Number(fs.readFileSync(file,'utf8'));
            assert.ok(pid>1);
            if(mode==='cancel') session.cancel();
            else await assert.rejects(session.request({cmd:'test'},50),e=>e.code==='timeout');
            const alive=()=>fs.existsSync('/proc/'+pid+'/stat') && !fs.readFileSync('/proc/'+pid+'/stat','utf8').includes(') Z ');
            for(let i=0;i<90 && alive();i++) await wait(50);
            assert.equal(alive(),false);
        } finally {
            session.kill();
            if(pid>1) try { process.kill(pid,'SIGKILL'); } catch {}
        }
    }
});
