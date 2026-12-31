// Load only the probe as a development extension, so every provider comes from the installed VSIX.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { downloadAndUnzipVSCode, runTests, runVSCodeCommand } = require('@vscode/test-electron');
// Older test-electron releases assume Contents/MacOS/Electron for every macOS build.
function editorExecutable(downloaded) {
    if (process.platform !== 'darwin' || fs.existsSync(downloaded)) {
        return downloaded;
    }
    const folder = path.dirname(downloaded);
    const plist = path.join(path.dirname(folder), 'Info.plist');
    const name = require('node:child_process').execFileSync(
        '/usr/bin/plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', plist], { encoding: 'utf8' }
    ).trim();
    if (!name || path.basename(name) !== name || name === '.' || name === '..') {
        throw Error('Invalid VS Code bundle executable');
    }
    const executable = path.join(folder, name);
    fs.accessSync(executable, fs.constants.X_OK);
    return executable;
}

async function main() {
    const vsix = path.resolve(process.argv[2] || 'candidate.vsix');
    if (!fs.existsSync(vsix)) {
        throw Error('Missing VSIX');
    }
    const actual = require('node:crypto').createHash('sha256').update(fs.readFileSync(vsix)).digest('hex');
    if ('CANDIDATE_SHA256' in process.env && actual !== process.env.CANDIDATE_SHA256) {
        throw Error('Installed test candidate differs from the verified VSIX');
    }
    console.log('Installed test candidate SHA-256', actual);
    const version = process.env.KW_TEST_EDITOR || '1.108.2';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-'));
    const ws = path.join(dir, 'sample');
    const probe = path.join(dir, 'probe');
    fs.mkdirSync(ws);
    fs.mkdirSync(probe);
    fs.writeFileSync(
        path.join(probe, 'package.json'),
        JSON.stringify({
            name: 'editor-probe',
            publisher: 'local',
            version: '1.0.0',
            engines: { vscode: '^1.108.0' },
            contributes: {}
        })
    );
    fs.writeFileSync(path.join(ws, 'karate-config.js'), 'function fn(){ return { baseUrl: "https://example.test" }; }');
    fs.writeFileSync(
        path.join(ws, 'orders.feature'),
        [
            'Feature: orders',
            'Scenario: show order',
            '* def orderId = 42',
            "Given path 'orders', orderId",
            'When method get',
            'Then status 200',
            "* def token = call read('auth.feature@login')",
            ''
        ].join('\n')
    );
    fs.writeFileSync(path.join(ws, 'auth.feature'), 'Feature: auth\n@login\nScenario: login\n* def token = 1\n');
    const legacy = path.join(ws, '.karate-test-history');
    fs.mkdirSync(legacy);
    const original = JSON.stringify({id:'classic-legacy', timestamp:42, summary:{totalScenarios:1,passed:1},status:'success',options:{type:'feature',target:'orders.feature'},features:[]});
    fs.writeFileSync(path.join(legacy,'old.json'),original);
    const profile = ['--extensions-dir=' + path.join(dir, 'ext'), '--user-data-dir=' + path.join(dir, 'profile')];
    const vscodeExecutablePath = editorExecutable(await downloadAndUnzipVSCode(version));
    await runVSCodeCommand([...profile, '--install-extension', vsix, '--force'], { version });
    await runTests({
        vscodeExecutablePath,
        extensionDevelopmentPath: probe,
        extensionTestsPath: path.resolve(__dirname, 'vscode-tests/installed.cjs'),
        extensionTestsEnv: { EXPECTED_VERSION: require('../package.json').version },
        launchArgs: [ws, ...profile, '--disable-gpu']
    });
    const assert = require('node:assert/strict');
    const store = path.join(ws,'.karate-test-management');
    assert.equal(fs.readFileSync(path.join(legacy,'old.json'),'utf8'),original);
    assert.equal(fs.readFileSync(path.join(store,'backups','history-v1','old.json'),'utf8'),original);
    const journal = JSON.parse(fs.readFileSync(path.join(store,'migration','history-v1.json'),'utf8'));
    assert.equal(journal.migratedRunIds.length,1);
    const migrated = JSON.parse(fs.readFileSync(path.join(store,'runs',journal.migratedRunIds[0]+'.json'),'utf8'));
    assert.equal(migrated.legacyId,'classic-legacy');
    assert.equal(migrated.contract,undefined);
    console.log('Installed migration preserved original, backup and unknown contract');
    const fixture = path.join(dir, 'classic');
    fs.cpSync(path.join(__dirname, 'fixtures/classic'), fixture, { recursive: true });
    await runTests({
        vscodeExecutablePath,
        extensionDevelopmentPath: probe,
        extensionTestsPath: path.resolve(__dirname, 'vscode-tests/classic.cjs'),
        extensionTestsEnv: { EXPECTED_VERSION: require('../package.json').version },
        launchArgs: [path.join(fixture, 'shipments.code-workspace'), ...profile, '--disable-gpu']
    });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
