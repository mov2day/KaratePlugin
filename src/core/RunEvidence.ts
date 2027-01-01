import { exchangeFor, routeIdentity, setupHttp } from './HttpEvidence';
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
    investigation?: boolean;
    snapshot?: import('./ClassicEvidence').RunSnapshot;
    decision?: string;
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
    contractOperations: string[] = [],
): RunRecord {
    const actual: Evidence['actual'] = [];
    const failures: RunRecord['failures'] = [];
    const samples: Sample[] = [];
    const order = new Map<string, { sample: Sample; at?: number }[]>();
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
            if (
                !scenario.steps.length ||
                (scenario.status === 'passed' && scenario.steps.some((step) => step.status !== 'passed'))
            ) {
                incomplete = true;
            }
            for (const step of scenario.steps) {
                const http = exchangeFor(step);
                if (!http) continue;
                let source: Sample['source'] = 'unknown';
                let service = hash(file);
                let identity = file + ':' + (step.line ?? scenario.line);
                const method = String(http.method ?? '').toUpperCase();
                let resolution: Sample['resolution'] = 'unresolved';
                try {
                    const url = new URL(http.url);
                    source = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? 'loopback' : 'remote';
                    service = hash(url.origin);
                    const route = routeIdentity(url, method, contractOperations);
                    identity = url.origin + ' ' + (route ?? url.pathname);
                    resolution = route ? 'contract' : 'literal';
                } catch {
                    /* Relative URLs stay scoped to the source step. */
                }
                const duration = http.duration;
                const status = http.status;
                const operation = hash(JSON.stringify([method, identity]));
                const setup = setupHttp.has(step);
                const timeout = /timeout|timed out/i.test(step.errorMessage ?? step.error ?? '');
                const expectedNegative =
                    !!status && status >= 400 && scenario.status === 'passed' && step.status === 'passed';
                const sample: Sample = {
                    operation,
                    service,
                    source,
                    resolution,
                    status,
                    provenance: http.provenance,
                    verdict: scenario.status,
                    transport: timeout ? 'timeout' : status ? 'response' : 'unknown',
                    setup,
                    warmup: false,
                    duration:
                        duration !== undefined && Number.isFinite(duration) && duration >= 0 ? duration : undefined,
                    outcome: timeout
                        ? 'timeout'
                        : step.status === 'failed' || (status && status >= 400 && !expectedNegative)
                          ? 'failed'
                          : status
                            ? 'success'
                            : 'unknown',
                };
                samples.push(sample);
                if (!setup && warmupRequests > 0) {
                    const group = order.get(operation) ?? [];
                    group.push({ sample, at: http.startedAt });
                    order.set(operation, group);
                }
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
                .map(exchangeFor)
                .find(Boolean);
            const status = http?.status;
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
            const route = http?.url.split(/[?#]/)[0].replace(/\/[0-9]+(?=\/|$)/g, '/:id');
            const operation = route ? [http?.method, route] : [file, failed?.line ?? scenario.line];
            failures.push({
                scenario: id,
                category,
                key: hash(JSON.stringify([operation, status, category, failed?.keyword])),
            });
        }
    }
    for (const group of order.values()) {
        // Never mix clock and report ordering within an operation.
        const timed = group.every((item) => item.at !== undefined);
        if (timed) group.sort((a, b) => a.at! - b.at!);
        group.forEach(({ sample }, i) => {
            sample.warmup = i < warmupRequests;
            sample.order = timed ? 'recorder' : 'report';
        });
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
        evidence: {
            version: 1,
            expected,
            actual,
            cohort,
            infrastructure: result.status === 'error' && result.error !== 'Incomplete Cucumber step evidence',
            incomplete,
        },
    };
}

export function retain(records: RunRecord[], now: number, rootId?: string) {
    const unique = new Map<string, RunRecord>();
    for (const r of records) {
        if (r.version !== 1) {
            throw Error('Unsupported history version');
        }
        const decision = evaluate(r.evidence);
        const failed = new Set(r.evidence.actual.filter((a) => a.outcome === 'failed').map((a) => a.id));
        if (
            !r.id ||
            !Number.isSafeInteger(r.timestamp) ||
            r.timestamp < 0 ||
            r.cohort !== r.evidence.cohort ||
            typeof r.incomplete !== 'boolean' ||
            (r.decision !== undefined && r.decision !== decision.decisionId) ||
            (r.snapshot && (r.snapshot.version !== 1 || (rootId && r.snapshot.root !== rootId))) ||
            !Array.isArray(r.failures) ||
            r.failures.some((f) => !failed.delete(f.scenario)) ||
            failed.size ||
            (r.samples &&
                (!Array.isArray(r.samples) ||
                    r.samples.some(
                        (s) =>
                            !s.operation ||
                            (s.duration !== undefined && (!Number.isFinite(s.duration) || s.duration < 0)),
                    )))
        ) {
            throw Error('Run does not match its saved evidence');
        }
        if (!unique.has(r.id) && (r.pinned || r.investigation || r.timestamp >= now - 30 * 86400000)) {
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
