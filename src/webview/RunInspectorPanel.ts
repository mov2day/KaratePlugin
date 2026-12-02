import * as fs from 'fs';
import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import { InspectorModel, buildInspectorModel, inspectorFiles } from '../services/recorder/InspectorModel';
import { readRunBundle } from '../services/recorder/RunBundle';
import { RUN_BUNDLE_FILE } from '../services/recorder/RunRecorder';
import { renderInspectorHtml } from '../services/recorder/RunInspectorHtml';
import { logger } from '../utils/logger';

/** Shows one recorded run (run-bundle.json): scenarios, steps, requests, responses and variables at the failure. */
export class RunInspectorPanel implements vscode.Disposable {
    private panel: vscode.WebviewPanel | undefined;
    private model: InspectorModel | undefined;
    private ready = false;

    /** Opens the given bundle, or the newest one in the workspace. */
    async show(bundlePath?: string): Promise<void> {
        const file = bundlePath ?? await RunInspectorPanel.findLatestBundle();
        if (!file) {
            vscode.window.showInformationMessage(
                'No recorded run yet. Runs are recorded when you run tests with the standalone CLI on Karate 2.1 or newer and karateDsl.execution.recordRuns is on.'
            );
            return;
        }
        const bundle = readRunBundle(file);
        if (!bundle) {
            vscode.window.showErrorMessage(`This run recording could not be read: ${file}`);
            return;
        }
        this.model = buildInspectorModel(bundle);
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

    private post(): void {
        if (this.ready && this.model) { void this.panel?.webview.postMessage({ type: 'run', model: this.model }); }
    }

    private async handle(message: { type?: string; file?: unknown; line?: unknown }): Promise<void> {
        if (message?.type === 'ready') {
            this.ready = true;
            this.post();
        } else if (message?.type === 'open' && typeof message.file === 'string' && this.model) {
            // Only files named by the recording itself may be opened.
            if (!inspectorFiles(this.model).has(message.file) || !fs.existsSync(message.file)) {
                vscode.window.showWarningMessage('That file is not available on this machine.');
                return;
            }
            try {
                const document = await vscode.workspace.openTextDocument(vscode.Uri.file(message.file));
                const line = typeof message.line === 'number' && message.line > 0 ? Math.min(message.line, document.lineCount) - 1 : 0;
                const range = new vscode.Range(line, 0, line, 0);
                await vscode.window.showTextDocument(document, { selection: range, viewColumn: vscode.ViewColumn.Beside, preview: true });
            } catch (error) {
                logger.error('Run Inspector could not open a file', error as Error);
            }
        }
    }

    static async findLatestBundle(): Promise<string | undefined> {
        // The null exclude pattern matters: target/ is often hidden by files.exclude.
        const found = await vscode.workspace.findFiles(`**/target/karate-plugin-runs/*/${RUN_BUNDLE_FILE}`, null, 500);
        let latest: { file: string; modified: number } | undefined;
        for (const uri of found) {
            try {
                const modified = fs.statSync(uri.fsPath).mtimeMs;
                if (!latest || modified > latest.modified) { latest = { file: uri.fsPath, modified }; }
            } catch {
                // removed while searching
            }
        }
        return latest?.file;
    }

    dispose(): void {
        this.panel?.dispose();
    }
}
