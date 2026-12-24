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

test('workspace service indexes 1000 features, suggests evidence types and invalidates dirty files', async () => {
    const { install, uninstall, stub } = require('./generation-tests/support/vscode-stub.cjs');
    const noop = () => ({ dispose() {} });
    const specFile = path.join(root, 'target', 'api.json');
    const files = new Map(Array.from({ length: 999 }, (_, n) => [path.join(root, n + '.feature'), basic]));
    files.set(file, basic + '\nAnd match response.');
    files.set(specFile, JSON.stringify(api));
    const uri = (fsPath) => ({ fsPath, scheme: 'file' });
    stub.Uri.file = uri;
    const watch = { onDidCreate: noop, onDidChange: noop, onDidDelete: noop, dispose() {} };
    let reads = 0;
    Object.assign(stub.workspace, {
        createFileSystemWatcher: () => watch,
        workspaceFolders: [{uri:uri(root)}],
        findFiles: async () => [...files.keys()].filter(f=>f!==specFile).map(uri),
        getWorkspaceFolder: () => ({ uri: uri(root) }),
        fs: {
            readFile: async (u) => {
                reads++;
                return Buffer.from(files.get(u.fsPath));
            }
        },
        textDocuments: [],
        onDidOpenTextDocument: noop,
        onDidChangeTextDocument: noop,
        onDidCloseTextDocument: noop,
        onDidChangeWorkspaceFolders: noop
    });
    Object.assign(stub, {
        EventEmitter: class {
            fire() {}
            dispose() {}
        },
        CompletionItem: class {
            constructor(label) {
                this.label = label;
            }
        },
        CompletionItemKind: { Property: 1 },
        Range: class {}
    });
    const specData = spec(),
        op = specData.operations[0];
    const state = new Map([
        ['karate.selectedContract:' + root, specFile],
        [
            'karate.evidence:' + specFile,
            {
                [op.key]: {
                    schemaVersion: 1,
                    recordingId: 'run',
                    contractFingerprint: specData.hash,
                    operationFingerprint: op.fingerprint,
                    observedAt: 1,
                    evidenceStatus: 'current',
                    fields: { trackingNumber: 'string' }
                }
            }
        ]
    ]);
    install();
    try {
        const { WorkspaceFactsService } = require('../out/services/language/smart/WorkspaceFacts');
        const { KarateCompletionProvider } = require('../out/services/language/KarateCompletionProvider');
        const start = performance.now();
        const facts = new WorkspaceFactsService({ workspaceState: { get: (k) => state.get(k) } });
        await facts.ready;
        const build = performance.now() - start;
        assert.equal(facts.index.units.size, 1000);
        const provider = new KarateCompletionProvider(facts);
        const doc = {
            fileName: file,
            uri: uri(file),
            getText: () => files.get(file),
            lineAt: (i) => ({ text: files.get(file).split('\n')[i] })
        };
        const pos = { line: 6, character: doc.lineAt(6).text.length };
        const items = await provider.provideCompletionItems(doc, pos);
        assert.ok(items.some((i) => i.label === 'weight' && i.detail.includes('OpenAPI')));
        assert.ok(items.some((i) => i.label === 'trackingNumber' && i.detail.includes('Recorded response')));
        const times = [];
        for (let i = 0; i < 100; i++) {
            const start = performance.now();
            await provider.provideCompletionItems(doc, pos);
            times.push(performance.now() - start);
        }
        const count = reads;
        files.set(file, files.get(file).replace('shipments', 'orders'));
        facts.sync(doc);
        assert.equal(reads, count);
        assert.equal(facts.complete(file, 6, 'And match response.').length, 0);
        files.set(file, basic + '\nAnd match response.');
        facts.sync(doc);
        const changed = structuredClone(api);
        changed.components.schemas.Weight.type = 'integer';
        facts.sync({ fileName: specFile, uri: uri(specFile), getText: () => JSON.stringify(changed) });
        const updated = await provider.provideCompletionItems(doc, pos);
        assert.ok(updated.some((i) => i.label === 'weight' && i.detail.includes('integer')));
        assert.ok(!updated.some((i) => i.label === 'trackingNumber'));
        console.log({ inMemoryWorkspaceMs: build, warmCompletionP95: times.sort((a, b) => a - b)[94] });
        facts.dispose();
    } finally {
        uninstall();
    }
});

test('2.4 tracked hash upgrades only identical bytes, supports review and rejects stale acceptance', async () => {
    const fs = require('node:fs');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'kw-upgrade-'));
    const specPath = path.join(dir,'api.json');
    const stub = require('./generation-tests/support/vscode-stub.cjs');
    stub.install();
    try {
        const {SpecHashManager} = require('../out/services/specHashManager');
        const {SpecDiffAnalyzer} = require('../out/services/specDiffAnalyzer');
        const original = JSON.stringify(api);
        const first = contract(original);
        const legacy = {specPath,specHash:first.hash.slice(7),generatedTests:['orders.feature'],lastGenerated:123,
            endpoints:first.operations.map(o=>({method:o.key.split(' ')[0],path:o.key.split(' ')[1]}))};
        let state = {[specPath]:legacy};
        const manager = new SpecHashManager({workspaceState:{get:()=>state,update:async(_,next)=>{state=next;}}});
        const analyzer = new SpecDiffAnalyzer();
        assert.equal(analyzer.compareTracked(legacy,first).modified.length,0);
        fs.writeFileSync(specPath,original);
        const upgraded = await manager.getMetadata(specPath);
        assert.equal(upgraded.operations.length,2);
        const edited = original.replace('"number"','"string"');
        fs.writeFileSync(specPath,edited);
        const next = contract(edited);
        assert.equal(analyzer.compareTracked(upgraded,next).breaking.length,1);
        state = {[specPath]:legacy};
        assert.equal((await manager.getMetadata(specPath)).operations,undefined);
        await assert.rejects(manager.acceptBaseline(legacy,first));
        await manager.acceptBaseline(legacy,next);
        const accepted = await manager.getMetadata(specPath);
        assert.equal(analyzer.compareTracked(accepted,next).modified.length,0);
        assert.deepEqual(accepted.generatedTests,legacy.generatedTests);
        assert.equal(accepted.lastGenerated,123);
    } finally { stub.uninstall(); fs.rmSync(dir,{recursive:true,force:true}); }
});

test('composed request fields report both newly required fields and type drift',()=>{
    const body = type=>spec(a=>{
        a.components.schemas.Input={properties:{weight:{type}},required:type==='number'?['weight']:[]};
        a.paths['/users'].post.requestBody={content:{'application/json':{schema:{allOf:[{$ref:'#/components/schemas/Input'}]}}}};
    });
    const diff=compare(snapshot(body('string')),body('number'));
    assert.equal(diff.breaking.length,1);
    assert.equal(diff.modified[0].details.filter(d=>d.isBreaking).length,2);
});

test('method-aware static operation matching and valid match subjects',()=>{
    const data=spec(a=>{
        a.paths['/users/me']={get:{}};
        a.paths['/users/{id}']={delete:{},get:{}};
    });
    const request={parts:['users','me'],method:'DELETE'};
    assert.deepEqual(matchOperation(request,data),[]);
    assert.equal(matchOperation({...request,parts:['users','123']},data)[0].key,'DELETE /users/{id}');
    assert.equal(matchOperation({...request,method:'GET'},data)[0].key,'GET /users/me');
    const i=workspace(prefix+"* match header Content-Type contains 'json'\n* match xml /item == 'x'\n* match missing == 1");
    const findings=issues(i,i.units.get(file)).filter(f=>f.message.includes('visible declaration'));
    assert.deepEqual(findings.map(f=>f.line),[4]);
});

test('800-operation contracts retain reporting and bounded analysis can degrade independently',()=>{
    const properties=Object.fromEntries(Array.from({length:200},(_,i)=>['field'+i,{type:'string'}]));
    const shared={get:{responses:{200:{content:{'application/json':{schema:{$ref:'#/components/schemas/Large'}}}}}}};
    const paths=Object.fromEntries(Array.from({length:800},(_,i)=>['/item'+i,shared]));
    const large={openapi:'3.0.3',paths,components:{schemas:{Large:{properties}}}};
    const evaluate=()=>runtimeCoverage(JSON.stringify(large),{startedAt:1,complete:true,runtimes:[],summary:{}},serviceBase('https://test.example'));
    assert.equal(Object.keys(evaluate().evidence).length,800);
    let nested={};
    for(let i=0;i<80;i++){nested={child:nested};}
    shared.get['x-depth']=nested;
    const fallback=evaluate();
    assert.match(fallback.report,/0 of 800/);
    assert.match(fallback.report,/Freshness is unknown/);
});
