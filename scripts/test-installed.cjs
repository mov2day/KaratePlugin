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
    const name = require('node:child_process')
        .execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', plist], {
            encoding: 'utf8',
        })
        .trim();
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
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kw-')));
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
            contributes: {},
        }),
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
            '',
        ].join('\n'),
    );
    fs.writeFileSync(path.join(ws, 'auth.feature'), 'Feature: auth\n@login\nScenario: login\n* def token = 1\n');
    const legacy = path.join(ws, '.karate-test-history');
    fs.mkdirSync(legacy);
    const original = JSON.stringify({
        id: 'classic-legacy',
        timestamp: 42,
        summary: { totalScenarios: 1, passed: 1 },
        status: 'success',
        options: { type: 'feature', target: 'orders.feature' },
        features: [],
    });
    fs.writeFileSync(path.join(legacy, 'old.json'), original);
    const profile = ['--extensions-dir=' + path.join(dir, 'ext'), '--user-data-dir=' + path.join(dir, 'profile')];
    const vscodeExecutablePath = editorExecutable(await downloadAndUnzipVSCode(version));
    await runVSCodeCommand([...profile, '--install-extension', vsix, '--force'], { version });
    await runTests({
        vscodeExecutablePath,
        extensionDevelopmentPath: probe,
        extensionTestsPath: path.resolve(__dirname, 'vscode-tests/installed.cjs'),
        extensionTestsEnv: { EXPECTED_VERSION: require('../package.json').version },
        launchArgs: [ws, ...profile, '--disable-gpu'],
    });
    const assert = require('node:assert/strict');
    const store = path.join(ws, '.karate-test-management');
    assert.equal(fs.readFileSync(path.join(legacy, 'old.json'), 'utf8'), original);
    assert.equal(fs.readFileSync(path.join(store, 'backups', 'history-v1', 'old.json'), 'utf8'), original);
    const journal = JSON.parse(fs.readFileSync(path.join(store, 'migration', 'history-v1.json'), 'utf8'));
    assert.equal(journal.migratedRunIds.length, 1);
    const migrated = JSON.parse(fs.readFileSync(path.join(store, 'runs', journal.migratedRunIds[0] + '.json'), 'utf8'));
    assert.equal(migrated.legacyId, 'classic-legacy');
    assert.equal(migrated.contract, undefined);
    console.log('Installed migration preserved original, backup and unknown contract');
    const fixture = path.join(dir, 'classic');
    fs.cpSync(path.join(__dirname, 'fixtures/classic'), fixture, { recursive: true });
    await runTests({
        vscodeExecutablePath,
        extensionDevelopmentPath: probe,
        extensionTestsPath: path.resolve(__dirname, 'vscode-tests/classic.cjs'),
        extensionTestsEnv: { KW_CLASSIC_FIXTURE: '1', EXPECTED_VERSION: require('../package.json').version },
        launchArgs: [path.join(fixture, 'shipments.code-workspace'), ...profile, '--disable-gpu'],
    });
    if (process.env.KW_PREVIOUS_VSIX) {
        const upgrade = path.join(dir, 'upgrade');
        const isolated = [
            '--extensions-dir=' + path.join(dir, 'upgrade-ext'),
            '--user-data-dir=' + path.join(dir, 'upgrade-profile'),
        ];
        fs.mkdirSync(path.join(upgrade, '.karate-test-history'), { recursive: true });
        fs.mkdirSync(path.join(upgrade, '.karate-test-management', 'run-profiles'), { recursive: true });
        const preserved = new Map([
            ['orders.feature', 'Feature: user edited\nScenario: test\n* match 1 == 1\n'],
            ['.karate-test-history/old.json', original],
            [
                '.karate-test-management/run-profiles/11111111-1111-4111-8111-111111111111.json',
                JSON.stringify({
                    id: '11111111-1111-4111-8111-111111111111',
                    name: 'local',
                    environment: 'qa',
                    createdAt: 42,
                    updatedAt: 42,
                }),
            ],
        ]);
        for (const [name, data] of preserved) fs.writeFileSync(path.join(upgrade, name), data);
        for (const [file, expected] of [
            [process.env.KW_PREVIOUS_VSIX, '2.5.0'],
            [vsix, '2.6.0'],
            [process.env.KW_PREVIOUS_VSIX, '2.5.0'],
        ]) {
            await runVSCodeCommand([...isolated, '--install-extension', file, '--force'], { version });
            await runTests({
                vscodeExecutablePath,
                extensionDevelopmentPath: probe,
                extensionTestsPath: path.resolve(__dirname, 'vscode-tests/upgrade.cjs'),
                extensionTestsEnv: { EXPECTED_VERSION: expected },
                launchArgs: [upgrade, ...isolated, '--disable-gpu'],
            });
            for (const [name, data] of preserved) assert.equal(fs.readFileSync(path.join(upgrade, name), 'utf8'), data);
            const runs = path.join(upgrade, '.karate-test-management', 'runs');
            assert.equal(fs.readdirSync(runs).filter((file) => file.endsWith('.json')).length, 1);
        }
        if (process.env.KW_BENCHMARK === '1') {
            await require('./classic-performance.cjs').benchmark(dir,probe,vscodeExecutablePath,
                [['2.5.0',isolated],['2.6.0',profile]],actual);
        }
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
