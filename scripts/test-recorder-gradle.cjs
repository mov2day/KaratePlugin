// Flight recorder on a real Gradle build. Needs Java 21+, gradle and a Karate 2 jar; Gradle fetches junit 4 from Maven
// Central unless it is already cached (not --offline, so a fresh CI runner works):
//   KARATE_TEST_JAR=/path/to/karate-2.1.4.jar node scripts/test-recorder-gradle.cjs
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const jar = process.env.KARATE_TEST_JAR;
const hasGradle = childProcess.spawnSync('gradle', ['--version']).status === 0;
const skip = !jar || !fs.existsSync(jar) ? 'set KARATE_TEST_JAR to a Karate 2 jar' : !hasGradle ? 'gradle is not installed' : false;

describe('Flight recorder on Gradle', { skip }, () => {
  let dir; let plan; let run;
  before(async () => {
    const { planBuildToolRecorder } = require(path.join(root, 'out', 'services', 'recorder', 'RunRecorder.js'));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "rec-gradle-"));
    const write = (file, lines) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), lines.join('\n') + '\n'); };
    write('settings.gradle', ["rootProject.name = 'rec-fixture'"]);
    write('build.gradle', [
      "plugins { id 'java' }",
      'repositories { mavenCentral() }',
      'dependencies {',
      `  testImplementation files('${path.resolve(jar)}')`,
      "  testImplementation 'junit:junit:4.13.2'",
      '}',
      'tasks.withType(JavaCompile).configureEach { options.release = 21 }'
    ]);
    write('src/test/java/RunTest.java', [
      'import org.junit.Test;',
      'import static org.junit.Assert.assertEquals;',
      'public class RunTest {',
      '  @Test public void run() {',
      '    assertEquals(1, io.karatelabs.core.Runner.path("classpath:rec.feature").outputHtmlReport(false).parallel(1).getScenarioFailedCount());',
      '  }',
      '}'
    ]);
    write('src/test/resources/rec.feature', [
      'Feature: gradle', 'Scenario: passes',
      "  * match karate.env == 'qa'",
      '  * def System = Java.type(\'java.lang.System\')',
      '  * match System.getProperty("fixture.it\'s") == \'a b\'',
      'Scenario: fails', '  * def b = 2', '  * match b == 3'
    ]);
    const outputDirectory = path.join(dir, 'target', 'karate-plugin-runs', 'one');
    fs.mkdirSync(outputDirectory, { recursive: true });
    plan = planBuildToolRecorder({ enabled: true, tool: 'gradle', extensionPath: root, projectRoot: dir, outputDirectory });
    assert.equal(plan.skipReason, undefined);
    fs.writeFileSync(plan.initScript.path, plan.initScript.content);
    // What the extension adds to every Gradle run: this plain build forwards no properties itself.
    const { GRADLE_FORWARDING_FILE, gradleForwardingScript } = require(path.join(root, 'out', 'services', 'execution', 'GradleForwarding.js'));
    const forwarding = path.join(outputDirectory, GRADLE_FORWARDING_FILE);
    const properties = ['-Dkarate.options=-f cucumber:json', `-Dkarate.output.dir=${outputDirectory}`, '-Dkarate.env=qa', "-Dfixture.it's=a b"];
    fs.writeFileSync(forwarding, gradleForwardingScript(properties));
    plan.args.push('--init-script', forwarding, ...properties);
    run = childProcess.spawnSync('gradle', ['test', '--no-daemon', '-q', ...plan.args], { cwd: dir, encoding: 'utf8', timeout: 280000 });
  });
  after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  test('writes Cucumber JSON where the extension asked, without changes to build.gradle', () => {
    const reports = path.join(path.dirname(plan.bundlePath), 'karate-reports', 'cucumber-json');
    assert.ok(fs.readdirSync(reports).some(file => file.endsWith('.json')), run.stdout + run.stderr);
  });

  test('records a run started by the project\'s own Gradle build', () => {
    const results = path.join(dir, 'build', 'test-results', 'test');
    const report = fs.existsSync(results) ? fs.readdirSync(results).filter(f => f.endsWith('.xml')).map(f => fs.readFileSync(path.join(results, f), 'utf8')).join('\n') : '';
    assert.equal(run.status, 0, run.stdout + run.stderr + report.slice(0, 4000));
    const bundle = JSON.parse(fs.readFileSync(plan.bundlePath, 'utf8'));
    assert.equal(bundle.complete, true);
    assert.deepEqual(bundle.summary, { scenariosPassed: 1, scenariosFailed: 1 });
    const failed = bundle.runtimes.find(r => r.status === 'failed');
    assert.equal(failed.failure.line, 8);
    assert.equal(failed.steps.find(s => s.status === 'failed').variables.b, 2);
  });
});
