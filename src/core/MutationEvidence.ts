import { createHash } from 'node:crypto';
import { Evidence, evaluate } from './Quality';

interface Capture {
    file: string;
    line: number; scenarioLine?: number; verb?: string;
    error?: string;
    report?: {
        limited: boolean;
        skipped: number[];
        rows: { path: string; operation: string; category: string; outcome: 'Killed' | 'Survived' | 'Inconclusive' }[];
    };
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const mutationKey = (root: string) => 'classic.mutation.1.' + hash(root);
export interface ReplayRecord {
    timestamp: number;
    evidence: Evidence;
    id: string;
    eligible: boolean;
    owners?: { scenario: string; capture: string }[];
    revision?: string;
    root?: string;
}

// The existing CLI workload hash excludes assertion edits. Add capture identity to
// disambiguate identical operations at different call sites, without retaining bodies.
export function replayRecord(
    root: string,
    scope: string,
    entries: Capture[],
    verified: boolean,
    passed: boolean,
    timestamp: number,
): ReplayRecord {
    if (!/^[a-f0-9]{64}$/.test(scope) || !Number.isSafeInteger(timestamp)) throw Error('Invalid replay identity');
    const cohort = hash([root, scope]);
    const expected: string[] = [];
    const owners: NonNullable<ReplayRecord['owners']> = [];
    const actual: Evidence['actual'] = [];
    const mutations: NonNullable<Evidence['mutations']> = [];
    let incomplete = !verified;
    let infrastructure = false;
    const seen = new Map<string, number>();
    function unique(value: unknown) {
        const id = hash(value);
        const ordinal = seen.get(id) ?? 0;
        seen.set(id, ordinal + 1);
        return hash([id, ordinal]);
    }
    for (const entry of entries) {
        if (entry.verb && Number.isSafeInteger(entry.scenarioLine) && entry.scenarioLine! > 0) {
            owners.push({
                scenario: 'sha256:' + hash([entry.file, entry.scenarioLine]),
                capture: 'sha256:' + hash([entry.file, entry.scenarioLine, entry.line, entry.verb.toLowerCase()]),
            });
        }
        const capture = unique([cohort, entry.file, entry.line]);
        expected.push(capture);
        if (entry.error || !entry.report) {
            infrastructure = true;
            continue;
        }
        const report = entry.report;
        incomplete ||= report.limited || !!report.skipped.length || !report.rows.length;
        actual.push({ id: capture, outcome: 'passed' });
        for (const row of report.rows) {
            const id = unique([capture, row.category, row.path, row.operation]);
            mutations.push({
                id,
                result: row.outcome === 'Killed' ? 'killed' : row.outcome === 'Survived' ? 'survived' : 'inconclusive',
            });
        }
    }
    incomplete ||= !mutations.some((m) => m.result !== 'inconclusive');
    const evidence: Evidence = { version: 1, cohort, expected, actual, mutations, incomplete, infrastructure };
    const decision = evaluate(evidence);
    return { timestamp, evidence, owners: owners.length === entries.length ? owners : undefined, id: hash([timestamp, decision.evidenceId]), eligible: passed && decision.exit === 0 };
}

export function replayGate(records: ReplayRecord[], selected: ReplayRecord) {
    const current = selected.evidence;
    const candidates = records
        .filter(
            (r) =>
                r.timestamp < selected.timestamp &&
                r.eligible &&
                r.evidence.cohort === current.cohort &&
                evaluate(r.evidence).exit === 0,
        )
        .sort((a, b) => b.timestamp - a.timestamp);
    const previous = candidates.length > 1 && candidates[0].timestamp === candidates[1].timestamp
        ? undefined : candidates[0];
    const input: Evidence = {
        ...current,
        limits: { mutation: 0, drop: 0 },
        baseline: previous
            ? {
                  cohort: previous.evidence.cohort!,
                  samples: [],
                  mutations: previous.evidence.mutations,
              }
            : undefined,
    };
    return input;
}
