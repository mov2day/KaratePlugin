const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Index, indexUnit, matchOperation, requestAt } = require('../out/services/language/Index');
const { issues, renamePlan } = require('../out/services/language/Checks');
const { contract, snapshot, compare, freshness, recordedShape } = require('../out/services/language/Contracts');
const { runtimeCoverage, serviceBase } = require('../out/services/recorder/RuntimeCoverage');
const root = path.resolve('example');
const file = path.join(root, 'demo.feature');
const auth = path.join(root, 'src/test/resources/auth.feature');
const prefix = 'Feature: demo\nScenario: test\n';
const basic =
    prefix + "* def item = 1\n* path 'shipments', item\nWhen method get\nThen match response.weight == '#string'";
const api = {
    openapi: '3.0.3',
    paths: {
        '/shipments/{id}': {
            get: {
                operationId: 'shipment',
                responses: {
                    200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Shipment' } } } }
                }
            }
        },
        '/users': { post: { responses: { 201: {} } } }
    },
    components: {
        schemas: {
            Shipment: {
                properties: { weight: { $ref: '#/components/schemas/Weight' }, description: { type: 'string' } }
            },
            Weight: { type: 'number' }
        }
    }
};
function spec(edit = () => {}) {
    const copy = structuredClone(api);
    edit(copy);
    return contract(JSON.stringify(copy));
}
function workspace(text = basic) {
    const i = new Index();
    i.update(file, root, text);
    return i;
}
test('local declarations, background shadowing, config and scope isolation', () => {
    const i = workspace(
        'Feature: f\nBackground:\n* def a = 1\nScenario: first\n* def a = 2\n* print a\nScenario: next\n* print a\n* url baseUrl'
    );
    i.update(path.join(root, 'karate-config.js'), root, "config.baseUrl = 'ignored';");
    const u = i.units.get(file);
    assert.deepEqual(
        u.uses.map((v) => i.definition(v)[0]?.line),
        [4, 2, 0]
    );
    assert.equal(i.references(i.config(file)[0]).length, 1);
});
test('classpath, tags, exported members, cycles and deletion', () => {
    const i = workspace(
        prefix + "* def auth = call read('classpath:auth.feature@login')\n* def token = auth.accessToken"
    );
    i.update(
        auth,
        root,
        "Feature: auth\n@login\nScenario: login\n* def accessToken = 2\n* call read('classpath:demo.feature')"
    );
    const u = i.units.get(file),
        t = i.units.get(auth);
    assert.deepEqual(i.resolve(u.links[0]), [auth]);
    assert.equal(i.definition(u.uses.find((v) => v.name === 'accessToken'))[0].line, 3);
    assert.equal(i.affected(file).length, 2);
    const plan = renamePlan(
        i,
        t.symbols.find((s) => s.kind === 'tag'),
        '@renamed'
    );
    assert.equal(plan.length, 2);
    for (const p of plan) {
        assert.equal(
            i.units
                .get(p.file)
                .source.split('\n')
                [p.line].slice(p.col, p.col + p.name.length),
            '@login'
        );
    }
    i.remove(auth);
    assert.deepEqual(i.resolve(u.links[0]), []);
});
test('dynamic resources and fenced text never become static links', () => {
    const u = indexUnit(
        file,
        prefix + '* def x = read(name + \'.json\')\n* text t =\n"""\n* call read(\'hidden.feature\')\n"""'
    );
    assert.equal(u.links.length, 1);
    assert.ok(u.links[0].dynamic);
});
test('safe rename rejects collisions and hidden references', () => {
    const i = workspace(),
        v = i.units.get(file).symbols.find((s) => s.name === 'item');
    assert.equal(renamePlan(i, v, 'orderId').length, 2);
    assert.throws(() => renamePlan(i, v, 'response'));
    const other = workspace(basic + "\n* print '#(item)'");
    assert.throws(() =>
        renamePlan(
            other,
            other.units.get(file).symbols.find((s) => s.name === 'item'),
            'orderId'
        )
    );
});
test('contract mapping and diagnostics distinguish unresolved paths, syntax and heuristics', () => {
    const i = workspace(basic + "\n* def bad == 1\n* call read('missing.feature')");
    const u = i.units.get(file);
    assert.equal(matchOperation(requestAt(u, 5), spec())[0].id, 'shipment');
    const findings = issues(i, u, spec());
    assert.ok(findings.some((f) => f.message.includes('#number') && !f.replacement));
    assert.ok(findings.some((f) => f.replacement === '* def bad = 1'));
    assert.ok(findings.some((f) => f.message.includes('Resource') && f.severity === 'Error'));
    assert.equal(requestAt(indexUnit(file, basic + '\nScenario: new\n* print response'), 7), undefined);
});
test('route collisions remain ambiguous and literals take precedence', () => {
    const c = spec((a) => {
        a.paths['/shipments/{other}'] = a.paths['/shipments/{id}'];
        a.paths['/shipments/me'] = { post: {} };
    });
    const r = indexUnit(file, basic).requests[0];
    assert.equal(matchOperation(r, c).length, 2);
    assert.equal(matchOperation({ ...r, parts: ['shipments', 'me'] }, c).length, 0);
});
test('schema references, description properties, inherited security and operation isolation', () => {
    const original = spec(),
        before = snapshot(original);
    const changed = spec((a) => (a.components.schemas.Weight.type = 'integer'));
    const diff = compare(before, changed);
    assert.equal(diff.modified.length, 1);
    assert.match(diff.modified[0].details[0].field, /weight/);
    assert.equal(
        compare(
            before,
            spec((a) => (a.components.schemas.Weight.description = 'example'))
        ).modified.length,
        0
    );
    assert.equal(
        compare(
            before,
            spec((a) => (a.components.schemas.Shipment.properties.description.type = 'integer'))
        ).modified.length,
        1
    );
    assert.equal(
        compare(
            before,
            spec((a) => (a.security = [{ auth: [] }]))
        ).modified.length,
        2
    );
    assert.equal(
        compare(
            before,
            spec((a) => delete a.paths['/users'])
        ).removed.length,
        1
    );
});
test('current, unknown, uncovered and stale evaluations contain no payload values', () => {
    const bundle = {
        startedAt: 123,
        complete: true,
        summary: { scenariosPassed: 1, scenariosFailed: 0 },
        runtimes: [
            {
                file: 'x.feature',
                status: 'passed',
                steps: [
                    {
                        exchanges: [
                            {
                                request: { url: 'https://demo.test/shipments/123', method: 'GET' },
                                response: {
                                    status: 200,
                                    body: '{"weight":27,"trackingNumber":"private","authToken":"secret"}'
                                }
                            }
                        ]
                    }
                ]
            }
        ]
    };
    const { evidence } = runtimeCoverage(JSON.stringify(api), bundle, serviceBase('https://demo.test'));
    const [ship, users] = spec().operations;
    const e = evidence[ship.key];
    assert.equal(freshness(e, ship), 'current');
    assert.equal(freshness(evidence[users.key], users), 'uncovered');
    assert.equal(freshness({}, ship), 'unknown');
    assert.equal(freshness(e, spec((a) => (a.components.schemas.Weight.type = 'string')).operations[0]), 'stale');
    assert.equal(freshness(e, spec((a) => (a.paths['/users'].post.description = 'a')).operations[0]), 'current');
    assert.equal(e.fields.trackingNumber, 'string');
    assert.doesNotMatch(JSON.stringify(evidence), /private|secret|authToken|demo\.test/);
    assert.equal(Object.keys(recordedShape('not json')).length, 0);
});
test('external references never get a current fingerprint; recursive local schemas terminate', () => {
    assert.equal(
        spec((a) => (a.components.schemas.Weight = { $ref: 'https://example.test/a' })).operations[0].fingerprint,
        undefined
    );
    assert.ok(
        spec((a) => (a.components.schemas.Weight = { $ref: '#/components/schemas/Shipment' })).operations[0].fingerprint
    );
});
test('1000-file model rebuild, warm lookup and incremental replacement', () => {
    const i = new Index(),
        t = performance.now();
    for (let n = 0; n < 1000; n++) {
        i.update(path.join(root, n + '.feature'), root, basic);
    }
    const build = performance.now() - t;
    const stable = i.units.get(path.join(root, '99.feature'));
    const start = performance.now();
    i.update(file, root, basic);
    const incremental = performance.now() - start;
    assert.equal(i.units.get(stable.file), stable);
    const use = i.units.get(file).uses.find((v) => v.name === 'item');
    const samples = [];
    for (let n = 0; n < 100; n++) {
        const time = performance.now();
        assert.equal(i.definition(use)[0].line, 2);
        samples.push(performance.now() - time);
    }
    console.log({ build, incremental, definitionP95: samples.sort((a, b) => a - b)[94] });
});
