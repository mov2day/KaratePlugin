import { matchingRoutes } from '../routeMatch';
import * as path from 'path';
import { readKarateDocument } from './parser/KarateDocument';
import { inferVariable } from './smart/scenarioModel';
import { Learned, learnFromLines } from './smart/predictor';
import type { Contract, Operation } from './Contracts';

export interface Point {
    file: string;
    line: number;
    col: number;
    name: string;
    scope: number;
}
export interface SymbolInfo extends Point {
    kind: 'variable' | 'config' | 'tag' | 'feature' | 'scenario' | 'outline' | 'background';
    type?: string;
    target?: number;
}
export interface Use extends Point {
    member?: string;
}
export interface Link extends Point {
    tag?: string;
    dynamic?: boolean;
}
export interface Request {
    scope: number;
    line: number;
    pathLine: number;
    parts: string[];
    method: string;
}
export interface Unit {
    file: string;
    source: string;
    symbols: SymbolInfo[];
    uses: Use[];
    links: Link[];
    requests: Request[];
    steps: Map<number, string>;
    scopes: number[];
    paths: Set<string>;
    learned: Learned;
    safe: boolean;
}
const quoted = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\x60[^\x60]*\x60/g;
const blank = (s: string) => ' '.repeat(s.length);

export function indexUnit(file: string, source: string): Unit {
    const u: Unit = {
        file,
        source,
        symbols: [],
        uses: [],
        links: [],
        requests: [],
        steps: new Map(),
        scopes: [],
        paths: new Set(),
        learned: new Map(),
        safe: true
    };
    if (/\.js$/i.test(file)) {
        let depth = 0;
        source
            .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
            .split(/\r?\n/)
            .forEach((raw, line) => {
                const text = raw.replace(quoted, blank).replace(/\/\/.*/, '');
                if (/\b(?:config\s*=|return)\s*\{/.test(text)) {
                    depth = 1;
                }
                for (const m of text.matchAll(/\bconfig\.([A-Za-z_]\w*)\s*=(?!=)|\b([A-Za-z_]\w*)\s*:/g)) {
                    const prefix = text.slice(0, m.index).replace(/^.*?\b(?:config\s*=|return)\s*\{/, '');
                    const level = depth + (prefix.match(/\{/g)?.length ?? 0) - (prefix.match(/\}/g)?.length ?? 0);
                    if (m[1] || (depth && level === 1)) {
                        const name = m[1] || m[2];
                        u.symbols.push({
                            file,
                            line,
                            col: m.index! + m[0].lastIndexOf(name),
                            name,
                            kind: 'config',
                            scope: -1
                        });
                    }
                }
                if (depth) {
                    const rest = text.replace(/^.*?\b(?:config\s*=|return)\s*\{/, '');
                    depth = Math.max(0, depth + (rest.match(/\{/g)?.length ?? 0) - (rest.match(/\}/g)?.length ?? 0));
                }
            });
        return u;
    }
    const model = readKarateDocument(source);
    u.safe = model.safeToFormat;
    let scope = -1,
        parts: string[] = [],
        pathLine = -1,
        pending: SymbolInfo[] = [],
        invalid = false;
    model.lines.forEach(({ kind, raw, header }, line) => {
        if (header) {
            if (/^(Scenario|Example$)/.test(header)) {
                scope = line;
            } else if (header !== 'Examples') {
                scope = -1;
            }
            parts = [];
            pathLine = -1;
            invalid = false;
            if (header !== 'Examples' && header !== 'Rule') {
                const name = raw.slice(raw.indexOf(':') + 1).trim() || header;
                const category =
                    header === 'Feature'
                        ? 'feature'
                        : header === 'Background'
                          ? 'background'
                          : /Outline|Template/.test(header)
                            ? 'outline'
                            : 'scenario';
                u.symbols.push({ file, line, col: raw.lastIndexOf(name), name, kind: category, scope });
                for (const t of pending) {
                    t.target = line;
                }
            }
            pending = [];
        }
        u.scopes.push(scope);
        if (kind === 'annotation' && raw.trimStart().startsWith('@')) {
            for (const m of raw.split('#')[0].matchAll(/@[\w.-]+(?:=[^\s]+)?/g)) {
                const tag: SymbolInfo = { file, line, col: m.index!, name: m[0], kind: 'tag', scope };
                pending.push(tag);
                u.symbols.push(tag);
            }
        }
        if (kind !== 'step') {
            return;
        }
        const text = raw.replace(/^\s*\S+\s+/, '').trimEnd();
        const offset = raw.indexOf(text, raw.search(/\S/) + 1);
        u.steps.set(line, text);
        const def =
            /^(def|text|json|xml|xmlstring|string|yaml|csv|bytes|copy|table)\s+([A-Za-z_]\w*)\s*(?:=\s*(.*))?$/.exec(
                text
            );
        if (def) {
            u.symbols.push({
                file,
                line,
                col: offset + text.indexOf(def[2], def[1].length),
                name: def[2],
                kind: 'variable',
                scope,
                type: inferVariable(def[2], def[1], def[3] ?? '').shape
            });
        }
        const masked = text.replace(quoted, blank).replace(/\/\/.*/, '');
        for (const m of masked.matchAll(/\b(?:karate\.)?read\s*\(/g)) {
            const start = m.index! + m[0].length;
            const value = /^\s*(['"])([^'"\r\n]+)\1\s*\)/.exec(text.slice(start))?.[2];
            if (!value || /[#{}$<>\\]/.test(value)) {
                u.links.push({ file, line, col: offset + m.index!, scope, name: 'read', dynamic: true });
                continue;
            }
            const [name, tag] = value.split(/(?<=\.feature)@/);
            u.links.push({
                file,
                line,
                col: offset + text.indexOf(value, start),
                name,
                scope,
                tag: tag ? '@' + tag : undefined
            });
        }
        const begin = def
            ? text.includes('=')
                ? text.indexOf('=') + 1
                : text.length
            : (text.match(/^\w+\s+/)?.[0].length ?? 0);
        for (const m of masked.matchAll(/\b[A-Za-z_]\w*/g)) {
            const pos = m.index!;
            if (pos < begin || /^\s*:/.test(masked.slice(pos + m[0].length))) {
                continue;
            }
            const member = /(\w+)\.$/.exec(masked.slice(0, pos))?.[1];
            u.uses.push({ file, line, col: offset + pos, name: m[0], scope, member });
        }
        if (/^path\s/.test(text)) {
            pathLine = line;
            for (const part of text.slice(5).split(',')) {
                const token = part.trim(),
                    value = /^(['"])([^'"]*)\1$/.exec(token)?.[2];
                if (value !== undefined && !/[#<>$]/.test(value)) {
                    u.paths.add(value);
                    parts.push(...value.split('/').filter(Boolean));
                } else if (/^\d+$/.test(token)) {
                    parts.push(token);
                } else if (/^[A-Za-z_]\w*(?:\.\w+)*$|^<\w+>$/.test(token)) {
                    parts.push('*');
                } else {
                    invalid = true;
                }
            }
        }
        if (/^method\b/i.test(text)) {
            const method = /^method\s+(get|post|patch|put|delete|options|head|trace)$/i.exec(text)?.[1];
            if (method && pathLine >= 0 && !invalid) {
                u.requests.push({ scope, line, pathLine, parts, method: method.toUpperCase() });
            }
            parts = [];
            pathLine = -1;
            invalid = false;
        }
    });
    learnFromLines(model.feature.lines, 1, u.learned);
    return u;
}
export function matchOperation(request: Request, contract: Contract): Operation[] {
    if (contract.paths?.includes('/' + request.parts.join('/')) && !request.parts.includes('*')) {
        return contract.operations.filter(op => op.key === request.method.toUpperCase() + ' /' + request.parts.join('/'));
    }
    const matches = matchingRoutes(contract.operations, request.parts, op =>
        op.key.slice(op.key.indexOf(' /') + 2).split('/').filter(Boolean)
    );
    return matches.filter(op => op.key.startsWith(request.method.toUpperCase() + ' '));
}
export function requestAt(u: Unit, line: number): Request | undefined {
    return (
        (!/\bresponse(?:Status|Headers|Bytes|Time)?\b/.test(u.steps.get(line) ?? '') ?
            u.requests.find((r) => r.pathLine <= line && r.line >= line) : undefined) ??
        [...u.requests]
            .reverse()
            .find(
                (r) =>
                    r.scope === u.scopes[line] &&
                    r.line <= line &&
                    ![...u.steps].some(([n, t]) => n > r.line && n <= line && /^method\b/.test(t))
            )
    );
}
export class Index {
    private reverse?: Map<string, Link[]>;
    private configs = new Map<string, SymbolInfo[]>();
    readonly units = new Map<string, Unit>();
    readonly roots = new Map<string, string>();
    readonly classpaths = new Map<string, string[]>();
    update(file: string, root: string, source?: string) {
        this.reverse = undefined;
        if (file.endsWith('.js')) {
            this.configs.delete(root);
        }
        this.roots.set(file, root);
        if (source !== undefined) {
            this.units.set(file, indexUnit(file, source));
        }
    }
    remove(file: string) {
        this.reverse = undefined;
        this.configs.clear();
        const root = this.roots.get(file);
        if (root && file === path.join(root, '.karate-generator.json')) {
            this.classpaths.delete(root);
        }
        this.units.delete(file);
        this.roots.delete(file);
    }
    bases(file: string, classpath: boolean) {
        const root = this.roots.get(file);
        if (!root || !classpath) {
            return [path.dirname(file)];
        }
        return [
            root,
            ...(this.classpaths.get(root) ?? []),
            ...['java', 'resources'].map((t) => path.join(root, 'src/test', t))
        ];
    }
    resolve(link: Link): string[] {
        if (link.dynamic || /^(?:\/|[A-Za-z]:|file:)/.test(link.name)) {
            return [];
        }
        const name = link.name.replace(/^(classpath|this):/, '').replace(/^\/+/, '');
        const paths = this.bases(link.file, link.name.startsWith('classpath:')).map((b) => path.resolve(b, name));
        return [...new Set(paths.filter((p) => this.roots.has(p) && this.roots.get(p) === this.roots.get(link.file)))];
    }
    config(file: string) {
        const root = this.roots.get(file);
        if (!root) {
            return [];
        }
        if (!this.configs.has(root)) {
            this.configs.set(
                root,
                [...this.units.values()]
                    .filter((u) => u.file.endsWith('.js') && this.roots.get(u.file) === root)
                    .flatMap((u) => u.symbols)
            );
        }
        return this.configs.get(root)!;
    }
    definition(use: Use): SymbolInfo[] {
        const u = this.units.get(use.file);
        if (!u) {
            return [];
        }
        const local = u.symbols
            .filter(
                (s) =>
                    s.kind === 'variable' &&
                    s.name === (use.member ?? use.name) &&
                    (s.scope === -1 || s.scope === use.scope) &&
                    s.line < use.line
            )
            .pop();
        if (!use.member) {
            return local ? [local] : this.config(use.file).filter((s) => s.name === use.name);
        }
        if (!local || !/\bcall(?:once)?\s+read/.test(u.steps.get(local.line) ?? '')) {
            return [];
        }
        return u.links
            .filter((l) => l.line === local.line)
            .flatMap((l) =>
                this.resolve(l).flatMap((file) => {
                    const target = this.units.get(file);
                    const tags = target?.symbols.filter((t) => t.kind === 'tag' && t.name === l.tag);
                    return (
                        target?.symbols.filter(
                            (s) =>
                                s.kind === 'variable' &&
                                s.name === use.name &&
                                (!l.tag || s.scope === -1 || tags?.some((t) => t.target === s.scope))
                        ) ?? []
                    );
                })
            );
    }
    incoming(file: string) {
        if (!this.reverse) {
            this.reverse = new Map();
            for (const u of this.units.values()) {
                for (const l of u.links) {
                    const paths = this.resolve(l);
                    if (paths.length !== 1) {
                        continue;
                    }
                    const rows = this.reverse.get(paths[0]) ?? [];
                    rows.push(l);
                    this.reverse.set(paths[0], rows);
                }
            }
        }
        return this.reverse.get(file) ?? [];
    }
    references(symbol: SymbolInfo): Point[] {
        if (['feature', 'tag', 'scenario', 'outline'].includes(symbol.kind)) {
            const tags = this.units.get(symbol.file)?.symbols.filter((t) => t.target === symbol.line);
            return this.incoming(symbol.file).filter(
                (l) =>
                    symbol.kind === 'feature' ||
                    (symbol.kind === 'tag' ? l.tag === symbol.name : !l.tag || tags?.some((t) => t.name === l.tag))
            );
        }
        return [...this.units.values()].flatMap((u) =>
            u.uses.filter((v) => v.name === symbol.name && this.definition(v).includes(symbol))
        );
    }
    affected(file: string, scope?: number) {
        const queue = [{file, scope}];
        const seen = new Set<string>();
        const result = new Set<Link>();
        while (queue.length) {
            const item = queue.pop()!;
            const id = JSON.stringify([item.file, item.scope]);
            if (seen.has(id)) {continue;}
            seen.add(id);
            const symbols = this.units.get(item.file)?.symbols ?? [];
            for (const link of this.incoming(item.file)) {
                if (link.tag && item.scope !== undefined && item.scope >= 0 &&
                    !symbols.some(sym => sym.kind === 'tag' && sym.name === link.tag &&
                        (sym.target === item.scope || symbols.some(f => f.kind === 'feature' && f.line === sym.target)))) {continue;}
                result.add(link);
                queue.push({file: link.file, scope: link.scope});
            }
        }
        return [...result];
    }
}
