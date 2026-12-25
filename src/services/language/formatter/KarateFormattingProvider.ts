import * as vscode from 'vscode';
import { readKarateDocument } from '../parser/KarateDocument';
import { formatLines } from './KarateFormatter';

export class KarateFormattingProvider implements vscode.DocumentFormattingEditProvider, vscode.DocumentRangeFormattingEditProvider {
    provideDocumentFormattingEdits(document: vscode.TextDocument, options: vscode.FormattingOptions) {
        return this.edit(document, options, 0, document.lineCount - 1);
    }

    provideDocumentRangeFormattingEdits(document: vscode.TextDocument, range: vscode.Range, options: vscode.FormattingOptions) {
        const first = range.start.line + (range.start.character > 0 ? 1 : 0);
        const last = range.end.line - (range.end.character < document.lineAt(range.end.line).text.length ? 1 : 0);
        return this.edit(document, options, first, last);
    }

    private edit(document: vscode.TextDocument, options: vscode.FormattingOptions, first: number, last: number) {
        if (first > last) { return []; }
        const config = vscode.workspace.getConfiguration('karateDsl.format', document);
        const range = new vscode.Range(document.lineAt(first).range.start, document.lineAt(last).range.end);
        const result = formatLines(readKarateDocument(document.getText()), {
            indent: options.insertSpaces ? ' '.repeat(options.tabSize) : '\t',
            embedded: config.get('embedded', false),
            alignTables: config.get('alignTables', true),
            blankLines: config.get<'preserve' | 'single'>('blankLines', 'single')
        }, first, last);
        return result === document.getText(range) ? [] : [vscode.TextEdit.replace(range, result)];
    }
}
