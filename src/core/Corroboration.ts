import type { RunRecord } from './RunEvidence';
import type { Outcome } from './Quality';

export interface Observation {
    scenario: string;
    attempt: number;
    outcome: Outcome;
}
export interface Corroboration {
    source: 'recorder' | 'ci';
    rows: Observation[];
    complete: boolean;
}

// The original runner result stays authoritative. Supplemental evidence never
// changes a gate, retry count, or the number of failed scenarios.
export function compareObservations(record: RunRecord, source: Corroboration['source'], input: unknown): Corroboration {
    const value = input as {
        version: number;
        run: string;
        cohort: string;
        complete: boolean;
        observations: Observation[];
    };
    if (
        value?.version !== 1 ||
        value.run !== record.id ||
        value.cohort !== record.cohort ||
        typeof value.complete !== 'boolean' ||
        !Array.isArray(value.observations) ||
        value.observations.length > 50000
    ) {
        throw Error('Mismatched evidence');
    }
    const expected = new Set(record.evidence.expected);
    const rows = new Map<string, Observation>();
    const seen = new Set<string>();
    for (const obs of value.observations) {
        if (
            !expected.has(obs.scenario) ||
            !Number.isSafeInteger(obs.attempt) ||
            obs.attempt < 1 ||
            !['passed', 'failed', 'skipped'].includes(obs.outcome)
        ) {
            throw Error('Invalid observation');
        }
        const key = JSON.stringify([obs.scenario, obs.attempt]);
        const old = rows.get(key);
        if (old && old.outcome !== obs.outcome) throw Error('Conflicting attempt');
        rows.set(key, { scenario: obs.scenario, attempt: obs.attempt, outcome: obs.outcome });
        if (obs.attempt === 1) seen.add(obs.scenario);
    }
    const ordered = [...rows.values()].sort((a, b) => a.scenario.localeCompare(b.scenario) || a.attempt - b.attempt);
    const contiguous = ordered.every(
        (row, i) =>
            row.attempt === 1 ||
            (ordered[i - 1]?.scenario === row.scenario && ordered[i - 1].attempt === row.attempt - 1),
    );
    return {
        source,
        rows: ordered,
        complete: value.complete && contiguous && expected.size > 0 && seen.size === expected.size,
    };
}

export function linkRecorder(
    record: RunRecord,
    bundle: {
        complete: boolean;
        runError?: string;
        runtimes: {
            file: string;
            called: boolean;
            line?: number;
            status: string;
            steps?: { startedAt?: number }[];
        }[];
    },
    id: (file: string, line: number) => string,
) {
    const attempts = new Map<string, { at?: number; outcome: Outcome }[]>();
    const expected = new Set(record.evidence.expected);
    const observations: Observation[] = [];
    let complete = bundle.complete && !bundle.runError;
    for (const item of bundle.runtimes) {
        if (item.called) continue;
        if (!item.line || !['passed', 'failed', 'skipped'].includes(item.status)) {
            complete = false;
            continue;
        }
        const scenario = id(item.file, item.line);
        if (!expected.has(scenario)) {
            complete = false;
            continue;
        }
        const entries = attempts.get(scenario) ?? [];
        entries.push({ at: item.steps?.[0]?.startedAt, outcome: item.status as Outcome });
        attempts.set(scenario, entries);
    }
    for (const [scenario, entries] of attempts) {
        if (entries.length > 1) {
            // File order in a parallel recording is not an attempt number.
            if (
                entries.some((e) => !Number.isSafeInteger(e.at) || e.at! <= 0) ||
                new Set(entries.map((e) => e.at)).size !== entries.length
            ) {
                complete = false;
                continue;
            }
            entries.sort((a, b) => a.at! - b.at!);
        }
        entries.forEach((entry, index) => observations.push({ scenario, attempt: index + 1, outcome: entry.outcome }));
    }
    return compareObservations(record, 'recorder', {
        version: 1,
        run: record.id,
        cohort: record.cohort,
        complete,
        observations,
    });
}
export function clusterEvidence(record: RunRecord, groups: Record<string, string> = {}, ci?: Corroboration) {
    const byScenario = new Map<string, { source: string; attempt: number; outcome: Outcome }[]>();
    for (const source of [record.recorder, ci]) {
        if (!source) continue;
        for (const row of source.rows) {
            const entries = byScenario.get(row.scenario) ?? [];
            entries.push({ source: source.source, attempt: row.attempt, outcome: row.outcome });
            byScenario.set(row.scenario, entries);
        }
    }
    const grouped = new Map<string, RunRecord['failures']>();
    for (const failure of record.failures) {
        const key = groups[failure.scenario] ?? failure.key;
        const bucket = grouped.get(key) ?? [];
        bucket.push(failure);
        grouped.set(key, bucket);
    }
    return [...grouped]
        .map(([key, failures]) => {
            const categories = [...new Set(failures.map((f) => f.category))];
            const category = categories.length === 1 ? categories[0] : 'Mixed';
            const members = failures.map((f) => ({
                scenario: f.scenario,
                observations: byScenario.get(f.scenario) ?? [],
            }));
            const contradictions = members.filter((m) => m.observations.some((o) => o.outcome === 'passed')).length;
            const support = members.filter((m) => m.observations.some((o) => o.outcome === 'failed')).length;
            return {
                key,
                category,
                count: members.length,
                members,
                support,
                contradictions,
                confidence: contradictions || categories.length > 1 ? 'low' : support ? 'corroborated' : 'local only',
                check: contradictions
                    ? 'Compare attempts and verify the runner selection'
                    : category === 'Missing binding'
                      ? 'Verify required variables in the active environment and runner'
                      : category === 'Authentication'
                        ? 'Check the shared login and environment binding'
                        : category === 'Timeout'
                          ? 'Compare service availability and request timings'
                          : category === 'Service error'
                            ? 'Inspect service traces for the failing operation'
                            : 'Compare setup, expected status and response shape',
            };
        })
        .sort((a, b) => a.contradictions - b.contradictions || b.support - a.support || b.count - a.count);
}
