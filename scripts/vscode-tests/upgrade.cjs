const assert = require('node:assert/strict');
const vscode = require('vscode');
exports.run = async function () {
    const extension = vscode.extensions.getExtension('MuthuKumarKoodalingam.karate-test-generator');
    assert.equal(extension?.packageJSON.version, process.env.EXPECTED_VERSION);
    await extension.activate();
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('karate-dsl.debugFeature'));
    if (process.env.EXPECTED_VERSION === '2.6.0') assert.ok(commands.includes('karate-dsl.qualityCenter'));
    console.log('Upgrade fixture activated', extension.packageJSON.version);
};
