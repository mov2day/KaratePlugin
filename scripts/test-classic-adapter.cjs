const assert = require('node:assert/strict'),
    fs = require('fs'),
    p = require('path'),
    os = require('os'),
    Module = require('module');
const root = fs.mkdtempSync(p.join(os.tmpdir(), 'kw acceptance '));
const workspaceFolders = [{ uri: { fsPath: root, scheme: 'file' } }];
const state = new Map(),
    commands = {},
    output = [],
    warnings = [];
const ctx = {
    subscriptions: [],
    workspaceState: {
        get: (k, d) => state.get(k) ?? d,
        keys: () => Array.from(state.keys()),
        update: async (k, v) => (v === undefined ? state.delete(k) : state.set(k, v)),
    },
};
const token = { onCancellationRequested: () => ({ dispose() {} }), isCancellationRequested: false };
let change = false;
const logs = [];
const vscode = {
    CancellationError: class extends Error {},
    workspace: {
        isTrusted: true,
        workspaceFolders,
        getWorkspaceFolder: () => workspaceFolders[0],
        textDocuments: [],
        getConfiguration: () => ({
            get: (k, d) =>
                k === 'classic.gates' ? new Proxy({}, {}) : k === 'jarPath' && process.env.KARATE_TEST_JAR
                    ? p.resolve(process.env.KARATE_TEST_JAR)
                    : k === 'defaultBuildTool'
                      ? 'cli'
                      : d,
        }),
    },
    window: {
        createOutputChannel: () => ({
            appendLine(line) {
                logs.push(line);
            },
        }),
        showQuickPick: async (items, opts) => (opts.canPickMany ? items : 'All features'),
        showInputBox: async () => 'dev',
        showWarningMessage: async (msg, opt, a) => {
            if (!a) warnings.push(msg);
            if (change) fs.writeFileSync(p.join(root, 'data.json'), '{"changed":true}');
            return a;
        },
        withProgress: async (opt, fn) => fn({ report() {} }, token),
        showInformationMessage: async (msg) => output.push(msg),
        showErrorMessage: async (msg) => output.push(msg),
    },
    commands: { registerCommand: (k, fn) => (commands[k] = fn) },
    Uri: { file: (path) => ({ fsPath: path }) },
    ProgressLocation: { Notification: 1 },
    CancellationTokenSource: class {
        token = token;
        dispose() {}
        cancel() {}
    },
};
const load = Module._load;
Module._load = function (id, ...args) {
    if (id === 'vscode') return vscode;
    return load.call(this, id, ...args);
};
const { Index } = require('../out/services/language/Index');
const { registerClassic } = require('../out/services/Classic');
const index = new Index();
const facts = { ready: Promise.resolve(), index, active: () => undefined, selected: () => undefined };
const write = (file, text) => {
    fs.writeFileSync(p.join(root, file), text);
    index.update(p.join(root, file), root, text);
};
write('data.json', '{}');
write('a.feature', "Feature: example\nScenario: sample\n* def data = read('data.json')\n");
let runs = 0;
const runner = {
    execute: async (options) => {
        runs++;
        return {
            options,
            id: 'a123',
            timestamp: Date.now(),
            status: 'success',
            summary: { totalScenarios: 1, failed: 0, passed: 1 },
            features: [
                {
                    relativePath: 'a.feature',
                    absolutePath: p.join(root, 'a.feature'),
                    scenarios: [
                        {
                            line: 2,
                            status: 'passed',
                            name: 'PRIVATE',
                            steps: [
                                {
                                    line: 3,
                                    status: 'passed',
                                    text: 'PRIVATE',
                                    httpRequest: { url: 'https://example.test?PRIVATE' },
                                    httpResponse: { duration: 42, body: 'PRIVATE', status: 200 },
                                },
                            ],
                        },
                    ],
                },
            ],
        };
    },
};
(async () => {
    registerClassic(ctx, facts, runner);
    await commands['karate-dsl.selectiveRegression']();
    assert.equal(runs, 1, JSON.stringify(warnings));
    const record = [...state.entries()].find(([k]) => k.startsWith('classic.records'))[1][0];
    assert.equal(record.incomplete, false);
    assert.equal(record.samples[0].duration, 42);
    assert.doesNotMatch(JSON.stringify(record), /PRIVATE/);
    const saved = fs.readFileSync(p.join(root, '.karate-test-management/runs/a123.json'), 'utf8');
    assert.doesNotMatch(saved, /PRIVATE/);
    assert.deepEqual(JSON.parse(saved).features[0].scenarios[0].steps[0].httpResponse, { duration: 42, status: 200 });
    const quickPick = vscode.window.showQuickPick;
    vscode.window.showQuickPick = async (items, opts) =>
        opts.title.startsWith('Selective regression') ? 'One scenario or example' : items[0];
    const original = runner.execute;
    let selected;
    runner.execute = async (options) => {
        selected = options;
        return original(options);
    };
    await commands['karate-dsl.selectiveRegression']();
    assert.equal(selected.type, 'scenario');
    assert.equal(selected.scenarioLine, 2);
    assert.equal(selected.target, p.join(root, 'a.feature'));
    vscode.window.showQuickPick = quickPick;
    change = true;
    await commands['karate-dsl.selectiveRegression']();
    assert.equal(runs, 2);
    assert.equal(warnings.length, 1);
    const { TestExecutor } = require('../out/services/execution/TestExecutor');
    const { selectEvidence } = require('../out/core/QualitySelection');
    const { snapshot } = require('../out/services/ProjectSnapshot');
    const { updateRuns } = require('../out/services/RunLedger');
    const editor = new TestExecutor(root);
    let seq = 0;
    const options = { type: 'feature', target: p.join(root, 'a.feature'), workingDirectory: root, environment: 'qa' };
    editor.executeReserved = async (opts, _token, _properties, _exact, keep, _bindings, reviewed) => {
        assert.ok(keep);
        assert.equal(reviewed.get(options.target), fs.readFileSync(options.target, 'utf8'));
        const id = 'native-' + ++seq;
        return { ...(await runner.execute(opts)), id };
    };
    const storage = [...state.keys()].find((k) => k.startsWith('classic.records'));
    const get = () => state.get(storage);
    await Promise.all([editor.execute(options), editor.execute({ ...options, type: 'folder', target: root })]);
    const native = get().filter((r) => r.snapshot.origin === 'editor');
    assert.equal(native.length, 2);
    assert.ok(native.every((r) => !r.incomplete && r.decision && r.samples.length === 1));
    assert.doesNotMatch(JSON.stringify(native), /PRIVATE/);
    const current = snapshot(facts, root);
    const filter = { environment: native[0].snapshot.environment, exit: 0 };
    assert.equal(selectEvidence(current, get(), filter).length, 2);
    assert.equal(selectEvidence({ ...current, rootId: 'other' }, native, filter).length, 0);
    current.features[0].scenarios[0].operations = ['GET /items'];
    assert.equal(selectEvidence(current, native, { ...filter, operation: 'GET /items' }).length, 2);
    assert.equal(selectEvidence({ ...current, revision: 'changed' }, native, { operation: 'GET /items' }).length, 0);
    const originalExecute = editor.executeReserved;
    editor.executeReserved = async (...args) => {
        const result = await originalExecute(...args);
        fs.writeFileSync(p.join(root, 'data.json'), '{"changedAgain":true}');
        return result;
    };
    await Promise.all([
        editor.execute(options),
        updateRuns(ctx, root, (prior) => prior.map((r) => ({ ...r, pinned: true }))),
    ]);
    assert.ok(get().find((r) => r.id === native[0].id).pinned);
    assert.ok(get().some((r) => r.incomplete && r.evidence.incomplete));
    if (process.env.KARATE_TEST_JAR) {
        const live = new TestExecutor(p.resolve(__dirname, '..'));
        fs.mkdirSync(p.join(root,'shared'));
        for (const name of ['shared/login.feature','address.json','shipments.feature']) {
            write(name,fs.readFileSync(p.join(__dirname,'fixtures/classic/Shipping API',name),'utf8'));
        }
        const shipping={target:p.join(root,'shipments.feature'),workingDirectory:root,buildTool:'cli'};
        const all=await live.execute({...shipping,type:'feature'},token);
        assert.equal(all.status,'success',all.error);
        assert.equal(get()[0].evidence.actual.length,3);
        assert.equal(get()[0].incomplete,false);
        const exact=await live.execute({...shipping,type:'scenario',scenarioLine:12},token,{},true);
        assert.equal(exact.status,'success',exact.error);
        assert.equal(get()[0].evidence.actual.length,1);
        assert.equal(get()[0].incomplete,false);
        const target = p.join(root, 'native rows.feature');
        write(
            'native rows.feature',
            "Feature: editor\nScenario Outline: same\n* print 'PRIVATE_PAYLOAD'\n* match <v> == 1\nExamples:\n| v |\n| 1 |\n| 2 |\n",
        );
        const before = get().length;
        const full = await live.execute({ type: 'feature', target, workingDirectory: root, buildTool: 'cli' }, token);
        assert.equal(full.status, 'failed', full.error);
        assert.deepEqual(
            full.features[0].scenarios.map((x) => [x.line, x.status]),
            [
                [7, 'passed'],
                [8, 'failed'],
            ],
        );
        assert.equal(get().length, before + 1);
        assert.equal(get()[0].evidence.actual.length, 2);
        assert.equal(get()[0].incomplete, false);
        const row = await live.execute(
            { type: 'scenario', scenarioLine: 7, target, workingDirectory: root, buildTool: 'cli' },
            token,
            {},
            true,
        );
        assert.equal(row.status, 'success', row.error);
        assert.equal(get()[0].evidence.expected.length, 1);
        assert.equal(get()[0].evidence.actual[0].outcome, 'passed');
        assert.equal(get()[0].incomplete, false);
        assert.doesNotMatch(JSON.stringify([get(), logs]), /PRIVATE_PAYLOAD/);
        console.log(
            'Live CLI through editor adapter preserved both sibling results and isolated one selected example.',
        );
    }
    const { WorkspaceEntityStore } = require('../out/services/workspace/WorkspaceEntityStore');
    const { legacyProfiles, reviewHistoricalRun } = require('../out/services/LegacyProfiles');
    const management = new WorkspaceEntityStore(root);
    const old = management.save('run-profiles', { name: 'Legacy smoke run', environment: 'qa', parallel: 3 });
    const oldFile = p.join(root, '.karate-test-management', 'run-profiles', old.id + '.json');
    const oldContent = fs.readFileSync(oldFile, 'utf8');
    assert.equal(legacyProfiles(root, 'cli').available[0].profile.parallel, 3);
    assert.equal(fs.readFileSync(oldFile, 'utf8'), oldContent);
    let admitted = 0;
    change = false;
    await reviewHistoricalRun(root, options, async () => admitted++);
    vscode.window.showWarningMessage = async () => {
        fs.appendFileSync(options.target, '\n');
        return 'Run';
    };
    await assert.rejects(reviewHistoricalRun(root, options, async () => admitted++));
    await assert.rejects(reviewHistoricalRun(root, { ...options, target: os.tmpdir() }, async () => admitted++));
    assert.equal(admitted, 1);
    const {executeEditorSelection} = require('../out/services/LegacyProfiles');
    const {readExecutionSettings} = require('../out/services/execution/ExecutionSettings');
    const direct = {type:'feature',target:options.target,workingDirectory:root,buildTool:readExecutionSettings(options.target).defaultBuildTool};
    const run = async () => ++admitted;
    await executeEditorSelection(direct,run);
    await executeEditorSelection({...direct,type:'folder',target:root,parallel:1},run);
    await assert.rejects(executeEditorSelection({...direct,environment:'other'},run));
    await assert.rejects(executeEditorSelection({...direct,runnerClass:'other'},run));
    await assert.rejects(executeEditorSelection({...direct,target:os.tmpdir()},run));
    const nested = p.join(root,'nested');
    fs.mkdirSync(nested);
    const data = p.join(nested,'data.json');
    fs.writeFileSync(data,'{}');
    vscode.window.showWarningMessage = async () => {
        fs.writeFileSync(data,'{"changed":true}');
        return 'Run';
    };
    await assert.rejects(reviewHistoricalRun(root,{type:'folder',target:nested,workingDirectory:root},run));
    assert.equal(admitted,3);
    vscode.workspace.isTrusted = false;
    await assert.rejects(editor.execute(options), /trust/);
    vscode.workspace.isTrusted = true;
    assert.ok(![...state.keys()].some((k) => k.startsWith('classic.pending')));
    console.log(
        'Passed selective regression adapter: approved run, recorded evidence, history minimization, changed fixture blocked',
    );
})().finally(() => fs.rmSync(root, { recursive: true, force: true }));
