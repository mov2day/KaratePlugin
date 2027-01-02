import { executeEditorSelection, reviewHistoricalRun } from './services/LegacyProfiles';
import { impacted, Queue } from './core/Planner';
import { LocalMock, mockRoutes } from './services/LocalMock';
import { proposals, rewrite, loadScripts } from './core/Maintenance';
import { prepare, restorePlan } from './core/Patch';
import { recordRun, investigate, retain, RunRecord } from './core/RunEvidence';
import { reports, evaluate } from './core/Quality';
import { snapshot } from './services/ProjectSnapshot';
import { registerClassic } from './services/Classic';
import { contract, digest } from './services/language/Contracts';
import { registerIntelligence } from './services/language/Providers';
import * as vscode from 'vscode';
import { insertAssertions } from './commands/insertAssertions';
import { importCurl } from './commands/importCurl';
import { RecorderCommands } from './webview/RecorderCommands';
import * as path from 'path';
import * as fs from 'fs';
import { generateFromOpenAPI } from './commands/generateFromOpenAPI';
import { generateFromConfluence } from './commands/generateFromConfluence';
import { generateCombined } from './commands/generateCombined';
import { KarateWebviewProvider } from './webview/WebviewProvider';
import { SpecWatcher } from './services/specWatcher';
import { SpecHashManager } from './services/specHashManager';
import { SpecDiffAnalyzer } from './services/specDiffAnalyzer';
import { TestImpactAnalyzer } from './services/testImpactAnalyzer';
import { logger } from './utils/logger';
import { CopilotLogger } from './utils/copilotLogger';

// Notification tracking to prevent spam
const shownNotifications = new Map<string, number>(); // specPath -> timestamp
const processingSpecs = new Set<string>(); // specs currently being processed
const NOTIFICATION_COOLDOWN_MS = 30000; // 30 seconds cooldown

interface GenerationCommandOptions {
    source?: 'management';
    useCopilot: boolean;
}

function isGenerationCommandOptions(value: unknown): value is GenerationCommandOptions {
    return Boolean(value)
        && typeof value === 'object'
        && typeof (value as { useCopilot?: unknown }).useCopilot === 'boolean';
}

import { KarateCodeActionProvider } from './services/linter/KarateCodeActionProvider';
import { KarateLinter } from './services/linter/KarateLinter';
import { TestExecutor } from './services/execution/TestExecutor';
import { TestHistoryService } from './services/execution/TestHistoryService';
import { TestCodeLensProvider } from './services/execution/TestCodeLensProvider';
import { WorkbenchController } from './services/workbench/WorkbenchController';
import { TestStatusDecorationProvider } from './services/execution/TestStatusDecorationProvider';
import { KarateCliExecutor } from './services/execution/KarateCliExecutor';
import { KarateTestController } from './services/execution/KarateTestController';
import { AgentSkillsService } from './services/agentSkillsService';
import { FlakinessAnalyzer, FlakinessTier } from './services/flakiness/FlakinessAnalyzer';
import { CIFailureIngestor } from './services/ci/CIFailureIngestor';
import { TestRepairService } from './services/ci/TestRepairService';
import { GitHubActionsPullIngestor } from './services/ci/GitHubActionsPullIngestor';
import { KarateMcpHostService } from './services/mcp/KarateMcpHostService';
import { TestExecutionOptions, TestExecutionResult } from './types';
import { KarateV2Migrator } from './services/KarateV2Migrator';
import { ZephyrScalePublisher, ZEPHYR_TOKEN_KEY } from './services/zephyr/ZephyrScalePublisher';
import { WorkspaceEntityStore } from './services/workspace/WorkspaceEntityStore';
import { QualityWorkflowService } from './services/workspace/QualityWorkflowService';
import { readExecutionSettings } from './services/execution/ExecutionSettings';
import { scenarioLineFromEditorLine } from './services/execution/ExecutionArguments';
import { ScoutController } from './services/scout/ScoutController';
import { KarateFormattingProvider } from './services/language/formatter/KarateFormattingProvider';
import { KarateLanguageService } from './services/language/KarateLanguageService';
import { KarateCompletionProvider, KarateFoldingProvider, KarateSmartInlineProvider } from './services/language/KarateCompletionProvider';
import { WorkspaceFactsService } from './services/language/smart/WorkspaceFacts';
import { registerSetupPrompt } from './services/language/SetupPrompt';
import { registerKarateDebugger } from './debug/registerKarateDebugger';
import { ReviewPrompt } from './services/growth/ReviewPrompt';

let workbenchHandle: WorkbenchController | undefined;
let factsHandle: WorkspaceFactsService | undefined;
let explorerHandle: KarateTestController | undefined;
let executorHandle: TestExecutor | undefined;

/** The extension's exports are for the end-to-end tests only; they are not a supported API. */
export async function activate(context: vscode.ExtensionContext) {
    await activateExtension(context);
    return {
        workbenchTesting: workbenchHandle?.testing(),
        executionTesting: executorHandle,
        explorerTesting: () => explorerHandle?.discoveredRows(),
        classicTesting: process.env.KW_CLASSIC_FIXTURE === '1' ? {
            evidenceTrace: () => TestExecutor.evidenceTrace.slice(),
            runDecisions: (root: string) => {
                const key = digest(root);
                return retain(context.workspaceState.get<RunRecord[]>('classic.records.1.' + key, []), Date.now(), key)
                    .map(r => ({origin: r.snapshot?.origin, decision: evaluate(r.evidence), stored: r.decision}));
            },
            runExplorer: (uri: vscode.Uri, line?: number) => explorerHandle?.fixtureRun(uri, line),
            snapshot: async (root: string) => {
                if (!factsHandle) throw Error('Project index unavailable');
                await factsHandle.ready;
                return snapshot(factsHandle,root);
            },
            impacted, Queue, LocalMock, mockRoutes, proposals, rewrite, loadScripts,
            prepare, restorePlan, recordRun, investigate, reports, evaluate,
        } : undefined,
    };
}

async function activateExtension(context: vscode.ExtensionContext) {
    logger.info('Karate DSL Generator extension is now active');

    // Initialize Agent Skills with extension path for bundled skills
    AgentSkillsService.setExtensionPath(context.extensionPath);
    KarateCliExecutor.configureStorage(path.join(context.globalStorageUri.fsPath, 'karate'));

    // Initialize Services
    const linter = new KarateLinter();
    context.subscriptions.push(linter);

    // Complete the one-time history migration before any management UI can read run state.
    for (const folder of vscode.workspace.workspaceFolders || []) {
        const legacyHistory = path.join(folder.uri.fsPath, '.karate-test-history');
        if (!vscode.workspace.isTrusted || !fs.existsSync(legacyHistory)) continue;
        const store = new WorkspaceEntityStore(folder.uri.fsPath);
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `Migrating Karate test history for ${folder.name}`,
            cancellable: false
        }, async progress => {
            const result = store.migrateLegacyHistory((current, total) => {
                progress.report({ message: `${current}/${total} run records` });
            });
            if (result.corrupted.length > 0) {
                vscode.window.showWarningMessage(`Karate history migration skipped ${result.corrupted.length} corrupted record(s) in ${folder.name}.`);
            }
        }).then(undefined, () => {
            void vscode.window.showWarningMessage('History migration stopped for ' + folder.name + '. Original history retained.');
        });
    }

    // Register Copilot Suggestion Command
    context.subscriptions.push(
        vscode.commands.registerCommand('karate-dsl.copilotSuggest', (document: vscode.TextDocument, range: vscode.Range) => {
            const { CopilotSuggestionService } = require('./services/linter/CopilotSuggestionService');
            new CopilotSuggestionService().suggestImprovement(document, range);
        })
    );

    // Register Health Command
    context.subscriptions.push(
        vscode.commands.registerCommand('karate-dsl.analyzeProjectHealth', async (folderPath?: string) => {
            const folder = vscode.workspace.workspaceFolders?.find(candidate => candidate.uri.fsPath === folderPath)
                || vscode.workspace.workspaceFolders?.[0];
            if (folder) {
                const { ProjectAnalyzer } = await import('./services/health/ProjectAnalyzer');
                const health = await new ProjectAnalyzer().analyzeWorkspace(folder);
                const store = new WorkspaceEntityStore(folder.uri.fsPath);
                const workflow = new QualityWorkflowService(store);
                for (const file of health.orphanedFiles) {
                    workflow.upsertOpen({
                        title: `Unreferenced reusable feature: ${file}`,
                        severity: 'normal',
                        source: 'health',
                        sourceRef: `orphaned-feature:${file}`,
                        description: 'This feature has no scenarios and is not read by another feature. Review whether it is unused or needs wiring.'
                    });
                }
                const healthReport = {
                    totalFiles: health.totalFiles,
                    totalScenarios: health.totalScenarios,
                    dryScore: health.dryScore,
                    orphanedFiles: health.orphanedFiles,
                    dependencyCount: health.dependencies.length,
                    dependencies: health.dependencies.map(edge => ({
                        source: path.relative(folder.uri.fsPath, edge.source),
                        target: path.relative(folder.uri.fsPath, edge.target)
                    }))
                };
                store.save('actions', { kind: 'health-report', ...healthReport });
                await webviewProvider.showHealthReport(healthReport);
            }
        })
    );

    // Offer a single, reviewable edit. Never rewrite a project configuration on activation.
    context.subscriptions.push(vscode.languages.registerCodeActionsProvider({pattern: '**/karate-config.js'}, {
        provideCodeActions(document, range) {
            const line = document.lineAt(range.start.line);
            if (line.text.trim() !== "karate.configure('logging', { console: { level: 'info' }, report: { level: 'info' } });") {return [];}
            const action = new vscode.CodeAction('Remove incompatible generated logging override (Karate 2.1.4)', vscode.CodeActionKind.QuickFix);
            action.edit = new vscode.WorkspaceEdit();
            action.edit.delete(document.uri, line.rangeIncludingLineBreak);
            return [action];
        }
    }));
    // Register Code Actions
    context.subscriptions.push(
        vscode.languages.registerCodeActionsProvider(
            { language: 'karate', scheme: 'file' },
            new KarateCodeActionProvider(),
            { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
        )
    );
    // Also support .feature files not yet detected as karate language? 
    // Usually extension sets association. Assume 'karate' or 'feature' check.
    context.subscriptions.push(
        vscode.languages.registerCodeActionsProvider(
            { pattern: '**/*.feature' },
            new KarateCodeActionProvider(),
            { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
        )
    );

    // Initialize AI activity logging. Model discovery is intentionally deferred
    // until a user starts an AI action so VS Code can handle consent correctly.
    CopilotLogger.initialize(context);

    // Register webview provider
    const webviewProvider = new KarateWebviewProvider(context.extensionUri, context);
    const scoutController = new ScoutController(context, message => webviewProvider.postMessageToWebview(message), () => webviewProvider.openExpandedWorkspace('scout'));
    webviewProvider.setScoutHandler(command => scoutController.handle(command));
    context.subscriptions.push(scoutController);
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(
            KarateWebviewProvider.viewType,
            webviewProvider
        )
    );

    // Initialize test executor
    const testExecutor = new TestExecutor(context.extensionPath);
    executorHandle = testExecutor;
    const zephyrPublisher = new ZephyrScalePublisher(context);

    // Test history, flakiness, and quality findings are scoped to the folder that
    // owns the execution. A singleton service would write multi-root runs into
    // the first workspace folder.
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0].uri.fsPath;
    const testHistoryServices = new Map<string, TestHistoryService>();
    const getTestHistoryService = (folderPath?: string): TestHistoryService | undefined => {
        if (!folderPath) return undefined;
        let service = testHistoryServices.get(folderPath);
        if (!service) {
            service = new TestHistoryService(folderPath);
            testHistoryServices.set(folderPath, service);
        }
        return service;
    };

    const flakinessAnalyzer = new FlakinessAnalyzer();
    const attachFlakinessSummary = async (result: TestExecutionResult, folderPath?: string): Promise<void> => {
        const config = vscode.workspace.getConfiguration('karateDsl');
        const enabled = config.get<boolean>('flakiness.enabled', true);
        const testHistoryService = getTestHistoryService(folderPath);
        if (!enabled || !testHistoryService) {
            return;
        }

        try {
            const windowSize = config.get<number>('flakiness.windowSize', 20);
            const threshold = config.get<number>('flakiness.threshold', 0.15);
            const history = await testHistoryService.getHistory(windowSize + 5);
            const combinedHistory = [result, ...history.filter(h => h.id !== result.id)];
            const report = flakinessAnalyzer.analyze(combinedHistory, windowSize, threshold);

            const tierCounts: Record<FlakinessTier, number> = {
                stable: 0,
                watch: 0,
                flaky: 0,
                broken: 0
            };
            for (const scenario of report.scenarios) {
                tierCounts[scenario.tier]++;
            }

            if (folderPath) {
                const workflow = new QualityWorkflowService(new WorkspaceEntityStore(folderPath));
                for (const scenario of report.scenarios.filter(item => item.tier === 'flaky' || item.tier === 'broken')) {
                    workflow.upsertOpen({
                        title: `${scenario.tier === 'broken' ? 'Broken' : 'Flaky'} test: ${scenario.scenarioName}`,
                        severity: scenario.tier === 'broken' ? 'high' : 'normal',
                        source: 'flakiness',
                        sourceRef: `${scenario.featurePath}:${scenario.scenarioName}`,
                        description: `${scenario.runCount} runs · ${(scenario.passRate * 100).toFixed(0)}% pass rate · flakiness score ${scenario.flakiness.toFixed(3)} · ${scenario.trend} trend.`
                    });
                }
            }

            result.flakiness = {
                threshold: report.threshold,
                thresholds: report.thresholds,
                totalScenarios: report.totalScenarios,
                flaggedCount: report.flakyCount,
                tierCounts
            };
        } catch (error) {
            logger.warn('Failed to compute flakiness summary', error as Error);
        }
    };

    const publishZephyrResult = async (result: TestExecutionResult): Promise<void> => {
        try {
            const summary = await zephyrPublisher.publish(result);
            if (!summary.enabled || summary.skippedReason === 'disabled') {
                return;
            }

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
    };

    const shouldOpenRuns = (scopePath: string): boolean => vscode.workspace
        .getConfiguration('karateDsl.execution', vscode.Uri.file(scopePath))
        .get<boolean>('autoOpenReport', true);

    const reviewPrompt = new ReviewPrompt(context);
    const recorder = new RecorderCommands(context);
    context.subscriptions.push(recorder);
    const showExecutionNotification = (result: TestExecutionResult, label: string): void => {
        const inspect = 'Inspect run';
        const details = 'Show details';
        const actions = result.recording ? [inspect] : [];
        const onChoice = (choice: string | undefined): void => {
            if (choice === inspect) { void recorder.inspector.show(result.recording); }
            if (choice === details) { logger.info(`${label}\n\n${result.error}\n`); logger.show(); }
        };
        if (result.status === 'success') {
            void reviewPrompt.success();
            vscode.window.showInformationMessage(`${label}: ${result.summary.passed}/${result.summary.totalScenarios} passed`);
        } else if (result.status === 'failed') {
            void vscode.window.showErrorMessage(`${label}: ${result.summary.failed} failed, ${result.summary.passed} passed`, ...actions).then(onChoice);
            void recorder.offerAfterRun(result);
        } else {
            // Notifications cannot show paragraphs: give the first line and keep the rest one click away.
            const error = result.error || 'execution failed';
            const short = result.errorSummary ?? error.split('\n')[0];
            if (short !== error) { actions.push(details); }
            void vscode.window.showErrorMessage(`${label}: ${short}`, ...actions).then(onChoice);
        }
        if (result.recordingSkipped) {
            void vscode.window.showWarningMessage(`${label} was not recorded: ${result.recordingSkipped}.`);
        }
    };

    const formatter = new KarateFormattingProvider();
    const workspaceFacts = new WorkspaceFactsService(context);
    factsHandle = workspaceFacts;
    registerClassic(context,workspaceFacts,testExecutor);
    registerIntelligence(context, workspaceFacts);
    // Free Karate language mode (highlighting, folding, completion) when the official extension is absent
    context.subscriptions.push(
        new KarateLanguageService(),
        vscode.languages.registerDocumentFormattingEditProvider('karate-dsl', formatter),
        vscode.languages.registerDocumentRangeFormattingEditProvider('karate-dsl', formatter),
        registerSetupPrompt(context),
        workspaceFacts,
        vscode.languages.registerCompletionItemProvider(
            { language: 'karate-dsl' },
            new KarateCompletionProvider(workspaceFacts),
            ...KarateCompletionProvider.triggerCharacters
        ),
        vscode.languages.registerInlineCompletionItemProvider({ language: 'karate-dsl' }, new KarateSmartInlineProvider(workspaceFacts)),
        vscode.languages.registerFoldingRangeProvider({ language: 'karate-dsl' }, new KarateFoldingProvider())
    );

    // Register CodeLens provider for feature files
    const codeLensProvider = new TestCodeLensProvider();
    context.subscriptions.push(
        vscode.languages.registerCodeLensProvider(
            { language: 'karate', scheme: 'file' },
            codeLensProvider
        ),
        vscode.languages.registerCodeLensProvider(
            { pattern: '**/*.feature' },
            codeLensProvider
        )
    );

    // Karate Workbench: run steps one at a time and click response fields to write assertions
    const workbench = new WorkbenchController(context, root => workspaceFacts.incomplete ? undefined : snapshot(workspaceFacts, root));
    context.subscriptions.push(...registerKarateDebugger((featurePath) => workbench.prepareDebugLaunch(featurePath)));
    workbench.onAssertionInserted = () => void reviewPrompt.success();
    workbenchHandle = workbench;
    context.subscriptions.push(workbench, ...workbench.register());

    // Register test status decorations provider
    const decorationProvider = new TestStatusDecorationProvider(context);

    // Register Test Explorer integration
    explorerHandle = new KarateTestController(context, testExecutor);
    context.subscriptions.push(decorationProvider);

    // Initialize AI-Powered Test Maintenance
    const specHashManager = new SpecHashManager(context);
    const specDiffAnalyzer = new SpecDiffAnalyzer();
    const testImpactAnalyzer = new TestImpactAnalyzer();

    // Start watching for spec changes
    const specWatcher = new SpecWatcher(context, async (specPath, metadata) => {
        await handleSpecChange(specPath, metadata, webviewProvider, specHashManager, specDiffAnalyzer, testImpactAnalyzer);
    });
    specWatcher.startWatching();
    logger.info('AI-Powered Test Maintenance: Initialized');

    // Command registrations
    const openApiCommand = vscode.commands.registerCommand(
        'karate-dsl.generateFromOpenAPI',
        () => generateFromOpenAPI(context)
    );

    const confluenceCommand = vscode.commands.registerCommand(
        'karate-dsl.generateFromConfluence',
        () => generateFromConfluence(context)
    );

    const showCopilotActivityCommand = vscode.commands.registerCommand(
        'karate-dsl.showCopilotActivity',
        () => CopilotLogger.show()
    );

    const clearCopilotActivityCommand = vscode.commands.registerCommand(
        'karate-dsl.clearCopilotActivity',
        () => CopilotLogger.clear()
    );

    const selectCopilotModelCommand = vscode.commands.registerCommand(
        'karate-dsl.selectCopilotModel',
        async () => {
            try {
                const { AIProviderRegistry } = await import('./services/ai/AIProviderRegistry');
                const models = await AIProviderRegistry.getInstance().getModels('copilot');
                const config = vscode.workspace.getConfiguration('karateDsl');
                const current = config.get<string>('ai.copilotModelId', '');
                const items = [
                    {
                        label: '$(sparkle) Automatic (quota-conscious)',
                        description: current ? '' : 'Current',
                        detail: 'Routes lightweight work to fast families and production generation to balanced families. Deep models stay explicit.',
                        modelId: ''
                    },
                    ...models.map(model => ({
                        label: model.name,
                        description: model.id === current
                            ? `Current${model.capabilityTier ? ` · ${model.capabilityTier}` : ''}`
                            : model.capabilityTier || 'Manual only',
                        detail: `${model.routingFamily || model.family || model.id}${model.costTier ? ` · ${model.costTier} cost tier` : ''}${model.maxInputTokens ? ` · ${model.maxInputTokens.toLocaleString()} input tokens` : ''}`,
                        modelId: model.id
                    }))
                ];
                const selection = await vscode.window.showQuickPick(items, {
                    placeHolder: 'Select a currently available Copilot model'
                });
                if (!selection) return;
                await config.update('ai.copilotModelId', selection.modelId, vscode.ConfigurationTarget.Global);
                vscode.window.showInformationMessage(selection.modelId
                    ? `Copilot model set to ${selection.label}`
                    : 'Copilot model selection set to quota-conscious automatic');
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to select model: ${error}`);
            }
        }
    );

    const configureAICommand = vscode.commands.registerCommand('karate-dsl.configureAI', async () => {
        const config = vscode.workspace.getConfiguration('karateDsl');
        const currentProvider = config.get<string>('ai.provider', 'copilot');
        const provider = await vscode.window.showQuickPick([
            { label: 'GitHub Copilot', description: currentProvider === 'copilot' || currentProvider === 'auto' ? 'Current · Recommended' : 'Recommended', value: 'copilot' },
            { label: 'Other VS Code model', description: currentProvider === 'vscode-lm' ? 'Current' : 'Uses an installed model provider', value: 'vscode-lm' },
            { label: 'Ollama', description: currentProvider === 'ollama' ? 'Current · Local' : 'Local', value: 'ollama' },
            { label: 'Claude API', description: currentProvider === 'claude-api' ? 'Current' : 'Anthropic API key required', value: 'claude-api' }
        ], { placeHolder: 'Select the AI provider used by all Karate features' });
        if (!provider) return;
        await config.update('ai.provider', provider.value, vscode.ConfigurationTarget.Global);

        if (provider.value === 'copilot') {
            const currentMode = config.get<string>('ai.modelMode', 'efficient');
            const mode = await vscode.window.showQuickPick([
                { label: 'Efficient', description: currentMode === 'efficient' ? 'Current · Default' : 'Default', detail: 'Fast families for lightweight tasks; balanced families for production Karate generation.', value: 'efficient' },
                { label: 'Balanced', description: currentMode === 'balanced' ? 'Current' : '', detail: 'Uses balanced-capability families for every AI task.', value: 'balanced' },
                { label: 'Highest quality', description: currentMode === 'highest-quality' ? 'Current · Higher quota use' : 'Higher quota use', detail: 'Uses deep-reasoning families. Explicit opt-in and never an automatic escalation.', value: 'highest-quality' }
            ], { placeHolder: 'Choose the Copilot model policy' });
            if (mode) {
                await config.update('ai.modelMode', mode.value, vscode.ConfigurationTarget.Global);
                await vscode.commands.executeCommand('karate-dsl.selectCopilotModel');
            }
        } else if (provider.value === 'vscode-lm') {
            const { AIProviderRegistry } = await import('./services/ai/AIProviderRegistry');
            const models = await AIProviderRegistry.getInstance().getModels('vscode-lm');
            if (models.length === 0) {
                vscode.window.showWarningMessage('No non-Copilot VS Code language model provider is currently available.');
                return;
            }
            const selection = await vscode.window.showQuickPick(models.map(model => ({
                label: model.name,
                description: model.vendor || '',
                detail: `${model.id}${model.maxInputTokens ? ` · ${model.maxInputTokens.toLocaleString()} input tokens` : ''}`,
                model
            })), { placeHolder: 'Select a live VS Code language model' });
            if (selection) {
                await config.update('ai.vscodeVendor', selection.model.vendor || '', vscode.ConfigurationTarget.Global);
                await config.update('ai.vscodeModelId', selection.model.id, vscode.ConfigurationTarget.Global);
            }
        } else if (provider.value === 'claude-api') {
            await vscode.commands.executeCommand('karate-dsl.setClaudeApiKey');
        }
    });

    const combinedCommand = vscode.commands.registerCommand(
        'karate-dsl.generateCombined',
        () => generateCombined(context)
    );

    const openPanelCommand = vscode.commands.registerCommand(
        'karate-dsl.openPanel',
        async () => webviewProvider.openExpandedWorkspace()
    );

    const generateFromExplorerCommand = vscode.commands.registerCommand(
        'karate-dsl.generateFromExplorer',
        async (uri: vscode.Uri) => {
            if (!uri) return;
            await vscode.commands.executeCommand('karateGenerator.mainView.focus');
            webviewProvider.postMessageToWebview({
                command: 'preFillSource',
                filePath: uri.fsPath,
                target: 'openapi'
            });
        }
    );

    const learnStyleFromExplorerCommand = vscode.commands.registerCommand(
        'karate-dsl.learnStyleFromExplorer',
        async (uri: vscode.Uri) => {
            if (!uri) return;
            await vscode.commands.executeCommand('karateGenerator.mainView.focus');
            webviewProvider.postMessageToWebview({
                command: 'preFillSource',
                filePath: uri.fsPath,
                target: 'style'
            });
        }
    );

    const migrateFeatureToV2Command = vscode.commands.registerCommand(
        'karate-dsl.migrateFeatureToV2',
        async (uri?: vscode.Uri) => {
            const target = uri || vscode.window.activeTextEditor?.document.uri;
            if (!target || path.extname(target.fsPath) !== '.feature') {
                vscode.window.showWarningMessage('Open or select a .feature file first.');
                return;
            }

            const confirm = await vscode.window.showWarningMessage(
                `Replace ${path.basename(target.fsPath)} with migrated Karate v2 content?`,
                { modal: true },
                'Migrate'
            );
            if (confirm !== 'Migrate') {
                return;
            }

            try {
                const document = await vscode.workspace.openTextDocument(target);
                const original = document.getText();
                const result = KarateV2Migrator.migrate(original, target.fsPath);
                if (result.content !== original) {
                    const edit = new vscode.WorkspaceEdit();
                    edit.replace(target, new vscode.Range(document.positionAt(0), document.positionAt(original.length)), result.content);
                    if (!await vscode.workspace.applyEdit(edit)) {
                        throw new Error('Could not apply migration edit');
                    }
                    await document.save();
                }

                const message = result.changes.length > 0
                    ? `Migrated ${path.basename(target.fsPath)}: ${result.changes.join(', ')}`
                    : `No required Karate v2 edits found in ${path.basename(target.fsPath)}`;
                const action = await vscode.window.showInformationMessage(
                    result.warnings.length > 0 ? `${message}. Warning: ${result.warnings.join('; ')}` : message,
                    'Use Karate v2 CLI',
                    'Keep Current CLI'
                );
                if (action === 'Use Karate v2 CLI') {
                    await vscode.workspace.getConfiguration('karateDsl.execution').update('karateVersion', '2.1.0', vscode.ConfigurationTarget.Workspace);
                    vscode.window.showInformationMessage('Workspace Karate CLI version set to 2.1.0. Java 21+ required.');
                }
            } catch (error) {
                logger.error('Karate v2 migration failed', error as Error);
                vscode.window.showErrorMessage(`Karate v2 migration failed: ${(error as Error).message}`);
            }
        }
    );

    const generateFromExplorerDirectCommand = vscode.commands.registerCommand(
        'karate-dsl.generateFromExplorerDirect',
        async (uri: vscode.Uri) => {
            if (!uri) return;

            try {
                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: "Generating Karate tests...",
                    cancellable: false
                }, async (progress) => {
                    progress.report({ increment: 10, message: "Parsing OpenAPI..." });

                    const { OpenAPIParser } = await import('./services/openApiParser');
                    const { FileUtils } = await import('./utils/fileUtils');
                    const { runGenerationForModel, toIncrementalProgress } = await import('./generation/vscode/runGeneration');
                    const { reportSummary } = await import('./generation/vscode/reportSummary');

                    const workspaceRoot = FileUtils.getWorkspaceRoot();
                    if (!workspaceRoot) {
                        throw new Error('No workspace folder is open');
                    }
                    const model = await new OpenAPIParser().parseModel(uri.fsPath);
                    const useAi = vscode.workspace.getConfiguration('karateDsl').get<boolean>('useCopilot', false);

                    const run = await runGenerationForModel({
                        context, workspaceRoot, model, sourceRef: path.basename(uri.fsPath), mode: 'openapi', useAi,
                        progress: toIncrementalProgress(progress, { from: 10, to: 100 })
                    });

                    logger.info(`Direct generation: ${run.createdPaths.join(', ') || '(none)'}`);
                    void reportSummary(run.summary, `OpenAPI: ${path.basename(uri.fsPath)}`, run.createdPaths[0]);

                    // Try to update history (if webview is ready)
                    try {
                        webviewProvider.postMessageToWebview({ command: 'getHistory' });
                    } catch (e) {
                        // Ignore if webview not ready
                    }
                });
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to generate tests: ${error}`);
                logger.error('Direct generation failed', error as Error);
            }
        }
    );

    const learnStyleFromExplorerDirectCommand = vscode.commands.registerCommand(
        'karate-dsl.learnStyleFromExplorerDirect',
        async (uri: vscode.Uri) => {
            if (!uri) return;

            try {
                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: "Learning style from sample...",
                    cancellable: false
                }, async (progress) => {
                    progress.report({ increment: 50 });

                    // Import StyleAnalyzer directly
                    const { StyleAnalyzer } = await import('./services/styleAnalyzer');

                    const style = StyleAnalyzer.analyze(uri.fsPath);

                    progress.report({ increment: 100 });

                    logger.info(`Learned style from: ${uri.fsPath}`);

                    vscode.window.showInformationMessage(
                        `✅ Style patterns learned! Indentation: ${style.indentation}, ` +
                        `Case: ${style.variableCase}, Comments: ${style.commentStyle}`
                    );

                    // Try to update webview if ready
                    try {
                        webviewProvider.postMessageToWebview({
                            command: 'styleLearnedDirect',
                            style: style
                        });
                    } catch (e) {
                        // Ignore if webview not ready
                    }
                });
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to learn style: ${error}`);
                logger.error('Style learning failed', error as Error);
            }
        }
    );

    // Diagnostic command to view tracked specs
    const viewTrackedSpecsCommand = vscode.commands.registerCommand(
        'karate-dsl.viewTrackedSpecs',
        async () => {
            const trackedSpecs = await specHashManager.getTrackedSpecs();

            if (trackedSpecs.length === 0) {
                vscode.window.showInformationMessage('No OpenAPI specs are currently being tracked. Generate tests from a spec to start tracking.');
                return;
            }

            const items = trackedSpecs.map(spec => ({
                label: path.basename(spec),
                description: spec,
                detail: 'Click to check for changes'
            }));

            const selected = await vscode.window.showQuickPick(items, {
                placeHolder: 'Tracked OpenAPI Specifications'
            });

            if (selected) {
                const hasChanges = await specWatcher.checkSpec(selected.description!);
                if (hasChanges) {
                    vscode.window.showInformationMessage(`Changes detected in ${selected.label}`);
                    const metadata = await specHashManager.getMetadata(selected.description!);
                    if (metadata) {
                        await handleSpecChange(selected.description!, metadata, webviewProvider, specHashManager, specDiffAnalyzer, testImpactAnalyzer);
                    }
                } else {
                    vscode.window.showInformationMessage(`No changes detected in ${selected.label}`);
                }
            }
        }
    );

    // Manual spec check command
    const checkSpecChangesCommand = vscode.commands.registerCommand(
        'karate-dsl.checkSpecChanges',
        async (folderPath?: string) => {
            const allTrackedSpecs = await specHashManager.getTrackedSpecs();
            const trackedSpecs = folderPath
                ? allTrackedSpecs.filter(specPath => {
                    const relative = path.relative(folderPath, specPath);
                    return relative === '' || (!relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
                })
                : allTrackedSpecs;

            if (trackedSpecs.length === 0) {
                vscode.window.showWarningMessage('No specs are being tracked. Generate tests from an OpenAPI spec first.');
                return;
            }

            let changesFound = 0;
            for (const specPath of trackedSpecs) {
                const hasChanges = await specWatcher.checkSpec(specPath);
                if (hasChanges) {
                    changesFound++;
                    const metadata = await specHashManager.getMetadata(specPath);
                    if (metadata) {
                        await handleSpecChange(specPath, metadata, webviewProvider, specHashManager, specDiffAnalyzer, testImpactAnalyzer);
                    }
                }
            }

            if (changesFound === 0) {
                vscode.window.showInformationMessage('✅ All tracked specs are up to date!');
            }
            await webviewProvider.showManagementArea('quality');
        }
    );

    // Manual OpenAPI diff comparison command
    const compareOpenAPIVersionsCommand = vscode.commands.registerCommand(
        'karate-dsl.compareOpenAPIVersions',
        async () => {
            try {
                const oldFile = await vscode.window.showOpenDialog({
                    canSelectMany: false,
                    filters: { 'OpenAPI': ['json', 'yaml', 'yml'] },
                    title: 'Select OLD OpenAPI Specification'
                });

                if (!oldFile || oldFile.length === 0) return;

                const newFile = await vscode.window.showOpenDialog({
                    canSelectMany: false,
                    filters: { 'OpenAPI': ['json', 'yaml', 'yml'] },
                    title: 'Select NEW OpenAPI Specification'
                });

                if (!newFile || newFile.length === 0) return;

                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: 'Comparing OpenAPI specifications...',
                    cancellable: false
                }, async (progress) => {
                    const { ManualDiffService } = await import('./services/manualDiffService');
                    const { KarateGenerator } = await import('./services/karateGenerator');
                    const { SharedStyleService } = await import('./services/SharedStyleService');

                    const diffService = new ManualDiffService();
                    const generator = new KarateGenerator();
                    const sharedStyle = SharedStyleService.loadSharedStyle();
                    if (sharedStyle) {
                        generator.setStyle(sharedStyle);
                    }

                    progress.report({ increment: 20 });
                    const diff = await diffService.compareSpecs(oldFile[0].fsPath, newFile[0].fsPath);

                    // Scenarios for added/modified endpoints come from the generation pipeline planner (scenarios only,
                    // no Feature/Background header, so they merge into existing files). Endpoints the planner cannot
                    // match fall back to the legacy generator.
                    const { renderScenariosForOperations, operationSourceRef } = await import('./generation/plan/ScenarioSnippets');
                    const { GeneratorConfigLoader } = await import('./generation/vscode/GeneratorConfigLoader');
                    const { OpenAPIParser } = await import('./services/openApiParser');
                    let snippetModel: Awaited<ReturnType<InstanceType<typeof OpenAPIParser>['parseModel']>> | undefined;
                    let snippetConfig: Awaited<ReturnType<typeof GeneratorConfigLoader.load>>['config'] | undefined;
                    try {
                        const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
                        snippetModel = await new OpenAPIParser().parseModel(newFile[0].fsPath);
                        snippetConfig = wsRoot ? (await GeneratorConfigLoader.load(wsRoot)).config : undefined;
                        if (!snippetConfig) {
                            const { DEFAULT_GENERATOR_CONFIG } = await import('./generation/config/GeneratorConfig');
                            snippetConfig = DEFAULT_GENERATOR_CONFIG;
                        }
                    } catch (error) {
                        logger.warn('Spec diff: could not build generation model; using legacy generator', error as Error);
                    }
                    const scenariosFor = (endpoint: any): string => {
                        if (snippetModel && snippetConfig) {
                            const text = renderScenariosForOperations(snippetModel, [operationSourceRef(endpoint.method, endpoint.path)], snippetConfig);
                            if (text) { return text; }
                        }
                        logger.info(`Spec diff: no pipeline operation for ${endpoint.method} ${endpoint.path}; using legacy generator`);
                        const legacy = generator.featureToString(generator.generateFromOpenAPI([endpoint], 'temp'));
                        const { runGate } = require('./generation/quality/QualityGate') as typeof import('./generation/quality/QualityGate');
                        const gate = runGate(legacy);
                        if (!gate.ok) {throw new Error(`Legacy scenario rejected by quality gate: ${gate.findings.filter(f => f.severity === 'error').map(f => f.ruleId).join(', ')}`);}
                        return legacy;
                    };

                    progress.report({ increment: 40 });
                    const featureFiles = await diffService.findFeatureFiles();

                    if (featureFiles.length === 0) {
                        vscode.window.showWarningMessage('No feature files found.');
                        return;
                    }

                    let updated = 0, added = 0, deprecated = 0;

                    for (const endpoint of diff.removed) {
                        const target = diffService.matchEndpointToFeatureFile(endpoint, featureFiles);
                        if (target) {
                            await diffService.removeScenarioFromFile(target, endpoint);
                            deprecated++;
                        }
                    }

                    for (const endpoint of diff.added) {
                        const target = diffService.matchEndpointToFeatureFile(endpoint, featureFiles);
                        if (target) {
                            const content = scenariosFor(endpoint);
                            await diffService.updateFeatureFile(target, endpoint, content);
                            added++;
                        }
                    }

                    for (const endpoint of diff.modified) {
                        const target = diffService.matchEndpointToFeatureFile(endpoint, featureFiles);
                        if (target) {
                            const content = scenariosFor(endpoint);
                            await diffService.updateFeatureFile(target, endpoint, content);
                            updated++;
                        }
                    }

                    vscode.window.showInformationMessage(
                        `✅ ${diff.summary} - Updated: ${updated}, Added: ${added}, Deprecated: ${deprecated}`
                    );
                });
            } catch (error) {
                logger.error('Error comparing specs', error as Error);
                vscode.window.showErrorMessage(`Failed: ${error}`);
            }
        }
    );

    // Show Coverage Dashboard command
    const showCoverageDashboardCommand = vscode.commands.registerCommand(
        'karate-dsl.showCoverageDashboard',
        async () => {
            await webviewProvider.showManagementArea('quality');
        }
    );

    context.subscriptions.push(vscode.commands.registerCommand('karate-dsl.insertJsonAssertions', insertAssertions));
    context.subscriptions.push(vscode.commands.registerCommand('karate-dsl.importCurl', importCurl));

    // Postman Collection Import command
    const importPostmanCommand = vscode.commands.registerCommand(
        'karate-dsl.importPostmanCollection',
        async (uriOrOptions?: vscode.Uri | GenerationCommandOptions) => {
            try {
                const invocation = isGenerationCommandOptions(uriOrOptions) ? uriOrOptions : undefined;
                const uri = invocation ? undefined : uriOrOptions as vscode.Uri | undefined;
                // Select collection file
                const collectionFile = uri || await vscode.window.showOpenDialog({
                    canSelectMany: false,
                    filters: { 'Postman Collection': ['json'] },
                    title: 'Select Postman Collection'
                });

                if (!collectionFile || (Array.isArray(collectionFile) && collectionFile.length === 0)) {
                    return;
                }

                const collectionPath = Array.isArray(collectionFile) ? collectionFile[0].fsPath : collectionFile.fsPath;

                // Ask for environment file (optional)
                const includeEnv = await vscode.window.showQuickPick(['Yes', 'No'], {
                    placeHolder: 'Do you want to include a Postman environment file?'
                });

                let environmentPath: string | undefined;
                if (includeEnv === 'Yes') {
                    const envFile = await vscode.window.showOpenDialog({
                        canSelectMany: false,
                        filters: { 'Postman Environment': ['json'] },
                        title: 'Select Postman Environment'
                    });

                    if (envFile && envFile.length > 0) {
                        environmentPath = envFile[0].fsPath;
                    }
                }

                // The management workspace already collected this choice. Standalone command
                // launches still ask because they have no inline generation controls.
                let useCopilot = invocation?.useCopilot;
                if (useCopilot === undefined) {
                    const useCopilotChoice = await vscode.window.showQuickPick(['Yes', 'No'], {
                        placeHolder: 'Use GitHub Copilot to enhance variable and script conversion?'
                    });
                    useCopilot = useCopilotChoice === 'Yes';
                }

                // Ask for output directory
                const workspaceFolders = vscode.workspace.workspaceFolders;
                if (!workspaceFolders) {
                    vscode.window.showErrorMessage('No workspace folder open');
                    return;
                }

                const outputDir = path.join(workspaceFolders[0].uri.fsPath, 'src', 'test', 'karate');

                // Import with progress
                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: 'Importing Postman Collection...',
                    cancellable: true
                }, async (progress, token) => {
                    progress.report({ increment: 20, message: 'Parsing collection...' });

                    const { PostmanImportService } = await import('./services/postmanImportService');
                    const { toIncrementalProgress } = await import('./generation/vscode/runGeneration');
                    const importService = new PostmanImportService(context);

                    progress.report({ increment: 20, message: 'Converting to Karate...' });

                    const result = await importService.importCollection(collectionPath, outputDir, {
                        preserveFolders: true,
                        convertScripts: true,
                        includeAuth: true,
                        useCopilot,
                        environmentFile: environmentPath
                    }, token, toIncrementalProgress(progress, { from: 40, to: 100 }));

                    if (result.success) {
                        const message = `✅ Successfully imported ${result.featuresCreated} feature file(s)!`;
                        const action = await vscode.window.showInformationMessage(
                            message,
                            'Open Folder',
                            'Dismiss'
                        );

                        if (action === 'Open Folder') {
                            const uri = vscode.Uri.file(outputDir);
                            await vscode.commands.executeCommand('revealInExplorer', uri);
                        }

                        // Show warnings if any
                        if (result.warnings.length > 0) {
                            // Full list goes to the output channel; the toast shows the first few only.
                            const { generationChannel } = await import('./generation/vscode/reportSummary');
                            generationChannel().appendLine(`Postman import warnings:\n${result.warnings.map(w => `  ${w}`).join('\n')}`);
                            const shown = result.warnings.slice(0, 3).join(', ');
                            const more = result.warnings.length > 3 ? ` (+${result.warnings.length - 3} more, see Karate Generation output)` : '';
                            vscode.window.showWarningMessage(`Import completed with warnings: ${shown}${more}`);
                        }

                        // Show unsupported features if any
                        if (result.unsupportedFeatures.length > 0) {
                            vscode.window.showInformationMessage(
                                `Note: ${result.unsupportedFeatures.join(', ')}`
                            );
                        }
                    } else {
                        vscode.window.showErrorMessage(`Import failed: ${result.warnings.join(', ')}`);
                    }
                });
            } catch (error) {
                if (error instanceof vscode.CancellationError) {
                    vscode.window.showInformationMessage('Import cancelled by user');
                    return;
                }
                logger.error('Postman import failed', error as Error);
                vscode.window.showErrorMessage(`Failed to import Postman collection: ${error}`);
            }
        }
    );

    // Test Execution Commands
    const runFeatureCommand = vscode.commands.registerCommand(
        'karate-dsl.runFeature',
        async (uri?: vscode.Uri) => {
            try {
                const featureUri = uri || vscode.window.activeTextEditor?.document.uri;
                if (!featureUri || !featureUri.fsPath.endsWith('.feature')) {
                    vscode.window.showWarningMessage('Please select a feature file to run');
                    return;
                }
                const featureFolderPath = vscode.workspace.getWorkspaceFolder(featureUri)?.uri.fsPath || workspaceRoot;
                if (!featureFolderPath) {
                    vscode.window.showWarningMessage('The selected feature is not inside an open workspace.');
                    return;
                }

                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: `Running ${path.basename(featureUri.fsPath)}...`,
                    cancellable: true
                }, async (progress, token) => {
                    progress.report({ increment: 10, message: 'Starting execution...' });

                    const result = await executeEditorSelection({
                        type: 'feature',
                        target: featureUri.fsPath,
                        buildTool: readExecutionSettings(featureUri.fsPath).defaultBuildTool,
                        workingDirectory: featureFolderPath
                    }, approved => testExecutor.execute(approved, token));

                    progress.report({ increment: 90, message: 'Execution complete' });

                    await attachFlakinessSummary(result, featureFolderPath);

                    // Save to history
                    await getTestHistoryService(featureFolderPath)?.saveResult(result);

                    // Update providers
                    codeLensProvider.updateResult(result);
                    decorationProvider.updateResult(result);

                    // Show report
                    if (shouldOpenRuns(featureUri.fsPath)) await webviewProvider.showManagementArea('runs');
                    if (result.status !== 'error') await publishZephyrResult(result);

                    const flakySummary = result.flakiness
                        ? ` | Tiers S:${result.flakiness.tierCounts.stable} W:${result.flakiness.tierCounts.watch} F:${result.flakiness.tierCounts.flaky} B:${result.flakiness.tierCounts.broken}`
                        : '';

                    showExecutionNotification(result, `Feature run${flakySummary}`);
                });
            } catch (error) {
                if (error instanceof vscode.CancellationError) return;
                logger.error('Feature execution failed', error as Error);
                vscode.window.showErrorMessage(`Failed to run feature: ${error}`);
            }
        }
    );

    const runScenarioCommand = vscode.commands.registerCommand(
        'karate-dsl.runScenario',
        async (uri?: vscode.Uri, line?: number, scenarioName?: string) => {
            try {
                const featureUri = uri || vscode.window.activeTextEditor?.document.uri;
                if (!featureUri) {
                    vscode.window.showWarningMessage('No feature file active');
                    return;
                }

                if (!featureUri.fsPath.endsWith('.feature')) {
                    vscode.window.showWarningMessage('Please open a .feature file to run scenarios');
                    return;
                }

                const editor = vscode.window.activeTextEditor;
                const scenarioLine = line !== undefined ? line : editor?.selection.active.line || 0;

                // Try to extract scenario name from document if not provided
                let detectedScenarioName = scenarioName;
                if (!detectedScenarioName && editor && editor.document.uri.fsPath === featureUri.fsPath) {
                    const document = editor.document;
                    // Search backwards from cursor to find the Scenario line
                    for (let i = scenarioLine; i >= 0; i--) {
                        const lineText = document.lineAt(i).text.trim();
                        if (lineText.startsWith('Scenario:') || lineText.match(/^Scenario\s+Outline:/)) {
                            const match = lineText.match(/Scenario(?:\s+Outline)?:\s*(.+)/);
                            if (match) {
                                detectedScenarioName = match[1].trim();
                                break;
                            }
                        }
                    }
                }

                const target = featureUri.fsPath;
                const displayName = detectedScenarioName || `line ${scenarioLine + 1}`;
                const featureFolderPath = vscode.workspace.getWorkspaceFolder(featureUri)?.uri.fsPath || workspaceRoot;
                if (!featureFolderPath) {
                    vscode.window.showWarningMessage('The selected feature is not inside an open workspace.');
                    return;
                }

                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: `Running scenario: ${displayName}...`,
                    cancellable: true
                }, async (progress, token) => {
                    progress.report({ increment: 10, message: 'Starting execution...' });

                    const result = await executeEditorSelection({
                        type: 'scenario',
                        target,
                        scenarioLine: scenarioLineFromEditorLine(scenarioLine),
                        scenarioName: detectedScenarioName,
                        buildTool: readExecutionSettings(featureUri.fsPath).defaultBuildTool,
                        workingDirectory: featureFolderPath
                    }, approved => testExecutor.execute(approved, token));

                    progress.report({ increment: 90, message: 'Execution complete' });

                    await attachFlakinessSummary(result, featureFolderPath);

                    // Save and update
                    await getTestHistoryService(featureFolderPath)?.saveResult(result);
                    codeLensProvider.updateResult(result);
                    decorationProvider.updateResult(result);

                    // Show report
                    if (shouldOpenRuns(featureUri.fsPath)) await webviewProvider.showManagementArea('runs');
                    if (result.status !== 'error') await publishZephyrResult(result);

                    showExecutionNotification(result, `Scenario "${displayName}"`);
                });
            } catch (error) {
                if (error instanceof vscode.CancellationError) return;
                logger.error('Scenario execution failed', error as Error);
                // Don't show error here as TestExecutor handles it
            }
        }
    );

    const runFolderCommand = vscode.commands.registerCommand(
        'karate-dsl.runFolder',
        async (target?: vscode.Uri | { folderPath?: string; environment?: string; parallel?: number; options?: TestExecutionOptions }) => {
            try {
                const profile = target && !(target instanceof vscode.Uri) ? target : undefined;
                const replayOptions = profile?.options;
                const folderPath = target instanceof vscode.Uri
                    ? target.fsPath
                    : profile?.folderPath || replayOptions?.workingDirectory || workspaceRoot;
                if (!folderPath) {
                    vscode.window.showWarningMessage('No folder selected');
                    return;
                }
                const executionWorkspaceRoot = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(folderPath))?.uri.fsPath || folderPath;

                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: replayOptions ? `Rerunning tests in ${path.basename(folderPath)}...` : `Running all tests in ${path.basename(folderPath)}...`,
                    cancellable: true
                }, async (progress, token) => {
                    const options: TestExecutionOptions = replayOptions ? {
                        ...replayOptions,
                        environment: profile?.environment || replayOptions.environment,
                        parallel: profile?.parallel || replayOptions.parallel,
                        workingDirectory: executionWorkspaceRoot
                    } : {
                        type: 'folder',
                        target: folderPath,
                        buildTool: readExecutionSettings(folderPath).defaultBuildTool,
                        ...(profile ? { environment: profile.environment } : {}),
                        parallel: profile?.parallel || vscode.workspace.getConfiguration('karateDsl', vscode.Uri.file(folderPath)).get('execution.parallelThreads') || 1,
                        workingDirectory: executionWorkspaceRoot
                    };
                    const execute = (approved:TestExecutionOptions) => testExecutor.execute(approved,token);
                    const result = profile ? await reviewHistoricalRun(executionWorkspaceRoot,options,execute) : await executeEditorSelection(options,execute);

                    await attachFlakinessSummary(result, executionWorkspaceRoot);

                    await getTestHistoryService(executionWorkspaceRoot)?.saveResult(result);
                    codeLensProvider.updateResult(result);
                    decorationProvider.updateResult(result);
                    if (shouldOpenRuns(folderPath)) await webviewProvider.showManagementArea('runs');
                    if (result.status !== 'error') await publishZephyrResult(result);

                    const flakySummary = result.flakiness
                        ? ` | Tiers S:${result.flakiness.tierCounts.stable} W:${result.flakiness.tierCounts.watch} F:${result.flakiness.tierCounts.flaky} B:${result.flakiness.tierCounts.broken}`
                        : '';
                    showExecutionNotification(result, `Folder run${flakySummary}`);
                });
            } catch (error) {
                if (error instanceof vscode.CancellationError) return;
                logger.error('Folder execution failed', error as Error);
                vscode.window.showErrorMessage(`Failed to run folder: ${error}`);
            }
        }
    );

    const runByTagsCommand = vscode.commands.registerCommand(
        'karate-dsl.runByTags',
        async (target?: { folderPath?: string }) => {
            try {
                const folderPath = target?.folderPath || workspaceRoot;
                if (!folderPath) {
                    vscode.window.showWarningMessage('No folder selected');
                    return;
                }
                const executionWorkspaceRoot = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(folderPath))?.uri.fsPath || folderPath;
                const tags = await vscode.window.showInputBox({
                    prompt: 'Enter tags to filter (comma-separated)',
                    placeHolder: 'e.g., @smoke, @regression'
                });

                if (!tags) return;

                const tagList = tags.split(',').map(t => t.trim().replace(/^@/, ''));

                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: `Running tests with tags: ${tagList.join(', ')}...`,
                    cancellable: true
                }, async (progress, token) => {
                    const result = await executeEditorSelection({
                        type: 'tags',
                        target: folderPath,
                        tags: tagList,
                        buildTool: readExecutionSettings(folderPath).defaultBuildTool,
                        workingDirectory: executionWorkspaceRoot
                    }, approved => testExecutor.execute(approved, token));

                    await attachFlakinessSummary(result, executionWorkspaceRoot);

                    await getTestHistoryService(executionWorkspaceRoot)?.saveResult(result);
                    codeLensProvider.updateResult(result);
                    decorationProvider.updateResult(result);
                    if (shouldOpenRuns(folderPath)) await webviewProvider.showManagementArea('runs');
                    if (result.status !== 'error') await publishZephyrResult(result);

                    const flakySummary = result.flakiness
                        ? ` | Tiers S:${result.flakiness.tierCounts.stable} W:${result.flakiness.tierCounts.watch} F:${result.flakiness.tierCounts.flaky} B:${result.flakiness.tierCounts.broken}`
                        : '';
                    showExecutionNotification(result, `Tag run${flakySummary}`);
                });
            } catch (error) {
                if (error instanceof vscode.CancellationError) return;
                logger.error('Tag-based execution failed', error as Error);
                vscode.window.showErrorMessage(`Failed to run tests by tags: ${error}`);
            }
        }
    );

    const showExecutionReportCommand = vscode.commands.registerCommand(
        'karate-dsl.showExecutionReport',
        async () => {
            await webviewProvider.showManagementArea('runs');
        }
    );

    const showTestHistoryCommand = vscode.commands.registerCommand(
        'karate-dsl.showTestHistory',
        async () => {
            await webviewProvider.showManagementArea('runs');
        }
    );

    // Clear Karate JAR cache command
    const clearKarateCacheCommand = vscode.commands.registerCommand(
        'karate-dsl.clearKarateCache',
        async () => {
            const cleared = KarateCliExecutor.clearJarCache(context.extensionPath, workspaceRoot);
            if (cleared) {
                vscode.window.showInformationMessage('✅ Karate JAR cache cleared. The JAR will be re-downloaded on next execution.');
            } else {
                vscode.window.showInformationMessage('No cached JAR found.');
            }
        }
    );

    // Session Recording Commands
    const startRecordingCommand = vscode.commands.registerCommand(
        'karate-dsl.startRecording',
        async () => {
            try {
                const { SessionRecorderService } = await import('./services/session/SessionRecorderService');
                const recorder = SessionRecorderService.getInstance();

                if (recorder.isRecording()) {
                    vscode.window.showWarningMessage('A recording session is already active');
                    return;
                }

                await recorder.startRecording();
            } catch (error) {
                logger.error('Failed to start recording', error as Error);
                vscode.window.showErrorMessage(`Failed to start recording: ${error}`);
            }
        }
    );

    const stopRecordingCommand = vscode.commands.registerCommand(
        'karate-dsl.stopRecording',
        async () => {
            try {
                const { SessionRecorderService } = await import('./services/session/SessionRecorderService');
                const recorder = SessionRecorderService.getInstance();

                if (!recorder.isRecording()) {
                    vscode.window.showWarningMessage('No active recording session');
                    return;
                }

                const requests = await recorder.stopRecording();

                if (requests.length > 0) {
                    // Trigger synthesis
                    vscode.commands.executeCommand('karate-dsl.synthesizeSession');
                }
            } catch (error) {
                logger.error('Failed to stop recording', error as Error);
                vscode.window.showErrorMessage(`Failed to stop recording: ${error}`);
            }
        }
    );

    const importHarCommand = vscode.commands.registerCommand(
        'karate-dsl.importHar',
        async (options?: GenerationCommandOptions) => {
            try {
                const { SessionRecorderService } = await import('./services/session/SessionRecorderService');
                const recorder = SessionRecorderService.getInstance();

                const requests = await recorder.importHarFile();

                if (requests.length > 0) {
                    // Offer to synthesize immediately
                    if (isGenerationCommandOptions(options)) {
                        vscode.commands.executeCommand('karate-dsl.synthesizeSession', options);
                    } else {
                        vscode.commands.executeCommand('karate-dsl.synthesizeSession');
                    }
                }
            } catch (error) {
                logger.error('Failed to import HAR file', error as Error);
                vscode.window.showErrorMessage(`Failed to import HAR file: ${error}`);
            }
        }
    );

    const synthesizeSessionCommand = vscode.commands.registerCommand(
        'karate-dsl.synthesizeSession',
        async (options?: GenerationCommandOptions) => {
            try {
                const { SessionRecorderService } = await import('./services/session/SessionRecorderService');
                const { SessionSynthesisService } = await import('./services/session/SessionSynthesisService');
                const { toIncrementalProgress } = await import('./generation/vscode/runGeneration');

                const recorder = SessionRecorderService.getInstance();
                const session = recorder.getCurrentSession();
                const requests = recorder.getSessionRequests();

                if (requests.length === 0) {
                    vscode.window.showWarningMessage('No requests to synthesize. Start recording or import a HAR file first.');
                    return;
                }

                // Reuse an explicit workspace choice. Recording and command-palette launches
                // retain the prompt because no AI preference was collected beforehand.
                const useCopilot = isGenerationCommandOptions(options)
                    ? { label: options.useCopilot ? 'AI enhancement' : 'Basic generation', value: options.useCopilot }
                    : await vscode.window.showQuickPick([
                        { label: '$(sparkle) Enhance with AI (Copilot)', value: true, description: 'Refine assertions with the skill pack; credentials are removed first' },
                        { label: '$(file-code) Basic Generation', value: false, description: 'Deterministic request/response scenario' }
                    ], {
                        placeHolder: `Generate Karate tests from ${requests.length} requests`
                    });

                if (!useCopilot) {
                    return;
                }

                const imported = session?.origin === 'har';
                const stamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
                const name = imported && session?.label ? session.label : `recorded-session-${stamp}`;

                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: 'Synthesizing Karate tests...',
                    cancellable: true
                }, async (progress, token) => {
                    progress.report({ increment: 10, message: 'Selecting API requests...' });
                    const service = new SessionSynthesisService(context);
                    const result = await service.synthesize(requests, {
                        name, mode: imported ? 'har' : 'session', useCopilot: useCopilot.value, sourceRef: imported ? `${name}.har` : name
                    }, token, toIncrementalProgress(progress, { from: 20, to: 100 }));

                    if (!result.success) {
                        vscode.window.showWarningMessage(`No feature was generated from the session: ${result.warnings.slice(-1)[0] ?? 'unknown reason'}`);
                        return;
                    }
                    if (result.createdFiles.length > 0) {
                        const doc = await vscode.workspace.openTextDocument(result.createdFiles[0]);
                        await vscode.window.showTextDocument(doc);
                    }
                    const enhancedLabel = useCopilot.value ? ' (AI requested)' : '';
                    vscode.window.showInformationMessage(
                        `✅ Generated ${result.featuresCreated} Karate feature(s) from ${requests.length} captured requests${enhancedLabel}. ${imported ? 'HAR imports' : 'Recorded sessions'} are inferred API sequences; review them before relying on them.`
                    );
                });
            } catch (error) {
                if (error instanceof vscode.CancellationError) {return;}
                logger.error('Failed to synthesize session', error as Error);
                vscode.window.showErrorMessage(`Failed to synthesize session: ${error}`);
            }
        }
    );

    // ===== v1.4.0: AI Provider Registry Initialization =====
    try {
        const { AIProviderRegistry } = require('./services/ai/AIProviderRegistry');
        const registry = AIProviderRegistry.getInstance();
        registry.initialize(context);
        logger.info('AIProviderRegistry initialized');
    } catch (error) {
        logger.error('Failed to initialize AIProviderRegistry', error as Error);
    }

    // ===== v1.4.0+: CI Repair Ingestors (pull/webhook/both) =====
    let ciWebhookIngestor: CIFailureIngestor | undefined;
    let ciPullIngestor: GitHubActionsPullIngestor | undefined;
    const repairService = new TestRepairService();
    const queueCiFailure = (payload: import('./services/ci/CIFailureIngestor').CIFailurePayload) => {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) return;
        new QualityWorkflowService(new WorkspaceEntityStore(folder.uri.fsPath)).upsertOpen({
            title: `CI failure: ${payload.scenarioName}`,
            severity: 'high',
            source: 'ci',
            sourceRef: `${payload.source}:${payload.runId || 'current'}:${payload.featurePath}:${payload.scenarioName}`,
            description: `${payload.featurePath} · ${payload.failedStep}. ${payload.errorMessage}`
        });
    };

    const disposeCiIngestors = () => {
        ciWebhookIngestor?.dispose();
        ciWebhookIngestor = undefined;
        ciPullIngestor?.dispose();
        ciPullIngestor = undefined;
    };

    const startCiIngestors = () => {
        disposeCiIngestors();

        const config = vscode.workspace.getConfiguration('karateDsl');
        const enabled = config.get<boolean>('ciRepair.enabled', false);
        if (!enabled) {
            logger.info('CI Repair: disabled');
            return;
        }

        const mode = config.get<'pull' | 'webhook' | 'both'>('ciRepair.mode', 'pull') || 'pull';
        logger.info(`CI Repair: mode=${mode}`);

        if (mode === 'webhook' || mode === 'both') {
            ciWebhookIngestor = new CIFailureIngestor();
            ciWebhookIngestor.onFailureReceived(async payload => {
                logger.info(`CI webhook failure received: ${payload.scenarioName}`);
                queueCiFailure(payload);
                await repairService.repair(payload);
            });
            ciWebhookIngestor.start();
        }

        if (mode === 'pull' || mode === 'both') {
            ciPullIngestor = new GitHubActionsPullIngestor(context);
            ciPullIngestor.onFailureReceived(async payload => {
                logger.info(`CI pull failure received: ${payload.scenarioName}`);
                queueCiFailure(payload);
                await repairService.repair(payload);
            });
            ciPullIngestor.start();
        }
    };

    startCiIngestors();
    context.subscriptions.push({
        dispose: () => disposeCiIngestors()
    });

    // ===== v1.4.0+: Extension-managed MCP Host =====
    const mcpHostService = new KarateMcpHostService(context, context.extensionPath);
    void mcpHostService.startIfEnabled();
    context.subscriptions.push(mcpHostService);

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('karateDsl.ciRepair')) {
                startCiIngestors();
            }
            if (e.affectsConfiguration('karateDsl.mcp')) {
                void mcpHostService.startIfEnabled();
            }
        })
    );

    // ===== v1.4.0: New Commands =====
    const generateFromGraphQLCommand = vscode.commands.registerCommand(
        'karate-dsl.generateFromGraphQL',
        async () => {
            try {
                const { generateFromGraphQL } = await import('./commands/generateFromGraphQL');
                await generateFromGraphQL(context);
            } catch (error) {
                logger.error('GraphQL generation failed', error as Error);
                vscode.window.showErrorMessage(`Failed to generate from GraphQL: ${error}`);
            }
        }
    );

    const generateFromDirectoryCommand = vscode.commands.registerCommand(
        'karate-dsl.generateFromDirectory',
        async (folderUri?: vscode.Uri) => {
            try {
                if (!folderUri) {
                    const folders = await vscode.window.showOpenDialog({
                        canSelectFolders: true,
                        canSelectFiles: false,
                        canSelectMany: false,
                        title: 'Select folder containing OpenAPI specs'
                    });
                    if (!folders || folders.length === 0) return;
                    folderUri = folders[0];
                }

                const { generateFromDirectory } = await import('./commands/generateFromDirectory');
                await generateFromDirectory(folderUri, context);
            } catch (error) {
                logger.error('Directory generation failed', error as Error);
                vscode.window.showErrorMessage(`Failed to generate from directory: ${error}`);
            }
        }
    );

    const generateFromJiraCommand = vscode.commands.registerCommand(
        'karate-dsl.generateFromJira',
        async () => {
            try {
                const { generateFromJira } = await import('./commands/generateFromJira');
                await generateFromJira(context);
            } catch (error) {
                logger.error('Jira generation failed', error as Error);
                vscode.window.showErrorMessage(`Failed to generate from Jira: ${error}`);
            }
        }
    );

    const setClaudeApiKeyCommand = vscode.commands.registerCommand(
        'karate-dsl.setClaudeApiKey',
        async () => {
            try {
                const { AIProviderRegistry } = await import('./services/ai/AIProviderRegistry');
                const registry = AIProviderRegistry.getInstance();
                const claude = registry.getClaudeProvider();

                const key = await vscode.window.showInputBox({
                    prompt: 'Enter your Anthropic API key',
                    password: true,
                    placeHolder: 'sk-ant-api03-...'
                });

                if (key) {
                    await claude.setApiKey(key);
                    vscode.window.showInformationMessage('✅ Claude API key stored securely');
                }
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to set API key: ${error}`);
            }
        }
    );

    const setGitHubTokenCommand = vscode.commands.registerCommand(
        'karate-dsl.setGitHubToken',
        async () => {
            const token = await vscode.window.showInputBox({
                prompt: 'Enter a GitHub Personal Access Token (Actions read access required)',
                password: true,
                ignoreFocusOut: true,
                placeHolder: 'github_pat_...'
            });

            if (!token) {
                return;
            }

            await context.secrets.store('karateDsl.github.token', token.trim());
            vscode.window.showInformationMessage('✅ GitHub token stored securely for CI pull mode');

            if (ciPullIngestor?.isRunning()) {
                void ciPullIngestor.pollOnce();
            }
        }
    );

    const setZephyrTokenCommand = vscode.commands.registerCommand(
        'karate-dsl.setZephyrToken',
        async () => {
            const token = await vscode.window.showInputBox({
                prompt: 'Enter your Zephyr Scale Cloud bearer token',
                password: true,
                ignoreFocusOut: true,
                placeHolder: 'Zephyr Scale API token'
            });

            if (!token) {
                return;
            }

            await context.secrets.store(ZEPHYR_TOKEN_KEY, token.trim());
            vscode.window.showInformationMessage('Zephyr bearer token stored securely');
        }
    );

    const showMcpConnectionInfoCommand = vscode.commands.registerCommand(
        'karate-dsl.showMcpConnectionInfo',
        async () => {
            try {
                const snippet = await mcpHostService.getConnectionSnippet(true);
                const doc = await vscode.workspace.openTextDocument({
                    content: snippet,
                    language: 'json'
                });
                await vscode.window.showTextDocument(doc, { preview: false });

                const action = await vscode.window.showInformationMessage(
                    'MCP connection snippet ready.',
                    'Copy Snippet',
                    'Rotate Token'
                );

                if (action === 'Copy Snippet') {
                    await vscode.env.clipboard.writeText(snippet);
                    vscode.window.showInformationMessage('MCP snippet copied to clipboard');
                } else if (action === 'Rotate Token') {
                    await mcpHostService.rotateToken();
                    const updated = await mcpHostService.getConnectionSnippet(true);
                    await vscode.env.clipboard.writeText(updated);
                    const updatedDoc = await vscode.workspace.openTextDocument({
                        content: updated,
                        language: 'json'
                    });
                    await vscode.window.showTextDocument(updatedDoc, { preview: false });
                    vscode.window.showInformationMessage('MCP token rotated and new snippet copied to clipboard');
                }
            } catch (error) {
                logger.error('Failed to show MCP connection info', error as Error);
                vscode.window.showErrorMessage(`Failed to show MCP connection info: ${(error as Error).message}`);
            }
        }
    );

    const showCIBridgeGuideCommand = vscode.commands.registerCommand(
        'karate-dsl.showCIBridgeGuide',
        async () => {
            const { CIBridgeScripts } = await import('./services/ci/CIBridgeScripts');
            await CIBridgeScripts.showIntegrationGuide();
        }
    );

    const huntApiBugsCommand = vscode.commands.registerCommand(
        'karate-dsl.huntApiBugs',
        async (uri?: vscode.Uri) => {
            try {
                const specPath = await resolveBugHunterSpecPath(uri);
                if (!specPath) {
                    return;
                }

                const { OpenAPIParser } = await import('./services/openApiParser');
                let baseUrl = await new OpenAPIParser().parseBaseUrl(specPath);
                if (!baseUrl) {
                    baseUrl = await vscode.window.showInputBox({
                        prompt: 'Base URL to probe (OpenAPI servers.url missing or invalid)',
                        placeHolder: 'https://staging.example.com',
                        validateInput: (value) => {
                            try {
                                const url = new URL(value);
                                return ['http:', 'https:'].includes(url.protocol) ? undefined : 'Enter a valid http(s) URL';
                            } catch {
                                return 'Enter a valid http(s) URL';
                            }
                        }
                    });
                }

                if (!baseUrl) {
                    return;
                }

                const config = vscode.workspace.getConfiguration('karateDsl.bugHunter');
                const hostname = new URL(baseUrl).hostname.toLowerCase();
                const allowedHosts = config.get<string[]>('allowedHosts', []).map(host => host.toLowerCase());
                const localHostnames = new Set(['localhost', '127.0.0.1', '::1']);
                if (!localHostnames.has(hostname) && !allowedHosts.includes(hostname)) {
                    vscode.window.showErrorMessage(`Bug Hunter blocked ${hostname}. Add it to karateDsl.bugHunter.allowedHosts to allow live probes.`);
                    return;
                }
                const safeMode = config.get<boolean>('safeMode', true);
                const includeDestructiveMethods = config.get<boolean>('includeDestructiveMethods', false);

                if (!safeMode && includeDestructiveMethods) {
                    const confirm = await vscode.window.showWarningMessage(
                        'Bug Hunter destructive probes can create, update, or delete data. Use only against disposable local or staging environments.',
                        { modal: true },
                        'Run destructive probes'
                    );
                    if (confirm !== 'Run destructive probes') {
                        return;
                    }
                }

                const authHeader = await resolveBugHunterAuthHeader(context);
                const { ApiBugHunterService } = await import('./services/bugHunter/ApiBugHunterService');
                const service = new ApiBugHunterService();

                const result = await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: 'Karate API Bug Hunter',
                    cancellable: false
                }, async (progress) => {
                    return service.hunt(specPath, {
                        baseUrl,
                        authHeader,
                        safeMode,
                        includeDestructiveMethods,
                        maxRequests: config.get<number>('maxRequests', 100),
                        timeoutMs: config.get<number>('timeoutMs', 5000),
                        concurrency: config.get<number>('concurrency', 2),
                        onProgress: (completed, total, probeName) => {
                            progress.report({ message: `${completed}/${total} ${probeName}` });
                        }
                    });
                });

                const reproFile = result.findings.length > 0
                    ? await writeBugHunterReproFeature(result.reproFeature, specPath)
                    : undefined;

                const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(specPath));
                if (workspaceFolder) {
                    const workflow = new QualityWorkflowService(new WorkspaceEntityStore(workspaceFolder.uri.fsPath));
                    for (const finding of result.findings) {
                        workflow.upsertOpen({
                            title: `Bug Hunter: ${finding.category} on ${finding.endpoint.method} ${finding.endpoint.path}`,
                            severity: finding.severity === 'medium' ? 'normal' : finding.severity,
                            source: 'bug-hunter',
                            sourceRef: `${specPath}:${finding.category}:${finding.endpoint.method}:${finding.endpoint.path}`,
                            description: `Observed: ${finding.observed}. Expected: ${finding.expected}.`
                        });
                    }
                }

                await webviewProvider.showBugHunterReport({
                    baseUrl: result.baseUrl,
                    totalProbes: result.totalProbes,
                    executedProbes: result.executedProbes,
                    skippedProbes: result.skippedProbes,
                    completedAt: result.completedAt,
                    reproFile: reproFile ? path.basename(reproFile) : undefined,
                    findings: result.findings.map(finding => ({
                        category: finding.category,
                        severity: finding.severity,
                        method: finding.endpoint.method,
                        path: finding.endpoint.path,
                        expected: finding.expected,
                        observed: finding.observed,
                        curl: finding.curl,
                        karateScenario: finding.karateScenario
                    })),
                    probes: result.probes.map(probe => ({
                        name: probe.name,
                        method: probe.method,
                        path: probe.path,
                        category: probe.category,
                        status: probe.status,
                        reason: probe.reason,
                        responseStatus: probe.responseStatus,
                        durationMs: probe.durationMs,
                        findingId: probe.findingId
                    }))
                });

                const message = result.findings.length > 0
                    ? `API Bug Hunter found ${result.findings.length} issue(s).`
                    : 'API Bug Hunter completed with no findings.';
                vscode.window.showInformationMessage(message, ...(reproFile ? ['Open Repro Feature'] : [])).then(selection => {
                    if (selection === 'Open Repro Feature' && reproFile) {
                        vscode.window.showTextDocument(vscode.Uri.file(reproFile));
                    }
                });
            } catch (error) {
                logger.error('API Bug Hunter failed', error as Error);
                vscode.window.showErrorMessage(`API Bug Hunter failed: ${(error as Error).message}`);
            }
        }
    );

    const reportBugCommand = vscode.commands.registerCommand('karate-dsl.reportBug', async () => {
        const description = await vscode.window.showInputBox({
            title: 'Report a Karate extension issue',
            prompt: 'Optional: describe what went wrong',
            placeHolder: 'What did you expect to happen?'
        });
        const issueBody = encodeURIComponent([
            `Extension version: ${context.extension.packageJSON.version}`,
            `VS Code: ${vscode.version}`,
            `Platform: ${process.platform}`,
            '', description || ''
        ].join('\n'));
        await vscode.env.openExternal(vscode.Uri.parse(`https://github.com/mov2day/KaratePlugin/issues/new?body=${issueBody}`));
    });

    context.subscriptions.push(
        openApiCommand,
        confluenceCommand,
        combinedCommand,
        openPanelCommand,
        generateFromExplorerCommand,
        learnStyleFromExplorerCommand,
        migrateFeatureToV2Command,
        generateFromExplorerDirectCommand,
        learnStyleFromExplorerDirectCommand,
        viewTrackedSpecsCommand,
        checkSpecChangesCommand,
        compareOpenAPIVersionsCommand,
        showCoverageDashboardCommand,
        importPostmanCommand,
        selectCopilotModelCommand,
        configureAICommand,
        showCopilotActivityCommand,
        clearCopilotActivityCommand,
        runFeatureCommand,
        runScenarioCommand,
        runFolderCommand,
        runByTagsCommand,
        showExecutionReportCommand,
        showTestHistoryCommand,
        clearKarateCacheCommand,
        startRecordingCommand,
        stopRecordingCommand,
        importHarCommand,
        synthesizeSessionCommand,
        generateFromGraphQLCommand,
        generateFromDirectoryCommand,
        generateFromJiraCommand,
        setClaudeApiKeyCommand,
        setGitHubTokenCommand,
        setZephyrTokenCommand,
        showMcpConnectionInfoCommand,
        showCIBridgeGuideCommand,
        huntApiBugsCommand,
        reportBugCommand
    );
}

async function resolveBugHunterSpecPath(uri?: vscode.Uri): Promise<string | undefined> {
    if (uri?.fsPath && fs.existsSync(uri.fsPath) && fs.statSync(uri.fsPath).isFile()) {
        return uri.fsPath;
    }

    const files = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: {
            'OpenAPI Specs': ['json', 'yaml', 'yml']
        },
        title: 'Select OpenAPI spec for API Bug Hunter'
    });

    return files?.[0]?.fsPath;
}

async function resolveBugHunterAuthHeader(context: vscode.ExtensionContext): Promise<string | undefined> {
    const secretKey = 'karateDsl.bugHunter.authHeader';
    const saved = await context.secrets.get(secretKey);
    const choices = saved
        ? ['Use saved Authorization header', 'Enter Bearer token', 'Enter raw Authorization header', 'No auth']
        : ['Enter Bearer token', 'Enter raw Authorization header', 'No auth'];

    const choice = await vscode.window.showQuickPick(choices, {
        placeHolder: 'Optional auth for Bug Hunter probes'
    });

    if (!choice || choice === 'No auth') {
        return undefined;
    }

    if (choice === 'Use saved Authorization header') {
        return saved;
    }

    const input = await vscode.window.showInputBox({
        prompt: choice === 'Enter Bearer token' ? 'Bearer token for Authorization header' : 'Raw Authorization header value',
        password: true
    });

    if (!input) {
        return undefined;
    }

    const authHeader = choice === 'Enter Bearer token' ? `Bearer ${input.trim()}` : input.trim();
    await context.secrets.store(secretKey, authHeader);
    return authHeader;
}

async function writeBugHunterReproFeature(featureContent: string, specPath: string): Promise<string> {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.dirname(specPath);
    const outputSetting = vscode.workspace.getConfiguration('karateDsl').get<string>('outputPath', 'src/test/karate');
    const outputDir = path.isAbsolute(outputSetting) ? outputSetting : path.join(workspaceRoot, outputSetting);
    fs.mkdirSync(outputDir, { recursive: true });

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outputFile = path.join(outputDir, `bug-hunter-repro-${timestamp}.feature`);
    fs.writeFileSync(outputFile, featureContent, 'utf-8');
    return outputFile;
}

/**
 * Handle spec change detection
 */
async function handleSpecChange(
    specPath: string,
    metadata: any,
    webviewProvider: KarateWebviewProvider,
    specHashManager: SpecHashManager,
    specDiffAnalyzer: SpecDiffAnalyzer,
    testImpactAnalyzer: TestImpactAnalyzer
) {
    try {
        logger.info(`Spec change detected: ${specPath}`);

        const source = await vscode.workspace.fs.readFile(vscode.Uri.file(specPath));
        const current = contract(Buffer.from(source).toString('utf8'));
        const diff = specDiffAnalyzer.compareTracked(metadata,current);
        logger.info(`Diff summary: ${diff.summary}`);

        // Analyze impact
        const affected = testImpactAnalyzer.analyzeImpact(diff, metadata);

        if (affected.length === 0 && !diff.modified.length && !diff.removed.length && !diff.added.length) {
            logger.info('No test impact detected');
            return;
        }

        const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(specPath));
        if (workspaceFolder) {
            const workflow = new QualityWorkflowService(new WorkspaceEntityStore(workspaceFolder.uri.fsPath));
            for (const impact of affected) {
                const change = impact.endpointChange;
                const reference = [specPath, change?.method || '', change?.path || impact.scenarioName, impact.suggestedAction].join(':');
                workflow.upsertOpen({
                    title: `Spec change: ${impact.scenarioName}`,
                    severity: impact.changeImpact === 'high' ? 'high' : impact.changeImpact === 'medium' ? 'normal' : 'low',
                    source: 'spec-diff',
                    sourceRef: reference,
                    description: `${impact.reason} Suggested action: ${impact.suggestedAction}.`
                });
            }
        }

        // Check if this spec is currently being processed
        if (processingSpecs.has(specPath)) {
            logger.info(`Spec ${specPath} is currently being processed, skipping notification`);
            return;
        }

        // Check if we recently showed a notification for this spec
        const lastNotification = shownNotifications.get(specPath);
        const now = Date.now();
        if (lastNotification && (now - lastNotification) < NOTIFICATION_COOLDOWN_MS) {
            logger.info(`Notification cooldown active for ${specPath}, skipping`);
            return;
        }

        // Mark that we're showing a notification
        shownNotifications.set(specPath, now);

        // Show notification
        const fileName = path.basename(specPath);
        const action = await vscode.window.showInformationMessage(
            `📋 ${fileName} has changed (${diff.summary})`,
            'Review impact',
            'Update with Copilot',
            'Ignore'
        );

        if (action === 'Review impact') {
            await vscode.commands.executeCommand('karate-dsl.contractImpact',specPath);
        } else if (action === 'Update with Copilot') {

            // Mark spec as being processed
            processingSpecs.add(specPath);
            logger.info(`Marked ${specPath} as processing, blocking further notifications`);

            // Use Copilot to intelligently fix tests
            await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: 'Fixing tests with GitHub Copilot...',
                cancellable: false
            }, async (progress) => {
                try {
                    const { CopilotTestFixService } = await import('./services/copilotTestFixService');
                    const fixService = new CopilotTestFixService();

                    progress.report({ increment: 20, message: 'Analyzing changes...' });

                    // For Copilot fix, we need the old spec content
                    // We'll create a temporary file with the old content from metadata
                    const tempOldSpec = path.join(path.dirname(specPath), '.old-spec-temp.yaml');
                    const fs = await import('fs');

                    // Reconstruct old spec from metadata (simplified)
                    const oldSpecContent = `# Old spec (reconstructed from metadata)\npaths:\n${metadata.endpoints.map((e: any) => `  ${e.path}:\n    ${e.method}:\n      summary: ${e.operationId || 'endpoint'}`).join('\n')}`;
                    fs.writeFileSync(tempOldSpec, oldSpecContent, 'utf-8');

                    progress.report({ increment: 50, message: 'Applying AI-powered fixes...' });

                    const result = await fixService.fixTestsWithCopilot(
                        tempOldSpec,
                        specPath,
                        affected
                    );

                    // Clean up temp file
                    fs.unlinkSync(tempOldSpec);

                    // Update hash to prevent repeated notifications
                    const crypto = await import('crypto');
                    const content = fs.readFileSync(specPath, 'utf-8');
                    const newHash = crypto.createHash('sha256').update(content).digest('hex');
                    metadata.specHash = newHash;
                    await specHashManager.saveMetadata(metadata);
                    logger.info(`Updated hash after Copilot fix to prevent re-notification`);

                    progress.report({ increment: 100 });

                    if (result.errors.length > 0) {
                        vscode.window.showWarningMessage(
                            `✅ Updated ${result.updated} test(s) with Copilot. ${result.errors.length} error(s) occurred.`
                        );
                    } else {
                        vscode.window.showInformationMessage(
                            `✅ Successfully updated ${result.updated} test(s) with GitHub Copilot!`
                        );
                    }
                } catch (error) {
                    logger.error('Copilot fix failed', error as Error);
                    vscode.window.showErrorMessage(`Failed to fix tests with Copilot: ${error}`);
                } finally {
                    // Always remove processing flag
                    processingSpecs.delete(specPath);
                    logger.info(`Removed ${specPath} from processing, notifications re-enabled`);
                }
            });
        } else if (action === 'Ignore') {
            // Update the stored hash to current hash to prevent repeated notifications
            const fs = await import('fs');
            const crypto = await import('crypto');
            const content = fs.readFileSync(specPath, 'utf-8');
            const newHash = crypto.createHash('sha256').update(content).digest('hex');

            metadata.specHash = newHash;
            await specHashManager.saveMetadata(metadata);

            logger.info(`Ignored changes for ${specPath}, updated hash to prevent re-notification`);
            vscode.window.showInformationMessage('Changes ignored. You won\'t be notified about these changes again.');
        }
    } catch (error) {
        logger.error('Error handling spec change', error as Error);

        processingSpecs.delete(specPath);
        vscode.window.showWarningMessage('Cannot compare '+path.basename(specPath)+'. Previous baseline retained.');
    }
}

export function deactivate() {
    logger.info('Karate DSL Generator extension deactivated');
}
