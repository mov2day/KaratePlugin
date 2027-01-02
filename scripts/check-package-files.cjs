const childProcess = require('child_process');
const path = require('path');

const vsceBin = path.join(
  process.cwd(),
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'vsce.cmd' : 'vsce'
);

const output = childProcess.execFileSync(
  vsceBin,
  ['ls'],
  { encoding: 'utf8' }
);

const files = output
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);

const forbidden = [
  /^\.agents\//,
  /^\.github\//,
  /^scripts\//,
  /^workbench-host\//,
  /^src\//,
  /^out\/test\//,
  /^out\/debug\//,
  /^api\//,
  /\.jar$/,
  /^scripts\/test-telemetry-collector\.cjs$/,
  /^vercel\.json$/,
  /^\.karate-test-management\//,
  /^\.karate-test-history\//,
  /^target\//,
  /^output\//,
  /^\.playwright-cli\//,
  /^\.agent-harness\//,
  /^\.opencode\//,
  /^docs\/(?!PRIVACY\.md$)/,
  /^setup\.sh$/,
  /^design-qa\.md$/,
  /\.ts$/,
  /\.map$/,
  /\.bak$/,
  /(^|\/)\.DS_Store$/,
  /\.vsix$/
];

const offenders = files.filter((file) => forbidden.some((pattern) => pattern.test(file)));

if (offenders.length > 0) {
  console.error('Forbidden files would be packaged:');
  for (const offender of offenders) {
    console.error(`- ${offender}`);
  }
  process.exit(1);
}

const required = [
  'package.json',
  'out/extension.js',
  'out/mutations.cjs',
  'out/quality.cjs',
  'lib/scout-runtime/playwright-core/index.js',
  'resources/scout-companion/manifest.json',
  'resources/scout-companion/browser-scripts.js',
  'resources/workbench/host/KarateWorkbenchHost.class',
  'resources/workbench/host/KarateDebugHost.class',
  'resources/workbench/host/KarateRecorderListener.class',
  'resources/workbench/host/KarateRecorder.class',
  'resources/workbench/boot/karate-boot.js',
  'resources/workbench/boot/io/karatelabs/ext/flightrecorder/FlightrecorderExt.class',
  'skills/manifest.json',
  'skills/karate-v2-core.md',
  'syntaxes/karate.tmLanguage.json',
  'language-configuration.json'
];

const missing = required.filter((file) => !files.includes(file));
if (missing.length > 0) {
  console.error('Required runtime files missing from package:');
  for (const file of missing) {
    console.error(`- ${file}`);
  }
  process.exit(1);
}

console.log(`Package content audit passed (${files.length} files).`);
