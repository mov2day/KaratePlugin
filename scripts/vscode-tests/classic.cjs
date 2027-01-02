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
    const indexed = [];
    for (const folder of folders) {
        const index = await api.classicTesting.snapshot(folder.uri.fsPath);
        assert.equal(index.version, 1);
        for (const feature of index.features) for (const scenario of feature.scenarios) {
            indexed.push([folder.name, feature.file, scenario.declaration,
                scenario.declaration === scenario.line ? null : scenario.line]);
        }
    }
    assert.deepEqual(indexed.sort(), expected.sort(), 'Installed project index and explorer must agree');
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
        const feature = vscode.Uri.joinPath(folder.uri,'shipments.feature');
        await config.update('execution.defaultBuildTool', 'cli', vscode.ConfigurationTarget.WorkspaceFolder);
        const events = await api.classicTesting.runExplorer(feature);
        assert.deepEqual(events.sort((a,b)=>a[0]-b[0]), [[0,'passed'],[11,'passed'],[12,'passed'],[14,'passed']]);
        assert.deepEqual(await api.classicTesting.runExplorer(feature,12),[[12,'passed']]);
        const recorded = api.classicTesting.runDecisions(folder.uri.fsPath);
        assert.equal(recorded.length,3,JSON.stringify(api.classicTesting.evidenceTrace()));
        assert.deepEqual(recorded.map(r=>r.decision.observed).sort(),[1,1,3]);
        assert.ok(recorded.every(r=>r.origin==='editor' && r.decision.exit===0 && r.stored===r.decision.decisionId));
        assert.deepEqual(api.classicTesting.runDecisions(root.uri.fsPath),[]);
        console.log('Installed full feature mapped both examples and ordinary scenario and stored root-scoped decisions');
        const original = await vscode.workspace.fs.readFile(feature);
        try {
            const changed = Buffer.from(original).toString('utf8').replace(/^    \* match shipment == .*$/m, "    * match '<id>' == 'A2'");
            assert.notEqual(changed, Buffer.from(original).toString('utf8'));
            await vscode.workspace.fs.writeFile(feature, Buffer.from(changed));
            assert.deepEqual(await api.classicTesting.runExplorer(feature,12),[[12,'passed']]);
            const mixed = await api.classicTesting.runExplorer(feature);
            assert.deepEqual(mixed.sort((a,b)=>a[0]-b[0]), [[0,'failed'],[11,'failed'],[12,'passed'],[14,'passed']]);
            console.log('Installed Test Explorer isolated line 12 from failing sibling line 11');
        } finally {
            await vscode.workspace.fs.writeFile(feature,original);
        }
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
    if (process.env.KARATE_TEST_JAR) await interruptRunner(api, folders.find(f => f.name === 'shipping'));
    console.log('Classic installed probe', JSON.stringify({
        platform: process.platform, editor: vscode.version, alreadyActive, waitMs, rows
    }));
};

// Block a real Karate request until cancellation. The server never returns a synthetic success.
async function interruptRunner(api, folder) {
    const controller = new vscode.CancellationTokenSource();
    const uri = vscode.Uri.joinPath(folder.uri, 'interrupted.feature');
    let started = false;
    let disconnected = false;
    const http = require('node:http');
    const server = http.createServer((request, response) => {
        started = true;
        response.once('close', () => { disconnected = true; });
        controller.cancel();
    });
    const timer = setTimeout(() => controller.cancel(), 30000);
    try {
        await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
        const source = [
            'Feature: cancellation', 'Scenario: held request',
            "Given url 'http://127.0.0.1:" + server.address().port + "/held'",
            'When method get', 'Then status 200',
        ].join('\n');
        await vscode.workspace.fs.writeFile(uri, Buffer.from(source));
        const result = await api.executionTesting.execute({
            type: 'feature', target: uri.fsPath, buildTool: 'cli', workingDirectory: folder.uri.fsPath,
        }, controller.token, {}, false, true);
        assert.ok(started, 'Karate never reached the loopback server');
        assert.equal(result.status, 'error');
        assert.equal(result.error, 'Execution interrupted');
        assert.equal(result.summary.passed, 0);
        for (let i = 0; i < 50 && !disconnected; i++) await new Promise(resolve => setTimeout(resolve, 50));
        assert.ok(disconnected, 'The cancelled process left an open request');
        console.log('Installed CLI cancellation closed the loopback request');
    } finally {
        clearTimeout(timer);
        controller.dispose();
        server.close();
        server.closeAllConnections();
        await vscode.workspace.fs.delete(uri);
    }
}
