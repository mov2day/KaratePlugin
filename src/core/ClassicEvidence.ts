import { Evidence, evaluate, externalReports } from './Quality';
import { ReplayRecord, replayGate } from './MutationEvidence';
import { measurements, trends } from './Performance';
import type { Corroboration } from './Corroboration';
import type { RunRecord } from './RunEvidence';

export type GatePolicy = Pick<Evidence, 'limits' | 'warnings' | 'budgets'>;
export interface RunSnapshot {
    version: 1;
    root: string;
    selection: string;
    runtime: string;
    engine: string;
    environment?: string;
    origin?: 'editor' | 'selective';
    files: { id: string; kind: 'feature' | 'helper' | 'fixture' | 'configuration'; digest: string }[];
}

export function gatePolicy(value: unknown): GatePolicy {
    if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).some((k) => !['limits', 'warnings', 'budgets'].includes(k))
    ) {
        throw Error('Invalid gate policy');
    }
    const policy = value as GatePolicy;
    externalReports({ version: 1, expected: [], actual: [], ...policy });
    return structuredClone(policy);
}

// Joins are confined to one root and source revision. Replay and execution
// retain independent denominators. Only the replay baseline supplies a score.
function ownsSelection(run: RunRecord, replay: ReplayRecord) {
    if (!run.captures?.length || !replay.owners?.length || replay.owners.length !== replay.evidence.expected.length) return false;
    const scenarios = new Set(replay.owners.map(o => o.scenario));
    const captures = new Set(replay.owners.map(o => o.capture));
    return scenarios.size === run.evidence.expected.length && run.evidence.expected.every(id => scenarios.has(id)) &&
        captures.size === replay.owners.length && captures.size === run.captures.length &&
        new Set(run.captures).size === captures.size && run.captures.every(id => captures.has(id));
}

export function runGate(
    records: RunRecord[],
    run: RunRecord,
    replays: ReplayRecord[],
    policy: GatePolicy,
    stale = false,
): Evidence {
    if (run.evidence.cohort !== run.cohort) throw Error('Run does not own this evidence');
    const previous = records.find((r) => r.id === trends(records, run).baseline);
    const candidates =
        run.snapshot && run.revision
            ? replays
                  .filter(
                      (r) =>
                          r.root === run.snapshot!.root && r.revision === run.revision && r.timestamp <= run.timestamp && ownsSelection(run,r),
                  )
                  .sort((a, b) => b.timestamp - a.timestamp)
            : [];
    // Tied timestamps give no authoritative ordering. Never use array order to approve a gate.
    const replay = candidates.length > 1 && candidates[0].timestamp === candidates[1].timestamp
        ? undefined : candidates[0];
    const verified =
        replay && !replay.evidence.infrastructure && !replay.evidence.incomplete && evaluate(replay.evidence).exit < 2;
    const mutation = verified
        ? replayGate(
              replays.filter((r) => r.root === run.snapshot!.root && ownsSelection(run,r)),
              replay,
          )
        : undefined;
    const operations = measurements(run.samples ?? []);
    const prior = previous ? measurements(previous.samples ?? []) : [];
    const single = operations.length === 1 ? operations[0] : undefined;
    const matched = single && prior.find((p) => p.operation === single.operation && p.service === single.service);
    const input: Evidence = {
        ...run.evidence,
        ...gatePolicy(policy),
        operations,
        samples: single?.values ?? [],
        incomplete: stale || run.incomplete || !!run.evidence.incomplete,
        mutations: mutation?.mutations,
        baseline:
            previous || mutation?.baseline
                ? {
                      cohort: run.cohort,
                      samples: matched?.values ?? [],
                      operations: prior,
                      mutations: mutation?.baseline?.mutations,
                  }
                : undefined,
    };
    externalReports(input);
    return input;
}

// A changed input is a diagnostic lead only. Never treat a different
// revision as a comparable performance, mutation or flakiness baseline.
export function changesSincePass(records: RunRecord[], selected: RunRecord, ci?: Corroboration) {
    const current = selected.snapshot;
    if (!current?.files || !current.selection) return;
    const previous = records
        .filter(
            (r) =>
                !!r.snapshot?.files &&
                r.snapshot.root === current.root &&
                r.snapshot?.selection === current.selection &&
                r.timestamp < selected.timestamp &&
                !r.incomplete &&
                r.evidence.cohort === r.cohort &&
                evaluate(r.evidence).exit === 0,
        )
        .sort((a, b) => b.timestamp - a.timestamp)[0];
    if (!previous?.snapshot) return;
    const old = previous.snapshot;
    const changed = [...new Set([...current.files, ...old.files].map((f) => f.id))].flatMap((id) => {
        const a = old.files.find((f) => f.id === id),
            b = current.files.find((f) => f.id === id);
        return a?.digest === b?.digest
            ? []
            : [{ id, kind: (a ?? b)!.kind, change: !a ? 'added' : !b ? 'removed' : 'changed' }];
    });
    const bindings = new Set(
        (selected.failures ?? []).filter((f) => f.category === 'Missing binding').map((f) => f.scenario),
    );
    const contrary = new Set(
        [selected.recorder, ci].flatMap((source) =>
            (source?.rows ?? [])
                .filter((row) => bindings.has(row.scenario) && row.outcome === 'passed')
                .map((row) => row.scenario),
        ),
    );
    const leads = [
        {
            cause: 'Configuration',
            support:
                changed.filter((c) => c.kind === 'configuration').length +
                Number(current.runtime !== old.runtime) +
                bindings.size,
            affectedBindings: bindings.size,
            conflictingAttempts: contrary.size,
            check: 'Compare runner, profile and configuration presence.',
        },
        {
            cause: 'Shared setup',
            support: changed.filter((c) => c.kind === 'helper' || c.kind === 'fixture').length,
            check: 'Run the changed helper and review fixture bindings.',
        },
        {
            cause: 'Contract',
            support: Number(previous.contract !== selected.contract),
            check: 'Review the selected contract diff and regenerate affected checks.',
        },
        {
            cause: 'Scenario',
            support: changed.filter((c) => c.kind === 'feature').length,
            check: 'Compare the failing assertion and request with the previous source.',
        },
    ]
        .map((row) => ({
            ...row,
            contrary: row.conflictingAttempts
                ? 'A matching scenario also passed in the supplied attempts'
                : row.support === 0
                  ? 'Inputs unchanged from passing run'
                  : undefined,
            confidence: !row.support || row.conflictingAttempts ? 'low' : 'supported',
        }))
        .sort(
            (a, b) =>
                Number((b.affectedBindings ?? 0) > (b.conflictingAttempts ?? 0)) -
                    Number((a.affectedBindings ?? 0) > (a.conflictingAttempts ?? 0)) || b.support - a.support,
        );
    return { reference: previous.id, changed, leads };
}
