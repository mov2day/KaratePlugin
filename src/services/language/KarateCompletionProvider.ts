import * as vscode from 'vscode';
import * as path from 'path';
import { smartContext } from './smart/smartContext';
import { SmartItem, inlineSuggestion, smartItems } from './smart/smartCompletions';
import { WorkspaceFactsService } from './smart/WorkspaceFacts';
import { foldingRanges } from './smart/folding';

const KIND: Record<SmartItem['kind'], vscode.CompletionItemKind> = {
    keyword: vscode.CompletionItemKind.Keyword,
    snippet: vscode.CompletionItemKind.Snippet,
    operator: vscode.CompletionItemKind.Operator,
    marker: vscode.CompletionItemKind.EnumMember,
    variable: vscode.CompletionItemKind.Variable,
    function: vscode.CompletionItemKind.Function,
    property: vscode.CompletionItemKind.Property,
    value: vscode.CompletionItemKind.Value,
    tag: vscode.CompletionItemKind.Reference
};

/**
 * Built-in smart completion for the `karate-dsl` language only (never the official `karate` id).
 * Everything runs locally from the open file, the project's other features and karate-config.js; no model and no network.
 */
export class KarateCompletionProvider implements vscode.CompletionItemProvider {
    static readonly triggerCharacters = [' ', '#', "'", '"', '/', ':', '.', '@', '('];

    constructor(private readonly facts?: WorkspaceFactsService) {}

    async provideCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position
    ): Promise<vscode.CompletionItem[]> {
        const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
        this.facts?.sync(document);
        await this.facts?.ready;
        const extra = this.facts?.complete(document.fileName, position.line, linePrefix) ?? [];
        const context = smartContext(linePrefix);
        if (context.kind === 'path') {
            return this.paths(document, position, context.prefix, context.classpath);
        }
        if (context.kind === 'none') {
            return extra;
        }
        const lines = document.getText().split(/\r?\n/);
        const facts = this.facts ? await this.facts.facts(document.fileName) : undefined;
        return extra.concat(
            smartItems(context, lines, position.line, facts)
                .filter((s) => !extra.some((i) => i.label === s.label))
                .map((item) => {
                    const completion = new vscode.CompletionItem(item.label, KIND[item.kind]);
                    completion.detail = item.detail;
                    completion.sortText = item.sortText;
                    if (item.snippet) {
                        completion.insertText = new vscode.SnippetString(item.insertText ?? item.label);
                    } else if (item.insertText !== undefined) {
                        completion.insertText = item.insertText;
                    }
                    if (item.replaceTyped !== undefined) {
                        completion.range = new vscode.Range(
                            position.line,
                            position.character - item.replaceTyped,
                            position.line,
                            position.character
                        );
                    }
                    return completion;
                })
        );
    }

    private paths(
        document: vscode.TextDocument,
        position: vscode.Position,
        prefix: string,
        classpath: boolean
    ): vscode.CompletionItem[] {
        const index = this.facts?.index;
        const items: vscode.CompletionItem[] = [];
        if (!index) {
            return items;
        }
        const seen = new Set<string>();
        for (const root of index.bases(document.fileName, classpath)) {
            for (const [file, workspace] of index.roots) {
                if (workspace !== index.roots.get(document.fileName)) {
                    continue;
                }
                const rel = path.relative(root, file).split(path.sep).join('/');
                if (rel.startsWith('../') || !rel.startsWith(prefix) || seen.has(rel)) {
                    continue;
                }
                seen.add(rel);
                const item = new vscode.CompletionItem(rel, vscode.CompletionItemKind.File);
                item.range = new vscode.Range(
                    position.line,
                    position.character - prefix.length,
                    position.line,
                    position.character
                );
                items.push(item);
                if (items.length >= 200) {
                    return items;
                }
            }
        }
        return items;
    }
}

/** Ghost-text prediction of the next step from workflow rules and patterns in the same file. No model, nothing leaves the machine. */
export class KarateSmartInlineProvider implements vscode.InlineCompletionItemProvider {
    constructor(private readonly facts?: WorkspaceFactsService) {}

    async provideInlineCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position
    ): Promise<vscode.InlineCompletionItem[] | undefined> {
        if (document.languageId !== 'karate-dsl') {
            return undefined;
        }
        if (
            !vscode.workspace
                .getConfiguration('karateDsl.language', document.uri)
                .get<boolean>('smartSuggestions', true)
        ) {
            return undefined;
        }
        const text = inlineSuggestion(
            document.getText().split(/\r?\n/),
            position.line,
            position.character,
            this.facts ? await this.facts.facts(document.fileName) : undefined
        );
        return text ? [new vscode.InlineCompletionItem(text, new vscode.Range(position, position))] : undefined;
    }
}

/** Folds Feature, Rule, Background, Scenario, Scenario Outline, Examples and doc-strings. */
export class KarateFoldingProvider implements vscode.FoldingRangeProvider {
    provideFoldingRanges(document: vscode.TextDocument): vscode.FoldingRange[] {
        return foldingRanges(document.getText().split(/\r?\n/)).map(
            (range) => new vscode.FoldingRange(range.start, range.end, vscode.FoldingRangeKind.Region)
        );
    }
}
