import { createHash } from 'node:crypto';
export type Outcome = 'passed' | 'failed' | 'skipped';
export interface Evidence {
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
    baseline?: { cohort: string; samples: number[]; mutations?: Evidence['mutations'] };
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
    if (!items) {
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
    function check(id: string, threshold: number, value: number | null, floor = false, reason = 'Missing measurement') {
        if (!Number.isFinite(threshold) || threshold < 0 || (floor && threshold > 100)) {
            throw Error('Invalid threshold');
        }
        const result =
            value === null ? 'incomplete' : (floor ? value < threshold : value > threshold) ? 'failed' : 'passed';
        rules.push({
            id,
            threshold,
            actual: value,
            result: result !== 'passed' && input.warnings?.some((w) => w === id) ? 'warning' : result,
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
        coverage &&
        (!Number.isSafeInteger(coverage.total) ||
            !Number.isSafeInteger(coverage.covered) ||
            coverage.covered < 0 ||
            coverage.covered > coverage.total)
    ) {
        throw Error('Invalid coverage');
    }
    const metrics = latency(input.samples ?? []);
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
        baseline,
        input.infrastructure,
        input.incomplete,
    ]);
    const decisionId = hash([evidenceId, rules, exit]);
    return {
        version: 1,
        evidenceId,
        decisionId,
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
    const provenance = 'Decision ' + decision.decisionId + ' Evidence ' + decision.evidenceId;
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
