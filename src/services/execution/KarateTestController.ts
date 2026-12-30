import { scenarioManifest } from '../../core/ScenarioManifest';
import { parseFeature } from '../../generation/quality/FeatureParser';
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { TestExecutor } from './TestExecutor';
import { logger } from '../../utils/logger';
import { ZephyrScalePublisher } from '../zephyr/ZephyrScalePublisher';
import { readExecutionSettings } from './ExecutionSettings';
import { TestHistoryService } from './TestHistoryService';
import { scenarioLineFromEditorLine } from './ExecutionArguments';

/**
 * VS Code Test Controller for Karate feature files
 * Integrates with the native Testing sidebar
 */
export class KarateTestController {
    private controller: vscode.TestController;
    private testExecutor: TestExecutor;
    private zephyrPublisher: ZephyrScalePublisher;
    private fileWatcher: vscode.FileSystemWatcher;

    private initialScan: Promise<void>;
    private readonly reportedSkips = new Set<string>();

    constructor(
        context: vscode.ExtensionContext,
        testExecutor: TestExecutor
    ) {
        this.testExecutor = testExecutor;
        this.zephyrPublisher = new ZephyrScalePublisher(context);

        // Create test controller
        this.controller = vscode.tests.createTestController(
            'karateTestController',
            'Karate Tests'
        );
        context.subscriptions.push(this.controller);

        // Set up run profile
        const runProfile = this.controller.createRunProfile(
            'Run',
            vscode.TestRunProfileKind.Run,
            (request, token) => this.runTests(request, token),
            true
        );
        context.subscriptions.push(runProfile);

        // Watch for feature file changes
        this.fileWatcher = vscode.workspace.createFileSystemWatcher('**/*.feature');
        this.fileWatcher.onDidCreate(uri => this.addFeatureFile(uri));
        this.fileWatcher.onDidChange(uri => this.updateFeatureFile(uri));
        this.fileWatcher.onDidDelete(uri => this.removeFeatureFile(uri));
        context.subscriptions.push(this.fileWatcher);

        // Initial scan
        this.initialScan = this.scanWorkspace();
        void this.initialScan.catch(() => logger.info('Test discovery incomplete'));
    }

    /** Snapshot Test Explorer items, independently of the parser used to populate them. */
    async discoveredRows() {
        await this.initialScan;
        const rows: [string, string, number][] = [];
        this.controller.items.forEach(feature => {
            if (!feature.uri) {return;}
            const root = vscode.workspace.getWorkspaceFolder(feature.uri);
            if (!root) {return;}
            const file = path.relative(root.uri.fsPath, feature.uri.fsPath).split(path.sep).join('/');
            feature.children.forEach(item => {
                if (item.range) {rows.push([root.name, file, item.range.start.line + 1]);}
            });
        });
        return rows;
    }

    /**
     * Scan workspace for feature files
     */
    private async scanWorkspace() {
        const featureFiles = await vscode.workspace.findFiles('**/*.feature', '**/node_modules/**');

        logger.info(`Found ${featureFiles.length} feature files`);

        for (const uri of featureFiles) {
            await this.addFeatureFile(uri);
        }
    }

    /**
     * Add a feature file to test tree
     */
    private async addFeatureFile(uri: vscode.Uri) {
        try {
            const content = await fs.promises.readFile(uri.fsPath, 'utf-8');
            const fileName = path.basename(uri.fsPath);
            const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
            const relativePath = workspaceFolder
                ? path.relative(workspaceFolder.uri.fsPath, uri.fsPath)
                : fileName;

            // Create feature test item
            const featureItem = this.controller.createTestItem(
                uri.toString(),
                fileName,
                uri
            );
            featureItem.description = relativePath;
            featureItem.canResolveChildren = true;

            // Parse scenarios
            this.parseScenarios(content, featureItem, uri);

            // Add to root
            this.controller.items.add(featureItem);
        } catch (error) {
            logger.error(`Failed to add feature file: ${uri.fsPath}`, error as Error);
        }
    }

    /**
     * Parse scenarios from feature file content
     */
    private parseScenarios(content: string, featureItem: vscode.TestItem, uri: vscode.Uri) {
        const parsed = parseFeature(content);
        const manifest = scenarioManifest([{ rootId: uri.toString(), relativePath: path.basename(uri.fsPath), text: content }]);
        const names = new Map(parsed.scenarios.map(s => [s.startLine, s.name]));
        for (const [, , declaration, row] of [...manifest.ids, ...manifest.unresolved]) {
            const line = row ?? declaration;
            const label = names.get(declaration) || 'Scenario ' + declaration;
            const item = this.controller.createTestItem(uri.toString() + ':' + line,
                row ? label + ' · example line ' + row : label, uri);
            item.range = new vscode.Range(line - 1, 0, line - 1, parsed.lines[line - 1].length);
            if (row) { item.description = 'Static example'; }
            featureItem.children.add(item);
        }
    }

    /**
     * Update feature file in test tree
     */
    private async updateFeatureFile(uri: vscode.Uri) {
        // Remove and re-add
        this.removeFeatureFile(uri);
        await this.addFeatureFile(uri);
    }

    /**
     * Remove feature file from test tree
     */
    private removeFeatureFile(uri: vscode.Uri) {
        this.controller.items.delete(uri.toString());
    }

    /**
     * Run tests
     */
    private async runTests(
        request: vscode.TestRunRequest,
        token: vscode.CancellationToken
    ) {
        const run = this.controller.createTestRun(request);
        const queue: vscode.TestItem[] = [];

        // Collect tests to run
        if (request.include) {
            request.include.forEach(test => queue.push(test));
        } else {
            this.controller.items.forEach(test => queue.push(test));
        }

        const excluded = new Set(request.exclude?.map(item => item.id));
        const selected = queue.flatMap(item => {
            if (excluded.has(item.id) || (item.parent && excluded.has(item.parent.id))) { return []; }
            const children: vscode.TestItem[] = [];
            item.children.forEach(child => children.push(child));
            return children.some(c => excluded.has(c.id)) ? children.filter(c => !excluded.has(c.id)) : [item];
        });
        // Execute tests
        this.reportedSkips.clear();
        for (const test of new Set(selected)) {
            if (token.isCancellationRequested) {
                run.skipped(test);
                continue;
            }

            await this.runTest(test, run, token);
        }

        run.end();
    }

    /**
     * Run individual test
     */
    private async runTest(
        test: vscode.TestItem,
        run: vscode.TestRun,
        token: vscode.CancellationToken
    ) {
        run.started(test);

        try {
            const featureItem = test.parent || test;
            const featureUri = featureItem.uri || test.uri;
            const workspaceRoot = featureUri ? vscode.workspace.getWorkspaceFolder(featureUri)?.uri.fsPath : undefined;
            if (!workspaceRoot || !featureUri) {
                run.errored(test, new vscode.TestMessage('No workspace folder open'));
                return;
            }

            const isScenario = Boolean(test.parent);
            const settings = readExecutionSettings(featureUri.fsPath);

            const exactExample = test.description === 'Static example';
            if (exactExample && vscode.workspace.textDocuments.some(d=>d.uri.fsPath===featureUri.fsPath && d.isDirty)) {
                run.errored(test,new vscode.TestMessage('Save the feature before selecting an example.'));
                return;
            }
            const result = await this.testExecutor.execute({
                type: isScenario ? 'scenario' : 'feature',
                target: featureUri.fsPath,
                scenarioLine: isScenario && test.range ? scenarioLineFromEditorLine(test.range.start.line) : undefined,
                scenarioName: isScenario ? test.label : undefined,
                buildTool: settings.defaultBuildTool,
                workingDirectory: workspaceRoot
            }, token, {}, exactExample);
            if (exactExample && result.status !== 'error' && (result.summary.totalScenarios !== 1 ||
                result.features.length !== 1 || result.features[0].scenarios.length !== 1 ||
                result.features[0].scenarios[0].line !== test.range!.start.line + 1)) {
                result.status = 'error';
                result.error = 'The runner did not report exactly the selected row.';
            }

            await new TestHistoryService(workspaceRoot).saveResult(result);
            if (result.status !== 'error') await this.publishZephyrResult(result);
            if (result.recordingNotSetUp) void vscode.commands.executeCommand('karate-dsl.offerRecording', result);

            if (result.recordingSkipped) {
                const note = `Run not recorded: ${result.recordingSkipped}.`;
                run.appendOutput(`${note}\r\n`);
                // Said once per test run, however many items share the reason.
                if (!this.reportedSkips.has(result.recordingSkipped)) {
                    this.reportedSkips.add(result.recordingSkipped);
                    void vscode.window.showWarningMessage(note);
                }
            }
            // Unreadable results are an error, not a failed test.
            if (result.status === 'error') {
                run.errored(test, this.failureMessage(result.error || 'Test execution failed', result.recording), result.duration);
                return;
            }

            // Get the feature item to update children
            const featureTestItem = isScenario ? test.parent : test;

            if (featureTestItem && result.features.length > 0) {
                const featureResult = result.features[0];

                if (isScenario) {
                    const scenarioResult = featureResult.scenarios.find(s => s.line === test.range!.start.line + 1);
                    if (!scenarioResult) {
                        run.errored(test, new vscode.TestMessage('The selected scenario was not present in the Karate report.'));
                    } else if (scenarioResult.status === 'passed') {
                        run.passed(test, scenarioResult.duration);
                    } else if (scenarioResult.status === 'failed') {
                        run.failed(test, this.failureMessage(scenarioResult.error || 'Scenario failed', result.recording), scenarioResult.duration);
                    } else {
                        run.skipped(test);
                    }
                    return;
                }

                // Update feature level status
                if (featureResult.status === 'passed') {
                    run.passed(featureTestItem, featureResult.duration);
                } else {
                    run.failed(featureTestItem, this.failureMessage(featureResult.error || 'Feature failed', result.recording), featureResult.duration);
                }

                // Update all scenarios
                featureTestItem.children.forEach(scenarioItem => {
                    const scenarioResult = featureResult.scenarios.find(s => s.line === (scenarioItem.range?.start.line ?? -1) + 1);

                    if (scenarioResult) {
                        if (scenarioResult.status === 'passed') {
                            run.passed(scenarioItem, scenarioResult.duration);
                        } else if (scenarioResult.status === 'failed') {
                            // Find the failed step to get the real error
                            const failedStep = scenarioResult.steps.find(s => s.status === 'failed');
                            let errorMsg = scenarioResult.error || 'Scenario failed';
                            let detailedMsg = errorMsg;

                            if (failedStep) {
                                errorMsg = `${failedStep.keyword} ${failedStep.text}`;
                                detailedMsg = `${failedStep.keyword} ${failedStep.text}\n\nError: ${failedStep.errorMessage || 'Unknown error'}`;
                                if (failedStep.log) {
                                    detailedMsg += `\n\nLog:\n${failedStep.log}`;
                                }
                            }

                            const message = this.failureMessage(detailedMsg, result.recording);

                            // Add location if line number is available
                            if (scenarioResult.line) {
                                message.location = new vscode.Location(featureTestItem.uri!, new vscode.Position(scenarioResult.line - 1, 0));
                            }

                            run.failed(scenarioItem, message, scenarioResult.duration);
                        } else {
                            run.skipped(scenarioItem);
                        }
                    } else {
                        // Scenario not found in results (maybe not run?)
                        run.skipped(scenarioItem);
                    }
                });
            } else {
                // Fallback if no specific feature result structure (e.g. fatal error)
                if (result.status === 'success') {
                    run.passed(test, result.duration);
                } else {
                    run.failed(test, this.failureMessage('Test failed', result.recording), result.duration);
                }
            }
        } catch (error) {
            if (error instanceof vscode.CancellationError) {
                run.skipped(test);
                return;
            }
            logger.error('Test execution failed', error as Error);
            run.errored(test, new vscode.TestMessage(`Execution failed: ${error}`));
        }
    }

    /** A failure message, with a link to the Run Inspector when the run was recorded. */
    private failureMessage(text: string, recording?: string): vscode.TestMessage {
        if (!recording) return new vscode.TestMessage(text);
        const markdown = new vscode.MarkdownString();
        markdown.appendCodeblock(text);
        markdown.appendMarkdown(`\n[Inspect this run](command:karate-dsl.openRunInspector?${encodeURIComponent(JSON.stringify([recording]))})`);
        markdown.isTrusted = { enabledCommands: ['karate-dsl.openRunInspector'] };
        return new vscode.TestMessage(markdown);
    }

    private async publishZephyrResult(result: Awaited<ReturnType<TestExecutor['execute']>>) {
        try {
            const summary = await this.zephyrPublisher.publish(result);
            if (summary.duplicateKeys.length > 0) {
                vscode.window.showWarningMessage(`Zephyr skipped duplicate tag(s): ${summary.duplicateKeys.join(', ')}`);
            }
            if (summary.projectMismatches.length > 0) {
                vscode.window.showWarningMessage(`Zephyr skipped tag(s) outside configured project: ${summary.projectMismatches.join(', ')}`);
            }
            if (summary.pushed > 0) {
                vscode.window.showInformationMessage(`Zephyr: pushed ${summary.pushed} execution(s) to ${summary.cycleKey}`);
            }
        } catch (error) {
            logger.error('Zephyr publish failed', error as Error);
            vscode.window.showErrorMessage(`Zephyr publish failed: ${(error as Error).message}`);
        }
    }

    /**
     * Refresh all tests
     */
    public refresh() {
        this.controller.items.forEach(item => {
            this.controller.items.delete(item.id);
        });
        this.initialScan = this.scanWorkspace();
        void this.initialScan.catch(() => logger.info('Test discovery incomplete'));
    }
}
