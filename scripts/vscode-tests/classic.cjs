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
    const expected = require('../fixtures/classic/expected.json');
    const rows = await api.explorerTesting();
    assert.deepEqual(rows.sort(), expected.sort());
    const root = folders.find(folder => folder.name === 'returns');
    if (process.env.KARATE_TEST_JAR) {
        const folder = folders.find(f => f.name === 'shipping');
        const config = vscode.workspace.getConfiguration('karateDsl', folder.uri);
        await config.update('execution.jarPath', process.env.KARATE_TEST_JAR, vscode.ConfigurationTarget.WorkspaceFolder);
        const result = await api.executionTesting.execute({
            type:'scenario', target:vscode.Uri.joinPath(folder.uri,'shipments.feature').fsPath,
            scenarioLine:12, buildTool:'cli',workingDirectory:folder.uri.fsPath
        }, undefined, {}, true);
        assert.equal(result.status, 'success', result.error);
        assert.equal(result.summary.totalScenarios,1);
        assert.equal(result.features[0].scenarios[0].line,12);
        console.log('Installed execution returned only example line 12');
    }
    const scripts = await require('./classic-workflows.cjs')(api.classicTesting);
    if (process.env.KW_PACKAGED_LOAD) {
        require('node:fs').writeFileSync(process.env.KW_PACKAGED_LOAD, JSON.stringify(scripts), { flag: 'wx' });
    }
    const original = vscode.Uri.joinPath(root.uri, 'shipments.feature');
    const moved = vscode.Uri.joinPath(root.uri, 'renamed.feature');
    async function expectRows(wanted) {
        let current;
        for (let i = 0; i < 100; i++) {
            current = (await api.explorerTesting()).sort();
            if (JSON.stringify(current) === JSON.stringify(wanted)) {return;}
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.deepEqual(current, wanted);
    }
    await vscode.workspace.fs.rename(original, moved);
    const shipping = expected.filter(row => row[0] === 'shipping');
    await expectRows([['returns', 'renamed.feature', 2, null], ...shipping]);
    await vscode.workspace.fs.writeFile(moved, Buffer.from('Feature: Changed\n\nScenario: changed\n* match 1 == 1\n'));
    await expectRows([['returns', 'renamed.feature', 3, null], ...shipping]);
    await vscode.workspace.fs.delete(moved);
    await expectRows(shipping);
    console.log('Classic installed probe', JSON.stringify({
        platform: process.platform, editor: vscode.version, alreadyActive, waitMs, rows
    }));
};
