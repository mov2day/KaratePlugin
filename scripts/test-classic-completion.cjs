const assert = require('node:assert/strict');
const fs = require('node:fs'),
    path = require('node:path'),
    os = require('node:os');
const { execFileSync } = require('node:child_process');
const { gitHistoryIndex } = require('../out/services/GitHistoryIndex');
const { LocalMock, mockRoutes } = require('../out/services/LocalMock');
const { Queue, SharedQueue } = require('../out/core/Planner');
const { profiles, environments } = require('../out/core/Profile');
const { pairwise } = require('../out/core/Data');
const { changesSincePass, gatePolicy } = require('../out/core/ClassicEvidence');
const { externalReports } = require('../out/core/Quality');
const { loadScripts } = require('../out/core/Maintenance');

async function history() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'classic history '));
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    try {
        git('init', '-q');
        fs.writeFileSync(path.join(root, 'login.feature'), '@ignore\nFeature: setup\nScenario: login\n* def a = 1\n');
        fs.writeFileSync(
            path.join(root, 'caller.feature'),
            "Feature: caller\nScenario: run\n* call read('login.feature')\n",
        );
        git('add', '.');
        git('-c', 'user.name=Synthetic', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base');
        const base = git('rev-parse', 'HEAD');
        fs.unlinkSync(path.join(root, 'login.feature'));
        fs.unlinkSync(path.join(root, 'caller.feature'));
        const nodes = await gitHistoryIndex(root, base);
        assert.deepEqual(nodes.find((x) => x.file === 'caller.feature').calls, ['login.feature']);
        await assert.rejects(gitHistoryIndex(root, '--help'));
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

async function mock() {
    const spec = {
        paths: {
            '/items': {
                post: {
                    requestBody: { $ref: '#/components/requestBodies/new' },
                    responses: { 201: { $ref: '#/components/responses/ok' } },
                },
            },
        },
        components: {
            requestBodies: {
                new: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } },
                        },
                    },
                },
            },
            responses: {
                ok: { content: { 'application/json': { examples: { one: { $ref: '#/components/examples/ok' } } } } },
            },
            examples: { ok: { value: { created: true } } },
        },
    };
    const server = new LocalMock(mockRoutes(spec));
    try {
        const url = await server.start();
        const send = async (body, base = url) =>
            (
                await fetch(base + '/items?private=MARKER', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(body),
                })
            ).status;
        const initial = server.revision;
        server.inject({ route: 'POST /items', ordinal: 1, action: '503' });
        assert.notEqual(server.revision, initial);
        let disposed;
        await Promise.all(
            [1, 2].map(() =>
                server.withIsolatedSession(async (child) => {
                    assert.notEqual(url, child);
                    assert.equal(await send({ id: 1 }, child), 503);
                    assert.equal(await send({ id: 1 }, child), 201);
                }),
            ),
        );
        await assert.rejects(
            server.withIsolatedSession(async (child) => {
                disposed = child;
                throw Error('Cancelled');
            }),
            /Cancelled/,
        );
        await assert.rejects(send({ id: 2 }, disposed));
        assert.deepEqual(server.snapshot(), {});
        assert.equal(server.pendingFaults.length, 1);
        assert.equal(await send({ id: 'MARKER' }), 400);
        assert.equal(await send({ id: 1 }), 503);
        assert.equal(await send({ id: 2 }), 201);
        assert.deepEqual(
            server.history.map((e) => e.status),
            [400, 503, 201],
        );
        assert.doesNotMatch(JSON.stringify(server.history), /MARKER/);
        spec.components.examples.ok = { $ref: '#/components/examples/ok' };
        assert.throws(() => mockRoutes(spec));
        spec.components.examples.ok = { $ref: 'https://example.invalid' };
        assert.throws(() => mockRoutes(spec));
    } finally {
        server.dispose();
    }
}

async function adapters() {
    const { repairContext } = require('../out/core/RepairContext');
    const source =
        'Scenario: MARKER\n* header Cookie = "MARKER"\n* request\n"""\n<secret>MARKER</secret>\n"""\nWhen method get\nThen status 201';
    const masked = repairContext(source, 'status code was: 200, expected: 201 MARKER');
    assert.doesNotMatch(masked.prompt, /MARKER/);
    const edited = masked.prompt.split('\n').slice(3).join('\n').replace('status 201', 'status 200');
    assert.equal(masked.restore(edited), source.replace('201', '200'));
    assert.throws(() => masked.restore(edited.replace('# PRIVATE_1_header', '* eval something()')));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'classic adapters '));
    const file = path.join(root, 'a.feature');
    fs.writeFileSync(file, source);
    const Module = require('node:module'),
        load = Module._load;
    const host = {
        workspace: { isTrusted: true, workspaceFolders: [{ uri: { fsPath: root } }], textDocuments: [] },
        window: { createOutputChannel: () => ({}), showWarningMessage: async () => undefined },
    };
    try {
        Module._load = function (x, ...args) {
            if (x === 'vscode') return host;
            return load.call(this, x, ...args);
        };
        const { KarateMcpToolService } = require('../out/services/mcp/KarateMcpToolService');
        const { KarateMcpHostService } = require('../out/services/mcp/KarateMcpHostService');
        const { TestHistoryService } = require('../out/services/execution/TestHistoryService');
        const adapter = Object.create(KarateMcpToolService.prototype);
        const mcp = Object.create(KarateMcpHostService.prototype);
        const store = Object.create(TestHistoryService.prototype);
        store.workspaceRoot = root;
        const result = {
            options: { type: 'feature', target: file },
            error: 'MARKER',
            recording: 'MARKER',
            features: [
                {
                    absolutePath: file,
                    name: 'feature',
                    scenarios: [
                        {
                            name: 'example',
                            error: 'MARKER',
                            steps: [{ text: 'MARKER', httpRequest: { url: 'MARKER' }, log: 'MARKER' }],
                        },
                    ],
                },
            ],
        };
        for (const data of [store.forWorkspaceStorage(result), adapter.serializeExecutionResult(result)])
            assert.doesNotMatch(JSON.stringify(data), /MARKER/);
        let count = 0;
        const attempt = () => adapter.approved('run', file, 'run', async () => ++count);
        await assert.rejects(attempt());
        host.window.showWarningMessage = async () => {
            fs.appendFileSync(file, '\n');
            return 'Approve';
        };
        await assert.rejects(attempt());
        await assert.rejects(adapter.approved('run', root, 'folder', async () => ++count));
        host.window.showWarningMessage = async () => 'Approve';
        await assert.rejects(adapter.approved('unregistered', file, 'run', async () => ++count));
        assert.equal(await attempt(), 1);
        assert.equal((await mcp.callTool('generate_tests', { spec_path: 'a', options: { extra: true } })).ok, false);
        host.workspace.isTrusted = false;
        await assert.rejects(attempt());
        assert.equal(count, 1);
    } finally {
        Module._load = load;
        fs.rmSync(root, { recursive: true, force: true });
    }
}

async function main() {
    releaseChecks();
    const { dataset } = require('../out/core/Data');
    const rows = dataset({ type: 'string' }, 'Generate 3 valid records with seed 42');
    assert.deepEqual(rows, dataset({ type: 'string' }, '3 rows seed 42'));
    assert.equal(rows.rows.length, 3);
    assert.throws(() => dataset({ type: 'string' }, '101 fixtures'));
    await adapters();
    const queue = new SharedQueue(new Queue(1));
    let executed = false;
    await assert.rejects(
        queue.submit(
            'project',
            'job',
            new AbortController().signal,
            () => {},
            async () => {
                executed = true;
            },
            { dependsOn: [Promise.reject(Error('failed'))] },
        ),
        /Dependency/,
    );
    assert.equal(executed, false);
    const schedule = (dependsOn) => queue.submit('project', 'same', new AbortController().signal,
        () => {}, async () => 'passed', { dependsOn });
    let unblock;
    const wait = new Promise(resolve => { unblock = resolve; });
    const first = schedule([wait]);
    const second = schedule([Promise.reject(Error('failed'))]);
    unblock();
    await assert.rejects(second, /Dependency/);
    assert.equal(await first, 'passed');
    const alias = { alias: 'qa', environment: 'dev' };
    for (const secretVariables of [null, ['BAD'], ['KARATE_SECRET_X', 'KARATE_SECRET_X']])
        assert.throws(() => environments([{ ...alias, secretVariables }]));
    assert.equal(
        environments([{ ...alias, secretVariables: ['KARATE_SECRET_X'] }]).get('qa').secretVariables[0],
        'KARATE_SECRET_X',
    );
    const profile = {
        name: 'qa',
        environment: 'dev',
        runner: 'cli',
        parallel: 1,
        timeoutSeconds: 20,
        requiredVariables: [],
        targets: ['tests'],
    };
    assert.equal(profiles([profile], '', 'auto')[0].targets[0], 'tests');
    assert.throws(() => profiles([{ ...profile, targets: ['../tests'] }], '', 'auto'));
    assert.throws(() => pairwise({ a: [1], b: [2] }, [{ a: 2 }]));
    assert.throws(() => gatePolicy({ limits: { coverage: 101 } }));
    assert.throws(() => gatePolicy({ expected: [] }));
    const evidence = { version: 1, expected: ['one'], actual: [{ id: 'one', outcome: 'passed' }], cohort: 'test' };
    const { retain } = require('../out/core/RunEvidence');
    const saved = {
        version: 1,
        id: 'saved',
        timestamp: 42,
        evidence,
        cohort: 'test',
        failures: [],
        incomplete: false,
        snapshot: { version: 1, root: 'local' },
    };
    assert.equal(retain([saved], 43, 'local').length, 1);
    assert.throws(() => retain([saved], 43, 'other'));
    assert.throws(() => retain([{ ...saved, decision: 'wrong' }], 43));
    assert.throws(() => retain([{ ...saved, failures: [{ scenario: 'missing' }] }], 43));
    const input = { ...evidence, ...gatePolicy({ limits: { p95: 100 } }) };
    assert.deepEqual(externalReports(input), externalReports(JSON.parse(JSON.stringify(input))));
    const pass = {
        id: 'previous',
        evidence,
        cohort: 'test',
        timestamp: 1,
        snapshot: { root: 'r', selection: 'a', files: [] },
    };
    const next = {
        ...pass,
        id: 'next',
        timestamp: 2,
        snapshot: { ...pass.snapshot, files: [{ kind: 'fixture', id: 'data', digest: 'new' }] },
    };
    assert.equal(changesSincePass([pass], next).leads[0].cause, 'Shared setup');
    assert.equal(changesSincePass([pass], { ...next, snapshot: { ...next.snapshot, root: 'other' } }), undefined);
    const scripts = loadScripts(
        "Feature: test\nScenario Outline: lookup\nGiven path 'orders'\nAnd param q = '<v>'\nWhen method get\nThen status 200\nExamples:\n| v |\n| abc |\n| def |\n",
    );
    assert.equal(scripts.requests.length, 2);
    for (const output of [scripts.k6, scripts.gatling]) {
        assert.match(output, /q=abc/);
        assert.match(output, /q=def/);
    }
    await history();
    await mock();
    console.log('Classic dependency, profile, evidence, export, Git and mock regression checks passed');
}
main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});

function releaseChecks() {
    const { check, tickets, checks, limits } = require('./classic-release.cjs');
    assert.equal(tickets.length, 38);
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'classic ledger ')));
    try {
        const write = (file) => {
            fs.writeFileSync(path.join(root, file), file);
            return { file, sha256: require('node:crypto').createHash('sha256').update(file).digest('hex') };
        };
        const digest = write('candidate').sha256;
        const candidate = path.join(root, 'candidate');
        const records = checks.map((id) => ({
            id,
            digest,
            proof: write(id.replaceAll('/', '_')),
            reviewer: 'fixture',
            passed: true,
            implementation: write('implementation'),
            help: write('help'),
            positive: write('positive'),
            negative: write('negative'),
            fixtureRevision: 'fixture',
            expected: ['a'],
            executed: ['a'],
            exit: 1,
            expectedExit: 1,
            result: 'expected failure',
            diagnostics: [],
            runner: 'test',
            warmRuns: 5,
            features: 1000,
            scenarios: 10000,
            limits,
            observations: limits,
        }));
        const ledger = { version: 1, release: '2.6.0', digest, blockers: [], records };
        const run = () => check(ledger, candidate, root).exit;
        assert.equal(run(), 0);
        const performance = records.find((r) => r.id === 'performance');
        performance.limits = { ...limits, updateP95: 501 };
        assert.equal(run(), 2);
        performance.limits = limits;
        records.find((r) => r.id === 'C07').executed = ['b'];
        assert.equal(run(), 1);
        records.pop();
        assert.equal(run(), 2);
        fs.appendFileSync(candidate, 'different');
        assert.throws(run);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}
