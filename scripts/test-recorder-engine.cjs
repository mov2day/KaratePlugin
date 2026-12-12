const path = require('path');
const Module = require('module');
const mochaModule = require('mocha');
const Mocha = mochaModule.default ?? mochaModule.Mocha ?? mochaModule;

// Only the CI zip reader reaches vscode (through the logger), so a minimal stand-in is enough.
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
        return {
            workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
            window: { createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }) }
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};

const mocha = new Mocha({ ui: 'tdd', color: true });
mocha.addFile(path.resolve(__dirname, '..', 'out', 'test', 'suite', 'runRecorder.test.js'));
mocha.addFile(path.resolve(__dirname, '..', 'out', 'test', 'suite', 'runEvidence.test.js'));
mocha.run(failures => { Module._load = originalLoad; process.exitCode = failures ? 1 : 0; });
