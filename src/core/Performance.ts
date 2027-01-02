import { latency, evaluate } from './Quality';
import type { RunRecord } from './RunEvidence';

export interface Sample {
    operation: string;
    service?: string;
    source: 'loopback' | 'remote' | 'unknown';
    outcome: 'success' | 'failed' | 'timeout' | 'unknown';
    duration?: number;
    status?: number;
    verdict?: 'passed' | 'failed' | 'skipped';
    transport?: 'timeout' | 'response' | 'unknown';
    provenance?: 'karate-http' | 'recorder' | 'report';
    resolution?: 'literal' | 'contract' | 'unresolved';
    warmup?: boolean;
    setup?: boolean;
    order?: 'recorder' | 'report' | 'unknown';
}

export function distributions(samples: Sample[]) {
    const groups = new Map<string, Sample[]>();
    for (const sample of samples) {
        const key = JSON.stringify([sample.service, sample.operation, sample.source]);
        const values = groups.get(key) ?? [];
        values.push(sample);
        groups.set(key, values);
    }
    return [...groups.values()].map((group) => {
        const values = group
            .filter(
                (s) =>
                    !s.setup &&
                    !s.warmup &&
                    s.order !== 'unknown' &&
                    s.outcome === 'success' &&
                    s.duration !== undefined,
            )
            .map((s) => s.duration!);
        return {
            service: group[0].service,
            operation: group[0].operation,
            source: group[0].source,
            requests: group.length,
            timeouts: group.filter((s) => s.outcome === 'timeout').length,
            failed: group.filter((s) => s.outcome === 'failed' || s.outcome === 'timeout').length,
            missing: group.filter((s) => s.duration === undefined).length,
            setup: group.filter((s) => s.setup).length,
            warmups: group.filter((s) => s.warmup).length,
            ...latency(values),
        };
    });
}

export function measurements(samples: Sample[]) {
    const groups = new Map<string, { service: string; operation: string; values: number[] }>();
    for (const sample of samples) {
        if (sample.setup || !sample.service || sample.source === 'unknown') continue;
        const key = JSON.stringify([sample.service, sample.operation]);
        const group = groups.get(key) ?? {
            service: sample.service,
            operation: sample.operation,
            values: [] as number[],
        };
        if (
            sample.order !== 'unknown' &&
            !sample.warmup &&
            sample.outcome === 'success' &&
            sample.duration !== undefined
        ) {
            group.values.push(sample.duration);
        }
        groups.set(key, group);
    }
    return [...groups.values()];
}

export function sameInputs(a: RunRecord, b: RunRecord) {
    return (
        a.cohort === b.cohort &&
        a.revision === b.revision &&
        a.inputs === b.inputs &&
        a.contract === b.contract &&
        a.snapshot?.root === b.snapshot?.root &&
        a.snapshot?.runtime === b.snapshot?.runtime &&
        a.snapshot?.environment === b.snapshot?.environment &&
        a.snapshot?.engine === b.snapshot?.engine &&
        a.snapshot?.selection === b.snapshot?.selection
    );
}

export function trends(records: RunRecord[], selected: RunRecord) {
    const expected = new Set(selected.evidence.expected);
    const series = records.filter(
        (r) =>
            sameInputs(r, selected) &&
            (r.id === selected.id || r.timestamp < selected.timestamp) &&
            !r.incomplete &&
            !r.evidence.infrastructure &&
            (!r.evidence.cohort || r.evidence.cohort === r.cohort) &&
            r.evidence.expected.length === expected.size &&
            r.evidence.expected.every((id) => expected.has(id)) &&
            evaluate(r.evidence).exit < 2,
    );
    series.sort((a, b) => b.timestamp - a.timestamp);
    const previous = series.filter(
        (r) =>
            r.id !== selected.id &&
            r.timestamp < selected.timestamp &&
            !r.failures.length &&
            evaluate(r.evidence).exit === 0,
    );
    const baseline = previous.find((r) => r.pinned) ?? previous[0];
    const earlier = distributions(baseline?.samples ?? []);
    const operations = distributions(selected.samples ?? []).map((row) => {
        const base = earlier.find(
            (b) => b.service === row.service && b.operation === row.operation && b.source === row.source,
        );
        const delta =
            series.some((r) => r.id === selected.id) && row.count >= 20 && base && base.count >= 20
                ? row.p95! - base.p95!
                : null;
        return { ...row, delta, percent: delta !== null && base?.p95 ? (100 * delta) / base.p95 : null };
    });
    return {
        baseline: baseline?.id ?? null,
        excluded: records.length - series.length,
        history: series.map((r) => ({
            id: r.id,
            timestamp: r.timestamp,
            expected: r.evidence.expected.length,
            failed: r.failures.length,
            operations: distributions(r.samples ?? []),
        })),
        operations,
    };
}

export function dismissalScope(root: string, record: RunRecord) {
    return JSON.stringify([root, record.cohort, record.contract]);
}

export function activeDismissals(previous: Record<string, number>, now: number) {
    return Object.fromEntries(Object.entries(previous).filter(([, expiry]) => Number.isFinite(expiry) && expiry > now));
}

export function recommendations(record: RunRecord, history: RunRecord[] = []) {
    const callers = new Map<string, Set<string>>();
    const rows = new Map<string, { key: string; reason: string; action: string; count: number; rank: number }>();
    function add(key: string, reason: string, action: string, rank: number) {
        const existing = rows.get(key);
        if (existing) {
            existing.count++;
            return;
        }
        rows.set(key, { key, reason, action, count: 1, rank });
    }
    if (record.incomplete || record.evidence.infrastructure) {
        add(
            'incomplete',
            'Incomplete evidence',
            'Verify the runner and expected scenario manifest before interpreting results.',
            0,
        );
    }
    for (const failure of record.failures) {
        const affected = callers.get(failure.key) ?? new Set<string>();
        affected.add(failure.scenario);
        callers.set(failure.key, affected);
        add(
            failure.key,
            failure.category,
            failure.category === 'Authentication'
                ? 'Check shared login and environment bindings.'
                : 'Inspect the first failing step and compare a passing run.',
            1,
        );
    }
    for (const sample of record.samples ?? []) {
        if (sample.outcome === 'timeout') {
            add(sample.operation, 'Timeout', 'Compare service availability with the last matched run.', 2);
        }
    }
    for (const mutation of record.evidence.mutations ?? []) {
        if (mutation.result === 'survived') {
            add(
                'mutation:' + mutation.id,
                'Surviving mutation',
                'Review a missing assertion and replay the same capture.',
                3,
            );
        }
    }
    // Historical observations can corroborate an active finding but cannot reopen a resolved one.
    const seen = new Set([record.id]);
    for (const prior of history) {
        if (seen.has(prior.id) || prior.timestamp >= record.timestamp || prior.incomplete ||
            prior.evidence.infrastructure || !sameInputs(record, prior)) continue;
        seen.add(prior.id);
        for (const mutation of prior.evidence.mutations ?? []) {
            const row = rows.get('mutation:' + mutation.id);
            if (row && mutation.result === 'survived') row.count++;
        }
    }
    return [...rows.values()].map(row => ({
        ...row,
        priority: [0, 1, 1, 2][row.rank],
        severity: ['blocking', 'high', 'high', 'medium'][row.rank],
        affectedScenarios: callers.get(row.key)?.size,
        effort: row.reason === 'Authentication' || row.rank === 0 ? 'small' : 'medium',
    })).sort((a,b) => a.priority - b.priority ||
        (b.affectedScenarios ?? 0) - (a.affectedScenarios ?? 0) || b.count - a.count ||
        Number(a.effort === 'medium') - Number(b.effort === 'medium') || a.key.localeCompare(b.key));
}
