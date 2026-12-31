import { clusterEvidence, Corroboration } from './Corroboration';
import type { Sample } from './Performance';
import type { TestExecutionResult } from '../types';
import { Evidence, evaluate, flakiness, Outcome } from './Quality';

export interface RunRecord {
    version: 1;
    id: string;
    timestamp: number;
    cohort: string;
    evidence: Evidence;
    incomplete: boolean;
    failures: { scenario: string; key: string; category: string }[];
    pinned?: boolean;
    contract?: string | null;
    revision?: string;
    inputs?: string;
    samples?: Sample[];
    recorder?: Corroboration;
}

export function recordRun(
    result: TestExecutionResult,
    cohort: string,
    expected: string[],
    unresolved: boolean,
    relative: (path: string) => string,
    hash: (text: string) => string,
    warmupRequests = 0,
): RunRecord {
    const actual: Evidence['actual'] = [];
    const failures: RunRecord['failures'] = [];
    const samples: Sample[] = [];
    const counts = new Map<string, number>();
    const seen = new Set<string>();
    const allowed = new Set(expected);
    let incomplete = unresolved || !expected.length || result.summary.totalScenarios !== expected.length;
    for (const feature of result.features) {
        const file = relative(feature.absolutePath || feature.relativePath);
        for (const scenario of feature.scenarios) {
            const id = hash(JSON.stringify([file, scenario.line]));
            if (seen.has(id) || !allowed.has(id)) {
                incomplete = true;
                continue;
            }
            seen.add(id);
            actual.push({ id, outcome: scenario.status });
            for (const step of scenario.steps) {
                if (!step.httpRequest) {
                    continue;
                }
                let source: Sample['source'] = 'unknown';
                let service = hash(file);
                let identity = file + ':' + (step.line ?? scenario.line);
                try {
                    const url = new URL(step.httpRequest.url);
                    source = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? 'loopback' : 'remote';
                    service = hash(url.origin);
                    identity = url.origin + url.pathname;
                } catch {
                    /* Relative URLs stay scoped to the source step. */
                }
                const duration = step.httpResponse?.duration;
                const status = step.httpResponse?.status;
                const operation = hash(JSON.stringify([step.httpRequest.method, identity]));
                const position = counts.get(operation) ?? 0;
                counts.set(operation, position + 1);
                samples.push({
                    operation,
                    service,
                    warmup: position < warmupRequests,
                    source,
                    duration:
                        duration !== undefined && Number.isFinite(duration) && duration >= 0 ? duration : undefined,
                    outcome: /timeout|timed out/i.test(step.errorMessage ?? '')
                        ? 'timeout'
                        : step.status === 'failed' || (status && status >= 400)
                          ? 'failed'
                          : status
                            ? 'success'
                            : 'unknown',
                });
            }
            if (scenario.status === 'skipped') {
                incomplete = true;
            }
            if (scenario.status !== 'failed') {
                continue;
            }
            const failed = scenario.steps.find((s) => s.status === 'failed');
            const http = scenario.steps
                .slice(0, failed ? scenario.steps.indexOf(failed) + 1 : undefined)
                .reverse()
                .find((s) => s.httpRequest);
            const status = http?.httpResponse?.status;
            const category =
                status === 401
                    ? 'Authentication'
                    : status === 403
                      ? 'Authorization'
                      : status && status >= 500
                        ? 'Service error'
                        : /timeout/i.test(failed?.errorMessage ?? '')
                          ? 'Timeout'
                          : 'Assertion or setup';
            const route = http?.httpRequest?.url.split(/[?#]/)[0].replace(/\/[0-9]+(?=\/|$)/g, '/:id');
            const operation = route ? [http?.httpRequest?.method, route] : [file, failed?.line ?? scenario.line];
            failures.push({
                scenario: id,
                category,
                key: hash(JSON.stringify([operation, status, category, failed?.keyword])),
            });
        }
    }
    incomplete ||=
        actual.length !== expected.length ||
        failures.length !== result.summary.failed ||
        (result.status === 'failed' && !failures.length);
    return {
        version: 1,
        id: hash(result.id),
        timestamp: result.timestamp,
        cohort,
        incomplete,
        failures,
        samples,
        evidence: { version: 1, expected, actual, cohort, infrastructure: result.status === 'error', incomplete },
    };
}

export function retain(records: RunRecord[], now: number) {
    const unique = new Map<string, RunRecord>();
    for (const r of records) {
        if (r.version !== 1) {
            throw Error('Unsupported history version');
        }
        if (!unique.has(r.id) && (r.pinned || r.timestamp >= now - 30 * 86400000)) {
            unique.set(r.id, r);
        }
    }
    return [...unique.values()].sort((a, b) => b.timestamp - a.timestamp);
}

export function investigate(
    records: RunRecord[],
    selected: RunRecord,
    groups: Record<string, string> = {},
    ci?: Corroboration,
) {
    const scope = new Set(selected.evidence.expected);
    const comparable = records.filter(
        (r) =>
            r.cohort === selected.cohort &&
            r.timestamp <= selected.timestamp &&
            !r.incomplete &&
            r.evidence.cohort === r.cohort &&
            scope.size > 0 &&
            r.evidence.expected.length === scope.size &&
            r.evidence.expected.every((id) => scope.has(id)) &&
            !r.evidence.infrastructure &&
            evaluate(r.evidence).exit < 2,
    );
    const baseline = comparable.find((r) => r.id !== selected.id && evaluate(r.evidence).exit === 0);
    const clusters = clusterEvidence(selected, groups, ci);
    const timelines = new Map<string, Outcome[]>();
    for (const run of [...comparable].reverse()) {
        for (const item of run.evidence.actual) {
            const history = timelines.get(item.id) ?? [];
            history.push(item.outcome);
            timelines.set(item.id, history);
        }
    }
    return {
        baseline: baseline?.id ?? null,
        comparable: comparable.length,
        clusters,
        run: selected.id,
        cohort: selected.cohort,
        recorderComplete: selected.recorder?.complete,
        ciComplete: ci?.complete,
        suspects: [...timelines]
            .map(([id, timeline]) => ({ id, timeline, ...flakiness(timeline) }))
            .filter((s) => s.suspect),
    };
}
