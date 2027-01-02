import { reviewedInputs } from '../ReviewedInputs';
import { repairContext } from '../../core/RepairContext';
import { ActionPolicy, classicResources } from '../../core/ActionPolicy';
import { prepare } from '../../core/Patch';
import { applyGroup } from '../Recovery';
import { digest } from '../language/Contracts';
import { InputSanitizer } from '../InputSanitizer';
import { readRunBundle } from '../recorder/RunBundle';
import { runEvidence } from '../recorder/RunEvidence';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { OpenAPIParser } from '../openApiParser';
import { CoverageAnalyzer } from '../coverageAnalyzer';
import { TestExecutor } from '../execution/TestExecutor';
import { TestHistoryService } from '../execution/TestHistoryService';
import { FlakinessAnalyzer, ScenarioFlakiness } from '../flakiness/FlakinessAnalyzer';
import { FlakinessFixService } from '../flakiness/FlakinessFixService';
import { AIProviderRegistry } from '../ai/AIProviderRegistry';
import { CIFailurePayload } from '../ci/CIFailureIngestor';
import { TestExecutionResult } from '../../types';
import { ScenarioLocator } from '../ci/ScenarioLocator';
import { runGenerationForModel } from '../../generation/vscode/runGeneration';
import type { GeneratorConfig } from '../../generation/config/GeneratorConfig';

export interface KarateMcpToolOutcome {
    ok: boolean;
    text: string;
    data: Record<string, unknown>;
}

/**
 * Implements Karate MCP tool handlers with workspace path confinement.
 */
export class KarateMcpToolService {
    private readonly coverageAnalyzer = new CoverageAnalyzer();
    private readonly flakinessAnalyzer = new FlakinessAnalyzer();
    private readonly flakinessFixService = new FlakinessFixService();
    private readonly testExecutor: TestExecutor;
    private readonly scenarioLocator = new ScenarioLocator();

    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly extensionPath: string
    ) {
        this.testExecutor = new TestExecutor(extensionPath);
    }

    private async approved<T>(action: 'generate'|'run'|'suggest'|'repair', file: string, detail: string, run: () => Promise<T>) {
        const root = this.getWorkspaceRoot();
        const policy = new ActionPolicy(r => vscode.workspace.isTrusted && this.getWorkspaceRoot() === r);
        const effect = action === 'generate' || action === 'repair' ? 'apply' as const : 'execute' as const;
        policy.register('mcp.generate', 'apply');
        policy.register('mcp.repair', 'apply');
        policy.register('mcp.run', 'execute');
        policy.register('mcp.suggest', 'execute');
        const snapshot = () => {
            if (!this.resolveWorkspacePath(file, 'either') || vscode.workspace.textDocuments.some(d =>
                d.isDirty && (file === d.fileName || this.isInsideWorkspace(d.fileName, file)))) {
                throw Error('Save changes and review the target again');
            }
            const inputs = reviewedInputs(fs.realpathSync(root), [file], true);
            return digest(JSON.stringify([fs.realpathSync(file), detail, inputs]));
        };
        const intent = {version: 1 as const, action: 'mcp.' + action, effect, root, target: snapshot()};
        const grant = await policy.approve(intent, async () =>
            await vscode.window.showWarningMessage('Karate MCP · ' + action, {
                modal: true, detail: [root, this.workspaceRelative(file), detail].join('\n')
            }, 'Approve') === 'Approve');
        return policy.dispatch({...intent, target: snapshot()}, grant, run);
    }

    async generateTests(args: Record<string, unknown>): Promise<KarateMcpToolOutcome> {
        const specPathValue = this.readStringArg(args, 'spec_path');
        if (!specPathValue) {
            return this.invalidArgs('Missing required argument: spec_path');
        }

        const specPath = this.resolveWorkspacePath(specPathValue, 'file');
        if (!specPath) {
            return this.invalidArgs('spec_path must resolve inside the workspace');
        }

        const options = (args.options && typeof args.options === 'object')
            ? (args.options as Record<string, unknown>)
            : {};
        const strategy = this.readStringArg(options, 'structuring_strategy') || 'flat';
        const includeBackground = this.readBooleanArg(options, 'include_background', true);
        const scenarioTypes = this.readStringArrayArg(options, 'scenario_types');
        const httpMethods = this.readStringArrayArg(options, 'http_methods')?.map(m => m.toLowerCase());

        return this.approved('generate', specPath, 'Write protected features using local generation. ' + strategy + ' ' + JSON.stringify({scenarioTypes, httpMethods}), async () => {
        const parser = new OpenAPIParser();
        let model = await parser.parseModel(specPath);
        if (httpMethods && httpMethods.length > 0) {
            const methodSet = new Set(httpMethods);
            model = { ...model, operations: model.operations.filter(e => methodSet.has(e.method.toLowerCase())) };
        }
        const workspaceRoot = this.getWorkspaceRoot();
        const configuredTypes = (scenarioTypes ?? []).filter((type): type is 'positive' | 'negative' | 'edge' | 'boundary' | 'security' =>
            ['positive', 'negative', 'edge', 'boundary', 'security'].includes(type));
        const run = await runGenerationForModel({
            context: this.context, workspaceRoot, model, sourceRef: path.basename(specPath), mode: 'openapi', useAi: false,
            outputRoot: undefined,
            configure: (config: GeneratorConfig) => ({
                ...config,
                layout: { ...config.layout, strategy: strategy === 'domain' || strategy === 'method' ? strategy : 'flat' },
                scenarios: { ...config.scenarios, ...(configuredTypes.length ? { categories: configuredTypes } : {}) }
            }),
            progress: () => undefined,
            notes: includeBackground ? undefined : ['MCP option include_background is obsolete; the shared Karate v2 pipeline always emits a safe Background.']
        });
        const generatedFiles = run.createdPaths.map(fileName => ({ fileName: this.workspaceRelative(fileName) }));

        return {
            ok: true,
            text: `Generated ${generatedFiles.length} protected feature file(s) from ${path.basename(specPath)}.`,
            data: {
                specPath: this.workspaceRelative(specPath),
                totalEndpoints: model.operations.length,
                files: generatedFiles,
                warnings: run.warnings.length
            }
        };
        });
    }

    async checkCoverage(args: Record<string, unknown>): Promise<KarateMcpToolOutcome> {
        const specPathValue = this.readStringArg(args, 'spec_path');
        const featureDirValue = this.readStringArg(args, 'feature_dir');
        if (!specPathValue || !featureDirValue) {
            return this.invalidArgs('Missing required arguments: spec_path, feature_dir');
        }

        const specPath = this.resolveWorkspacePath(specPathValue, 'file');
        const featureDir = this.resolveWorkspacePath(featureDirValue, 'directory');
        if (!specPath || !featureDir) {
            return this.invalidArgs('spec_path and feature_dir must resolve inside the workspace');
        }

        const featureFiles = this.scanFeatureFiles(featureDir);
        const report = await this.coverageAnalyzer.analyzeCoverageWithFiles(specPath, featureFiles, false);

        const tested = report.endpoints
            .filter(e => e.covered)
            .map(e => `${e.method} ${e.path}`);
        const untested = report.endpoints
            .filter(e => !e.covered)
            .map(e => `${e.method} ${e.path}`);

        return {
            ok: true,
            text: `Coverage ${report.percentage.toFixed(1)}% (${report.coveredEndpoints}/${report.totalEndpoints}).`,
            data: {
                specPath: this.workspaceRelative(specPath),
                featureDir: this.workspaceRelative(featureDir),
                tested,
                untested,
                percent: Math.round(report.percentage * 10) / 10,
                totalEndpoints: report.totalEndpoints,
                coveredEndpoints: report.coveredEndpoints
            }
        };
    }

    async repairTest(args: Record<string, unknown>): Promise<KarateMcpToolOutcome> {
        const featurePathValue = this.readStringArg(args, 'feature_path');
        const scenarioName = this.readStringArg(args, 'scenario_name');
        const errorMessage = this.readStringArg(args, 'error_message');
        const apply = this.readBooleanArg(args, 'apply', false);
        const runId = this.readStringArg(args, 'ci_run_id');
        const scenarioTags = this.readStringArrayArg(args, 'scenario_tags');
        const scenarioLine = this.readNumberArg(args, 'scenario_line');

        if (!featurePathValue || !scenarioName || !errorMessage) {
            return this.invalidArgs('Missing required arguments: feature_path, scenario_name, error_message');
        }

        const featurePath = this.resolveWorkspacePath(featurePathValue, 'file');
        if (!featurePath) {
            return this.invalidArgs('feature_path must resolve inside the workspace');
        }
        if (!fs.existsSync(featurePath)) {
            return this.invalidArgs(`Feature file not found: ${featurePathValue}`);
        }

        const originalContent = fs.readFileSync(featurePath, 'utf-8');
        const payload: CIFailurePayload = {
            source: 'generic',
            featurePath: this.workspaceRelative(featurePath),
            scenarioName,
            scenarioTags,
            scenarioLine: scenarioLine && Number.isInteger(scenarioLine) && scenarioLine > 0 ? scenarioLine : undefined,
            failedStep: 'Unknown failed step',
            errorMessage,
            timestamp: Date.now(),
            runId
        };

        const match = this.scenarioLocator.find(originalContent, {name: scenarioName, tags: scenarioTags, line: payload.scenarioLine});
        if (!match) {return this.invalidArgs('Select one matching scenario before repair');}
        const masked = repairContext(originalContent.split(/\r?\n/).slice(match.startLine,match.endLine).join('\n'), errorMessage);
        const prompt = masked.prompt;
        const registry = AIProviderRegistry.getInstance();
        const rawRepair = await this.approved('suggest', featurePath,
            'Send only the following structural summary to the configured AI provider.\n' + prompt,
            () => registry.complete(InputSanitizer.maskEvidence(prompt), {
            maxTokens: 4096,
            temperature: 0.2,
            task: 'repair-scenario',
            systemPrompt: 'You are a Karate DSL test repair expert. Fix ONLY the broken scenario. Return the complete fixed Scenario block. Pure Karate DSL only. No markdown, no explanations.'
        }));

        if (!rawRepair.trim()) {
            return {
                ok: false,
                text: 'Repair generation returned empty output.',
                data: {
                    featurePath: this.workspaceRelative(featurePath),
                    scenarioName
                }
            };
        }

        const preview = this.cleanResponse(rawRepair);
        const cleanedRepair = masked.restore(preview);
        const updatedContent = this.replaceScenario(originalContent, payload, cleanedRepair);
        if (updatedContent === originalContent) {
            return {
                ok: false,
                text: `Could not apply repair because scenario "${scenarioName}" was not matched in ${path.basename(featurePath)}.`,
                data: {
                    featurePath: this.workspaceRelative(featurePath),
                    scenarioName,
                    patch: preview,
                    applied: false
                }
            };
        }

        const diff = this.buildScenarioDiff(originalContent, updatedContent, featurePath);
        const confidence = this.estimateConfidence(cleanedRepair, scenarioName);

        let applied = false;
        if (apply) {
            const root = this.getWorkspaceRoot();
            const file = this.workspaceRelative(featurePath);
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(featurePath));
            const journal = prepare([{path: file, before: originalContent, after: updatedContent}]);
            const valid = () => vscode.workspace.isTrusted && root === this.getWorkspaceRoot() &&
                !doc.isDirty && doc.getText() === originalContent && this.resolveWorkspacePath(file,'file') === featurePath;
            const edit = new vscode.WorkspaceEdit();
            edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(originalContent.length)), updatedContent);
            await this.approved('repair', featurePath, 'Apply this change in the editor for review before saving?\n' + diff,
                () => classicResources.use({kind:'edit',target:root,ids:[file],paths:[file]},
                    () => applyGroup(this.context,root,journal,valid,edit)));
            applied = doc.getText() === updatedContent;
            if (!applied) {return this.invalidArgs('No change applied. Review pending edits.');}
        }

        return {
            ok: true,
            text: apply
                ? `Repair generated and applied to ${path.basename(featurePath)}.`
                : `Repair generated for ${path.basename(featurePath)} (dry-run).`,
            data: {
                featurePath: this.workspaceRelative(featurePath),
                scenarioName,
                patch: preview,
                diff: this.buildScenarioDiff(prompt.split('\n').slice(3).join('\n'), preview, 'selected.feature'),
                confidence,
                applied
            }
        };
    }

    async listFlaky(args: Record<string, unknown>): Promise<KarateMcpToolOutcome> {
        const featureDirValue = this.readStringArg(args, 'feature_dir');
        const minRuns = this.readNumberArg(args, 'min_runs');
        if (!featureDirValue) {
            return this.invalidArgs('Missing required argument: feature_dir');
        }

        const featureDir = this.resolveWorkspacePath(featureDirValue, 'directory');
        if (!featureDir) {
            return this.invalidArgs('feature_dir must resolve inside the workspace');
        }

        const workspaceRoot = this.getWorkspaceRoot();
        const historyService = new TestHistoryService(workspaceRoot);
        const history = await historyService.getHistory(200);

        const config = vscode.workspace.getConfiguration('karateDsl');
        const windowSize = config.get<number>('flakiness.windowSize', 20);
        const threshold = config.get<number>('flakiness.threshold', 0.15);
        const report = this.flakinessAnalyzer.analyze(history, windowSize, threshold);

        const relativeDir = this.workspaceRelative(featureDir).replace(/\\/g, '/');
        let scenarios = report.scenarios.filter(s => this.isScenarioInsideFeatureDir(s, relativeDir));
        if (typeof minRuns === 'number' && Number.isFinite(minRuns) && minRuns > 0) {
            scenarios = scenarios.filter(s => s.runCount >= minRuns);
        }

        const withSuggestions: Array<Record<string, unknown>> = [];
        for (const scenario of scenarios.slice(0, 50)) {
            let suggestedFix: string | undefined;
            if (scenario.tier === 'flaky' || scenario.tier === 'broken') {
                suggestedFix = await this.flakinessFixService.suggestFix(scenario);
            }
            withSuggestions.push({
                featurePath: scenario.featurePath,
                scenarioName: scenario.scenarioName,
                score: scenario.flakiness,
                passRate: scenario.passRate,
                runCount: scenario.runCount,
                tier: scenario.tier,
                trend: scenario.trend,
                suggestedFix: suggestedFix || ''
            });
        }

        return {
            ok: true,
            text: `Found ${withSuggestions.length} flaky scenario candidate(s).`,
            data: {
                thresholds: report.thresholds,
                threshold: report.threshold,
                totalScenarios: report.totalScenarios,
                flakyCount: report.flakyCount,
                scenarios: withSuggestions
            }
        };
    }

    /** The failures of the newest recorded run in the workspace: location, error, last request and response. */
    async getRunEvidence(): Promise<KarateMcpToolOutcome> {
        const found = await vscode.workspace.findFiles('**/target/karate-plugin-runs/*/run-bundle.json', null, 500);
        const newest = found
            .map(uri => { try { return { file: uri.fsPath, modified: fs.statSync(uri.fsPath).mtimeMs }; } catch { return undefined; } })
            .filter((f): f is { file: string; modified: number } => !!f)
            .sort((a, b) => b.modified - a.modified)[0];
        const bundle = newest && readRunBundle(newest.file);
        if (!bundle) {
            return { ok: false, text: 'No recorded run was found. Runs are recorded on Karate 2.1 or newer.', data: { error: 'no_recording' } };
        }
        const evidence = runEvidence(bundle);
        return {
            ok: true,
            text: `Recorded run: ${bundle.summary.scenariosPassed} passed, ${bundle.summary.scenariosFailed} failed.`,
            data: { recording: newest!.file, ...evidence }
        };
    }

    async runFeature(args: Record<string, unknown>): Promise<KarateMcpToolOutcome> {
        const featurePathValue = this.readStringArg(args, 'feature_path');
        const featureDirValue = this.readStringArg(args, 'feature_dir');
        const tags = this.readStringArrayArg(args, 'tags');

        if (!featurePathValue && !featureDirValue && (!tags || tags.length === 0)) {
            return this.invalidArgs('Provide one of feature_path, feature_dir, or tags');
        }

        const workspaceRoot = this.getWorkspaceRoot();
        let executionType: 'feature' | 'folder' | 'tags' = 'feature';
        let target = '';

        if (featurePathValue) {
            const resolved = this.resolveWorkspacePath(featurePathValue, 'file');
            if (!resolved) {
                return this.invalidArgs('feature_path must resolve inside the workspace');
            }
            executionType = 'feature';
            target = resolved;
        } else if (featureDirValue) {
            const resolved = this.resolveWorkspacePath(featureDirValue, 'directory');
            if (!resolved) {
                return this.invalidArgs('feature_dir must resolve inside the workspace');
            }
            executionType = 'folder';
            target = resolved;
        } else {
            executionType = 'tags';
            target = workspaceRoot;
        }

        const result = await this.approved('run', target, 'Execute workspace code with the project runner. Tags ' + JSON.stringify(tags ?? []),
            () => this.testExecutor.execute({
            type: executionType,
            target,
            tags: tags || undefined,
            buildTool: 'auto',
            workingDirectory: workspaceRoot
        }));
        await new TestHistoryService(workspaceRoot).saveResult(result);

        return {
            ok: result.status !== 'error',
            text: `Execution ${result.status}: ${result.summary.passed}/${result.summary.totalScenarios} passed.`,
            data: this.serializeExecutionResult(result)
        };
    }

    private serializeExecutionResult(result: TestExecutionResult): Record<string, unknown> {
        return {
            id: result.id,
            status: result.status,
            summary: result.summary,
            features: result.features.map(f => ({
                status: f.status, passed: f.passed, failed: f.failed, skipped: f.skipped,
                scenarios: f.scenarios.map(({line, status, duration}) => ({line, status, duration}))
            }))
        };
    }

    private isScenarioInsideFeatureDir(scenario: ScenarioFlakiness, relativeDir: string): boolean {
        const normalized = scenario.featurePath.replace(/\\/g, '/');
        const dir = relativeDir.replace(/\\/g, '/').replace(/\/+$/, '');
        if (!dir || dir === '.') {
            return true;
        }
        return normalized === dir || normalized.startsWith(`${dir}/`);
    }

    private getWorkspaceRoot(): string {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) {
            throw new Error('No workspace folder open');
        }
        return path.resolve(workspaceRoot);
    }

    private resolveWorkspacePath(rawPath: string, expected: 'file' | 'directory' | 'either'): string | null {
        const workspaceRoot = this.getWorkspaceRoot();
        const resolved = path.resolve(path.isAbsolute(rawPath) ? rawPath : path.join(workspaceRoot, rawPath));
        if (!this.isInsideWorkspace(resolved, workspaceRoot)) {
            return null;
        }

        let ancestor = resolved;
        while (!fs.existsSync(ancestor)) {
            if (fs.lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink() || ancestor === path.dirname(ancestor)) {return null;}
            ancestor = path.dirname(ancestor);
        }
        if (!this.isInsideWorkspace(fs.realpathSync(ancestor), fs.realpathSync(workspaceRoot))) {return null;}
        if (expected !== 'either') {
            if (fs.existsSync(resolved)) {
                const stat = fs.statSync(resolved);
                if (expected === 'file' && !stat.isFile()) {
                    return null;
                }
                if (expected === 'directory' && !stat.isDirectory()) {
                    return null;
                }
            } else if (expected === 'file') {
                return resolved;
            } else {
                return null;
            }
        }

        return resolved;
    }

    private isInsideWorkspace(resolvedPath: string, workspaceRoot: string): boolean {
        const normalizedRoot = path.resolve(workspaceRoot);
        const normalizedPath = path.resolve(resolvedPath);
        return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}${path.sep}`);
    }

    private workspaceRelative(absolutePath: string): string {
        const workspaceRoot = this.getWorkspaceRoot();
        return path.relative(workspaceRoot, absolutePath).replace(/\\/g, '/');
    }

    private scanFeatureFiles(rootDir: string): string[] {
        const featureFiles: string[] = [];
        const queue: string[] = [rootDir];

        while (queue.length > 0) {
            const current = queue.shift()!;
            const entries = fs.readdirSync(current, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.name.startsWith('.')) {
                    continue;
                }
                const fullPath = path.join(current, entry.name);
                if (entry.isDirectory()) {
                    queue.push(fullPath);
                } else if (entry.isFile() && fullPath.toLowerCase().endsWith('.feature')) {
                    featureFiles.push(fullPath);
                }
            }
        }

        return featureFiles;
    }

    private cleanResponse(response: string): string {
        return response
            .replace(/```gherkin\n?/gi, '')
            .replace(/```\n?/g, '')
            .trim();
    }

    private replaceScenario(content: string, payload: CIFailurePayload, fixedScenario: string): string {
        return this.scenarioLocator.replace(content, {
            name: payload.scenarioName,
            tags: payload.scenarioTags,
            line: payload.scenarioLine
        }, fixedScenario) || content;
    }

    private buildScenarioDiff(before: string, after: string, filePath: string): string {
        if (before === after) {
            return '';
        }
        const beforeLines = before.split('\n');
        const afterLines = after.split('\n');
        const max = Math.max(beforeLines.length, afterLines.length);
        const diffLines: string[] = [];
        diffLines.push(`--- a/${path.basename(filePath)}`);
        diffLines.push(`+++ b/${path.basename(filePath)}`);
        for (let i = 0; i < max; i++) {
            const b = beforeLines[i];
            const a = afterLines[i];
            if (b === a) {
                continue;
            }
            if (typeof b === 'string') {
                diffLines.push(`-${b}`);
            }
            if (typeof a === 'string') {
                diffLines.push(`+${a}`);
            }
        }
        return diffLines.join('\n');
    }

    private estimateConfidence(patch: string, scenarioName: string): number {
        let score = 0.5;
        if (patch.includes(`Scenario: ${scenarioName}`) || patch.includes(`Scenario Outline: ${scenarioName}`)) {
            score += 0.2;
        }
        if (/\bWhen\b/.test(patch) && /\bThen\b/.test(patch)) {
            score += 0.15;
        }
        if (patch.length > 80) {
            score += 0.1;
        }
        if (/status\s+\d{3}/.test(patch)) {
            score += 0.05;
        }
        return Math.min(0.99, Math.round(score * 100) / 100);
    }

    private invalidArgs(message: string): KarateMcpToolOutcome {
        return {
            ok: false,
            text: message,
            data: { error: message }
        };
    }

    private readStringArg(source: Record<string, unknown>, key: string): string | undefined {
        const value = source[key];
        return typeof value === 'string' && value.trim() ? value.trim() : undefined;
    }

    private readStringArrayArg(source: Record<string, unknown>, key: string): string[] | undefined {
        const value = source[key];
        if (!Array.isArray(value)) {
            return undefined;
        }
        const strings = value.filter(v => typeof v === 'string').map(v => String(v).trim()).filter(Boolean);
        return strings.length > 0 ? strings : undefined;
    }

    private readBooleanArg(source: Record<string, unknown>, key: string, fallback: boolean): boolean {
        const value = source[key];
        return typeof value === 'boolean' ? value : fallback;
    }

    private readNumberArg(source: Record<string, unknown>, key: string): number | undefined {
        const value = source[key];
        if (typeof value === 'number' && Number.isFinite(value)) {
            return value;
        }
        return undefined;
    }
}
