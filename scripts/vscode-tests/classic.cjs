const assert = require('node:assert/strict');
const vscode = require('vscode');
const { performance } = require('node:perf_hooks');

exports.run = async function () {
    const extension = vscode.extensions.getExtension('MuthuKumarKoodalingam.karate-test-generator');
    assert.equal(extension?.packageJSON.version, process.env.EXPECTED_VERSION);
    const alreadyActive = extension.isActive;
    const start = performance.now();
    const api = await extension.activate();
    const waitMs = performance.now() - start;
    assert.ok(extension.isActive);
    const registered = new Set(await vscode.commands.getCommands(true));
    for (const id of ['regressionEvidence', 'recoverMaintenance', 'maintenanceStudio', 'dataStudio', 'mockStudio',
        'qualityGates', 'qualityCenter', 'runtimeSetup', 'selectiveRegression']) {
        assert.ok(registered.has('karate-dsl.' + id), 'Missing installed command ' + id);
    }
    const folders = vscode.workspace.workspaceFolders;
    assert.equal(folders?.length, 2);
    const expected = require('../fixtures/classic/expected.json')
        .map(([root, file, declaration, row]) => [root, file, row ?? declaration]);
    const rows = await api.explorerTesting();
    assert.deepEqual(rows.sort(), expected.sort());
    console.log('Classic installed probe', JSON.stringify({
        platform: process.platform, editor: vscode.version, alreadyActive, waitMs, rows
    }));
};
