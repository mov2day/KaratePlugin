import type { projectIndex } from './ProjectIndex';
import type { RunRecord } from './RunEvidence';
import { evaluate } from './Quality';

type Index = ReturnType<typeof projectIndex>;
export type QualityFilter = { operation?: string; environment?: string; exit?: number };

export function selectEvidence(index: Index, records: RunRecord[], filter: QualityFilter, partial = false) {
    const scenarios = new Map(index.features.flatMap((f) => f.scenarios.map((s) => [s.id, s] as const)));
    return records.flatMap((run) => {
        if (run.snapshot && run.snapshot.root !== index.rootId) return [];
        if (filter.environment && run.snapshot?.environment !== filter.environment) return [];
        const current = !partial && run.revision === index.revision && run.contract === index.contract;
        const matching = run.evidence.expected.filter(
            (id) => !filter.operation || (current && scenarios.get(id)?.operations.includes(filter.operation)),
        );
        if (filter.operation && !matching.length) return [];
        const decision = evaluate(run.evidence);
        if (filter.exit !== undefined && decision.exit !== filter.exit) return [];
        const actual = new Map(run.evidence.actual.map((row) => [row.id, row.outcome]));
        const outcomes = matching.map((id) => actual.get(id));
        return [
            {
                run,
                exit: decision.exit,
                observed: outcomes.filter(Boolean).length,
                failed: outcomes.filter((o) => o === 'failed').length,
                expected: matching.length,
            },
        ];
    });
}
