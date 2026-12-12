import * as vscode from 'vscode';
import { assertionChoices } from './jsonAssertions';

export async function insertAssertions(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !['karate-dsl', 'karate'].includes(editor.document.languageId) &&
        !editor.document.fileName.endsWith('.feature')) {
        void vscode.window.showInformationMessage('Open a Karate feature and place the cursor after the request.');
        return;
    }
    const line = editor.document.lineAt(editor.selection.active.line);
    const version = editor.document.version;
    let choices;
    try {
        choices = assertionChoices(await vscode.env.clipboard.readText());
    } catch {
        void vscode.window.showWarningMessage('Copy a JSON object or array up to 256 KiB with simple field names. Check clipboard access.');
        return;
    }
    const selected = await vscode.window.showQuickPick(choices, {
        canPickMany: true, title: 'Select response checks to insert below the current line',
        placeHolder: 'Review field names. Optional match each checks assume a non-empty uniform array.'
    });
    if (!selected?.length) { return; }
    const indent = line.text.match(/^\s*/)?.[0] || '  ';
    if (editor !== vscode.window.activeTextEditor || editor.document.version !== version ||
        !await editor.edit(edit => edit.insert(line.range.end, selected.map(s => '\n' + indent + s.label).join('')))) {
        void vscode.window.showWarningMessage('The editor changed. Run the command again.');
    }
}
