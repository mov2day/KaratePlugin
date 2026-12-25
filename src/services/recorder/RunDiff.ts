import { isVolatileKey } from '../workbench/AssertionBuilder';
import { RecordedExchange, RecordedRuntime, RunBundle } from './RunBundle';

/**
 * Compares recorded runs. A difference is reported as a difference, never as a verdict; evidence that cannot be
 * compared (masked, truncated, binary or missing) is said to be so instead of being treated as equal.
 * No vscode dependency.
 */
const MASK = '••••••';
const MAX_DIFFERENCES = 100;
const MAX_VALUE_CHARS = 200;

export interface Difference {
    /** For example `status`, `response.items[0].price` or `request.url`. */
    path: string;
    kind: 'added' | 'removed' | 'changed';
    before?: string;
    after?: string;
    /** A field that usually changes on every response; shown, but weaker evidence. */
    volatile?: boolean;
}

export interface ExchangeComparison {
    where: string;
    file: string;
    line?: number;
    request: string;
    differences: Difference[];
    notComparable: string[];
    /** The request exists in only one of the two runs. */
    only?: 'before' | 'after';
}

export interface ScenarioComparison {
    exchanges: ExchangeComparison[];
    /** Differences outside volatile fields, or requests that appear in one run only. */
    meaningful: number;
    notComparable: number;
}

interface Located { key: string; file: string; line?: number; exchange: RecordedExchange }

const baseName = (file: string): string => file.split(/[\\/]/).pop() || file;

/** Identity of a scenario across runs and machines: file name, line, name and the occurrence among equal ones. */
export function scenarioKeys(bundle: RunBundle): Map<string, RecordedRuntime> {
    const seen = new Map<string, number>();
    const out = new Map<string, RecordedRuntime>();
    for (const runtime of bundle.runtimes.filter(r => !r.called && !r.parent)) {
        const base = `${runtime.file.replace(/\\/g, '/')}:${runtime.line ?? ''}:${runtime.name}`;
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        out.set(`${base}#${n}`, runtime);
    }
    return out;
}

export function scenarioKeyOf(bundle: RunBundle, runtimeId: string): string | undefined {
    for (const [key, runtime] of scenarioKeys(bundle)) { if (runtime.id === runtimeId) { return key; } }
    return undefined;
}

function exchangesOf(bundle: RunBundle, root: RecordedRuntime): Located[] {
    const out: Located[] = [];
    const occurrences = new Map<string, number>();
    const visited = new Set<string>();
    const walk = (runtime: RecordedRuntime): void => {
        if (visited.has(runtime.id)) { return; }
        visited.add(runtime.id);
        for (const step of runtime.steps) {
            const file = step.file || runtime.file;
            for (const exchange of step.exchanges) {
                const base = `${baseName(file)}:${step.line ?? ''}:${exchange.request.method}`;
                const n = occurrences.get(base) ?? 0;
                occurrences.set(base, n + 1);
                out.push({ key: `${base}#${n}`, file, line: step.line, exchange });
            }
        }
        bundle.runtimes.filter(r => r.parent === runtime.id).forEach(walk);
    };
    walk(root);
    return out;
}

function show(value: unknown): string {
    const text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
    return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}…` : text;
}

function diffValues(before: unknown, after: unknown, path: string, key: string, out: Difference[], masked: { count: number }): void {
    if (out.length >= MAX_DIFFERENCES) { return; }
    if (before === MASK || after === MASK) {
        masked.count++; return;
    }
    const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
    const volatile = key && isVolatileKey(key) ? true : undefined;
    if (isObject(before) && isObject(after)) {
        for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
            const child = `${path}.${name}`;
            if (!(name in after)) { out.push({ path: child, kind: 'removed', before: show(before[name]) }); }
            else if (!(name in before)) { out.push({ path: child, kind: 'added', after: show(after[name]) }); }
            else { diffValues(before[name], after[name], child, name, out, masked); }
            if (out.length >= MAX_DIFFERENCES) { return; }
        }
        return;
    }
    if (Array.isArray(before) && Array.isArray(after)) {
        if (before.length !== after.length) { out.push({ path: `${path}.length`, kind: 'changed', before: String(before.length), after: String(after.length) }); }
        for (let i = 0; i < Math.min(before.length, after.length); i++) { diffValues(before[i], after[i], `${path}[${i}]`, key, out, masked); }
        return;
    }
    if (before !== after) { out.push({ path, kind: 'changed', before: show(before), after: show(after), volatile }); }
}

function compareBodies(label: string, before: { body?: string; bodyState?: string }, after: { body?: string; bodyState?: string },
    differences: Difference[], notComparable: string[]): void {
    const states = [before.bodyState ?? 'empty', after.bodyState ?? 'empty'];
    const blocked = states.find(s => s === 'truncated' || s === 'binary' || s === 'unavailable');
    if (blocked) { notComparable.push(`${label} body is ${blocked}`); return; }
    if (states[0] === 'empty' || states[1] === 'empty') {
        if (states[0] !== states[1]) { differences.push({ path: label, kind: states[0] === 'empty' ? 'added' : 'removed', before: states[0] === 'empty' ? undefined : show(before.body), after: states[1] === 'empty' ? undefined : show(after.body) }); }
        return;
    }
    const parse = (text = ''): { ok: boolean; value?: unknown } => { try {
        if (/(?:^|[^\d])\d{16,}/.test(text)) {return {ok:false};}
        return { ok: true, value: JSON.parse(text) };
    } catch { return { ok: false }; } };
    const a = parse(before.body);
    const b = parse(after.body);
    const masked = { count: 0 };
    if (a.ok && b.ok) { diffValues(a.value, b.value, label, '', differences, masked); }
    else if (before.body !== after.body) { differences.push({ path: label, kind: 'changed', before: show(before.body), after: show(after.body) }); }
    if (masked.count) { notComparable.push(`${masked.count} masked ${label} value(s)`); }
}

const pathAndQuery = (url: string): string => url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '') || '/';

export function compareExchanges(before: RecordedExchange, after: RecordedExchange): { differences: Difference[]; notComparable: string[] } {
    const differences: Difference[] = [];
    const notComparable: string[] = [];
    // The host is expected to differ between environments; the path and query are not.
    if (pathAndQuery(before.request.url) !== pathAndQuery(after.request.url)) {
        differences.push({ path: 'request.url', kind: 'changed', before: pathAndQuery(before.request.url), after: pathAndQuery(after.request.url) });
    }
    compareBodies('request', before.request, after.request, differences, notComparable);
    if (!before.response || !after.response) {
        notComparable.push('a response was not recorded');
        return { differences, notComparable };
    }
    if (before.response.status !== after.response.status) {
        differences.push({ path: 'status', kind: 'changed', before: String(before.response.status), after: String(after.response.status) });
    }
    const type = (v?: string): string => (v ?? '').split(';')[0].trim().toLowerCase();
    if (type(before.response.contentType) !== type(after.response.contentType)) {
        differences.push({ path: 'content-type', kind: 'changed', before: type(before.response.contentType), after: type(after.response.contentType) });
    }
    compareBodies('response', before.response, after.response, differences, notComparable);
    return { differences, notComparable };
}

export function compareScenario(beforeBundle: RunBundle, before: RecordedRuntime, afterBundle: RunBundle, after: RecordedRuntime): ScenarioComparison {
    const earlier = new Map(exchangesOf(beforeBundle, before).map(e => [e.key, e]));
    const exchanges: ExchangeComparison[] = [];
    const describe = (e: Located, extra: Pick<ExchangeComparison, 'differences' | 'notComparable' | 'only'>): ExchangeComparison => ({
        where: `${baseName(e.file)}:${e.line ?? '?'}`, file: e.file, line: e.line, request: `${e.exchange.request.method} ${pathAndQuery(e.exchange.request.url)}`, ...extra
    });
    for (const current of exchangesOf(afterBundle, after)) {
        const match = earlier.get(current.key);
        if (!match) { exchanges.push(describe(current, { differences: [], notComparable: [], only: 'after' })); continue; }
        earlier.delete(current.key);
        const result = compareExchanges(match.exchange, current.exchange);
        if (result.differences.length || result.notComparable.length) { exchanges.push(describe(current, result)); }
    }
    for (const missing of earlier.values()) { exchanges.push(describe(missing, { differences: [], notComparable: [], only: 'before' })); }
    return {
        exchanges,
        meaningful: exchanges.reduce((n, e) => n + e.differences.filter(d => !d.volatile).length + (e.only ? 1 : 0), 0),
        notComparable: exchanges.reduce((n, e) => n + e.notComparable.length, 0)
    };
}

/** The newest earlier run in which this scenario passed. `older` must be ordered newest first. */
export function findLastGreen(current: RunBundle, runtimeId: string, older: RunBundle[]): { bundle: RunBundle; runtime: RecordedRuntime } | undefined {
    const key = scenarioKeyOf(current, runtimeId);
    if (!key) { return undefined; }
    for (const bundle of older) {
        if (bundle.startedAt >= current.startedAt) { continue; }
        const runtime = scenarioKeys(bundle).get(key);
        if (runtime?.status === 'passed') { return { bundle, runtime }; }
    }
    return undefined;
}

export type CompareOutcome = 'newly failing' | 'still failing' | 'fixed' | 'changed, needs review' | 'no change observed' | 'inconclusive';

export interface RunComparisonRow { scenario: string; outcome: CompareOutcome; detail?: ScenarioComparison; reason?: string }

export function compareRuns(baseline: RunBundle, candidate: RunBundle): RunComparisonRow[] {
    const before = scenarioKeys(baseline);
    const after = scenarioKeys(candidate);
    const rows: RunComparisonRow[] = [];
    for (const [key, runtime] of after) {
        const scenario = `${baseName(runtime.file)}:${runtime.line ?? '?'} ${runtime.name}`.trim();
        const earlier = before.get(key);
        if (!earlier) { rows.push({ scenario, outcome: 'inconclusive', reason: 'not in the baseline run' }); continue; }
        const detail = compareScenario(baseline, earlier, candidate, runtime);
        const finished = (r: RecordedRuntime): boolean => r.status === 'passed' || r.status === 'failed';
        let outcome: CompareOutcome;
        if (!finished(earlier) || !finished(runtime)) { outcome = 'inconclusive'; }
        else if (earlier.status === 'passed' && runtime.status === 'failed') { outcome = 'newly failing'; }
        else if (earlier.status === 'failed' && runtime.status === 'failed') { outcome = 'still failing'; }
        else if (earlier.status === 'failed') { outcome = 'fixed'; }
        else if (detail.meaningful) { outcome = 'changed, needs review'; }
        else if (detail.notComparable || !baseline.complete || !candidate.complete) { outcome = 'inconclusive'; }
        else { outcome = 'no change observed'; }
        rows.push({ scenario, outcome, detail, reason: outcome === 'inconclusive' ? 'some evidence could not be compared' : undefined });
    }
    for (const [key, runtime] of before) {
        if (!after.has(key)) { rows.push({ scenario: `${baseName(runtime.file)}:${runtime.line ?? '?'} ${runtime.name}`.trim(), outcome: 'inconclusive', reason: 'not exercised in the candidate run' }); }
    }
    return rows;
}

export function comparisonMarkdown(rows: RunComparisonRow[], labels: { baseline: string; candidate: string }): string {
    const cell = (text: string): string => text.replace(/[\\|]/g, '\\$&').replace(/\r\n?|\n/g, ' ');
    const counts = new Map<string, number>();
    rows.forEach(r => counts.set(r.outcome, (counts.get(r.outcome) ?? 0) + 1));
    const lines = ['# Run comparison', '', `Baseline: \`${labels.baseline}\`  `, `Candidate: \`${labels.candidate}\``, '',
        `Scope: only the ${rows.length} scenario(s) recorded in these runs. ${[...counts].map(([k, v]) => `${v} ${k}`).join(', ')}.`, ''];
    for (const row of rows) {
        lines.push(`## ${row.scenario}`, '', `**${row.outcome}**${row.reason ? ` (${row.reason})` : ''}`, '');
        for (const exchange of row.detail?.exchanges ?? []) {
            lines.push(`- ${exchange.where} \`${exchange.request}\`${exchange.only ? ` only in the ${exchange.only === 'after' ? 'candidate' : 'baseline'} run` : ''}`);
            if (exchange.differences.length) {
                lines.push('', '  | Field | Baseline | Candidate |', '  | --- | --- | --- |');
                exchange.differences.forEach(d => lines.push(`  | ${cell(d.path)}${d.volatile ? ' (volatile)' : ''} | ${cell(d.before ?? '—')} | ${cell(d.after ?? '—')} |`));
                lines.push('');
            }
            exchange.notComparable.forEach(n => lines.push(`  - not compared: ${n}`));
        }
        lines.push('');
    }
    return lines.join('\n');
}
