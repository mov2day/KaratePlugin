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
const vscode = {
    workspace: {
        isTrusted: true,
        workspaceFolders,
        textDocuments: [],
        getConfiguration: () => ({ get: (k, d) => (k === 'defaultBuildTool' ? 'cli' : d) }),
    },
    window: {
        createOutputChannel: () => ({ appendLine() {} }),
        showQuickPick: async (items, opts) => (opts.canPickMany ? items : 'All features'),
        showInputBox: async () => 'dev',
        showWarningMessage: async (msg, opt, a) => {
            if (!a) warnings.push(msg);
            if (change) fs.writeFileSync(p.join(root, 'data.json'), '{"changed":true}');
            return a;
        },
        withProgress: async (opt, fn) => fn({ report() {} }, token),
        showInformationMessage: async (msg) => output.push(msg),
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
    const quickPick=vscode.window.showQuickPick;
    vscode.window.showQuickPick=async(items,opts)=>opts.title.startsWith('Selective regression')?'One scenario or example':items[0];
    const original=runner.execute;
    let selected;
    runner.execute=async options=>{selected=options;return original(options);};
    await commands['karate-dsl.selectiveRegression']();
    assert.equal(selected.type,'scenario');
    assert.equal(selected.scenarioLine,2);
    assert.equal(selected.target,p.join(root,'a.feature'));
    vscode.window.showQuickPick=quickPick;
    change = true;
    await commands['karate-dsl.selectiveRegression']();
    assert.equal(runs, 2);
    assert.equal(warnings.length, 1);
    assert.ok(![...state.keys()].some((k) => k.startsWith('classic.pending')));
    console.log(
        'Passed selective regression adapter: approved run, recorded evidence, history minimization, changed fixture blocked',
    );
})().finally(() => fs.rmSync(root, { recursive: true, force: true }));
