const assert = require('node:assert/strict');
const hash = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex');

module.exports = async function check(api) {
    const current = [
        { file: 'shipping', runnable: true, calls: ['new-login', 'address', 'POST /shipments'] },
        { file: 'returns', runnable: true, calls: ['new-login'] },
        { file: 'other', runnable: true, calls: [] },
    ];
    const previous = current.slice(0, 2).map((row) => ({ ...row, calls: ['old-login'] }));
    const changes = ['old-login', 'address', 'POST /shipments'];
    assert.deepEqual(
        api.impacted(current, previous, changes).map((row) => row.file),
        ['shipping', 'returns'],
    );
    current[2].unknown = true;
    const expanded = api.impacted(current, previous, changes);
    assert.equal(expanded.length, 3);
    assert.ok(expanded.every((row) => /Dynamic/.test(row.reason)));
    const pass = { version: 1, expected: ['a'], actual: [{ id: 'a', outcome: 'passed' }] };
    assert.equal(api.evaluate({ ...pass, actual: [] }).exit, 2);

    const queue = new api.Queue();
    const signal = new AbortController().signal;
    const route = (code) => ({ responses: { [code]: {} } });
    const routes = api.mockRoutes({
        paths: {
            '/shipments': { post: route(201) },
            '/shipments/{id}': { get: route(200), delete: route(204) },
        },
    });
    const a = new api.LocalMock(routes),
        b = new api.LocalMock(routes);
    try {
        b.seedState({ '/shipments/1': { id: 1, tenant: 'B' } });
        const base = await a.start(),
            other = await b.start();
        await queue.enqueue('tenant-A', signal, async () => {
            const url = base + '/shipments/1';
            const created = await fetch(base + '/shipments', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '{"id":1}',
            });
            assert.equal(created.status, 201);
            assert.deepEqual(await (await fetch(url)).json(), { id: 1 });
            a.inject({ route: 'GET /shipments/{id}', ordinal: 1, action: '429' });
            a.inject({ route: 'GET /shipments/{id}', ordinal: 2, action: 'delay' });
            assert.equal((await fetch(url)).status, 429);
            await Promise.all([
                assert.rejects(fetch(url, { signal: AbortSignal.timeout(500) }), { name: 'TimeoutError' }),
                queue.enqueue('tenant-B', signal, async () => {
                    assert.deepEqual(await (await fetch(other + '/shipments/1')).json(), { id: 1, tenant: 'B' });
                }),
            ]);
            assert.equal(a.pendingFaults.length, 0);
            assert.equal((await fetch(url, { method: 'DELETE' })).status, 204);
            assert.equal((await fetch(url)).status, 404);
        });
    } finally {
        a.dispose();
        b.dispose();
    }
    assert.deepEqual(a.snapshot(), {});
    assert.deepEqual(b.snapshot(), {});

    const source = [
        'Feature: shipment',
        ...[1, 2].flatMap((n) => [
            'Scenario: create ' + n,
            '* def order = {"city":"Frankfurt","id":"001"}',
            '* match order.id == "001"',
        ]),
    ].join('\n');
    const [proposal] = api.proposals(source, 'shipment');
    const after = api.rewrite(source, proposal);
    assert.equal(after.match(/match order.id/g).length, 2);
    const journal = api.prepare([
        { path: 'shipment.feature', before: source, after },
        { path: 'shipment-data.json', before: null, after: proposal.content },
    ]);
    const read = (file) => (file.endsWith('.json') ? proposal.content : source + '\n# user edit');
    assert.deepEqual(api.restorePlan(journal, read).conflicts, ['shipment.feature']);
    assert.equal(
        api.restorePlan(journal, (file) => (file.endsWith('.json') ? proposal.content : after)).restore.length,
        2,
    );

    const mutations = (n) =>
        Array.from({ length: 10 }, (_, i) => ({
            id: String(i),
            result: i < n ? 'killed' : i === 9 ? 'inconclusive' : 'survived',
        }));
    const input = {
        ...pass,
        cohort: 'A',
        mutations: mutations(7),
        limits: { drop: 0 },
        baseline: { cohort: 'A', samples: [], mutations: mutations(6) },
    };
    assert.equal(api.evaluate({ ...input, mutations: mutations(6) }).score.toFixed(2), '66.67');
    assert.equal(api.evaluate(input).score.toFixed(2), '77.78');
    input.mutations[7].result = 'inconclusive';
    assert.equal(api.evaluate(input).exit, 2);

    const file = 'shipments.feature';
    const expected = [1, 2, 3].map((line) => hash(JSON.stringify([file, line])));
    function run(timestamp, cohort, failed) {
        const status = failed ? 'failed' : 'passed';
        return api.recordRun(
            {
                timestamp,
                id: String(timestamp),
                status: failed ? 'failed' : 'success',
                summary: { totalScenarios: 3, failed: failed ? 3 : 0 },
                features: [
                    {
                        absolutePath: file,
                        scenarios: [1, 2, 3].map((line) => ({
                            line,
                            status,
                            steps: [
                                {
                                    status,
                                    httpRequest: { url: line === 3 ? 'http://local/order' : 'http://local/login' },
                                    httpResponse: { status: line === 3 ? 422 : 401 },
                                },
                            ],
                        })),
                    },
                ],
            },
            cohort,
            expected,
            false,
            (s) => s,
            hash,
        );
    }
    const first = run(1, 'A', false),
        second = run(2, 'B', false),
        last = run(3, 'A', true);
    const analysis = api.investigate([last, second, first], last);
    assert.equal(analysis.baseline, first.id);
    assert.equal(api.investigate([last, second], last).baseline, null);
    const partial = { ...first, evidence: { ...first.evidence, actual: first.evidence.actual.slice(1) } };
    assert.equal(api.investigate([last, partial], last).baseline, null);
    const different = { ...first, evidence: { ...partial.evidence, expected: expected.slice(1) } };
    assert.equal(api.investigate([last, different], last).baseline, null);
    assert.deepEqual(
        analysis.clusters.map((c) => [c.category, c.count]),
        [
            ['Authentication', 2],
            ['Assertion or setup', 1],
        ],
    );
    const report = api.reports({ ...last.evidence, limits: { p95: 200 } });
    assert.equal(report.exit, 2);
    for (const text of [report.json, report.junit, report.html]) {
        assert.match(text, /failures/);
        assert.match(text, /incomplete/);
    }
    const scripts = api.loadScripts(require('../fixtures/classic-load.cjs'));
    assert.deepEqual(scripts.omitted, [11]);
    assert.equal(scripts.requests.length, 2);
    console.log('Classic workflow checks passed for selection, simulation, edits, scores, investigation and exports');
    return scripts;
};
