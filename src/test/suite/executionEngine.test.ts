import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BuildToolExecutor } from '../../services/execution/BuildToolExecutor';
import { ConfigDiscovery } from '../../services/execution/ConfigDiscovery';
import { buildKarateArguments, reportFormatArguments, scenarioLineFromEditorLine } from '../../services/execution/ExecutionArguments';
import { ExecutionRuntimeSettings } from '../../services/execution/ExecutionSettings';
import { KNOWN_JAR_SHA256, downloadVerified, isSafeVersion, karateJarUrl } from '../../services/execution/KarateJarDownloader';
import { ProjectExecutionResolver } from '../../services/execution/ProjectExecutionResolver';
import { ResultParser } from '../../services/execution/ResultParser';
import { resolveFeatureFile } from '../../services/workspace/resolveFeature';
import { TestExecutionOptions } from '../../types';

const defaults: ExecutionRuntimeSettings = {
    defaultBuildTool: 'auto',
    runnerClass: '',
    runnerMethod: '',
    configPath: '',
    systemProperties: {},
    jvmArgs: [],
    karateArgs: [],
    additionalClasspath: [],
    jarPath: '',
    karateVersion: '',
    mavenGoal: 'test',
    gradleTask: 'test',
    recordRuns: false,
    keepRecordings: 20
};

suite('Execution engine', () => {
    let root: string;

    setup(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'karate-execution-engine-'));
    });

    teardown(() => fs.rmSync(root, { recursive: true, force: true }));

    test('uses CLI for a simple feature-only project', () => {
        const feature = path.join(root, 'features', 'simple.feature');
        fs.mkdirSync(path.dirname(feature), { recursive: true });
        fs.writeFileSync(feature, 'Feature: simple\nScenario: works\n* match 1 == 1\n');
        const project = ProjectExecutionResolver.resolve({ type: 'feature', target: feature, buildTool: 'auto' }, root);
        assert.strictEqual(project.strategy, 'cli');
        assert.strictEqual(project.projectRoot, root);
    });

    test('finds the nearest Maven module from a nested feature', () => {
        const moduleRoot = path.join(root, 'services', 'orders');
        const feature = path.join(moduleRoot, 'src', 'test', 'java', 'orders', 'orders.feature');
        fs.mkdirSync(path.dirname(feature), { recursive: true });
        fs.writeFileSync(path.join(moduleRoot, 'pom.xml'), '<project/>');
        fs.writeFileSync(feature, 'Feature: orders');
        const project = ProjectExecutionResolver.resolve({ type: 'feature', target: feature, buildTool: 'auto' }, root);
        assert.strictEqual(project.strategy, 'maven');
        assert.strictEqual(project.projectRoot, moduleRoot);
    });

    test('rejects an explicit build tool when its build file is absent', () => {
        const feature = path.join(root, 'simple.feature');
        fs.writeFileSync(feature, 'Feature: simple');
        assert.throws(
            () => ProjectExecutionResolver.resolve({ type: 'feature', target: feature, buildTool: 'gradle' }, root),
            /No Gradle build file/
        );
    });

    test('rejects targets spanning independent build modules', () => {
        const first = path.join(root, 'first');
        const second = path.join(root, 'second');
        fs.mkdirSync(first, { recursive: true });
        fs.mkdirSync(second, { recursive: true });
        fs.writeFileSync(path.join(first, 'pom.xml'), '<project/>');
        fs.writeFileSync(path.join(second, 'pom.xml'), '<project/>');
        const firstFeature = path.join(first, 'first.feature');
        const secondFeature = path.join(second, 'second.feature');
        fs.writeFileSync(firstFeature, 'Feature: first');
        fs.writeFileSync(secondFeature, 'Feature: second');
        assert.throws(
            () => ProjectExecutionResolver.resolve({ type: 'features', target: [firstFeature, secondFeature], buildTool: 'auto' }, root),
            /different build modules/
        );
    });

    test('discovers the declared Java package for a custom runner', () => {
        const javaRoot = path.join(root, 'src', 'test', 'java', 'com', 'acme');
        fs.mkdirSync(javaRoot, { recursive: true });
        fs.writeFileSync(path.join(javaRoot, 'CustomRunner.java'), `package com.acme;
import com.intuit.karate.junit5.Karate;
class CustomRunner { @Karate.Test Karate tests() { return Karate.run("classpath:"); } }
`);
        assert.deepStrictEqual(ConfigDiscovery.findRunnerClasses(root), ['com.acme.CustomRunner']);
    });

    test('picks the runner that fits when several runners exist (petstore layout)', () => {
        const java = path.join(root, 'src', 'test', 'java', 'com', 'petstore', 'karate');
        fs.mkdirSync(java, { recursive: true });
        fs.writeFileSync(path.join(java, 'KarateRunnerTest.java'), `package com.petstore.karate;
import com.intuit.karate.junit5.Karate;
class KarateRunnerTest { @Karate.Test Karate all() { return Karate.run("classpath:features"); } }
`);
        fs.writeFileSync(path.join(java, 'VerifyMocksTest.java'), `package com.petstore.karate;
import com.intuit.karate.Runner;
class VerifyMocksTest { void run() { Runner.path("classpath:mocks").parallel(1); } }
`);
        const feature = path.join(root, 'src', 'test', 'resources', 'features', 'api.feature');
        fs.mkdirSync(path.dirname(feature), { recursive: true });
        fs.writeFileSync(feature, 'Feature: api');
        assert.strictEqual(ConfigDiscovery.getRunnerForFeature(root, feature), 'com.petstore.karate.KarateRunnerTest');
        // A feature outside any named folder still gets the better-named runner instead of an error.
        const other = path.join(root, 'elsewhere', 'x.feature');
        assert.strictEqual(ConfigDiscovery.getRunnerForFeature(root, other), 'com.petstore.karate.KarateRunnerTest');
        fs.writeFileSync(path.join(root, 'pom.xml'), '<project/>');
        const options: TestExecutionOptions = { type: 'feature', target: feature, buildTool: 'maven' };
        const project = ProjectExecutionResolver.resolve(options, root, {});
        const plan = BuildToolExecutor.buildMavenPlan(options, project, defaults, path.join(root, 'reports'));
        assert.ok(plan.args.includes('-Dtest=com.petstore.karate.KarateRunnerTest'));
    });

    test('a configured runnerClass always wins over discovery', () => {
        const java = path.join(root, 'src', 'test', 'java');
        fs.mkdirSync(java, { recursive: true });
        fs.writeFileSync(path.join(java, 'A.java'), 'class A { @Karate.Test Karate t() { return Karate.run("classpath:"); } }');
        fs.writeFileSync(path.join(java, 'B.java'), 'class B { @Karate.Test Karate t() { return Karate.run("classpath:"); } }');
        fs.writeFileSync(path.join(root, 'pom.xml'), '<project/>');
        const feature = path.join(java, 'x.feature');
        fs.writeFileSync(feature, 'Feature: x');
        const options: TestExecutionOptions = { type: 'feature', target: feature, buildTool: 'maven' };
        const project = ProjectExecutionResolver.resolve(options, root, { runnerClass: 'B' });
        assert.ok(BuildToolExecutor.buildMavenPlan(options, project, defaults, path.join(root, 'reports')).args.includes('-Dtest=B'));
        // Equal candidates no longer throw.
        const open = ProjectExecutionResolver.resolve(options, root, {});
        assert.doesNotThrow(() => BuildToolExecutor.buildMavenPlan(options, open, defaults, path.join(root, 'reports')));
    });

    test('preserves the exact scenario line including Windows-style drive prefixes', () => {
        const args = buildKarateArguments({
            type: 'scenario',
            target: 'C:\\work folder\\users.feature',
            scenarioLine: 27
        });
        assert.deepStrictEqual(args, ['C:\\work folder\\users.feature:27']);
        assert.strictEqual(scenarioLineFromEditorLine(26), 27);
    });

    test('falls back to CLI for an auto-discovered build without a Karate runner', () => {
        fs.writeFileSync(path.join(root, 'pom.xml'), '<project/>');
        const feature = path.join(root, 'simple.feature');
        fs.writeFileSync(feature, 'Feature: simple');
        const discovered = ProjectExecutionResolver.resolve({ type: 'feature', target: feature, buildTool: 'auto' }, root);
        const runnable = ProjectExecutionResolver.chooseRunnableStrategy(discovered, 'auto', 0);
        assert.strictEqual(runnable.strategy, 'cli');
    });

    test('builds Gradle tags, target, runner class, and method together', () => {
        fs.writeFileSync(path.join(root, 'build.gradle'), 'test { useJUnitPlatform() }');
        const options: TestExecutionOptions = { type: 'tags', target: path.join(root, 'features'), tags: ['smoke'], buildTool: 'gradle' };
        const project = ProjectExecutionResolver.resolve(options, root, { runnerClass: 'com.acme.Suite', runnerMethod: 'api' });
        const plan = BuildToolExecutor.buildGradlePlan(options, project, defaults, path.join(root, 'reports'));
        assert.deepStrictEqual(plan.args.slice(0, 3), ['test', '--tests', 'com.acme.Suite.api']);
        assert.ok(plan.args.some(arg => arg.startsWith('-Dkarate.options=') && arg.includes('--tags @smoke') && arg.includes('features')));
    });

    test('forwards the environment and configured properties to Gradle tests by name only', () => {
        fs.writeFileSync(path.join(root, 'build.gradle'), '');
        const options: TestExecutionOptions = { type: 'folder', target: root, buildTool: 'gradle', environment: 'qa' };
        const project = ProjectExecutionResolver.resolve(options, root, {});
        const settings = { ...defaults, systemProperties: { 'api.token': 's3cret', "it's": 'x' } };
        const script = BuildToolExecutor.buildGradlePlan(options, project, settings, path.join(root, 'reports')).initScript!.content;
        assert.ok(script.includes("['karate.options', 'karate.output.dir', 'api.token', 'it\\'s', 'karate.env'].each"), script);
        assert.ok(!script.includes('s3cret'), 'values stay out of the file');
        const none = BuildToolExecutor.buildGradlePlan({ ...options, environment: undefined }, project, defaults, path.join(root, 'reports'));
        assert.ok(!none.initScript!.content.includes('karate.env'));
    });

    test('builds Maven runner and karate.options overrides as single arguments', () => {
        fs.writeFileSync(path.join(root, 'pom.xml'), '<project/>');
        const feature = path.join(root, 'src', 'test', 'java', 'happy path.feature');
        const options: TestExecutionOptions = { type: 'scenario', target: feature, scenarioLine: 9, buildTool: 'maven' };
        const project = ProjectExecutionResolver.resolve(options, root, { runnerClass: 'com.acme.CustomRunner', runnerMethod: 'smoke' });
        const plan = BuildToolExecutor.buildMavenPlan(options, project, defaults, path.join(root, 'reports'));
        assert.ok(plan.args.includes('-Dtest=com.acme.CustomRunner#smoke'));
        assert.ok(plan.args.some(arg => arg.startsWith('-Dkarate.options=') && arg.includes('happy path.feature:9')));
    });

    test('reads Karate 2 Cucumber JSON reports and maps them back to the real feature file', () => {
        const featureFile = path.join(root, 'src', 'test', 'resources', 'features', 'pets.feature');
        fs.mkdirSync(path.dirname(featureFile), { recursive: true });
        fs.writeFileSync(featureFile, 'Feature: pets');
        const dir = path.join(root, 'build', 'karate-reports', 'cucumber-json');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'features.pets.json'), JSON.stringify([{
            id: 'pets', uri: 'features/pets.feature', name: 'Pet operations', keyword: 'Feature', line: 1,
            elements: [
                { id: 'a', name: 'ok', keyword: 'Scenario', line: 3, type: 'scenario', tags: [{ name: '@smoke' }], steps: [
                    { keyword: 'Given ', name: "path 'pet'", line: 4, result: { status: 'passed', duration: 2000000 } },
                    { keyword: 'Then ', name: 'status 200', line: 5, result: { status: 'passed', duration: 1000000 } }] },
                { id: 'b', name: 'bad', keyword: 'Scenario', line: 7, type: 'scenario', steps: [
                    { keyword: '* ', name: 'match 1 == 2', line: 8, result: { status: 'failed', duration: 500000, error_message: 'match failed' } },
                    { keyword: '* ', name: 'print 1', line: 9, result: { status: 'skipped', duration: 0 } }] }
            ]
        }]));
        const found = ResultParser.findCucumberJsonDirectory(root, 0);
        assert.strictEqual(found, dir);
        const result = ResultParser.parseCucumberJson(dir, root);
        assert.strictEqual(result.summary!.totalScenarios, 2);
        assert.strictEqual(result.summary!.passed, 1);
        assert.strictEqual(result.summary!.failed, 1);
        assert.strictEqual(result.status, 'failed');
        assert.strictEqual(result.features![0].absolutePath, featureFile);
        assert.strictEqual(result.features![0].scenarios[0].tags![0], '@smoke');
        assert.strictEqual(result.features![0].scenarios[1].error, 'match failed');
        assert.strictEqual(result.features![0].scenarios[0].duration, 3);
        assert.strictEqual(ResultParser.findCucumberJsonDirectory(root, Date.now() + 60_000), null, 'stale reports are ignored');
    });

    test('asks for Cucumber JSON next to HTML unless the user chose formats', () => {
        assert.deepStrictEqual(reportFormatArguments([]), ['-f', 'html,cucumber:json']);
        assert.deepStrictEqual(reportFormatArguments(['--format', 'junit:xml']), []);
        fs.writeFileSync(path.join(root, 'pom.xml'), '<project/>');
        const options: TestExecutionOptions = { type: 'feature', target: path.join(root, 'a.feature'), buildTool: 'maven' };
        const project = ProjectExecutionResolver.resolve(options, root, { runnerClass: 'com.acme.R' });
        const plan = BuildToolExecutor.buildMavenPlan(options, project, defaults, path.join(root, 'reports'));
        assert.ok(plan.args.some(arg => arg.startsWith('-Dkarate.options=') && arg.includes('-f html,cucumber:json')));
    });

    test('ignores stale reports and maps reported feature paths back to absolute files', () => {
        const reportDir = path.join(root, 'reports', 'karate-reports');
        fs.mkdirSync(reportDir, { recursive: true });
        const summaryPath = path.join(reportDir, 'karate-summary-json.txt');
        fs.writeFileSync(summaryPath, JSON.stringify({
            elapsedTime: 12,
            featureSummary: [{
                name: 'users',
                relativePath: 'features/users.feature',
                packageQualifiedName: 'features.users',
                passedCount: 1,
                failedCount: 0,
                skippedCount: 0
            }]
        }));
        const old = new Date(Date.now() - 60_000);
        fs.utimesSync(summaryPath, old, old);
        assert.strictEqual(ResultParser.findReportDirectory(path.join(root, 'reports'), Date.now()), null);
        fs.utimesSync(summaryPath, new Date(), new Date());
        assert.strictEqual(ResultParser.findReportDirectory(path.join(root, 'reports'), Date.now() - 1000), reportDir);
        const parsed = ResultParser.parseKarateSummary(summaryPath, root);
        assert.strictEqual(parsed.features![0].absolutePath, path.join(root, 'features', 'users.feature'));
    });

    test('Karate jar download helpers are strict', async () => {
        assert.ok(isSafeVersion('1.5.0.RC3') && isSafeVersion('2.0.0'));
        assert.ok(!isSafeVersion('../x') && !isSafeVersion('1.0/../../x') && !isSafeVersion(''));
        assert.match(KNOWN_JAR_SHA256['1.5.0.RC3'], /^[0-9a-f]{64}$/);
        assert.strictEqual(karateJarUrl('2.0.0'), 'https://github.com/karatelabs/karate/releases/download/v2.0.0/karate-2.0.0.jar');
        const dest = path.join(os.tmpdir(), `karate-dl-${Date.now()}.jar`);
        await assert.rejects(downloadVerified('http://example.com/a.jar', dest, undefined), /non-https/);
        assert.ok(!fs.existsSync(dest));
    });
});

suite('Opening a scenario from run results', () => {
    let root: string;
    let outside: string;
    const write = (file: string): string => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'Feature: f\n');
        return file;
    };
    setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-')); outside = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-out-')); });
    teardown(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); });
    const all = (...files: string[]) => async () => files;

    test('finds a feature reported relative to a nested build project', async () => {
        const file = write(path.join(root, 'services/cart/src/test/java/cart.feature'));
        assert.strictEqual(await resolveFeatureFile({ workspaceRoot: root, value: 'src/test/java/cart.feature', workingDirectories: ['services/cart'] }), file);
        assert.strictEqual(await resolveFeatureFile({ workspaceRoot: root, value: 'src/test/java/cart.feature', allFeatures: all(file) }), file, 'also without run history');
    });

    test('understands classpath and Karate 1.x dotted names', async () => {
        const classpath = write(path.join(root, 'src/test/resources/users/get.feature'));
        const dotted = write(path.join(root, 'src/test/test_linter.feature'));
        assert.strictEqual(await resolveFeatureFile({ workspaceRoot: root, value: 'classpath:users/get.feature' }), classpath);
        assert.strictEqual(await resolveFeatureFile({ workspaceRoot: root, value: 'src.test.test_linter' }), dotted);
        assert.strictEqual(await resolveFeatureFile({ workspaceRoot: root, value: classpath }), classpath, 'an absolute path inside the workspace');
    });

    test('refuses to guess between equal names or to leave the workspace', async () => {
        const a = write(path.join(root, 'a/x.feature'));
        const b = write(path.join(root, 'b/x.feature'));
        const stray = write(path.join(outside, 'secret.feature'));
        assert.strictEqual(await resolveFeatureFile({ workspaceRoot: root, value: 'x.feature', allFeatures: all(a, b) }), undefined);
        assert.strictEqual(await resolveFeatureFile({ workspaceRoot: root, value: stray, allFeatures: all(stray) }), undefined);
        assert.strictEqual(await resolveFeatureFile({ workspaceRoot: root, value: path.relative(root, stray) }), undefined);
        assert.strictEqual(await resolveFeatureFile({ workspaceRoot: root, value: 'missing.feature', allFeatures: all(a) }), undefined);
    });
});
