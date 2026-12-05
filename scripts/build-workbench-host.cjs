const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');

// Compiles the Karate Workbench session host to plain .class files (the package audit forbids .jar files).
// Karate is reached through reflection, so only a JDK 21+ is needed here, not a Karate jar.
const sourceDir = path.join(__dirname, '..', 'workbench-host');
const sources = fs.readdirSync(sourceDir).filter(file => file.endsWith('.java')).map(file => path.join(sourceDir, file));
const output = path.join(__dirname, '..', 'resources', 'workbench', 'host');
// The boot extension used for Gradle and Maven runs: its own classpath directory, with the karate-boot.js that loads it.
const extDir = path.join(sourceDir, 'ext');
const bootOutput = path.join(__dirname, '..', 'resources', 'workbench', 'boot');
// Compile-time stand-ins for Karate interfaces (for classes Karate loads by name, such as the recorder's --listener).
// They compile into a scratch directory and are never copied to the package: the real interfaces come from Karate.
const stubDir = path.join(sourceDir, 'stubs');
function stubSources(dir) {
  if (!fs.existsSync(dir)) { return []; }
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? stubSources(full) : entry.name.endsWith('.java') ? [full] : [];
  });
}

function javac() {
  const home = process.env.JAVA_HOME;
  const candidates = [home ? path.join(home, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac') : '', 'javac'];
  for (const candidate of candidates.filter(Boolean)) {
    const probe = childProcess.spawnSync(candidate, ['-version'], { encoding: 'utf8' });
    if (!probe.error && probe.status === 0) { return candidate; }
  }
  return undefined;
}

const compiler = javac();
if (!compiler) {
  console.error('A JDK 21 or newer (javac) is required to build the Workbench host. Set JAVA_HOME or install a JDK.');
  process.exit(1);
}

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });
const scratch = fs.mkdtempSync(path.join(require('os').tmpdir(), 'karate-host-'));
const result = childProcess.spawnSync(compiler, ['--release', '21', '-Xlint:all', '-d', scratch, ...sources, ...stubSources(extDir), ...stubSources(stubDir)], { encoding: 'utf8' });
if (result.status !== 0) {
  fs.rmSync(scratch, { recursive: true, force: true });
  console.error(result.stderr || result.stdout || 'javac failed');
  process.exit(1);
}
// Keep the host's own classes (top level of the scratch directory); the stub packages stay behind.
for (const file of fs.readdirSync(scratch).filter(name => name.endsWith('.class'))) {
  fs.copyFileSync(path.join(scratch, file), path.join(output, file));
}
fs.rmSync(bootOutput, { recursive: true, force: true });
fs.mkdirSync(bootOutput, { recursive: true });
fs.cpSync(path.join(scratch, 'io', 'karatelabs', 'ext'), path.join(bootOutput, 'io', 'karatelabs', 'ext'), { recursive: true });
fs.writeFileSync(path.join(bootOutput, 'karate-boot.js'), "boot.ext('flightrecorder');\n");
fs.rmSync(scratch, { recursive: true, force: true });
const classes = fs.readdirSync(output).filter(file => file.endsWith('.class'));
console.log(`Workbench host built (${classes.length} classes) -> ${path.relative(process.cwd(), output)}`);
