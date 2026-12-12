import * as vscode from 'vscode';
import { curlDraft } from './curlDraft';

export async function importCurl(): Promise<void> {
    let source: string;
    try {
        source = await vscode.env.clipboard.readText();
    } catch {
        void vscode.window.showErrorMessage('Cannot read the clipboard. Check editor permissions.');
        return;
    }
    let draft: string;
    try {
        draft = curlDraft(source);
    } catch {
        // Never echo pasted commands, parser errors or credentials.
        void vscode.window.showWarningMessage('Copy one Bash cURL request with an HTTP(S) URL, -X, -H and optional inline JSON. Shell expressions, files and unsupported flags are rejected.');
        return;
    }
    const status = await vscode.window.showInputBox({
        title: 'Import cURL as a Karate draft',
        prompt: 'Expected HTTP status (optional). Review host, path and field names before sharing.',
        placeHolder: 'Leave blank to add the assertion later',
        validateInput: value => !value || /^[1-5]\d\d$/.test(value) ? undefined : 'Enter a status from 100 to 599'
    });
    if (status === undefined) { return; }
    const content = draft + (status ? '  Then status ' + status + '\n' : '  # TODO: assert the expected status\n');
    const doc = await vscode.workspace.openTextDocument({ language: 'karate-dsl', content });
    await vscode.window.showTextDocument(doc);
}
