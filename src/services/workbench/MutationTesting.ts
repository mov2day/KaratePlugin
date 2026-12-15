import { jsPath, PathSegment } from './AssertionBuilder';
import { FeatureStep } from './GherkinSteps';
import { isSecretKey, isSecretValue } from './Redaction';
import { HostResponse } from './SessionProtocol';

type Scalar = string | number | boolean | null;
export interface Comparison { actual: Scalar; expected: Scalar }
interface Check { path: string; expected: Scalar; line: number }
interface Change { path: string; operation: string; actual: Scalar }
export interface MutationReport {
    checks: number;
    skipped: number[];
    limited: boolean;
    rows: { path: string; operation: string; outcome: 'Killed' | 'Survived' | 'Inconclusive'; line?: number }[];
    score?: number;
}

// Parse data only. Never send feature expressions, predicates or embedded JS to the matcher.
function parseCheck(step: FeatureStep): Check | undefined {
    if (step.text.length > 2000) { return undefined; }
    const text = step.text.replace(/^(?:Given|When|Then|And|But|\*)\s+/, '');
    const line = step.line + 1;
    const status = /^status\s+([1-5]\d\d)$/.exec(text);
    if (status) { return { path: 'responseStatus', expected: Number(status[1]), line }; }
    const match = /^match\s+(response(?:\.[\w$]+|\[(?:0|[1-9]\d*)\])+|responseStatus)\s*==\s*(.+)$/.exec(text);
    if (!match) { return undefined; }
    const [, path, rhs] = match;
    const quoted = /^(['"])([^'"\\]*)\1$/.exec(rhs);
    if (quoted) {
        const expected = quoted[2];
        if (expected.startsWith('#') && !/^##?(string|number|boolean|null|notnull|present|notpresent|ignore|uuid)$/.test(expected)) {
            return undefined;
        }
        return { path, expected, line };
    }
    if (/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?)$/.test(rhs)) {
        const expected = JSON.parse(rhs);
        if (typeof expected !== 'number' || Math.abs(expected) <= Number.MAX_SAFE_INTEGER) {
            return { path, expected, line };
        }
    }
    return undefined;
}

export async function testMutations(response: HostResponse, steps: FeatureStep[],
    compare: (pairs: Comparison[]) => Promise<(boolean | null)[]>): Promise<MutationReport> {
    const checks: Check[] = [];
    const skipped: number[] = [];
    for (const step of steps) {
        const check = parseCheck(step);
        if (check) { checks.push(check); } else { skipped.push(step.line + 1); }
    }
    if (!checks.length) { throw new Error('Add a status or a simple response match after this method first.'); }
    if (checks.length > 100) { throw new Error('Select a response with at most 100 checks.'); }
    if (!response.body || typeof response.body !== 'object' || JSON.stringify(response.body).length > 100_000) {
        throw new Error('Mutation testing needs a JSON object or array up to 100,000 characters.');
    }

    const containers = new Set<string>();
    const values = new Map<string, Scalar>([['responseStatus', response.status]]);
    const changes: Change[] = [];
    function add(path: string, operation: string, actual: Scalar): void {
        if (changes.length <= 100) { changes.push({ path, operation, actual }); }
    }
    add('responseStatus', 'Change HTTP status', response.status === 500 ? 200 : 500);
    function visit(value: unknown, segments: PathSegment[]): void {
        if (value !== null && typeof value === 'object') {
            containers.add(jsPath('response', segments));
            for (const [key, child] of Object.entries(value)) {
                if (/^[A-Za-z_$][\w$]*$/.test(key) || Array.isArray(value)) {
                    visit(child, [...segments, Array.isArray(value) ? Number(key) : key]);
                }
            }
            return;
        }
        if (typeof value === 'string' && (value.includes('[truncated') || value === '#notpresent')
            || typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) {
            throw new Error('Cannot replay a truncated, reserved or imprecise response value.');
        }
        const path = jsPath('response', segments);
        values.set(path, value as Scalar);
        if (segments.some(isSecretKey) || isSecretValue(value)) { return; }
        if (typeof segments[segments.length - 1] === 'string') { add(path, 'Remove field', '#notpresent'); }
        if (value !== null) { add(path, 'Set to null', null); }
        add(path, 'Change type', typeof value === 'string' ? 0 : 'mutated');
        if (typeof value === 'string') { add(path, value ? 'Empty string' : 'Fill string', value ? '' : 'changed'); }
        if (typeof value === 'number') { add(path, 'Change number', value === 0 ? 1 : 0); }
        if (typeof value === 'boolean') { add(path, 'Flip boolean', !value); }
    }
    visit(response.body, []);
    // Only scalar paths are supported. Each mutation changes one path, so other checks
    // retain their baseline result. No response copies or scenario execution are needed.
    const supported = checks.filter(check => {
        if (values.has(check.path)) { return true; }
        if (!containers.has(check.path)) {
            throw new Error('Cannot resolve the baseline path on line ' + check.line + '. No score.');
        }
        skipped.push(check.line);
        return false;
    });
    if (!supported.length) { throw new Error('No supported checks matched scalar paths in this response.'); }
    const baseline = await compare(supported.map(({ path, expected }) => ({ actual: values.get(path)!, expected })));
    const failed = supported.filter((_, i) => baseline[i] !== true);
    if (failed.length) { throw new Error('Baseline failed or could not run on lines ' + failed.map(c => c.line).join(', ') + '. No score.'); }

    const pairs: Comparison[] = [];
    const plans = changes.slice(0, 100).map(({ path, operation, actual }) => {
        const indices = supported.filter(c => c.path === path).map(({ expected, line }) =>
            ({ line, index: pairs.push({ actual, expected }) - 1 }));
        return { path, operation, indices };
    });
    const results = await compare(pairs);
    const rows: MutationReport['rows'] = plans.map(({ path, operation, indices }) => {
        const killed = indices.find(i => results[i.index] === false);
        const unknown = indices.some(i => typeof results[i.index] !== 'boolean');
        return { path, operation, outcome: killed ? 'Killed' : unknown ? 'Inconclusive' : 'Survived', line: killed?.line };
    });
    const total = rows.filter(r => r.outcome !== 'Inconclusive').length;
    const killed = rows.filter(r => r.outcome === 'Killed').length;
    return { checks: supported.length, skipped, limited: changes.length > 100, rows,
        score: total ? Math.round(100 * killed / total) : undefined };
}
