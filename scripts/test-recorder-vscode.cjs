// Recording and Run Inspector in a real VS Code extension host (the installed VS Code; nothing is downloaded).
//   KARATE_TEST_JAR=/path/karate-2.1.4.jar node scripts/test-recorder-vscode.cjs
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const jar = process.env.KARATE_TEST_JAR;
const code = process.env.VSCODE_EXECUTABLE || ['/Applications/Visual Studio Code.app/Contents/MacOS/Code'].find(fs.existsSync);
if (!jar || !fs.existsSync(jar)) { console.log('skipped: set KARATE_TEST_JAR to a Karate 2 jar'); process.exit(0); }
if (!code) { console.log('skipped: VS Code not found (set VSCODE_EXECUTABLE)'); process.exit(0); }

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rv-')); // short: VS Code's IPC socket path is limited
const ws = path.join(base, 'ws');
fs.mkdirSync(path.join(ws, '.vscode'), { recursive: true });
fs.writeFileSync(path.join(ws, 'demo.feature'), ['Feature: demo', '  Scenario: passes', '    * def a = 1', '  Scenario: fails', '    * def b = 2', '    * match b == 3', ''].join('\n'));
fs.writeFileSync(path.join(ws, '.vscode', 'settings.json'), JSON.stringify({
  'karateDsl.execution.jarPath': path.resolve(jar), 'telemetry.telemetryLevel': 'off', 'update.mode': 'none'
}));
const resultFile = path.join(base, 'result.txt');
const run = childProcess.spawnSync(code, [
  '--user-data-dir', path.join(base, 'u'), '--extensions-dir', path.join(base, 'x'), '--extensionDevelopmentPath', root,
  '--extensionTestsPath', path.join(__dirname, 'vscode-tests', 'recorder-suite.cjs'),
  '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-gpu', ws
], { env: { ...process.env, WB_E2E_RESULT: resultFile }, encoding: 'utf8', timeout: 240_000 });
const report = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf8') : `(no result file)\n${run.stdout}\n${run.stderr}`;
fs.rmSync(base, { recursive: true, force: true });
console.log(report);
process.exit(/RESULT: PASS/.test(report) ? 0 : 1);
