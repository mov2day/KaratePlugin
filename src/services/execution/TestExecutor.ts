import {classicResources, Reservation} from '../../core/ActionPolicy';
import { exampleHeader } from './ExampleProbe';
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { randomUUID } from 'crypto';
import { TestExecutionOptions, TestExecutionResult } from '../../types';
import { BuildToolExecutor } from './BuildToolExecutor';
import { KarateCliExecutor } from './KarateCliExecutor';
import { ResultParser } from './ResultParser';
import { logger, withoutRunLogs } from '../../utils/logger';
import { ProjectExecutionResolver } from './ProjectExecutionResolver';
import { readExecutionSettings } from './ExecutionSettings';
import { ProcessResult } from './ProcessRunner';
import { ConfigDiscovery } from './ConfigDiscovery';
import { karateV2Preflight } from './KarateV2Preflight';
import { RUN_BUNDLE_FILE, karateSupportsRecorder, planBuildToolRecorder } from '../recorder/RunRecorder';
import { attachRecordedTimings } from '../recorder/RecordedTiming';
import { readRunBundle } from '../recorder/RunBundle';
import { missingFromReport } from './ReportCompleteness';
import { UnreadableResults, invalidReport, missingReport } from './MissingReport';
import { pruneRecordings } from '../recorder/RunHistory';

/**
 * Main orchestrator for Karate test execution
 * Coordinates different execution modes and parsers
 */
export class TestExecutor {
    static readonly evidenceTrace: string[] = [];
    static traceEvidence(stage: string) {
        this.evidenceTrace.push(stage);
        if (this.evidenceTrace.length > 64) this.evidenceTrace.shift();
    }
    private static observer?: (options:TestExecutionOptions,properties:Record<string,string>) =>
        ReturnType<typeof import('../RunLedger').captureRun>;
    static observe(observer:NonNullable<typeof TestExecutor.observer>){
        TestExecutor.observer=observer;
        return {dispose(){if(TestExecutor.observer===observer)TestExecutor.observer=undefined;}};
    }
    constructor(private extensionPath: string) { }

    /**
     * Execute Karate tests based on options
     */
    async execute(
        options: TestExecutionOptions,
        cancellationToken?: vscode.CancellationToken,
        runtimeSystemProperties: Record<string, string> = {},
        exactExample = false,
        preserveInterrupted = false,
        bindings?: NodeJS.ProcessEnv,
        batch?: Pick<Reservation, "ids" | "target">
    ): Promise<TestExecutionResult> {
        if (vscode.workspace.isTrusted === false) { throw Error('Workspace trust is required to run Karate'); }
        if (cancellationToken?.isCancellationRequested) { throw new vscode.CancellationError(); }
        options = structuredClone(options);
        runtimeSystemProperties = {...runtimeSystemProperties};
        const ids = Array.isArray(options.target) ? options.target : [options.target];
        return classicResources.use({
            kind: 'execution', target: batch?.target || options.workingDirectory || options.type,
            ids: batch?.ids ?? [...new Set(ids.map(id => id || options.type))], paths: []
        }, async () => {
            let capture: Awaited<ReturnType<typeof import('../RunLedger').captureRun>>;
            if (!batch && TestExecutor.observer) {
                try {
                    capture = await TestExecutor.observer(options, runtimeSystemProperties);
                    TestExecutor.traceEvidence(capture ? 'captured' : 'unsupported root');
                }
                catch (error) { TestExecutor.traceEvidence('capture failed ' + (error instanceof Error ? error.name : 'unknown')); logger.warn('Quality evidence unavailable. Check the project index, saved dependencies and gate settings.'); }
            }
            if (vscode.workspace.isTrusted === false) { throw Error('Workspace trust changed before launch'); }
            if (cancellationToken?.isCancellationRequested) { throw new vscode.CancellationError(); }
            const result = await withoutRunLogs(() => this.executeReserved(options, cancellationToken, runtimeSystemProperties,
                exactExample, preserveInterrupted || !!capture, bindings, capture?.reviewed));
            logger.info('Karate execution ' + result.status + ' · ' + result.summary.totalScenarios + ' scenarios');
            if (capture) {
                try { await capture.finish(result, !!cancellationToken?.isCancellationRequested); TestExecutor.traceEvidence("saved"); }
                catch (error) { TestExecutor.traceEvidence('save failed ' + (error instanceof Error ? error.name : 'unknown')); logger.warn('Quality history unavailable. Original run results preserved.'); }
            }
            if (!preserveInterrupted && cancellationToken?.isCancellationRequested) { throw new vscode.CancellationError(); }
            return result;
        });
    }

    private async executeReserved(
        options: TestExecutionOptions,
        cancellationToken?: vscode.CancellationToken,
        runtimeSystemProperties: Record<string, string> = {},
        exactExample = false,
        preserveInterrupted = false,
        bindings?: NodeJS.ProcessEnv,
        reviewed = new Map<string,string>()
    ): Promise<TestExecutionResult> {
        let interrupted: (() => TestExecutionResult) | undefined;
        const executionId = this.generateExecutionId();
        const startTime = Date.now();

        logger.info(`Starting test execution: ${executionId}`);
        logger.info(`Execution type: ${options.type}`);
        logger.info(`Target: ${JSON.stringify(options.target)}`);
        logger.info(`Build tool: ${options.buildTool}`);

        try {
            const workspaceRoot = options.workingDirectory || this.getWorkspaceRoot(options);
            if (!workspaceRoot) {
                throw new Error('No workspace folder found. Please open a workspace.');
            }
            const settings = readExecutionSettings(this.getSettingsScope(options, workspaceRoot));
            settings.systemProperties = { ...settings.systemProperties, ...runtimeSystemProperties };
            let project = ProjectExecutionResolver.resolve(options, workspaceRoot, settings);
            const requestedStrategy = options.buildTool || settings.defaultBuildTool || 'auto';
            const runnerCount = project.strategy === 'cli' ? 0 : ConfigDiscovery.findRunnerClasses(project.projectRoot).length;
            const runnableProject = ProjectExecutionResolver.chooseRunnableStrategy(project, requestedStrategy, runnerCount);
            if (project.strategy !== runnableProject.strategy) {
                logger.info(`No Karate Java runner found in ${project.projectRoot}; using standalone CLI.`);
            }
            project = runnableProject;
            if (project.strategy === 'cli') {
                const jar = KarateCliExecutor.resolveJar(this.extensionPath, settings, project.projectRoot);
                const texts: string[] = [];
                const collect = (candidate: string): void => {
                    try { if (fs.statSync(candidate).isFile()) {texts.push(fs.readFileSync(candidate, 'utf8'));} } catch { /* optional input */ }
                };
                if (typeof options.target === 'string') {collect(options.target);}
                for (const name of ['karate-config.js', 'karate-config-dev.js', 'karate-config-staging.js']) {collect(path.join(project.projectRoot, name));}
                const blocked = karateV2Preflight(jar.version, jar.bundled, texts);
                if (blocked) {throw new Error(blocked);}
            }
            if (exactExample && project.strategy !== 'cli') {
                throw Error('Select the standalone CLI to verify exact example selection. No build runner was launched.');
            }
            if (bindings && (project.strategy !== 'cli' || settings.recordRuns ||
                Object.keys(bindings).some(name=>!/^KARATE_SECRET_[A-Z0-9_]{1,60}$/.test(name)))) {
                throw Error('Invalid local secret target');
            }

            for (const target of Array.isArray(options.target)?options.target:[options.target]) {
                const file=path.resolve(workspaceRoot,target);
                if(!reviewed.has(file)&&file.endsWith('.feature')&&fs.existsSync(file)&&fs.statSync(file).isFile()&&fs.statSync(file).size<=5000000)
                    {reviewed.set(file,fs.readFileSync(file,'utf8'));}
            }
            for(const [file,text] of reviewed){
                if(fs.readFileSync(file,'utf8')!==text){throw Error('Feature changed since selection');}
            }
            const rowFile = exactExample && typeof options.target === 'string' ? path.resolve(options.target) : undefined;
            const source = rowFile ? fs.readFileSync(rowFile, 'utf8') : '';
            const header = exactExample ? exampleHeader(source, options.scenarioLine ?? 0) : undefined;
            const resolvedOptions: TestExecutionOptions = {
                ...options,
                buildTool: project.strategy,
                workingDirectory: project.projectRoot,
                runnerClass: project.runnerClass,
                runnerMethod: project.runnerMethod,
                configDir: project.configDir
            };
            const outputDirectory = path.join(project.projectRoot, 'target', 'karate-plugin-runs', executionId);
            fs.mkdirSync(outputDirectory, { recursive: true });
            if (preserveInterrupted) {
                interrupted = () => {
                    const result = this.createErrorResult(executionId, startTime, resolvedOptions, 'Execution interrupted');
                    try {
                        // Never fall back to shared build directories or infer an unverified example row.
                        const dir = ResultParser.findCucumberJsonDirectory(outputDirectory, startTime);
                        if (dir && !exactExample) {
                            const partial = ResultParser.parseCucumberJson(dir, project.projectRoot, true,reviewed);
                            result.features = partial.features;
                            result.summary = partial.summary;
                        }
                    } catch { /* A missing or unreadable report cannot supply observations. */ }
                    return result;
                };
            }
            let processResult: ProcessResult;
            let recordingSkipped: string | undefined;
            if (project.strategy === 'cli') {
                const cli = await KarateCliExecutor.execute(resolvedOptions, this.extensionPath, project, settings, outputDirectory, cancellationToken, exactExample, bindings);
                processResult = cli;
                recordingSkipped = cli.recordingSkipped;
            } else {
                const plan = project.strategy === 'maven'
                    ? BuildToolExecutor.buildMavenPlan(resolvedOptions, project, settings, outputDirectory)
                    : BuildToolExecutor.buildGradlePlan(resolvedOptions, project, settings, outputDirectory);
                const recorder = planBuildToolRecorder({
                    enabled: settings.recordRuns,
                    tool: project.strategy as 'maven' | 'gradle',
                    extensionPath: this.extensionPath,
                    projectRoot: project.projectRoot,
                    outputDirectory
                });
                if (recorder.skipReason && settings.recordRuns) {
                    logger.warn(`Run not recorded: ${recorder.skipReason}`);
                    recordingSkipped = recorder.skipReason;
                }
                if (plan.initScript) { fs.writeFileSync(plan.initScript.path, plan.initScript.content); }
                if (recorder.initScript) { fs.writeFileSync(recorder.initScript.path, recorder.initScript.content); }
                plan.args.push(...recorder.args);
                processResult = await BuildToolExecutor.execute(plan, cancellationToken);
            }

            // The recording is written by the test JVM itself, so it stays useful when the results cannot be read.
            const bundlePath = path.join(outputDirectory, RUN_BUNDLE_FILE);
            const bundle = readRunBundle(bundlePath);
            const withRecording = (result: TestExecutionResult): TestExecutionResult => {
                result.recordingSkipped = recordingSkipped;
                if (bundle) {
                    result.recording = bundlePath;
                    pruneRecordings(path.dirname(outputDirectory), settings.keepRecordings);
                }
                return result;
            };
            const fail = (message: string): TestExecutionResult =>
                withRecording(this.createErrorResult(executionId, startTime, resolvedOptions, message));
            const unread = (report: UnreadableResults, output = ''): TestExecutionResult =>
                ({ ...fail(report.details + output), errorSummary: report.summary });

            let parsedResult: TestExecutionResult;
            try {
                let reportDir = ResultParser.findReportDirectory(outputDirectory, startTime);
                if (!reportDir && project.strategy !== 'cli') {
                    // Custom runners may choose their own output directory or a Gradle
                    // build may not forward karate.output.dir. Accept only a report
                    // created after this process began, never an older workspace report.
                    reportDir = ResultParser.findReportDirectory(project.projectRoot, startTime);
                }
                logger.info(`Report directory found: ${reportDir}`);

                if (reportDir) {
                    const summaryFile = ResultParser.findSummaryFile(reportDir);
                    logger.info(`Summary file: ${summaryFile}`);
                    if (!summaryFile) {
                        logger.warn('Report directory found but karate-summary.json is missing');
                        return fail('Summary file not found in this execution report directory');
                    }
                    parsedResult = ResultParser.parseKarateSummary(summaryFile, project.projectRoot);
                } else {
                    // Karate 2 writes Cucumber JSON (we ask for it with -f cucumber:json) instead of the Karate 1 summary file.
                    const cucumberDir = ResultParser.findCucumberJsonDirectory(outputDirectory, startTime)
                        ?? (project.strategy !== 'cli' ? ResultParser.findCucumberJsonDirectory(project.projectRoot, startTime) : null);
                    if (!cucumberDir) {
                        const tail = this.outputTail(processResult.output);
                        return unread(missingReport(project.strategy, processResult.exitCode, bundle), tail && `\n\nLast lines of output:${tail}`);
                    }
                    logger.info(`Cucumber JSON report directory: ${cucumberDir}`);
                    parsedResult = ResultParser.parseCucumberJson(cucumberDir, project.projectRoot,false,reviewed);
                    const missing = missingFromReport(parsedResult, cucumberDir, startTime, bundle,
                        project.strategy !== 'cli' && ['features', 'folder', 'tags'].includes(options.type));
                    if (missing) {
                        return unread(invalidReport([missing, ...ResultParser.knownResults(parsedResult.features)].join('\n'), bundle));
                    }
                }
            } catch (error) {
                logger.error('Could not read the Karate report', error as Error);
                return unread(invalidReport((error as Error).message, bundle));
            }
            if (parsedResult.summary!.totalScenarios === 0) {
                return fail('No scenarios matched the selected feature, line, folder, or tags.');
            }
            if (!processResult.success && parsedResult.status === 'success') {
                return fail(`The ${project.strategy} process failed even though its report contained no failed scenario.${this.outputTail(processResult.output)}`);
            }

            if (exactExample) {
                const feature = parsedResult.features?.[0];
                const scenario = feature?.scenarios[0];
                if (!rowFile || !options.scenarioLine || !scenario || !feature?.absolutePath ||
                    parsedResult.features?.length !== 1 || feature.scenarios.length !== 1 ||
                    parsedResult.summary!.totalScenarios !== 1 ||
                    (scenario.line !== options.scenarioLine && scenario.line !== header) ||
                    fs.realpathSync(feature.absolutePath) !== fs.realpathSync(rowFile) ||
                    fs.readFileSync(rowFile, 'utf8') !== source) {
                    return fail('The example report could not be matched to the reviewed row.');
                }
                scenario.line = options.scenarioLine;
            }

            if (bundle) {attachRecordedTimings(parsedResult, bundle, reviewed);}
            // Build final result
            const duration = Date.now() - startTime;
            const result: TestExecutionResult = {
                id: executionId,
                timestamp: startTime,
                options: resolvedOptions,
                summary: parsedResult.summary!,
                features: parsedResult.features!,
                duration,
                status: parsedResult.status!,
                ...(parsedResult.error ? {error:parsedResult.error} : {})
            };
            withRecording(result);
            if (!bundle && !settings.recordRuns) {
                result.recordingNotSetUp = true;
            } else if (!bundle && project.strategy === 'cli') {
                const jar = KarateCliExecutor.resolveJar(this.extensionPath, settings, project.projectRoot);
                if (jar.bundled && !karateSupportsRecorder(jar.version)) {
                    result.recordingNotSetUp = true;
                }
            }

            logger.info(`Test execution completed: ${result.status}`);
            logger.info(`Summary: ${result.summary.passed} passed, ${result.summary.failed} failed, ${result.summary.skipped} skipped`);

            return result;

        } catch (error) {
            if (interrupted && cancellationToken?.isCancellationRequested) return interrupted();
            if (error instanceof vscode.CancellationError) throw error;
            logger.error('Test execution failed', error as Error);

            // Provide more specific error messages
            let errorMessage = (error as Error).message;

            if (errorMessage.includes('ENOENT') && errorMessage.includes('java')) {
                errorMessage = 'Java is not installed or not in PATH. Please install Java 8+ to run Karate tests.';
                vscode.window.showErrorMessage(errorMessage, 'Learn More').then(selection => {
                    if (selection === 'Learn More') {
                        vscode.env.openExternal(vscode.Uri.parse('https://www.java.com/en/download/'));
                    }
                });
            } else if (errorMessage.includes('No workspace folder')) {
                vscode.window.showErrorMessage(errorMessage);
            } else if (errorMessage.includes('cancelled')) {
                vscode.window.showInformationMessage('Test execution cancelled by user');
            } else if (errorMessage.includes('download')) {
                // JAR download error - already shown in KarateCliExecutor
            } else {
                // Generic error
                vscode.window.showErrorMessage(`Test execution failed: ${errorMessage}`, 'View Logs').then(selection => {
                    if (selection === 'View Logs') {
                        logger.show();
                    }
                });
            }

            return this.createErrorResult(
                executionId,
                startTime,
                options,
                errorMessage
            );
        }
    }

    /**
     * Generate unique execution ID
     */
    private generateExecutionId(): string {
        // Run IDs become entity filenames in .karate-test-management/runs.
        // UUIDs avoid same-name collisions across offline Git branches.
        return randomUUID();
    }

    /**
     * Get workspace root directory
     */
    private getWorkspaceRoot(options?: TestExecutionOptions): string | undefined {
        const target = options && (Array.isArray(options.target) ? options.target[0] : options.target);
        if (target) {
            const legacyPath = target.replace(/:(\d+)$/, '');
            const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(legacyPath));
            if (folder) return folder.uri.fsPath;
        }
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (workspaceFolders && workspaceFolders.length > 0) {
            return workspaceFolders[0].uri.fsPath;
        }
        return undefined;
    }

    private getSettingsScope(options: TestExecutionOptions, workspaceRoot: string): string {
        const target = Array.isArray(options.target) ? options.target[0] : options.target;
        return target ? target.replace(/:(\d+)$/, '') : workspaceRoot;
    }

    private outputTail(output: string): string {
        const lines = output.trim().split(/\r?\n/).filter(Boolean).slice(-12);
        return lines.length ? `\n${lines.join('\n')}` : '';
    }

    /**
     * Create an error result
     */
    private createErrorResult(
        id: string,
        timestamp: number,
        options: TestExecutionOptions,
        error: string
    ): TestExecutionResult {
        return {
            id,
            timestamp,
            options,
            summary: {
                totalFeatures: 0,
                totalScenarios: 0,
                passed: 0,
                failed: 0,
                skipped: 0,
                passPercentage: 0,
                executionTime: '0s'
            },
            features: [],
            duration: Date.now() - timestamp,
            status: 'error',
            error
        };
    }

    /**
     * Validate execution options
     */
    static validateOptions(options: TestExecutionOptions): { valid: boolean; error?: string } {
        if (!options.type) {
            return { valid: false, error: 'Execution type is required' };
        }

        if (!options.target) {
            return { valid: false, error: 'Target is required' };
        }

        if (options.type === 'tags' && (!options.tags || options.tags.length === 0)) {
            return { valid: false, error: 'Tags are required for tag-based execution' };
        }

        return { valid: true };
    }
}
