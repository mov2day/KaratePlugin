import * as vscode from 'vscode';
import * as path from 'path';
import { WorkspaceFactsService, selectionKey } from './smart/WorkspaceFacts';
import { Point, SymbolInfo, Unit, matchOperation } from './Index';
import { issues, renamePlan } from './Checks';
import { contract, compare, snapshot, Snapshot, Evidence, freshness, Contract } from './Contracts';
import { SpecHashManager } from '../specHashManager';
import { SpecDiffAnalyzer } from '../specDiffAnalyzer';

const range = (p: Point) => new vscode.Range(p.line, p.col, p.line, p.col + p.name.length);
const location = (p: Point) => new vscode.Location(vscode.Uri.file(p.file), range(p));
const target = (file: string, line = 0) => new vscode.Location(vscode.Uri.file(file), new vscode.Position(line, 0));
const section = (s: SymbolInfo) => ['feature', 'scenario', 'outline', 'background'].includes(s.kind);
const symbol = (s: SymbolInfo) =>
    new vscode.SymbolInformation(
        s.name,
        s.kind === 'feature'
            ? vscode.SymbolKind.File
            : section(s)
              ? vscode.SymbolKind.Method
              : vscode.SymbolKind.Variable,
        path.basename(s.file),
        location(s)
    );
const selector = { language: 'karate-dsl', scheme: 'file' };
const config = { pattern: '**/karate-config*.js', scheme: 'file' };
const relative = (file: string) => vscode.workspace.asRelativePath(file);
const at = (pos: vscode.Position) => (p: Point) => range(p).contains(pos);
const scenario = (u: Unit, line: number) =>
    u.symbols.find((s) => section(s) && s.line === u.scopes[line])?.name ?? 'Background';

export function registerIntelligence(context: vscode.ExtensionContext, facts: WorkspaceFactsService) {
    const { index } = facts;
    const api = vscode.languages;
    const diagnostics = api.createDiagnosticCollection('karate-intelligence');
    const lenses = new vscode.EventEmitter<void>();
    const subscriptions = context.subscriptions;
    async function unit(doc: vscode.TextDocument) {
        facts.sync(doc);
        await facts.ready;
        return index.units.get(doc.fileName);
    }
    function symbolsAt(u: Unit, pos: vscode.Position) {
        const direct = u.symbols.filter(at(pos));
        if (direct.length) {
            return direct;
        }
        const link = u.links.find(
            (l) =>
                l.line === pos.line &&
                pos.character >= l.col &&
                pos.character <= l.col + l.name.length + (l.tag?.length ?? 0)
        );
        if (link) {
            return index
                .resolve(link)
                .flatMap(
                    (f) =>
                        index.units
                            .get(f)
                            ?.symbols.filter((s) =>
                                link.tag ? s.kind === 'tag' && s.name === link.tag : s.kind === 'feature'
                            ) ?? []
                );
        }
        const use = u.uses.find(at(pos));
        return use ? index.definition(use) : [];
    }
    function feedback(u: Unit) {
        return issues(index, u, facts.active(u.file)?.data);
    }
    let timer: NodeJS.Timeout | undefined;
    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(async () => {
            await facts.ready;
            lenses.fire();
            diagnostics.clear();
            for (const doc of vscode.workspace.textDocuments) {
                if (
                    doc.languageId !== 'karate-dsl' ||
                    !vscode.workspace.getConfiguration('karateDsl.language', doc).get('diagnostics', true)
                ) {
                    continue;
                }
                const u = index.units.get(doc.fileName);
                if (!u || u.source !== doc.getText()) {
                    continue;
                }
                diagnostics.set(
                    doc.uri,
                    feedback(u).map((f) => {
                        const d = new vscode.Diagnostic(
                            doc.lineAt(f.line).range,
                            f.message,
                            vscode.DiagnosticSeverity[f.severity]
                        );
                        d.source = f.severity === 'Error' ? 'Karate' : 'Karate review';
                        return d;
                    })
                );
            }
        }, 220);
    }
    subscriptions.push(
        diagnostics,
        lenses,
        facts.changed(schedule),
        vscode.workspace.onDidChangeConfiguration(schedule),
        vscode.workspace.onDidCloseTextDocument((d) => diagnostics.delete(d.uri)),
        { dispose: () => clearTimeout(timer) }
    );
    schedule();
    subscriptions.push(
        api.registerDefinitionProvider(selector, {
            async provideDefinition(doc, pos) {
                const u = await unit(doc);
                if (!u) {
                    return;
                }
                const syms = symbolsAt(u, pos);
                if (syms.length) {
                    return syms.map((s) =>
                        s.kind === 'tag' && s.target !== undefined ? target(s.file, s.target) : location(s)
                    );
                }
                const link = u.links.find(at(pos));
                if (link) {
                    return link.tag ? [] : index.resolve(link).map((f) => target(f));
                }
                const info = facts.operation(u, pos.line);
                if (info && /^(path|method|match|request)\b/.test(u.steps.get(pos.line) ?? '')) {
                    return target(info.spec, info.op.line);
                }
            }
        }),
        api.registerReferenceProvider([selector, config], {
            async provideReferences(doc, pos, opts) {
                const u = await unit(doc);
                if (!u) {
                    return [];
                }
                const syms = symbolsAt(u, pos);
                if (!syms.length) {
                    const link = u.links.find(at(pos));
                    return link ? index.resolve(link).flatMap((f) => index.incoming(f).map(location)) : [];
                }
                return syms.flatMap((s) => [
                    ...(opts.includeDeclaration ? [location(s)] : []),
                    ...index.references(s).map(location)
                ]);
            }
        }),
        api.registerHoverProvider(selector, {
            async provideHover(doc, pos) {
                const u = await unit(doc);
                if (!u) {
                    return;
                }
                const syms = symbolsAt(u, pos);
                const md = new vscode.MarkdownString();
                if (syms.length) {
                    for (const s of syms) {
                        const note = u.file === s.file ? u.source.split(/\r?\n/)[s.line - 1]?.trim() : '';
                        md.appendText(
                            s.name + ' · ' + (s.type ?? s.kind) + ' · ' + relative(s.file) + ':' + (s.line + 1) + '\n'
                        );
                        if (note?.startsWith('#')) {
                            md.appendText(note.slice(1));
                        }
                    }
                } else {
                    const info = facts.operation(u, pos.line);
                    if (!info) {
                        return;
                    }
                    const word = doc.getWordRangeAtPosition(pos);
                    const field =
                        word && /response\.([\w.]+)$/.exec(doc.lineAt(pos.line).text.slice(0, word.end.character))?.[1];
                    md.appendText(info.op.key + ' · ' + relative(info.spec));
                    if (field && info.op.fields[field]) {
                        md.appendText('\nOpenAPI ' + field + ' · ' + info.op.fields[field]);
                    }
                    if (field && info.recorded[field]) {
                        md.appendText('\nRecorded type · ' + info.recorded[field]);
                    }
                }
                return new vscode.Hover(md);
            }
        }),
        api.registerDocumentSymbolProvider(selector, {
            async provideDocumentSymbols(doc) {
                return (await unit(doc))?.symbols.filter(section).map(symbol);
            }
        }),
        api.registerWorkspaceSymbolProvider({
            async provideWorkspaceSymbols(query) {
                await facts.ready;
                return [...index.units.values()].flatMap((u) =>
                    u.symbols
                        .filter((s) => section(s) && s.name.toLowerCase().includes(query.toLowerCase()))
                        .map(symbol)
                );
            }
        }),
        api.registerDocumentLinkProvider(selector, {
            async provideDocumentLinks(doc) {
                const u = await unit(doc);
                return u?.links.flatMap((l) => {
                    const files = index.resolve(l);
                    if (files.length !== 1) {
                        return [];
                    }
                    const tags =
                        index.units.get(files[0])?.symbols.filter((t) => t.name === l.tag && t.kind === 'tag') ?? [];
                    if (l.tag && tags.length !== 1) {
                        return [];
                    }
                    const uri = vscode.Uri.file(files[0]).with({
                        fragment: tags.length ? 'L' + ((tags[0].target ?? tags[0].line) + 1) : ''
                    });
                    return [new vscode.DocumentLink(range({ ...l, name: l.name + (l.tag ?? '') }), uri)];
                });
            }
        }),
        api.registerCodeLensProvider(selector, {
            onDidChangeCodeLenses: lenses.event,
            async provideCodeLenses(doc) {
                const u = await unit(doc);
                if (!u) {
                    return [];
                }
                const incoming = index.incoming(u.file);
                return u.symbols.filter(section).map((s) => {
                    const refs =
                        s.kind === 'feature'
                            ? incoming
                            : incoming.filter(
                                  (l) => !l.tag || u.symbols.some((t) => t.name === l.tag && t.target === s.line)
                              );
                    return new vscode.CodeLens(range(s), {
                        title: refs.length + ' references · Dependencies',
                        command: 'karate-dsl.dependencies',
                        arguments: [u.file, s.line]
                    });
                });
            }
        }),
        api.registerRenameProvider(selector, {
            async prepareRename(doc, pos) {
                const u = await unit(doc);
                const s = u && symbolsAt(u, pos);
                if (!s || s.length !== 1 || !['variable', 'tag'].includes(s[0].kind) || s[0].file !== doc.fileName) {
                    throw new Error('Select a local variable or a unique tag declaration.');
                }
                return { range: range(u!.uses.find(at(pos)) ?? s[0]), placeholder: s[0].name };
            },
            async provideRenameEdits(doc, pos, newName) {
                const u = await unit(doc);
                const syms = u && symbolsAt(u, pos);
                if (!syms || syms.length !== 1 || facts.incomplete) {
                    throw new Error('Incomplete index or ambiguous selection.');
                }
                const s = syms[0],
                    edit = new vscode.WorkspaceEdit();
                const name = s.kind === 'tag' && !newName.startsWith('@') ? '@' + newName : newName;
                const points = renamePlan(index, s, name);
                for (const file of new Set(points.map((p) => p.file))) {
                    const before = index.units.get(file);
                    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
                    if (!before || before.source !== document.getText()) {
                        throw new Error('File changed. Retry rename.');
                    }
                }
                for (const p of points) {
                    edit.replace(vscode.Uri.file(p.file), range(p), name, {
                        needsConfirmation: points.some((v) => v.file !== s.file),
                        label: 'Review Karate rename'
                    });
                }
                return edit;
            }
        }),
        api.registerCodeActionsProvider(selector, {
            async provideCodeActions(doc, selection) {
                const u = await unit(doc);
                if (!u) {
                    return [];
                }
                const actions = feedback(u)
                    .filter((f) => f.line === selection.start.line && f.action && f.replacement)
                    .map((f) => {
                        const action = new vscode.CodeAction(f.action!, vscode.CodeActionKind.QuickFix);
                        action.edit = new vscode.WorkspaceEdit();
                        action.edit.replace(doc.uri, doc.lineAt(f.line).range, f.replacement!);
                        return action;
                    });
                const line = selection.start.line;
                const missing = u.links.find((l) => l.line === line && !l.dynamic && !index.resolve(l).length);
                if (missing && !missing.tag && !/[:]/.test(missing.name.replace(/^classpath:/, ''))) {
                    const candidates = [...index.roots].filter(
                        ([file, root]) =>
                            root === index.roots.get(u.file) &&
                            path.basename(file) === path.basename(missing.name.replace(/^classpath:/, ''))
                    );
                    for (const [file] of candidates.slice(0, 5)) {
                        const value = path.relative(path.dirname(u.file), file).split(path.sep).join('/');
                        if (!/^[\w./ -]+$/.test(value) || value.startsWith('../')) {
                            continue;
                        }
                        const fix = new vscode.CodeAction('Use ' + value, vscode.CodeActionKind.QuickFix);
                        fix.edit = new vscode.WorkspaceEdit();
                        fix.edit.replace(doc.uri, range(missing), value);
                        actions.push(fix);
                    }
                }
                const info = facts.operation(u, line);
                const step = u.steps.get(line) ?? '';
                if (info && /^(method|status|match)\b/.test(step)) {
                    const action = new vscode.CodeAction(
                        'Preview response assertions from OpenAPI',
                        vscode.CodeActionKind.Refactor
                    );
                    action.command = {
                        command: 'karate-dsl.previewAssertions',
                        title: action.title,
                        arguments: [u.file, line]
                    };
                    actions.push(action);
                }
                return actions;
            }
        })
    );
    async function pick() {
        const files = await vscode.window.showOpenDialog({
            canSelectMany: false,
            filters: { OpenAPI: ['json', 'yaml', 'yml'] }
        });
        const uri = files?.[0];
        if (!uri) {
            return;
        }
        const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
        if (!root || uri.scheme !== 'file') {
            throw new Error('Select a local OpenAPI file in this workspace.');
        }
        const current = contract(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8'));
        await context.workspaceState.update(selectionKey + root, uri.fsPath);
        const key = 'karate.baseline:' + uri.fsPath;
        if (!context.workspaceState.get(key)) {
            await context.workspaceState.update(key, snapshot(current));
        }
        await facts.load(uri);
        if (!facts.active(uri.fsPath)) { throw new Error('Contract could not be loaded'); }
        return uri.fsPath;
    }
    function command(id: string, run: (file?: string, line?: number) => Promise<unknown>) {
        subscriptions.push(
            vscode.commands.registerCommand(id, async (file?: string, line?: number) => {
                try {
                    await facts.ready;
                    await run(file, line);
                } catch {
                    vscode.window.showWarningMessage(
                        'Cannot analyze the selected workspace file. Check its format and references.'
                    );
                }
            })
        );
    }
    command('karate-dsl.previewAssertions', async (file, line) => {
        const doc = vscode.window.activeTextEditor?.document;
        const u = index.units.get(file ?? doc?.fileName ?? '');
        const info = u && facts.operation(u, line ?? vscode.window.activeTextEditor?.selection.active.line ?? 0);
        if (!info) {
            vscode.window.showInformationMessage(
                'Select a contract and place the cursor on a matching request or response check.'
            );
            return;
        }
        const checks = Object.entries(info.op.fields)
            .filter(([k, t]) => /^[A-Za-z_]\w*$/.test(k) && /^(integer|number|object|string|array|boolean)$/.test(t))
            .map(([k, t]) => '* match response.' + k + " == '#" + (t === 'integer' ? 'number' : t) + "'");
        if (!checks.length) {
            vscode.window.showInformationMessage('No shared, typed response fields for this operation.');
            return;
        }
        const content = ['# Draft only. Review optional and nullable properties before copying.', ...checks].join('\n');
        await vscode.window.showTextDocument(
            await vscode.workspace.openTextDocument({ language: 'karate-dsl', content })
        );
    });
    command('karate-dsl.selectContract', async () => {
        const file = await pick();
        if (file) {
            vscode.window.showInformationMessage(
                'Using ' + relative(file) + ' for Karate intelligence in this folder.'
            );
        }
    });
    command('karate-dsl.dependencies', async (file) => {
        file ??= vscode.window.activeTextEditor?.document.fileName;
        const u = file && index.units.get(file);
        if (!u) {
            return;
        }
        const rows: Array<{ label: string; description: string; loc?: vscode.Location }> = [];
        const affected = index.affected(u.file);
        for (const l of u.links) {
            const paths = index.resolve(l);
            const cycle = paths.length === 1 && (paths[0] === file || affected.some((x) => x.file === paths[0]));
            rows.push({
                label:
                    (cycle ? 'Cycle · ' : '') +
                    (paths.length === 1 ? 'Reads ' : 'Unresolved ') +
                    l.name +
                    (l.tag ?? ''),
                description: scenario(u, l.line),
                loc: paths.length === 1 ? target(paths[0]) : location(l)
            });
        }
        for (const l of affected) {
            const caller = index.units.get(l.file)!;
            rows.push({
                label: 'Affected · ' + scenario(caller, l.line),
                description: relative(l.file) + ':' + (l.line + 1),
                loc: location(l)
            });
        }
        for (const req of u.requests) {
            const info = facts.operation(u, req.line);
            if (info) {
                rows.push({
                    label: info.op.key,
                    description: relative(info.spec),
                    loc: target(info.spec, info.op.line)
                });
            }
        }
        const configs = new Set(index.config(u.file).map((s) => s.file));
        configs.forEach((f) => rows.push({ label: 'Configuration', description: relative(f), loc: target(f) }));
        const result = await vscode.window.showQuickPick(rows, {
            title: 'Dependencies · ' + relative(u.file),
            placeHolder: 'Open a resource or affected scenario',
            matchOnDescription: true
        });
        if (result?.loc) {
            await vscode.window.showTextDocument(result.loc.uri, { selection: result.loc.range });
        }
    });
    command('karate-dsl.contractImpact', async (file) => {
        const root =
            vscode.window.activeTextEditor &&
            vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri);
        const spec = file ?? (root && facts.selected(root.uri.fsPath)) ?? (await pick());
        if (!spec || !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(spec))) {
            return;
        }
        const data = contract(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(spec))).toString('utf8'));
        const key = 'karate.baseline:' + spec;
        const previous = context.workspaceState.get<Snapshot>(key);
        const manager = new SpecHashManager(context);
        const meta = await manager.getMetadata(spec);
        const diff = meta
            ? new SpecDiffAnalyzer().compareTracked(meta, data)
            : compare(previous ?? snapshot(data), data);
        const evidence = context.workspaceState.get<Record<string, Evidence>>('karate.evidence:' + spec, {});
        const unknown = !!meta && !meta.operations && diff.summary.startsWith('Unknown');
        const changes = [...diff.modified, ...diff.removed, ...diff.added];
        const operations = [
            ...data.operations,
            ...diff.removed.map((d) => ({
                key: d.method + ' ' + d.path,
                fields: {},
                request: {},
                required: [],
                line: 0
            }))
        ];
        const report = [
            'Contract impact · ' + relative(spec),
            diff.summary,
            'Static matches are candidates. Dynamic calls and paths may be missing.',
            'Freshness applies to the most recent coverage evaluation, independent of assertion quality.',
            ''
        ];
        const byOperation = new Map<string, Set<string>>();
        // Match removals against the full previous routing table, including unchanged literal paths.
        const removedKeys = new Set(operations.slice(data.operations.length).map(op => op.key));
        const addedKeys = new Set(diff.added.map(d => d.method + ' ' + d.path));
        const prior: Contract = { hash: data.hash, operations: operations.filter(op => !addedKeys.has(op.key)) };
        const tables = removedKeys.size ? [data, prior] : [data];
        const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(spec))?.uri.fsPath;
        for (const u of index.units.values()) {
            if (index.roots.get(u.file) !== folder) {
                continue;
            }
            let callers: string[] | undefined;
            for (const r of u.requests) {
                for (const routes of tables) {
                    const matches = matchOperation(r, routes);
                    if (matches.length !== 1) {
                        continue;
                    }
                    const key = matches[0].key;
                    if (routes === prior && !removedKeys.has(key)) { continue; }
                    const rows = byOperation.get(key) ?? new Set<string>();
                    rows.add(relative(u.file) + ':' + (r.line + 1) + ' · ' + scenario(u, r.line));
                    callers ??= index
                        .affected(u.file)
                        .map(
                            (l) =>
                                'Caller ' +
                                relative(l.file) +
                                ':' +
                                (l.line + 1) +
                                ' · ' +
                                scenario(index.units.get(l.file)!, l.line)
                        );
                    callers.forEach((c) => rows.add(c));
                    byOperation.set(key, rows);
                }
            }
        }
        for (const op of operations) {
            const change = changes.find((c) => c.method + ' ' + c.path === op.key);
            const refs = byOperation.get(op.key) ?? new Set<string>();
            report.push(op.key + ' · ' + (change?.changeType ?? (unknown ? 'unknown' : 'unchanged')) + ' · ' + freshness(evidence[op.key], op));
            for (const detail of change?.details ?? []) {
                report.push('  ' + detail.field);
            }
            if (!refs.size) {
                report.push('  No static scenario found. Review dynamic coverage before generating tests.');
            } else {
                report.push(...[...refs].map((r) => '  ' + r));
            }
            report.push('');
        }
        await vscode.window.showTextDocument(
            await vscode.workspace.openTextDocument({ content: report.join('\n'), language: 'plaintext' })
        );
        if (
            (changes.length || unknown) &&
            (await vscode.window.showInformationMessage(
                'Use the reviewed contract as the new impact baseline?',
                'Accept baseline'
            ))
        ) {
            if (meta) { await manager.acceptBaseline(meta, data); }
            else { await context.workspaceState.update(key, snapshot(data)); }
        }
    });
}
