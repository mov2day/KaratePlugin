import { digest } from '../language/Contracts';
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
    private readonly discovered = new WeakMap<vscode.TestItem,string>();
    private testExecutor: TestExecutor;
    private zephyrPublisher: ZephyrScalePublisher;
    private fileWatcher: vscode.FileSystemWatcher;

    private readonly loading = new Map<string, symbol>();
    private readonly fullFeature = new vscode.TestTag('karate.feature');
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
        context.subscriptions.push(this.controller.createRunProfile(
            'Debug Feature', vscode.TestRunProfileKind.Debug,
            async (request, token) => {
                const feature = request.include?.length === 1 ? request.include[0] : undefined;
                if (!feature?.uri || !feature.tags.some(tag => tag.id === this.fullFeature.id) || request.exclude?.length) {
                    void vscode.window.showInformationMessage('Select one complete feature to debug.');
                    return;
                }
                if (!token.isCancellationRequested && vscode.workspace.isTrusted) {
                    await vscode.commands.executeCommand('karate-dsl.debugFeature', feature.uri);
                }
            }, true, this.fullFeature
        ));
        context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh()));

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
        const rows: [string, string, number, number | null][] = [];
        this.controller.items.forEach(folder => folder.children.forEach(feature => {
            if (!feature.uri) {return;}
            const root = vscode.workspace.getWorkspaceFolder(feature.uri);
            if (!root) {return;}
            const file = path.relative(root.uri.fsPath, feature.uri.fsPath).split(path.sep).join('/');
            this.leaves(feature).forEach(item => {
                if (!item.range) {return;}
                const line = item.range.start.line + 1;
                const outline = item.parent?.range;
                rows.push([folder.label, file, outline ? outline.start.line + 1 : line, outline ? line : null]);
            });
        }));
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
        const ticket = Symbol();
        this.loading.set(uri.toString(), ticket);
        try {
            const content = await fs.promises.readFile(uri.fsPath, 'utf-8');
            const fileName = path.basename(uri.fsPath);
            const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
            if (!workspaceFolder || this.loading.get(uri.toString()) !== ticket) {return;}
            const relativePath = path.relative(workspaceFolder.uri.fsPath, uri.fsPath);

            // Create feature test item
            const featureItem = this.controller.createTestItem(
                uri.toString(),
                fileName,
                uri
            );
            featureItem.description = relativePath;
            featureItem.tags = [this.fullFeature];

            // Parse scenarios
            this.parseScenarios(content, featureItem, uri);
            const fingerprint=digest(content);
            this.discovered.set(featureItem,fingerprint);
            for(const leaf of this.leaves(featureItem))this.discovered.set(leaf,fingerprint);

            if (!featureItem.children.size) {return;}
            const folderId = workspaceFolder.uri.toString();
            let folder = this.controller.items.get(folderId);
            if (!folder) {
                folder = this.controller.createTestItem(folderId, workspaceFolder.name);
                this.controller.items.add(folder);
            }
            folder.children.add(featureItem);
        } catch (error) {
            logger.error(`Failed to add feature file: ${uri.fsPath}`, error as Error);
        } finally {
            if (this.loading.get(uri.toString()) === ticket) {this.loading.delete(uri.toString());}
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
            if (row) {
                const id = uri.toString() + ':outline:' + declaration;
                let outline = featureItem.children.get(id);
                if (!outline) {
                    outline = this.controller.createTestItem(id, label, uri);
                    outline.range = new vscode.Range(declaration - 1, 0, declaration - 1, parsed.lines[declaration - 1].length);
                    featureItem.children.add(outline);
                }
                item.description = 'Static example';
                outline.children.add(item);
            } else {
                featureItem.children.add(item);
            }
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
        this.loading.delete(uri.toString());
        this.controller.items.forEach(folder => {
            folder.children.delete(uri.toString());
            if (!folder.children.size) {this.controller.items.delete(folder.id);}
        });
    }

    private leaves(item: vscode.TestItem): vscode.TestItem[] {
        if (!item.children.size) {return [item];}
        const result: vscode.TestItem[] = [];
        item.children.forEach(child => result.push(...this.leaves(child)));
        return result;
    }

    /**
     * Run tests
     */
    /** Installed fixture observes terminal updates forwarded to a real VS Code TestRun. */
    async fixtureRun(uri: vscode.Uri, line?: number) {
        if (process.env.KW_CLASSIC_FIXTURE !== '1') {throw Error('Unavailable outside installed tests');}
        await this.initialScan;
        // Exercise the file watcher rather than starting a run against a stale tree.
        const expected = digest(await fs.promises.readFile(uri.fsPath, 'utf8'));
        let item: vscode.TestItem | undefined;
        for (let attempt = 0; attempt < 100; attempt++) {
            this.controller.items.forEach(folder => folder.children.forEach(feature => {
                if (feature.uri?.toString() === uri.toString() && this.discovered.get(feature) === expected) {
                    item = line ? this.leaves(feature).find(t => t.range!.start.line + 1 === line) : feature;
                }
            }));
            if (item) {break;}
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (!item) {throw Error('Fixture item missing or stale after file change');}
        const events: [number, string][] = [];
        const request = new vscode.TestRunRequest([item]);
        const cancellation = new vscode.CancellationTokenSource();
        try {
            await this.runTests(request, cancellation.token, events);
            return events;
        } finally {cancellation.dispose();}
    }

    private async runTests(
        request: vscode.TestRunRequest,
        token: vscode.CancellationToken,
        events?: [number, string][]
    ) {
        const native = this.controller.createTestRun(request);
        const run = events ? new Proxy({} as vscode.TestRun, {
            get(_target, key) {
                const target = native;
                const method = Reflect.get(target, key);
                if (typeof method !== 'function') {return method;}
                return (...args: unknown[]) => {
                    const value = method.apply(target, args);
                    if (['passed', 'failed', 'skipped', 'errored'].includes(String(key))) {
                        const item = args[0] as vscode.TestItem;
                        events.push([item.range ? item.range.start.line + 1 : 0, String(key)]);
                    }
                    return value;
                };
            }
        }) : native;
        await this.initialScan.catch(() => undefined);
        const queue: vscode.TestItem[] = [];
        if (request.include) {queue.push(...request.include);}
        else {this.controller.items.forEach(test => queue.push(test));}
        const excluded = new Set(request.exclude?.map(item => item.id));
        const blocked = (item: vscode.TestItem): boolean =>
            excluded.has(item.id) || (!!item.parent && blocked(item.parent));
        const selected = new Set<vscode.TestItem>();
        const collect = (item: vscode.TestItem) => {
            if (blocked(item)) {return;}
            if (!item.uri) {item.children.forEach(collect); return;}
            const leaves = this.leaves(item);
            if (item.tags.some(tag => tag.id === this.fullFeature.id) && !leaves.some(blocked)) {
                selected.add(item);
            } else {
                for (const leaf of leaves) {
                    if (!blocked(leaf)) {selected.add(leaf);}
                }
            }
        };
        queue.forEach(collect);
        for (const item of selected) {
            if (item.range && item.uri && item.parent && (selected.has(item.parent) ||
                (item.parent.parent && selected.has(item.parent.parent)))) {selected.delete(item);}
        }
        // Execute tests
        this.reportedSkips.clear();
        for (const test of selected) {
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
            const featureUri = test.uri;
            const workspaceRoot = featureUri ? vscode.workspace.getWorkspaceFolder(featureUri)?.uri.fsPath : undefined;
            if (!workspaceRoot || !featureUri) {
                run.errored(test, new vscode.TestMessage('No workspace folder open'));
                return;
            }

            const isScenario = !!test.range;
            const settings = readExecutionSettings(featureUri.fsPath);

            const exactExample = test.description === 'Static example';
            if (!vscode.workspace.isTrusted) {
                run.errored(test, new vscode.TestMessage('Trust this workspace before running Karate tests.'));
                return;
            }
            const changed=()=>vscode.workspace.textDocuments.some(d=>d.uri.fsPath===featureUri.fsPath && d.isDirty) ||
                this.discovered.get(test)!==digest(fs.readFileSync(featureUri.fsPath,'utf8'));
            if (changed()) {
                run.errored(test,new vscode.TestMessage('Save the feature and refresh the test tree before running.'));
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
            if(changed()){
                run.errored(test,new vscode.TestMessage('Source changed during execution. Refresh before rerunning.'));
                return;
            }
            if (result.status !== 'error' && (result.features.length !== 1 ||
                !result.features[0].absolutePath || fs.realpathSync(result.features[0].absolutePath)!==fs.realpathSync(featureUri.fsPath))) {
                result.status='error';
                result.error='The report belongs to a different feature or scope.';
            }
            if (isScenario && result.status !== 'error' && (result.summary.totalScenarios !== 1 ||
                result.features.length !== 1 || result.features[0].scenarios.length !== 1 ||
                result.features[0].scenarios[0].line !== test.range!.start.line + 1)) {
                result.status = 'error';
                result.error = 'The runner did not report exactly the selected row.';
            }

            if (!isScenario && result.status === 'success') {
                const lines = result.features.flatMap(f => f.scenarios.map(s => s.line));
                const reported = new Set(lines);
                const leaves = this.leaves(test);
                if (reported.size !== lines.length || leaves.length!==reported.size || leaves.some(item => !reported.has((item.range?.start.line ?? -1) + 1))) {
                    result.status = 'error';
                    result.error = 'The full feature report could not be matched to every discovered scenario and example.';
                }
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
                run.errored(test, this.failureMessage(result.errorSummary || 'Execution could not be verified. Check the local report.', result.recording), result.duration);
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
                        run.failed(test, this.failureMessage('Scenario failed at line '+scenarioResult.line, result.recording), scenarioResult.duration);
                    } else {
                        run.skipped(test);
                    }
                    return;
                }

                // Update feature level status
                if (featureResult.status === 'passed') {
                    run.passed(featureTestItem, featureResult.duration);
                } else {
                    run.failed(featureTestItem, this.failureMessage('Feature failed', result.recording), featureResult.duration);
                }

                // Update all scenarios
                this.leaves(featureTestItem).forEach(scenarioItem => {
                    const scenarioResult = featureResult.scenarios.find(s => s.line === (scenarioItem.range?.start.line ?? -1) + 1);

                    if (scenarioResult) {
                        if (scenarioResult.status === 'passed') {
                            run.passed(scenarioItem, scenarioResult.duration);
                        } else if (scenarioResult.status === 'failed') {
                            // Find the failed step to get the real error
                            const failedStep = scenarioResult.steps.find(s => s.status === 'failed');
                            const detailedMsg = failedStep?.line ? 'Failed step at line ' + failedStep.line : 'Scenario failed at line '+scenarioResult.line;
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
            logger.warn('Test execution failed');
            run.errored(test, new vscode.TestMessage('Execution failed. Check the local runtime and source.'));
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
        this.loading.clear();
        this.controller.items.forEach(item => {
            this.controller.items.delete(item.id);
        });
        this.initialScan = this.scanWorkspace();
        void this.initialScan.catch(() => logger.info('Test discovery incomplete'));
    }
}
