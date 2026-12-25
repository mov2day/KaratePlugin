import { Index, Unit, SymbolInfo, Point, matchOperation, requestAt } from './Index';
import { Contract } from './Contracts';
import { BUILTIN_VARIABLES } from './smart/karateKnowledge';

export interface Issue {
    line: number;
    severity: 'Error' | 'Warning' | 'Information';
    message: string;
    replacement?: string;
    action?: string;
}
const builtin = new Set([
    ...BUILTIN_VARIABLES,
    'true',
    'false',
    'null',
    'undefined',
    'Java',
    'Math',
    'JSON',
    'Date',
    'karate',
    'request',
    'call',
    'callonce',
    'each',
    'function',
    'new',
    'typeof',
    'eval',
    'parseInt',
    'Number',
    'String',
    'Object',
    'Array',
    'contains'
]);
export function issues(index: Index, u: Unit, spec?: Contract): Issue[] {
    const out: Issue[] = [];
    const raw = u.source.split(/\r?\n/);
    const openScope = /\b(?:call|callonce|eval|karate\.set)\b|Scenario (?:Outline|Template)/.test(u.source);
    for (const l of u.links) {
        const paths = index.resolve(l);
        if (l.dynamic || paths.length > 1) {
            out.push({
                line: l.line,
                severity: 'Information',
                message: 'Unresolved read — dynamic or ambiguous path.'
            });
        } else if (!paths.length && /\.(feature|json|xml|csv|js|ya?ml|txt|graphql)$/i.test(l.name)) {
            const local = /^(?:this:)?[^:/]+\.feature$/.test(l.name);
            out.push({
                line: l.line,
                severity: local ? 'Error' : 'Warning',
                message: 'Resource not found in indexed workspace. Check the path or classpath.'
            });
        } else if (l.tag && paths.length && !index.units.get(paths[0])?.symbols.some((s) => s.name === l.tag)) {
            out.push({ line: l.line, severity: 'Warning', message: 'Tag not found in the referenced feature.' });
        }
    }
    const called = index.incoming(u.file).length > 0;
    for (const s of u.symbols) {
        if (s.kind !== 'variable' || openScope || s.scope < 0 || !u.safe) {
            continue;
        }
        if (
            /^def\s+\w+\s*=\s*(?:true|false|null|-?\d+(?:\.\d+)?)$/.test(u.steps.get(s.line) ?? '') &&
            u.source.split(new RegExp('\\b' + s.name + '\\b')).length === 2 &&
            !called
        ) {
            out.push({
                line: s.line,
                severity: 'Information',
                message: 'No static usage found. Check external callers before removing this variable.'
            });
        }
    }
    for (const [line, t] of u.steps) {
        if (/^def\s+\w+\s*==(?!=)/.test(t)) {
            out.push({
                line,
                severity: 'Error',
                message: 'Use a single = for a declaration.',
                action: 'Correct declaration operator',
                replacement: raw[line].replace('==', '=')
            });
        }
        if (/^status\s+\d+$/.test(t) && !/^status\s+[1-5]\d\d$/.test(t)) {
            out.push({ line, severity: 'Error', message: 'Expected an HTTP status from 100 to 599.' });
        }
        if (/^method\s+\w+$/i.test(t)) {
            const after = [...u.steps].filter(([i]) => i > line && u.scopes[i] === u.scopes[line]);
            const next = after.find(([, s]) => /^method\b/.test(s))?.[0] ?? Infinity;
            if (!after.some(([i, s]) => i < next && /^(status|match|assert)\b/.test(s))) {
                out.push({
                    line,
                    severity: 'Information',
                    message: 'No obvious response validation. Review the expected status or add a match assertion.'
                });
            }
        }
        if (
            !openScope &&
            !/^match\s+(?:header|xml)\b/.test(t) &&
            /^(?:def\s+\w+\s*=\s*|(?:url|request|match|assert|print)\s+)[A-Za-z_]\w*(?:\.|\s|$)/.test(t)
        ) {
            const candidate = /^(?:def\s+\w+\s*=\s*|\w+\s+)(\w+)/.exec(t)?.[1];
            const use = u.uses.find((v) => v.line === line && v.name === candidate && !v.member);
            if (use && !builtin.has(use.name) && !index.definition(use).length) {
                const visible = [
                    ...u.symbols.filter(
                        (s) => s.kind === 'variable' && s.line < line && (s.scope < 0 || s.scope === use.scope)
                    ),
                    ...index.config(u.file)
                ];
                const suggestion = visible.find((s) => s.name.toLowerCase() === use.name.toLowerCase());
                out.push({
                    line,
                    severity: 'Warning',
                    message:
                        'No visible declaration for ' +
                        use.name +
                        '. It may be supplied at runtime.' +
                        (suggestion ? ' Did you mean ' + suggestion.name + '?' : '')
                });
            }
        }
        if (!spec) {
            continue;
        }
        const r = requestAt(u, line);
        if (!r) {
            continue;
        }
        const matches = matchOperation(r, spec);
        if (!matches.length && line === r.line && !r.parts.includes('*')) {
            out.push({
                line,
                severity: 'Warning',
                message: 'No matching method and path in the selected contract. Check base path and service.'
            });
        }
        const assertion = /^match\s+response\.([\w.]+)\s*==\s*['"]#(string|number|boolean|object|array)['"]$/.exec(t);
        if (assertion && matches.length === 1) {
            const type = matches[0].fields[assertion[1]];
            const marker = type === 'integer' ? 'number' : type;
            if (marker && /^(string|number|boolean|object|array)$/.test(marker) && marker !== assertion[2]) {
                out.push({
                    line,
                    severity: 'Warning',
                    message:
                        'OpenAPI suggests #' +
                        marker +
                        '. Review the assertion against the expected business behaviour.'
                });
            }
        }
    }
    return out;
}

/** Restrict variable edits to one local declaration. Refuse any occurrence outside the proven token set. */
export function renamePlan(index: Index, s: SymbolInfo, name: string): Point[] {
    const u = index.units.get(s.file)!;
    const tag = s.kind === 'tag';
    if (
        !u.safe ||
        (!tag && (s.kind !== 'variable' || s.scope < 0)) ||
        !(tag ? /^@[A-Za-z_][\w.-]*$/ : /^[A-Za-z_]\w*$/).test(name) ||
        builtin.has(name) ||
        /^(def|var|let|const|return|class|function|if|else|for|while|switch|this|super|delete|void|await|yield)$/.test(
            name
        ) ||
        u.symbols.filter((t) => t.name === s.name).length !== 1 ||
        u.source.includes(name) ||
        index.config(s.file).some((t) => t.name === name)
    ) {
        throw new Error('Unsupported, ambiguous or conflicting rename.');
    }
    const units = [...index.units.values()].filter((v) => index.roots.get(v.file) === index.roots.get(s.file));
    if (
        units.some((v) =>
            v.links.some((l) => l.dynamic || (index.resolve(l).includes(s.file) && index.resolve(l).length > 1))
        ) ||
        (!tag && (index.incoming(s.file).length || /\b(?:eval|call|callonce)\b/.test(u.source)))
    ) {
        throw new Error('Dynamic or external usage prevents reliable rename.');
    }
    if (tag) {
        if (
            !u.symbols.some((t) => t.line === s.target && (t.kind === 'scenario' || t.kind === 'outline')) ||
            /^@(ignore|setup|parallel|lock|env|run|report)\b/.test(name) ||
            s.name.includes('=') ||
            /^@(ignore|setup|parallel|lock|env|run|report)\b/.test(s.name) ||
            units.some(
                (v) => v.source.includes(name) || v.links.some((l) => l.tag === s.name && index.resolve(l).length !== 1)
            )
        ) {
            throw new Error('Tag may be reserved, ambiguous or already in use.');
        }
        const refs = index
            .incoming(s.file)
            .filter((l) => l.tag === s.name)
            .map((l) => ({ ...l, col: l.col + l.name.length, name: s.name }));
        if (units.reduce((n, v) => n + v.source.split(s.name).length - 1, 0) !== refs.length + 1) {
            throw new Error('Other tag uses require manual review.');
        }
        return [s, ...refs];
    }
    const refs = index.references(s);
    if (
        refs.some((r) => {
            if (r.file !== s.file) {return true;}
            const line = u.source.split(/\r?\n/)[r.line];
            return /[{,]\s*$/.test(line.slice(0, r.col)) && /^\s*[,}]/.test(line.slice(r.col + s.name.length));
        }) ||
        u.source.split(new RegExp('\\b' + s.name + '\\b')).length !== refs.length + 2
    ) {
        throw new Error('Unresolved occurrences prevent a safe rename.');
    }
    return [s, ...refs];
}
