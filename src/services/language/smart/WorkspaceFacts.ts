import * as vscode from 'vscode';
import * as path from 'path';
import { WorkspaceFacts } from './smartCompletions';
import { Learned } from './predictor';
import { Index, requestAt, matchOperation, Unit } from '../Index';
import { Contract, contract, Evidence, freshness, Shape } from '../Contracts';

const pattern = '**/*.{feature,js,json,xml,csv,yaml,yml,txt,graphql}';
const exclude = '**/{node_modules,target,build,out,.git,.gradle,dist,coverage}/**';
export const selectionKey = 'karate.selectedContract:';
export class WorkspaceFactsService implements vscode.Disposable {
    readonly index = new Index();
    readonly ready: Promise<void>;
    private readonly subscriptions: vscode.Disposable[] = [];
    private readonly changes = new vscode.EventEmitter<void>();
    readonly changed = this.changes.event;
    private readonly revisions = new Map<string, number>();
    private readonly cache = new Map<string, WorkspaceFacts>();
    private readonly specs = new Map<string, Contract>();
    private closed = false;
    incomplete = false;
    constructor(private context: vscode.ExtensionContext) {
        const watcher = vscode.workspace.createFileSystemWatcher(pattern);
        const load = (uri: vscode.Uri) => void this.load(uri);
        this.subscriptions.push(
            this.changes,
            watcher,
            watcher.onDidCreate(load),
            watcher.onDidChange(load),
            watcher.onDidDelete((uri) => this.remove(uri.fsPath)),
            vscode.workspace.onDidOpenTextDocument((d) => this.sync(d)),
            vscode.workspace.onDidChangeTextDocument((e) => this.sync(e.document)),
            vscode.workspace.onDidCloseTextDocument((d) => {
                if (this.index.roots.has(d.fileName)) {
                    load(d.uri);
                }
            }),
            vscode.workspace.onDidChangeWorkspaceFolders(() => {
                void this.scan();
            })
        );
        this.ready = this.scan().catch(() => {
            this.incomplete = true;
        });
    }
    private async scan() {
        for (const file of this.index.roots.keys()) {
            if (!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))) {
                this.remove(file);
            }
        }
        const uris = await vscode.workspace.findFiles(pattern, exclude);
        for (const folder of vscode.workspace.workspaceFolders ?? []) {
            const file = this.selected(folder.uri.fsPath);
            if (file && !uris.some(u=>u.fsPath===file)) { uris.push(vscode.Uri.file(file)); }
        }
        let cursor = 0;
        await Promise.all(
            Array.from({ length: 12 }, async () => {
                while (!this.closed && cursor < uris.length) {
                    await this.load(uris[cursor++]);
                }
            })
        );
        for (const doc of vscode.workspace.textDocuments) {
            this.sync(doc);
        }
        this.changes.fire();
    }
    private remove(file: string) {
        this.revisions.set(file, (this.revisions.get(file) ?? 0) + 1);
        this.index.remove(file);
        this.cache.clear();
        this.specs.delete(file);
        this.changes.fire();
    }
    private root(uri: vscode.Uri) {
        const folder = vscode.workspace.getWorkspaceFolder(uri);
        if (folder && uri.scheme === 'file' && this.selected(folder.uri.fsPath) === uri.fsPath) {
            return folder.uri.fsPath;
        }
        if (
            uri.scheme !== 'file' ||
            /[\\/](node_modules|target|build|out|\.git|\.gradle|dist|coverage)[\\/]/.test(uri.fsPath)
        ) {
            return;
        }
        return vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
    }
    selected(root: string) {
        return this.context.workspaceState.get<string>(selectionKey + root);
    }
    active(file: string) {
        const root = this.index.roots.get(file);
        const spec = root && this.selected(root);
        if (!spec || this.index.roots.get(spec) !== root) {
            return;
        }
        const data = this.specs.get(spec);
        return data ? { spec, data } : undefined;
    }
    private needsText(file: string, root: string) {
        return (
            file.endsWith('.feature') ||
            /^karate-config.*\.js$/.test(path.basename(file)) ||
            file === this.selected(root) ||
            file === path.join(root, '.karate-generator.json')
        );
    }
    private set(file: string, root: string, text?: string) {
        if (text !== undefined && file === this.selected(root)) {
            this.specs.delete(file);
            try {
                this.specs.set(file, contract(text));
            } catch {
                /* incomplete buffer */
            }
            text = undefined;
        }
        if (text !== undefined && file.endsWith('.karate-generator.json')) {
            this.index.classpaths.delete(root);
            try {
                const cp = JSON.parse(text).layout?.classpathRoot;
                if (typeof cp === 'string') {
                    this.index.classpaths.set(root, [path.resolve(root, cp)]);
                }
            } catch {
                /* optional config */
            }
            text = undefined;
        }
        this.index.update(file, root, text);
        this.cache.delete(root);
        this.changes.fire();
    }
    sync(doc: vscode.TextDocument) {
        const root = this.root(doc.uri);
        if (!root || !this.needsText(doc.fileName, root)) {
            return;
        }
        this.revisions.set(doc.fileName, (this.revisions.get(doc.fileName) ?? 0) + 1);
        if (this.index.units.get(doc.fileName)?.source !== doc.getText()) {
            this.set(doc.fileName, root, doc.getText());
        }
    }
    async load(uri: vscode.Uri) {
        const root = this.root(uri),
            file = uri.fsPath;
        if (!root) {
            return;
        }
        if (!this.needsText(file, root)) {
            this.set(file, root);
            return;
        }
        const open = vscode.workspace.textDocuments.find((d) => d.fileName === file && !d.isClosed);
        if (open) {
            this.sync(open);
            return;
        }
        const revision = (this.revisions.get(file) ?? 0) + 1;
        this.revisions.set(file, revision);
        try {
            const bytes = await vscode.workspace.fs.readFile(uri);
            if (this.closed || this.revisions.get(file) !== revision) {
                return;
            }
            if (bytes.length > 5000000 && file !== this.selected(root)) {
                this.incomplete = true;
                this.remove(file);
                return;
            }
            this.set(file, root, Buffer.from(bytes).toString('utf8'));
        } catch {
            if (this.revisions.get(file) === revision) {
                this.remove(file);
                this.incomplete = true;
            }
        }
    }
    async facts(file: string): Promise<WorkspaceFacts> {
        await this.ready;
        const root = this.index.roots.get(file) ?? '';
        const cached = this.cache.get(root);
        if (cached) {
            return cached;
        }
        const paths = new Set<string>(),
            tags = new Set<string>(),
            learned: Learned = new Map();
        for (const u of this.index.units.values()) {
            if (this.index.roots.get(u.file) !== root) {
                continue;
            }
            u.paths.forEach((p) => paths.add(p));
            u.symbols.filter((s) => s.kind === 'tag').forEach((t) => tags.add(t.name.slice(1)));
            for (const [k, v] of u.learned) {
                const map = learned.get(k) ?? new Map<string, number>();
                for (const [name, n] of v) {
                    map.set(name, (map.get(name) ?? 0) + n);
                }
                learned.set(k, map);
            }
        }
        const facts = {
            paths: [...paths],
            tags: [...tags],
            configVariables: this.index.config(file).map((s) => s.name),
            learned
        };
        this.cache.set(root, facts);
        return facts;
    }
    operation(u: Unit, line: number) {
        const active = this.active(u.file),
            req = requestAt(u, line);
        if (!active || !req) {
            return;
        }
        const matches = matchOperation(req, active.data);
        if (matches.length !== 1) {
            return;
        }
        const op = matches[0];
        const e = this.context.workspaceState.get<Record<string, Evidence>>('karate.evidence:' + active.spec)?.[op.key];
        const recorded: Shape = e && freshness(e, op) === 'current' ? e.fields : {};
        return { op, recorded, spec: active.spec };
    }
    complete(file: string, line: number, prefix: string): vscode.CompletionItem[] {
        const u = this.index.units.get(file),
            active = this.active(file);
        if (!u || !active) {
            return [];
        }
        const results: vscode.CompletionItem[] = [];
        const add = (name: string, detail: string, len: number) => {
            const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Property);
            item.detail = detail;
            item.sortText = '00' + name;
            item.range = new vscode.Range(line, prefix.length - len, line, prefix.length);
            results.push(item);
        };
        const route = /\bpath\s+(['"])([^'"]*)$/.exec(prefix);
        if (route) {
            for (const p of new Set(active.data.operations.map((o) => o.key.split(' /')[1]))) {
                if (p && !/['"\\\r\n]/.test(p)) {
                    add(p, 'OpenAPI path template', route[2].length);
                }
            }
        }
        const field = /\b(response|request)\.([\w.[\]]*)$/.exec(prefix);
        const info = this.operation(u, line);
        if (field && info) {
            const parts = field[2].split('.'),
                fragment = parts.pop() ?? '';
            const base = parts.length ? parts.join('.').replace(/\[\d+\]/g, '[]') + '.' : '';
            const fields = field[1] === 'response' ? info.op.fields : info.op.request;
            for (const [key, type] of Object.entries({
                ...(field[1] === 'response' ? info.recorded : {}),
                ...fields
            })) {
                const name = key.slice(base.length);
                if (key.startsWith(base) && /^[A-Za-z_]\w*$/.test(name)) {
                    add(
                        name,
                        type +
                            ' · ' +
                            (Object.hasOwnProperty.call(fields, key) ? 'OpenAPI' : 'Recorded response') +
                            ' · ' +
                            info.op.key,
                        fragment.length
                    );
                }
            }
        }
        return results;
    }
    dispose() {
        this.closed = true;
        this.subscriptions.forEach((d) => d.dispose());
    }
}
