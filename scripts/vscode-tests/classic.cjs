const assert = require('node:assert/strict');
const vscode = require('vscode');
const { performance } = require('node:perf_hooks');

exports.run = async function () {
    const extension = vscode.extensions.getExtension('MuthuKumarKoodalingam.karate-test-generator');
    assert.equal(extension?.packageJSON.version, process.env.EXPECTED_VERSION);
    const alreadyActive = extension.isActive;
    const start = performance.now();
    await extension.activate();
    const waitMs = performance.now() - start;
    assert.ok(extension.isActive);
    const registered = new Set(await vscode.commands.getCommands(true));
    for (const id of ['regressionEvidence', 'recoverMaintenance', 'maintenanceStudio', 'dataStudio', 'mockStudio',
        'qualityGates', 'qualityCenter', 'runtimeSetup', 'selectiveRegression']) {
        assert.ok(registered.has('karate-dsl.' + id), 'Missing installed command ' + id);
    }
    const folders = vscode.workspace.workspaceFolders;
    assert.equal(folders?.length, 2);
    const sources = [];
    for (const root of folders) {
        const files = await vscode.workspace.findFiles(new vscode.RelativePattern(root, '**/*.feature'), null);
        for (const uri of files) {
            const document = await vscode.workspace.openTextDocument(uri);
            sources.push({
                rootId: root.name,
                relativePath: vscode.workspace.asRelativePath(uri, false),
                text: document.getText()
            });
        }
    }
    // This probe exercises the shared core with real editor buffers, independently of Test Explorer.
    const { scenarioManifest } = require(process.env.CLASSIC_CORE);
    const manifest = scenarioManifest(sources);
    assert.deepEqual(manifest, { ids: require('../fixtures/classic/expected.json'), unresolved: [] });
    console.log('Classic installed probe', JSON.stringify({
        platform: process.platform, editor: vscode.version, alreadyActive, waitMs, ids: manifest.ids
    }));
};
