import { runtimeHttp, exchangeFor } from '../../core/HttpEvidence';
import { staticExamples } from '../../core/ScenarioManifest';
import { parseFeature } from '../../generation/quality/FeatureParser';
import type { TestExecutionResult } from '../../types';
import type { RunBundle, RecordedRuntime } from './RunBundle';

// The recorder uses the Examples header as its line, even for an individual row.
// Resolve against the source approved for this run, never against a newer file.
export function resolveRecordedRows(bundle: RunBundle, sources: ReadonlyMap<string, string>): RunBundle {
    const lookups = new Map<string, Map<string, number>>();
    return {
        ...bundle,
        runtimes: bundle.runtimes.map((r) => {
            if (r.called || r.exampleIndex === undefined) return r;
            if (!lookups.has(r.file)) {
                const lines = new Map<string, number>();
                const parsed = parseFeature(sources.get(r.file) ?? '');
                for (const scenario of parsed.scenarios) {
                    if (!scenario.isOutline || scenario.ignored) continue;
                    for (const row of staticExamples(parsed, scenario) ?? [])
                        {lines.set(row.header + ':' + row.index, row.line);}
                }
                lookups.set(r.file, lines);
            }
            return { ...r, line: lookups.get(r.file)?.get(r.line + ':' + r.exampleIndex) };
        }),
    };
}

// Only accept unique, complete, same-file top-level exchanges. No headers,
// bodies, query strings or variables are copied into the execution result.
export function attachRecordedTimings(
    result: TestExecutionResult,
    bundle: RunBundle,
    sources: ReadonlyMap<string, string>,
) {
    if (!bundle.complete || bundle.runError || !bundle.finishedAt || bundle.startedAt > bundle.finishedAt) return;
    const index = new Map<string, RecordedRuntime | null>();
    for (const r of resolveRecordedRows(bundle, sources).runtimes) {
        if (r.called || !r.line || !sources.has(r.file)) continue;
        const key = JSON.stringify([r.file, r.line]);
        index.set(key, index.has(key) ? null : r);
    }
    for (const feature of result.features)
        {for (const scenario of feature.scenarios) {
            const r = index.get(JSON.stringify([feature.absolutePath, scenario.line]));
            if (!r || r.status !== scenario.status || r.stepsTruncated) continue;
            for (const step of scenario.steps) {
                if (step.keyword.startsWith('>') || !/^method\s+/i.test(step.text) || !step.line) continue;
                const matches = r.steps.filter((s) => s.line === step.line && s.file === r.file);
                if (matches.length !== 1) continue;
                const s = matches[0];
                if (s.status !== step.status || s.exchangesTruncated || s.exchanges.length !== 1) continue;
                const { request, response } = s.exchanges[0];
                try {
                    const parsed = new URL(request.url);
                    if (!['http:', 'https:'].includes(parsed.protocol) || !/^([A-Z]+)$/.test(request.method)) continue;
                    const url = parsed.origin + parsed.pathname;
                    const prior = exchangeFor(step);
                    if (
                        prior &&
                        (url !== prior.url || request.method !== prior.method || response?.status !== prior.status)
                    )
                        {continue;}
                    if (
                        response &&
                        (!Number.isInteger(response.status) || response.status < 100 || response.status > 599)
                    )
                        {continue;}
                    const duration = prior?.duration ?? response?.timeMs;
                    if (duration !== undefined && (!Number.isFinite(duration) || duration < 0)) continue;
                    const startedAt =
                        s.startedAt && s.startedAt >= bundle.startedAt && s.startedAt <= bundle.finishedAt
                            ? s.startedAt
                            : undefined;
                    runtimeHttp.set(step, {
                        method: request.method,
                        url,
                        startedAt,
                        status: response?.status,
                        duration,
                        provenance: prior?.provenance ?? 'recorder',
                    });
                    if (!prior && response) step.httpResponse = { status: response.status, duration };
                } catch {
                    continue;
                }
            }
        }}
}
