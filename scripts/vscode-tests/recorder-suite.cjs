// Runs inside the VS Code extension host (see scripts/test-recorder-vscode.cjs).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, what, timeout = 90000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) { return value; }
    if (Date.now() > end) { throw new Error(`timed out waiting for ${what}`); }
    await sleep(200);
  }
}

exports.run = async function run() {
  const notes = [];
  let result = 'PASS';
  try {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const feature = vscode.Uri.file(path.join(root, 'demo.feature'));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(feature));
    const extension = vscode.extensions.all.find(e => e.packageJSON.name === 'karate-test-generator');
    await extension.activate();
    const commands = await vscode.commands.getCommands(true);
    for (const id of ['openRunInspector', 'enableRunRecording', 'browseRecordedRuns', 'openRecordingFile', 'openCiRecording', 'exportRecorderForCi', 'compareRecordedRuns', 'createMockFromRun']) {
      assert.ok(commands.includes(`karate-dsl.${id}`), `command ${id}`);
    }
    notes.push('all recorder commands registered');

    // The run command waits on its notifications, so it is started and not awaited.
    void vscode.commands.executeCommand('karate-dsl.runFeature', feature);
    const runs = path.join(root, 'target', 'karate-plugin-runs');
    const bundle = await until(() => fs.existsSync(runs) && fs.readdirSync(runs).map(d => path.join(runs, d, 'run-bundle.json')).find(f => fs.existsSync(f)), 'a recording from the Run command');
    const data = JSON.parse(fs.readFileSync(bundle, 'utf8'));
    assert.deepStrictEqual(data.summary, { scenariosPassed: 1, scenariosFailed: 1 });
    notes.push('Run Feature wrote a recording');

    await vscode.commands.executeCommand('karate-dsl.openRunInspector');
    await until(() => vscode.window.tabGroups.all.some(g => g.tabs.some(t => t.label === 'Karate Run Inspector')), 'the Inspector tab', 20000);
    notes.push('Inspect Last Run found the recording and opened the Inspector tab');

    // Folder settings must be writable: the Karate 2.1 setup writes these per folder.
    const folder = vscode.workspace.workspaceFolders[0].uri;
    for (const [key, value] of [['karateVersion', '2.1.4'], ['recordRuns', true], ['keepRecordings', 5]]) {
      await vscode.workspace.getConfiguration('karateDsl.execution', folder).update(key, value, vscode.ConfigurationTarget.WorkspaceFolder);
    }
    await vscode.workspace.getConfiguration('karateDsl.execution', folder).update('recordRuns', false, vscode.ConfigurationTarget.WorkspaceFolder);
    await vscode.commands.executeCommand('karate-dsl.enableRunRecording');
    await until(() => vscode.workspace.getConfiguration('karateDsl.execution', folder).get('recordRuns') === true, 'the setup command to switch recording on', 20000);
    notes.push('folder settings are writable and the setup command works');

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('karate-dsl.showScenarioDetails', { name: 'fails', line: 4, status: 'failed', duration: 3, steps: [] }, bundle, feature.fsPath);
    await until(() => vscode.window.tabGroups.all.some(g => g.tabs.some(t => t.label === 'Karate Run Inspector')), 'the Inspector from a result lens', 20000);
    const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', feature, 50);
    const registered = await vscode.commands.getCommands(true);
    const dead = lenses.filter(l => l.command && l.command.command.startsWith('karate') && !registered.includes(l.command.command));
    assert.deepStrictEqual(dead.map(l => l.command.command), []);
    notes.push(`result lens opens the Inspector; ${lenses.length} lenses all point at real commands`);
  } catch (error) {
    result = 'FAIL';
    notes.push(String(error && error.stack || error));
  }
  fs.writeFileSync(process.env.WB_E2E_RESULT, [...notes, `RESULT: ${result}`].join('\n'));
  if (result !== 'PASS') { throw new Error('recorder suite failed'); }
};
