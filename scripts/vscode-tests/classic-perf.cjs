const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { performance } = require('node:perf_hooks');

exports.run = async function () {
    const ext = vscode.extensions.getExtension('MuthuKumarKoodalingam.karate-test-generator');
    assert.equal(ext.packageJSON.version, process.env.EXPECTED_VERSION);
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    // The test window opens empty. Put the complete workload in place synchronously
    // before requesting activation, avoiding races with workspaceContains.
    assert.equal(fs.readdirSync(root).filter((name) => name.endsWith('.feature')).length, 0);
    const source =
        'Feature: benchmark\n' +
        Array.from({ length: 10 }, (_, i) => 'Scenario: sample ' + i + '\n* match 1 == 1').join('\n');
    const folder = path.join(root, 'suite');
    fs.renameSync(process.env.KW_BENCH_DATA, folder);
    assert.equal(ext.isActive, false);
    const start = performance.now();
    const api = await ext.activate();
    const activation = performance.now() - start;
    const result = { activation, version: ext.packageJSON.version, updates: [] };
    if (result.version === '2.6.0') {
        const snapshot = await api.classicTesting.snapshot(root);
        result.summary = performance.now() - start;
        assert.equal(snapshot.features.length, 1000);
        assert.equal(
            snapshot.features.reduce((n, f) => n + f.scenarios.length, 0),
            10000,
        );
        const uri = vscode.Uri.file(path.join(folder, '0.feature'));
        const doc = await vscode.workspace.openTextDocument(uri);
        assert.equal(doc.getText(), source);
        for (let i = 0; i < 4; i++) {
            const edit = new vscode.WorkspaceEdit();
            edit.insert(uri, doc.positionAt(doc.getText().length), '\n# incremental ' + i);
            const before = performance.now();
            assert.ok(await vscode.workspace.applyEdit(edit));
            const refreshed = await api.classicTesting.snapshot(root);
            const elapsed = performance.now() - before;
            const updated = refreshed.features.find((f) => f.file === 'suite/0.feature');
            const hash = require('node:crypto').createHash('sha256').update(doc.getText()).digest('hex');
            assert.equal(updated.digest, 'sha256:' + hash);
            result.updates.push(elapsed);
        }
        await doc.save();
    }
    fs.appendFileSync(process.env.KW_PERF_RESULTS, JSON.stringify(result) + '\n');
};
