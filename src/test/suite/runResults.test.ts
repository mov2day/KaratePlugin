import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { deflateRawSync } from 'zlib';
import { BuildToolExecutor, CommandPlan } from '../../services/execution/BuildToolExecutor';
import * as ExecutionSettings from '../../services/execution/ExecutionSettings';
import { KarateCliExecutor } from '../../services/execution/KarateCliExecutor';
import { readKarateJarVersion } from '../../services/execution/KarateJarVersion';
import { ProcessResult, ProcessRunner } from '../../services/execution/ProcessRunner';
import { TestExecutor } from '../../services/execution/TestExecutor';
import { RUN_BUNDLE_FILE } from '../../services/recorder/RunRecorder';
import { TestExecutionResult } from '../../types';

/** A minimal zip: names and contents only, which is all the version reader looks at (checksums are left zero). */
function zip(entries: Record<string, string>, deflate = true): Buffer {
    const local: Buffer[] = [];
    const directory: Buffer[] = [];
    let offset = 0;
    for (const [name, text] of Object.entries(entries)) {
        const data = deflate ? deflateRawSync(Buffer.from(text)) : Buffer.from(text);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50, 0);
        header.writeUInt16LE(deflate ? 8 : 0, 8);
        header.writeUInt32LE(data.length, 18);
        header.writeUInt16LE(name.length, 26);
        const record = Buffer.alloc(46);
        record.writeUInt32LE(0x02014b50, 0);
        record.writeUInt16LE(deflate ? 8 : 0, 10);
        record.writeUInt32LE(data.length, 20);
        record.writeUInt16LE(name.length, 28);
        record.writeUInt32LE(offset, 42);
        local.push(header, Buffer.from(name), data);
        directory.push(record, Buffer.from(name));
        offset += 30 + name.length + data.length;
    }
    const size = directory.reduce((sum, part) => sum + part.length, 0);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt32LE(size, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...local, ...directory, end]);
}

const karateJar = (version: string): Buffer => zip({ 'karate-meta.properties': `karate.version=${version}\n` });

const bundleJson = (passed = 1, failed = 0): string => JSON.stringify({
    schema: 'karate-run-bundle/1', karateVersion: '2.1.4', complete: true, summary: { scenariosPassed: passed, scenariosFailed: failed }, runtimes: []
});

/** karate-summary.html as Karate 2 writes it: the counts are embedded as JSON. */
const summaryHtml = (scenarios: number, failed: number, files: string[]): string => `<html><script id="karate-data" type="application/json">${JSON.stringify({
    summary: { scenario_count: scenarios, scenario_failed: failed },
    features: files.map(fileName => ({ fileName, relativePath: `${fileName}.feature`, scenarioCount: 1 }))
})}</script></html>`;

const cucumber = (status: 'passed' | 'failed'): string => JSON.stringify([{
    uri: 'a.feature', name: 'a', elements: [{
        name: 'one', line: 2, type: 'scenario',
        steps: [{ keyword: '* ', name: 'match 1 == 1', line: 3, result: { status, duration: 1, error_message: status === 'failed' ? 'match failed' : undefined } }]
    }]
}]);

suite('Run results and jar detection', () => {
    let root: string;
    let extension: string;
    let feature: string;
    let overrides: Partial<ExecutionSettings.ExecutionRuntimeSettings>;
    const readSettings = ExecutionSettings.readExecutionSettings;
    const buildExecute = BuildToolExecutor.execute;
    const processRun = ProcessRunner.run;
    const javaVersion = KarateCliExecutor.javaMajorVersion;
    const write = (file: string, content: string | Buffer): string => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
        return file;
    };

    setup(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'karate-results-'));
        extension = path.join(root, 'extension');
        write(path.join(extension, 'resources', 'workbench', 'host', 'KarateRecorderListener.class'), '');
        write(path.join(extension, 'resources', 'workbench', 'boot', 'karate-boot.js'), '');
        feature = write(path.join(root, 'project', 'a.feature'), 'Feature: a\nScenario: one\n* match 1 == 1\n');
        overrides = { recordRuns: true };
        const base = readSettings(root);
        Object.assign(ExecutionSettings, { readExecutionSettings: () => ({ ...base, systemProperties: {}, ...overrides }) });
    });

    teardown(() => {
        Object.assign(ExecutionSettings, { readExecutionSettings: readSettings });
        BuildToolExecutor.execute = buildExecute;
        ProcessRunner.run = processRun;
        KarateCliExecutor.javaMajorVersion = javaVersion;
        fs.rmSync(root, { recursive: true, force: true });
    });

    suite('Karate jar version', () => {
        test('comes from the jar, deflated or stored, with the Maven metadata as a fallback', () => {
            const at = (content: Buffer): string | undefined => readKarateJarVersion(write(path.join(root, 'x.jar'), content));
            assert.strictEqual(at(karateJar('2.1.4')), '2.1.4');
            assert.strictEqual(at(zip({ 'karate-meta.properties': 'karate.version=1.5.0.RC3\n' }, false)), '1.5.0.RC3');
            assert.strictEqual(at(zip({ 'META-INF/maven/io.karatelabs/karate-core/pom.properties': '#x\nartifactId=karate-core\nversion=2.2.0\n' })), '2.2.0');
            assert.strictEqual(at(zip({ 'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\n' })), undefined);
            assert.strictEqual(at(Buffer.from('not a zip')), undefined);
            assert.strictEqual(readKarateJarVersion(path.join(root, 'missing.jar')), undefined);
        });

        const runJar = async (name: string, content: Buffer): Promise<{ result: TestExecutionResult; args: string[] }> => {
            const jar = write(path.join(root, 'jars', name), content);
            overrides = { recordRuns: overrides.recordRuns, jarPath: jar, karateVersion: '2.1.4' };
            let args: string[] = [];
            KarateCliExecutor.javaMajorVersion = async () => 21;
            ProcessRunner.run = async (_executable, given): Promise<ProcessResult> => {
                args = given;
                const output = given[given.indexOf('--output') + 1];
                write(path.join(output, 'karate-reports', 'cucumber-json', 'a.json'), cucumber('passed'));
                if (given.includes('--listener')) { write(path.join(output, RUN_BUNDLE_FILE), bundleJson()); }
                return { success: true, output: '', exitCode: 0 };
            };
            const result = await new TestExecutor(extension).execute({ type: 'feature', target: feature, buildTool: 'cli', workingDirectory: path.dirname(feature) });
            return { result, args };
        };

        test('cancellation keeps only completed observations in this run and never reports success', async () => {
            overrides = { recordRuns: false, jarPath: write(path.join(root, 'karate.jar'), karateJar('2.1.4')) };
            KarateCliExecutor.javaMajorVersion = async () => 21;
            const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
            ProcessRunner.run = async (_executable, args) => {
                const dir = path.join(args[args.indexOf('--output') + 1], 'cucumber-json');
                write(path.join(dir, 'a.json'), cucumber('failed'));
                write(path.join(dir, 'b.json'), '{');
                write(path.join(dir, 'c.json'), JSON.stringify([{uri:'c.feature',elements:[{line:2,steps:[{}]}]}]));
                token.isCancellationRequested = true;
                throw Error('Interrupted');
            };
            const result = await new TestExecutor(extension).execute({
                type: 'feature', target: feature, buildTool: 'cli', workingDirectory: path.dirname(feature)
            }, token, {}, false, true);
            assert.strictEqual(result.status, 'error');
            assert.strictEqual(result.summary.totalScenarios, 1);
            assert.strictEqual(result.summary.failed, 1);
            assert.strictEqual(result.features[0].scenarios[0].line, 2);
        });

        test('records byte-identical jars under a versioned and a generic name', async () => {
            const content = karateJar('2.1.4');
            for (const name of ['karate-2.1.4.jar', 'karate.jar']) {
                const { result, args } = await runJar(name, content);
                assert.strictEqual(result.status, 'success', result.error);
                assert.ok(args.includes('--listener'), name);
                assert.ok(result.recording && fs.existsSync(result.recording), name);
                assert.strictEqual(result.recordingSkipped, undefined, name);
            }
        });

        test('says why an unsupported or unidentifiable jar is not recorded, whatever its name', async () => {
            const old = await runJar('karate-2.1.4.jar', karateJar('1.5.0.RC3'));
            assert.ok(!old.args.includes('--listener'));
            assert.match(old.result.recordingSkipped ?? '', /is Karate 1\.5\.0\.RC3/);
            const unknown = await runJar('karate-2.1.4.jar', zip({ 'other.txt': 'x' }));
            assert.ok(!unknown.args.includes('--listener'));
            assert.match(unknown.result.recordingSkipped ?? '', /could not be determined/);
        });

        test('stays opt-in', async () => {
            overrides = { recordRuns: false };
            for (const content of [karateJar('2.1.4'), karateJar('1.5.0.RC3')]) {
                const { result, args } = await runJar('karate.jar', content);
                assert.ok(!args.includes('--listener'));
                assert.strictEqual(result.recording, undefined);
                assert.strictEqual(result.recordingSkipped, undefined);
            }
        });
    });

    for (const tool of ['gradle', 'maven'] as const) {
        suite(`${tool} results`, () => {
            const run = async (exitCode: number, files: { report?: string; broken?: string; bundle?: string; summary?: string }): Promise<TestExecutionResult> => {
                const project = path.dirname(feature);
                write(path.join(project, tool === 'gradle' ? 'build.gradle' : 'pom.xml'), '');
                write(path.join(project, 'src', 'test', 'java', 'R.java'), 'class R { @Karate.Test Karate t() { return Karate.run("classpath:"); } }');
                BuildToolExecutor.execute = async (plan: CommandPlan): Promise<ProcessResult> => {
                    // Gradle gets Karate's settings forwarded whether or not the run is recorded.
                    assert.strictEqual(plan.args.includes('--init-script'), tool === 'gradle');
                    if (plan.initScript) { assert.match(fs.readFileSync(plan.initScript.path, 'utf8'), /karate\.output\.dir/); }
                    const output = plan.args.find(arg => arg.startsWith('-Dkarate.output.dir='))!.split('=')[1];
                    // Plain Gradle: HTML in the default folder, nothing machine-readable.
                    write(path.join(project, 'build', 'karate-reports', 'karate-summary.html'), '<html/>');
                    if (files.report) { write(path.join(output, 'cucumber-json', 'a.json'), files.report); }
                    if (files.broken !== undefined) { write(path.join(output, 'cucumber-json', 'b.json'), files.broken); }
                    if (files.summary) { write(path.join(output, 'karate-summary.html'), files.summary); }
                    if (files.bundle !== undefined) { write(path.join(output, RUN_BUNDLE_FILE), files.bundle); }
                    return { success: exitCode === 0, output: 'BUILD OUTPUT', exitCode };
                };
                return new TestExecutor(extension).execute({ type: 'feature', target: feature, buildTool: tool, workingDirectory: project });
            };

            test('keeps a complete recording when there is no Cucumber JSON, without calling it a pass', async () => {
                const result = await run(0, { bundle: bundleJson() });
                assert.strictEqual(result.status, 'error');
                assert.strictEqual(result.summary.passed, 0);
                assert.match(result.error ?? '', /Test results could not be read\..*\n\n.*does not mean a test failed.*\n\nRun recording: complete/s);
                assert.strictEqual(/build\.gradle/.test(result.error ?? ''), tool === 'gradle');
                assert.ok(result.recording?.endsWith(RUN_BUNDLE_FILE));
                assert.ok(result.errorSummary && !result.errorSummary.includes('\n') && result.errorSummary.length < 200);
            });

            test('links no recording when there is no Cucumber JSON and no valid bundle', async () => {
                for (const bundle of [undefined, '{"schema":']) {
                    for (const exitCode of [0, 1]) {
                        const result = await run(exitCode, { bundle });
                        assert.strictEqual(result.status, 'error');
                        assert.match(result.error ?? '', new RegExp(`could not be read.*${tool} exit ${exitCode}.*BUILD OUTPUT`, 's'));
                        assert.doesNotMatch(result.error ?? '', /Run recording/);
                        assert.strictEqual(result.recording, undefined);
                    }
                }
            });

            test('keeps the recording when the report cannot be parsed', async () => {
                const result = await run(0, { report: 'not json', bundle: bundleJson() });
                assert.strictEqual(result.status, 'error');
                assert.match(result.error ?? '', /could not be read\..*Cucumber JSON is not valid in 1 file\(s\): a\.json/s);
                assert.ok(result.recording);
            });

            test('gives no totals when one of several report files is damaged', async () => {
                for (const broken of ['not json', cucumber('passed').slice(0, 40), '{}', '[]', '']) {
                    for (const status of ['passed', 'failed'] as const) {
                        const result = await run(0, { report: cucumber(status), broken, bundle: bundleJson() });
                        assert.deepStrictEqual([result.status, result.summary.totalScenarios], ['error', 0], broken);
                        assert.match(result.error ?? '', /not valid in 1 file\(s\): b\.json.*only part of the run/s);
                        assert.strictEqual(/Failed: a - one/.test(result.error ?? ''), status === 'failed');
                        assert.ok(result.recording);
                    }
                }
            });

            test('is not a pass when a report file is missing, by Karate\'s own summary', async () => {
                overrides = { recordRuns: false };
                const result = await run(0, { report: cucumber('passed'), summary: summaryHtml(2, 0, ['a', 'gone']) });
                assert.deepStrictEqual([result.status, result.summary.totalScenarios], ['error', 0]);
                assert.match(result.error ?? '', /HTML summary lists 2 scenarios \(0 failed\).*holds 1.*No report file for: gone\.feature\n.*1 passed and 0 failed/s);
            });

            test('is not a pass when the recording lists more than the report', async () => {
                for (const bundle of [bundleJson(66), bundleJson(0, 1)]) {
                    const result = await run(0, { report: cucumber('passed'), bundle });
                    assert.strictEqual(result.status, 'error');
                    assert.match(result.error ?? '', /report is incomplete: the run recording lists/);
                    assert.ok(result.recording);
                }
            });

            test('accepts a report that holds everything the summary and recording list, or more', async () => {
                for (const summary of [summaryHtml(1, 0, ['a']), summaryHtml(0, 0, []), '<html/>']) {
                    const result = await run(0, { report: cucumber('passed'), summary, bundle: bundleJson(0) });
                    assert.strictEqual(result.status, 'success', result.error);
                }
            });

            test('works the same with recording off', async () => {
                overrides = { recordRuns: false };
                const result = await run(0, { report: cucumber('passed') });
                assert.deepStrictEqual([result.status, result.summary.passed, result.recording], ['success', 1, undefined], result.error);
            });

            test('reports passing and failing scenarios from Cucumber JSON', async () => {
                const passed = await run(0, { report: cucumber('passed'), bundle: bundleJson() });
                assert.deepStrictEqual([passed.status, passed.summary.passed, passed.summary.failed], ['success', 1, 0], passed.error);
                assert.ok(passed.recording);
                const failed = await run(1, { report: cucumber('failed') });
                assert.deepStrictEqual([failed.status, failed.summary.passed, failed.summary.failed], ['failed', 0, 1], failed.error);
                assert.strictEqual(failed.features[0].scenarios[0].error, 'match failed');
            });
        });
    }
});

suite('Selective execution log isolation', () => {
    test('private streams, exception stacks and split payload chunks stay out of concurrent logs', async () => {
        const { logger, withoutRunLogs } = await import('../../utils/logger');
        const hidden = withoutRunLogs(async () => {
            await Promise.resolve();
            logger.info('{"nested":{"authorization":"PRIVATE_JSON"}}');
            logger.info('<account>PRIVATE_XML</account>');
            logger.info('Set-Cookie: id=PRIVATE_COOKIE');
            logger.info('Content-Disposition: form-data');
            logger.info('PRIVATE_MULTIPART');
            logger.error('PRIVATE_ERROR', new Error('PRIVATE_STACK'));
        });
        logger.info('public control message');
        await hidden;
        const log = logger.getRecentLines().join('\n');
        assert.match(log, /public control message/);
        assert.doesNotMatch(log, /PRIVATE_/);
    });
});
