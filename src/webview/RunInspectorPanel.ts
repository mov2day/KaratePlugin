import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import { InspectorModel, addLastGreenComparisons, buildInspectorModel, editorLine, findScenario, inspectorFiles, replayTarget } from '../services/recorder/InspectorModel';
import { RunBundle, readRunBundle } from '../services/recorder/RunBundle';
import { bestPathMatch, listRecordings } from '../services/recorder/RunHistory';
import { RUN_BUNDLE_FILE } from '../services/recorder/RunRecorder';
import { renderInspectorHtml } from '../services/recorder/RunInspectorHtml';
import { logger } from '../utils/logger';

const OLDER_RUNS_SEARCHED = 15;

/** Shows one recorded run (run-bundle.json): scenarios, steps, requests, responses and variables at the failure. */
export class RunInspectorPanel implements vscode.Disposable {
    private panel: vscode.WebviewPanel | undefined;
    private model: InspectorModel | undefined;
    private ready = false;
    private focus: string | undefined;

    /** Opens the given bundle, or the newest one in the workspace, optionally on one scenario. */
    async show(bundlePath?: string, focus?: { file?: string; line?: number; name?: string }): Promise<void> {
        const file = bundlePath ?? (await RunInspectorPanel.findBundles())[0]?.path;
        if (!file) {
            const setUp = 'Set up recording';
            const choice = await vscode.window.showInformationMessage(
                'No recorded run yet. Runs are recorded on Karate 2.1 or newer when karateDsl.execution.recordRuns is on.', setUp);
            if (choice === setUp) { await vscode.commands.executeCommand('karate-dsl.enableRunRecording'); }
            return;
        }
        const bundle = readRunBundle(file);
        if (!bundle) {
            vscode.window.showErrorMessage(`This run recording could not be read: ${file}`);
            return;
        }
        this.model = buildInspectorModel(bundle);
        addLastGreenComparisons(this.model, bundle, RunInspectorPanel.olderRuns(file));
        this.focus = focus ? findScenario(this.model, focus) : undefined;
        if (this.panel) {
            this.panel.reveal(undefined, false);
            this.post();
            return;
        }
        this.ready = false;
        this.panel = vscode.window.createWebviewPanel('karateGenerator.runInspector', 'Karate Run Inspector', vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
        this.panel.webview.onDidReceiveMessage(message => void this.handle(message));
        this.panel.onDidDispose(() => { this.panel = undefined; this.ready = false; });
        this.panel.webview.html = renderInspectorHtml(randomBytes(16).toString('base64'), this.panel.webview.cspSource);
    }

    /** Earlier recordings beside this one (`<runs>/<id>/run-bundle.json`), newest first. */
    private static olderRuns(file: string): RunBundle[] {
        return listRecordings(path.dirname(path.dirname(file)))
            .filter(r => r.path !== file)
            .slice(0, OLDER_RUNS_SEARCHED)
            .map(r => readRunBundle(r.path))
            .filter((b): b is RunBundle => !!b);
    }

    private post(): void {
        if (this.ready && this.model) { void this.panel?.webview.postMessage({ type: 'run', model: this.model, focus: this.focus }); }
    }

    private async handle(message: { type?: string; file?: unknown; line?: unknown; mode?: unknown; scenario?: unknown; key?: unknown }): Promise<void> {
        try {
            if (message?.type === 'ready') {
                this.ready = true;
                this.post();
            } else if (message?.type === 'open' && typeof message.file === 'string' && this.model) {
                // Only files named by the recording itself may be opened.
                if (!inspectorFiles(this.model).has(message.file)) { return; }
                const local = await RunInspectorPanel.localFile(message.file);
                if (!local) {
                    vscode.window.showWarningMessage('That file is not available on this machine.');
                    return;
                }
                await RunInspectorPanel.reveal(local, typeof message.line === 'number' ? message.line : undefined, vscode.ViewColumn.Beside);
            } else if (message?.type === 'replay' && this.model && typeof message.scenario === 'string' && typeof message.key === 'string') {
                await this.replay(message.mode === 'debug' ? 'debug' : 'workbench', message.scenario, message.key);
            }
        } catch (error) {
            logger.error('Run Inspector action failed', error as Error);
            vscode.window.showErrorMessage(`Run Inspector: ${(error as Error).message}`);
        }
    }

    /** Runs the scenario again up to the failing step. Recorded values are not injected: the requests are sent again. */
    private async replay(mode: 'workbench' | 'debug', scenario: string, key: string): Promise<void> {
        const target = this.model && replayTarget(this.model, scenario, key);
        const feature = target && await RunInspectorPanel.localFile(target.feature);
        const stepFile = target && await RunInspectorPanel.localFile(target.file);
        if (!target || !feature || !stepFile) {
            vscode.window.showWarningMessage('That scenario is not available on this machine.');
            return;
        }
        if (mode === 'workbench') {
            const line = editorLine(target.featureLine);
            if (line === undefined) {
                vscode.window.showWarningMessage('The recording does not say which line failed.');
                return;
            }
            const editor = await RunInspectorPanel.reveal(feature, target.featureLine, vscode.ViewColumn.Beside);
            // Workbench asks for confirmation itself before writing to a production-looking environment.
            await vscode.commands.executeCommand('karate-dsl.workbench.runToCursor', editor.document.uri, line);
            return;
        }
        const go = 'Debug';
        const choice = await vscode.window.showWarningMessage(
            'Debugging runs this feature again, sending its requests to your environment.', { modal: true }, go);
        if (choice !== go) { return; }
        if (target.line) {
            vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(stepFile), new vscode.Position(target.line - 1, 0)))]);
        }
        const uri = vscode.Uri.file(feature);
        await vscode.debug.startDebugging(vscode.workspace.getWorkspaceFolder(uri), {
            type: 'karate-dsl', request: 'launch', name: 'Debug recorded failure', feature, stopOnEntry: false
        });
    }

    private static async reveal(file: string, line: number | undefined, column: vscode.ViewColumn): Promise<vscode.TextEditor> {
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        const at = line && line > 0 ? Math.min(line, document.lineCount) - 1 : 0;
        return vscode.window.showTextDocument(document, { selection: new vscode.Range(at, 0, at, 0), viewColumn: column, preview: true });
    }

    /** The recorded path if it exists, else the matching workspace file (for recordings made on a CI runner). */
    private static async localFile(recorded: string): Promise<string | undefined> {
        if (fs.existsSync(recorded)) { return recorded; }
        const name = recorded.split(/[\\/]/).pop();
        if (!name || !name.endsWith('.feature')) { return undefined; }
        const found = await vscode.workspace.findFiles(`**/${name.replace(/[[\]{}*?]/g, '?')}`, '**/{node_modules,target,build}/**', 50);
        return bestPathMatch(recorded, found.map(uri => uri.fsPath));
    }

    /** Every recording in the workspace, newest first. */
    static async findBundles(): Promise<Array<{ path: string; modified: number }>> {
        // The null exclude pattern matters: target/ is often hidden by files.exclude.
        const found = await vscode.workspace.findFiles(`**/target/karate-plugin-runs/*/${RUN_BUNDLE_FILE}`, null, 500);
        const out: Array<{ path: string; modified: number }> = [];
        for (const uri of found) {
            try { out.push({ path: uri.fsPath, modified: fs.statSync(uri.fsPath).mtimeMs }); } catch { /* removed while searching */ }
        }
        return out.sort((a, b) => b.modified - a.modified);
    }

    dispose(): void {
        this.panel?.dispose();
    }
}
