import { compileContract, Contract } from './MutationContract';
import { businessMutations, BusinessRule } from './MutationRules';
import { describeChange, MutationDetail } from './MutationDetails';
import { FeatureStep } from './GherkinSteps';
import { Category, generateMutations, SAMPLE_LIMIT } from './MutationOperators';
import { HostResponse } from './SessionProtocol';

interface Step { text: string; line: number }
export interface Capture {
    response: HostResponse;
    steps: FeatureStep[];
    methodLine: number;
}
interface Plan {
    variables: Record<string, unknown>;
    frames: { response?: HostResponse; steps: Step[] }[];
}
interface Result { caught: number[]; errors: number[] }
export type Replay = (plan: Plan, responses: HostResponse[]) => Promise<Result[]>;
interface Row {
    path: string;
    operation: string;
    category: Category;
    outcome: 'Killed' | 'Survived' | 'Inconclusive';
    lines: number[];
    errors: number[];
    detail?: MutationDetail;
}
export interface MutationReport {
    runId?: number;
    checks: number;
    skipped: number[];
    setup: number[];
    limited: boolean;
    rows: Row[];
    scores: { category: Category; killed: number; total: number }[];
    coverage: { line: number; kills: number; errors: number }[];
    methods: number[];
    contract?: string;
}

const simple = /^(?:status [1-5]\d\d|match (?:responseStatus|response(?:\.[a-zA-Z_$][\w$]*|\[\d+\])+) == (?:true|false|null|-?\d+(?:\.\d+)?|(['"])(?:##?(?:number|string|boolean|null|present|uuid|notnull)|[\w .-]*)\1))$/;
const instruction = (step: FeatureStep): Step => ({
    text: step.text.replace(/^(?:Given|When|Then|And|But|\*)\s+/, '').replace(/^(assert|match|status|def)\s+/, '$1 '),
    line: step.line + 1
});

// These keywords only construct the next HTTP request. Keep the allowlist narrow:
// an unknown step could validate the response and must still count as missing evidence.
export function isRequestSetup(step: FeatureStep): boolean {
    return /^(?:url|path|params?|headers?|cookies?|request|form fields?|multipart (?:field|file|fields|files|entity))\s+/.test(instruction(step).text);
}

// A dependent replay binds the next captured response, retaining derived variables from
// the previous frame. It never schedules a method, path, request or background step.
export function prepareReplay(captures: Capture[], variables: Record<string, unknown> = {}, prefix: FeatureStep[] = []) {
    const skipped: number[] = [];
    const setup: number[] = [];
    const checks: number[] = [];
    const dependencies = new Set<string>();
    const relationships = new Set<string>();
    const review: number[] = [];
    if (!captures.length) { throw new Error('Send a request before testing mutations.'); }
    const frames = captures.map(({ response, steps }, index) => {
        const instructions: Step[] = [];
        const candidates = index ? steps : [
            ...prefix.filter(s => /^def [\w$]+\s*=\s*(?:function\b|\([^)]*\)\s*=>)/.test(instruction(s).text)), ...steps
        ];
        for (const candidate of candidates) {
            if (isRequestSetup(candidate)) {
                setup.push(candidate.line + 1);
                continue;
            }
            const step = instruction(candidate);
            const { text, line } = step;
            if (/^(?:assert|match) |^status [1-5]\d\d$/.test(text)) {
                checks.push(line);
                if (index === 0) {
                    const paths = new Set(text.match(/\bresponse(?:\.[\w$]+|\[\d+\])+/g) ?? []);
                    if (paths.size > 1) { paths.forEach(path => relationships.add(path)); }
                }
            } else if (/^def [\w$]+\s*=/.test(text) && !/\b(?:call|callonce|read|karate|Java)\b/.test(text)) {
                const binding = /^def ([\w$]+)\s*=\s*(response(?:\.[\w$]+|\[\d+\])+)$/.exec(text);
                if (index === captures.length - 1 && !candidates.some(s => s.line + 1 > line && /^(match|assert) /.test(instruction(s).text))) {
                    const forRequest = binding && steps.some(s => s.line + 1 > line && isRequestSetup(s)
                        && instruction(s).text.split(/[^\w$]+/).includes(binding[1]));
                    if (forRequest) { setup.push(line); }
                    else { skipped.push(line); }
                    continue;
                }
                if (index === 0 && binding && captures.length > 1 &&
                    captures.slice(1).some(c => c.steps.some(s => s.text.split(/[^\w$]+/).includes(binding[1])))) {
                    dependencies.add(binding[2]);
                }
            } else {
                skipped.push(line);
                continue;
            }
            if (!simple.test(text)) { review.push(line); }
            instructions.push(step);
        }
        return { steps: instructions, response: index ? response : undefined };
    });
    if (!checks.length) { throw new Error('Add a status, match or assert after the method first.'); }
    if (checks.length > 100 || frames.flatMap(f => f.steps).length > 150) { throw new Error('Replay supports up to 100 checks and 150 steps.'); }
    const plan: Plan = { variables, frames };
    const source = captures[0].response;
    if (!source.body || typeof source.body !== 'object' || JSON.stringify(source.body).length > 100000) {
        throw new Error('Select a JSON object or array up to 100,000 characters.');
    }
    const input = JSON.stringify([plan, source], (_key, value) => {
        if (typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)) {
            throw new Error('Cannot replay imprecise numbers.');
        }
        return value;
    });
    if (input.length > 1000000 || input.includes('[truncated')) {
        throw new Error('Cannot replay a truncated capture or more than 1 MB of context.');
    }
    return { plan, checks, review, skipped, setup, dependencies, relationships, source, methods: captures.map(c => c.methodLine) };
}

export async function testMutations(input: ReturnType<typeof prepareReplay>, replay: Replay,
    contract?: Contract, rules: BusinessRule[] = [], preview = false): Promise<MutationReport> {
    const { plan, source, skipped, setup, checks, methods, dependencies, relationships } = input;
    const [baseline] = await replay(plan, [source]);
    const failed = [...baseline.caught, ...baseline.errors];
    if (failed.length) { throw new Error('Baseline failed or could not run on lines ' + failed.join(', ') + '. No score.'); }
    const schema = contract && compileContract(contract, source.body);
    const changes = [...businessMutations(source, rules), ...generateMutations(source, schema?.schema, dependencies, relationships)];
    const rows: Row[] = [];
    const sample = changes.slice(0, SAMPLE_LIMIT);
    for (let i = 0; i < sample.length; i += 8) {
        const batch = sample.slice(i, i + 8);
        const variants = batch.map(m => m.apply());
        const results = await replay(plan, variants);
        batch.forEach(({ path, operation, category }, j) => {
            const { caught, errors } = results[j];
            const outcome = caught.length ? 'Killed' : errors.length ? 'Inconclusive' : 'Survived';
            if (schema && (path === 'response' || path.startsWith('response.') || path.startsWith('response['))) {
                if (!schema.valid(variants[j].body)) { category = 'Contract'; }
                else if (category === 'Contract') { category = 'Exploratory'; }
            }
            const detail = preview ? describeChange(source, variants[j], batch[j]) : undefined;
            rows.push({ path, operation, category, outcome, lines: caught, errors, detail });
        });
    }
    const scores = [...new Set(rows.map(r => r.category))].map(category => {
        const valid = rows.filter(r => r.category === category && r.outcome !== 'Inconclusive');
        return { category, killed: valid.filter(r => r.outcome === 'Killed').length, total: valid.length };
    });
    const coverage = checks.map(line => ({
        line, kills: rows.filter(r => r.lines.includes(line)).length,
        errors: rows.filter(r => r.errors.includes(line)).length
    }));
    return { checks: checks.length, coverage, skipped, setup, methods, rows, scores, limited: changes.length > SAMPLE_LIMIT, contract: contract?.name };
}

// No response values, expressions or exception messages enter editor hints.
export function mutationHints(report: MutationReport, lineCount: number) {
    const labels = new Map<number, string[]>();
    function add(line: number, label: string) {
        if (!Number.isSafeInteger(line) || line < 1 || line > lineCount) return;
        labels.set(line, [...(labels.get(line) ?? []), label]);
    }
    for (const check of report.coverage) {
        add(check.line, check.kills + ' caught · ' + check.errors + ' replay errors');
    }
    for (const line of new Set(report.skipped)) add(line, 'Skipped during replay');
    // Chained reports mutate the first captured response. Later methods only supply context.
    if (report.methods.length) {
        const survived = report.rows.filter(row => row.outcome === 'Survived').length;
        const inconclusive = report.rows.filter(row => row.outcome === 'Inconclusive').length;
        add(report.methods[0], survived + ' survived · ' + inconclusive + ' inconclusive');
    }
    return [...labels].map(([line, parts]) => ({ line, label: parts.join(' · ') }));
}
