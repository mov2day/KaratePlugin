import { createHash } from 'node:crypto';
export type Outcome = 'passed' | 'failed' | 'skipped';
interface Measurement {
    service: string;
    operation: string;
    values: number[];
}
interface Budget {
    service: string;
    operation?: string;
    metric: 'p95' | 'p99' | 'regression';
    ceiling: number;
    minimum?: number;
    warning?: boolean;
}
export interface Evidence {
    operations?: Measurement[];
    budgets?: Budget[];
    version: 1;
    expected: string[];
    actual: { id: string; outcome: Outcome }[];
    warnings?: ('p95' | 'p99' | 'regression')[];
    infrastructure?: boolean;
    incomplete?: boolean;
    coverage?: { covered: number; total: number; current: boolean };
    mutations?: { id: string; result: 'killed' | 'survived' | 'inconclusive' }[];
    samples?: number[];
    cohort?: string;
    baseline?: { operations?: Measurement[]; cohort: string; samples: number[]; mutations?: Evidence['mutations'] };
    limits?: { coverage?: number; mutation?: number; drop?: number; p95?: number; p99?: number; regression?: number };
}

export function latency(values: number[]) {
    if (!Array.isArray(values) || values.some((v) => !Number.isFinite(v) || v < 0)) {
        throw Error('Invalid latency');
    }
    const sorted = [...values].sort((a, b) => a - b);
    const rank = (p: number) => sorted[Math.ceil((sorted.length * p) / 100) - 1] ?? null;
    return { count: values.length, median: rank(50), p95: rank(95), p99: rank(99) };
}

export function mutationScore(items: Evidence['mutations']) {
    if (items === undefined) {
        return null;
    }
    if (
        !Array.isArray(items) ||
        items.some((m) => !validId(m.id) || !['killed', 'survived', 'inconclusive'].includes(m.result)) ||
        new Set(items.map((m) => m.id)).size !== items.length
    ) {
        throw Error('Invalid mutation set');
    }
    const measured = items.filter((m) => m.result !== 'inconclusive');
    return measured.length ? (100 * measured.filter((m) => m.result === 'killed').length) / measured.length : null;
}

function validId(id: string) {
    return typeof id === 'string' && !!id.trim();
}

export function evaluate(input: Evidence) {
    const { expected, actual, limits = {}, coverage, baseline, mutations } = input;
    if (
        input.version !== 1 ||
        !Array.isArray(expected) ||
        !Array.isArray(actual) ||
        expected.some((id) => !validId(id)) ||
        new Set(expected).size !== expected.length ||
        (input.incomplete !== undefined && typeof input.incomplete !== 'boolean') ||
        (input.infrastructure !== undefined && typeof input.infrastructure !== 'boolean') ||
        typeof limits !== 'object' ||
        !limits ||
        Array.isArray(limits)
    ) {
        throw Error('Invalid evidence');
    }
    if (
        input.warnings !== undefined &&
        (!Array.isArray(input.warnings) ||
            input.warnings.some((w) => !['p95', 'p99', 'regression'].includes(w) || !(w in limits)))
    ) {
        throw Error('Invalid warning rule');
    }
    const remaining = new Set(expected);
    for (const row of actual) {
        if (!remaining.delete(row.id) || !['passed', 'failed', 'skipped'].includes(row.outcome)) {
            throw Error('Invalid observation');
        }
    }
    const rules: { id: string; threshold: number; actual: number | null; result: string; reason: string }[] = [];
    function check(
        id: string,
        threshold: number,
        value: number | null,
        floor = false,
        reason = 'Missing measurement',
        advisory = false,
    ) {
        if (!Number.isFinite(threshold) || threshold < 0 || (floor && threshold > 100)) {
            throw Error('Invalid threshold');
        }
        const result =
            value === null ? 'incomplete' : (floor ? value < threshold : value > threshold) ? 'failed' : 'passed';
        rules.push({
            id,
            threshold,
            actual: value,
            result: result !== 'passed' && (advisory || input.warnings?.some((w) => w === id)) ? 'warning' : result,
            reason: value === null ? reason : floor ? 'minimum' : 'maximum',
        });
    }
    check(
        'scope',
        0,
        !input.incomplete && expected.length && !remaining.size && !actual.some((a) => a.outcome === 'skipped')
            ? 0
            : null,
        false,
        'Empty, missing or skipped scenarios',
    );
    check('failures', 0, actual.filter((a) => a.outcome === 'failed').length);
    if (input.infrastructure) {
        rules.push({ id: 'infrastructure', threshold: 0, actual: 1, result: 'error', reason: 'Runner error' });
    }
    if (
        coverage !== undefined &&
        (!coverage ||
            typeof coverage.current !== 'boolean' ||
            !Number.isSafeInteger(coverage.total) ||
            !Number.isSafeInteger(coverage.covered) ||
            coverage.covered < 0 ||
            coverage.covered > coverage.total)
    ) {
        throw Error('Invalid coverage');
    }
    const metrics = latency(input.samples === undefined ? [] : input.samples);
    if (input.cohort !== undefined && !validId(input.cohort)) throw Error('Invalid cohort');
    if (baseline !== undefined) {
        if (!baseline || !validId(baseline.cohort) || !Array.isArray(baseline.samples)) throw Error('Invalid baseline');
        latency(baseline.samples);
    }
    const comparable = typeof input.cohort === 'string' && input.cohort.trim() && baseline?.cohort === input.cohort;
    const previous = comparable && baseline ? latency(baseline.samples) : undefined;
    const delta = metrics.count >= 20 && previous && previous.count >= 20 ? metrics.p95! - previous.p95! : null;
    const regression = delta !== null && previous?.p95 ? (100 * delta) / previous.p95 : null;
    const score = mutationScore(mutations);
    const before = mutationScore(baseline?.mutations);
    const old = new Map(baseline?.mutations?.map((m) => [m.id, m.result]));
    const matched =
        comparable &&
        old.size === mutations?.length &&
        mutations?.every((m) => old.has(m.id) && (old.get(m.id) === 'inconclusive') === (m.result === 'inconclusive'));
    for (const [id, threshold] of Object.entries(limits)) {
        switch (id) {
            case 'coverage':
                check(
                    id,
                    threshold,
                    coverage?.current === true && coverage.total ? (100 * coverage.covered) / coverage.total : null,
                    true,
                );
                break;
            case 'mutation':
                check(id, threshold, score, true);
                break;
            case 'drop':
                check(id, threshold, matched && before !== null && score !== null ? before - score : null);
                break;
            case 'p95':
                check(id, threshold, metrics.count >= 20 ? metrics.p95 : null);
                break;
            case 'p99':
                check(id, threshold, metrics.count >= 100 ? metrics.p99 : null);
                break;
            case 'regression':
                check(id, threshold, regression);
                break;
            default:
                throw Error('Unknown rule');
        }
    }
    for (const rule of scopedBudgets(input, !!comparable)) {
        check(rule.id, rule.ceiling, rule.value, false, 'Missing or insufficient comparable samples', rule.warning);
    }
    const exit = input.infrastructure
        ? 3
        : rules.some((r) => r.result === 'incomplete')
          ? 2
          : rules.some((r) => r.result === 'failed')
            ? 1
            : 0;
    const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const evidenceId = hash([
        expected,
        actual,
        input.cohort,
        coverage,
        mutations,
        input.samples,
        input.operations,
        baseline,
        input.infrastructure,
        input.incomplete,
    ]);
    const decisionId = hash([evidenceId, rules, exit]);
    return {
        version: 1,
        evidenceId,
        decisionId,
        cohort: input.cohort ? hash(input.cohort) : null,
        exit,
        expected: expected.length,
        observed: actual.length,
        metrics,
        delta,
        regression,
        score,
        rules,
    };
}

export function reports(input: Evidence) {
    const decision = evaluate(input);
    // Only controlled labels and numeric observations leave the evaluator.
    const provenance =
        'Decision ' +
        decision.decisionId +
        ' Evidence ' +
        decision.evidenceId +
        ' Cohort ' +
        (decision.cohort ?? 'unknown');
    const rows = decision.rules.map((r) => [r.id, r.result, r.actual ?? 'unknown', r.reason, r.threshold].join(' '));
    const cases = decision.rules.map((r, i) => {
        const tag = r.result === 'failed' ? 'failure' : 'error';
        return (
            '<testcase name="' +
            r.id +
            '">' +
            (['passed', 'warning'].includes(r.result) ? '' : '<' + tag + ' message="' + rows[i] + '"/>') +
            '<system-out>' +
            rows[i] +
            '</system-out></testcase>'
        );
    });
    const failures = decision.rules.filter((r) => r.result === 'failed').length;
    const errors = decision.rules.filter((r) => ['incomplete', 'error'].includes(r.result)).length;
    return {
        exit: decision.exit,
        json: JSON.stringify(decision, null, 2),
        html:
            '<!doctype html><meta charset="utf-8"><title>Karate quality</title><h1>Quality gates</h1><pre>' +
            provenance +
            '\n' +
            rows.join('\n') +
            '</pre>',
        junit:
            '<testsuite name="Karate" tests="' +
            cases.length +
            '" failures="' +
            failures +
            '" errors="' +
            errors +
            '">' +
            '<properties><property name="decision" value="' +
            decision.decisionId +
            '"/><property name="evidence" value="' +
            decision.evidenceId +
            '"/><property name="cohort" value="' +
            (decision.cohort ?? 'unknown') +
            '"/></properties>' +
            cases.join('') +
            '</testsuite>',
    };
}

export function flakiness(history: Outcome[]) {
    const runs = history.filter((o) => o !== 'skipped');
    const transitions = runs.filter((o, i) => i && runs[i - 1] !== o).length;
    return { count: runs.length, transitions, suspect: runs.length >= 5 && transitions >= 2 };
}

function scopedBudgets(input: Evidence, comparable: boolean) {
    const digest = (s: unknown) => typeof s === 'string' && /^(?:sha256:)?[0-9a-f]{64}$/.test(s);
    function index(rows: Measurement[] = []) {
        if (!Array.isArray(rows)) throw Error('Invalid operation measurements');
        const result = new Map<string, Measurement>();
        for (const row of rows) {
            if (
                !digest(row.service) ||
                !digest(row.operation) ||
                result.has(JSON.stringify([row.service, row.operation]))
            ) {
                throw Error('Invalid operation identity');
            }
            latency(row.values);
            result.set(JSON.stringify([row.service, row.operation]), row);
        }
        return result;
    }
    const current = index(input.operations);
    const previous = index(input.baseline?.operations);
    const policies = input.budgets === undefined ? [] : input.budgets;
    if (!Array.isArray(policies)) throw Error('Invalid budgets');
    const key = (b: Budget, operation = b.operation) => JSON.stringify([b.service, operation, b.metric]);
    const defined = new Set<string>();
    for (const b of policies) {
        if (
            !digest(b.service) ||
            (b.operation !== undefined && !digest(b.operation)) ||
            !['p95', 'p99', 'regression'].includes(b.metric) ||
            !Number.isFinite(b.ceiling) ||
            b.ceiling < 0 ||
            (b.minimum !== undefined && (!Number.isSafeInteger(b.minimum) || b.minimum < 1)) ||
            (b.warning !== undefined && typeof b.warning !== 'boolean') ||
            defined.has(key(b)) ||
            Object.keys(b).some((k) => !['service', 'operation', 'metric', 'ceiling', 'minimum', 'warning'].includes(k))
        ) {
            throw Error('Invalid or duplicate budget');
        }
        defined.add(key(b));
    }
    const rules = [];
    for (const b of policies) {
        const matches = [...current.values()].filter(
            (r) => r.service === b.service && (!b.operation || r.operation === b.operation),
        );
        for (const row of matches.length ? matches : [undefined]) {
            if (!b.operation && row && defined.has(key(b, row.operation))) continue;
            const minimum = Math.max(b.minimum ?? 0, b.metric === 'p99' ? 100 : 20);
            const id = [b.metric, b.service, row?.operation ?? b.operation ?? 'missing'].join('.');
            let value: number | null = null;
            if (row && row.values.length >= minimum) {
                const currentMetrics = latency(row.values);
                if (b.metric === 'regression') {
                    const base = previous.get(JSON.stringify([row.service, row.operation]));
                    if (comparable && base?.service === row.service && base.values.length >= minimum) {
                        const before = latency(base.values).p95;
                        if (before) value = (100 * (currentMetrics.p95! - before)) / before;
                    }
                } else value = currentMetrics[b.metric];
            }
            rules.push({ id, value, ceiling: b.ceiling, warning: b.warning });
        }
    }
    return rules;
}

// External input is deliberately narrower than internal report projection. Reject
// misspelled policy names before a missing threshold can silently pass a build.
export function externalReports(value: unknown) {
    function fields(row: unknown, allowed: string[]) {
        if (
            !row ||
            typeof row !== 'object' ||
            Array.isArray(row) ||
            Object.keys(row).some((k) => !allowed.includes(k))
        ) {
            throw Error('Unknown evidence field');
        }
    }
    fields(value, [
        'version',
        'expected',
        'actual',
        'warnings',
        'infrastructure',
        'incomplete',
        'coverage',
        'mutations',
        'samples',
        'cohort',
        'baseline',
        'limits',
        'operations',
        'budgets',
    ]);
    const input = value as Evidence;
    if (input.coverage !== undefined) fields(input.coverage, ['covered', 'total', 'current']);
    if (input.baseline !== undefined) fields(input.baseline, ['cohort', 'samples', 'operations', 'mutations']);
    for (const item of input.actual) fields(item, ['id', 'outcome']);
    for (const group of [input, input.baseline]) {
        if (!group) continue;
        for (const m of group.mutations ?? []) fields(m, ['id', 'result']);
        for (const row of group.operations ?? []) fields(row, ['service', 'operation', 'values']);
    }
    return reports(input);
}
