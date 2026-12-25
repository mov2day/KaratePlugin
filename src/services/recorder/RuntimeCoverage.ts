import { matchingRoutes, routeParameter as variable } from '../routeMatch';
import { contract, digest, Evidence, recordedShape, Shape } from '../language/Contracts';
import { createHash } from 'crypto';
import { load, JSON_SCHEMA } from 'js-yaml';
import { RunBundle } from './RunBundle';

type Operation = {
    method: string;
    route: string;
    statuses: string[];
    hits: Set<string>;
    unexpected: Set<number>;
    /** A call could belong to this operation or to another with a colliding path template. */
    ambiguous: boolean;
    fields?: Shape;
};
type Route = { parts: string[]; operations: Operation[] };
const object = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
const literal = /^[a-zA-Z0-9._~-]+$/;
const methods = /^(get|post|put|delete|patch|head|options|trace)$/;

function routesOf(source: string): Route[] {
    const spec = load(source, { schema: JSON_SCHEMA });
    if (!object(spec) || !/^3\.[01]\./.test(String(spec.openapi)) || !object(spec.paths)) {
        throw new Error('Choose an OpenAPI 3.0 or 3.1 document with paths.');
    }
    const result: Route[] = [];
    for (const [route, item] of Object.entries(spec.paths)) {
        if (route.startsWith('x-')) { continue; }
        const parts = route.slice(1).split('/');
        if (!route.startsWith('/') || !object(item) || '$ref' in item ||
            parts.some((p, i) => p === '.' || p === '..' ||
                (!literal.test(p) && !variable.test(p) && !(p === '' && i === parts.length - 1)))) {
            throw new Error('Unsupported path. Use literal segments or whole {parameters} and inline path items.');
        }
        const operations: Operation[] = [];
        for (const [method, op] of Object.entries(item)) {
            if (!methods.test(method)) { continue; }
            if (!object(op) || !object(op.responses)) { throw new Error('Invalid operation responses.'); }
            const statuses = Object.keys(op.responses).filter(k => /^(?:[1-5](?:\d\d|XX)|default)$/.test(k));
            operations.push({ method: method.toUpperCase(), route, statuses, hits: new Set(), unexpected: new Set(), ambiguous: false });
        }
        result.push({ parts, operations });
    }
    if (!result.some(r => r.operations.length)) { throw new Error('No HTTP operations found.'); }
    return result;
}

export function serviceBase(input: string): URL {
    const url = new URL(input);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash ||
        !/^\/[a-zA-Z0-9._~/-]*$/.test(url.pathname)) { throw new Error('Invalid service base'); }
    return url;
}

/** One selected service only. Never copy recorded URLs, payloads or scenario names into the report. */
const bindings = new Map<string, Record<string, Evidence>>();
export function runtimeCoverage(source: string, bundle: RunBundle, base: URL) {
    const routes = routesOf(source);
    const prefix = base.pathname.replace(/\/$/, '');
    const roots = bundle.runtimes.filter(r => !r.called && !r.parent);
    let partial = !bundle.complete || !!bundle.runError || !roots.length ||
        roots.filter(r => r.status === 'passed').length !== bundle.summary.scenariosPassed ||
        roots.filter(r => r.status === 'failed').length !== bundle.summary.scenariosFailed;
    let unmatched = 0, outside = 0, ambiguous = 0;
    for (const runtime of bundle.runtimes) {
        if (runtime.stepsTruncated || !['passed', 'failed'].includes(runtime.status)) { partial = true; }
        for (const step of runtime.steps) {
            if (step.exchangesTruncated) { partial = true; }
            for (const exchange of step.exchanges) {
                let url: URL;
                try { url = new URL(exchange.request.url); }
                catch { partial = true; continue; }
                if (url.origin !== base.origin || !(url.pathname === prefix || url.pathname.startsWith(prefix + '/'))) {
                    outside++;
                    continue;
                }
                const segments = url.pathname.slice(prefix.length + 1).split('/');
                const matching = matchingRoutes(routes, segments, r => r.parts);
                const method = exchange.request.method.toUpperCase();
                const candidates = matching.flatMap(r => r.operations.filter(o => o.method === method));
                if (!candidates.length) { unmatched++; continue; }
                // Only the colliding operations become unknown; other operations can still be classified.
                if (candidates.length > 1) {
                    ambiguous++;
                    for (const o of candidates) { o.ambiguous = true; }
                    continue;
                }
                const op = candidates[0];
                const status = exchange.response?.status;
                if (status && status >= 200 && status < 300 && exchange.response?.body &&
                    (!exchange.response.bodyState || exchange.response.bodyState === 'ok')) {
                    op.fields = recordedShape(exchange.response.body);
                }
                if (status && status >= 100 && status <= 599 &&
                    !op.statuses.includes(String(status)) && !op.statuses.includes(String(status)[0] + 'XX') &&
                    !op.statuses.includes('default')) {
                    op.unexpected.add(status);
                }
                const file = (step.file || runtime.file).split(/[\\/]/).pop() || '';
                const location = /^[\w.-]+\.feature$/.test(file) ? file : 'feature';
                const outcome = ['passed', 'failed'].includes(runtime.status) ? runtime.status : 'unknown';
                op.hits.add((status && status >= 100 && status <= 599 ? status : 'no response') +
                    ' · ' + outcome + ' · ' + location + (step.line ? ':' + step.line : ''));
            }
        }
    }
    const operations = routes.flatMap(r => r.operations);
    const missing = operations.filter(o => !o.hits.size);
    if (missing.length === operations.length) { partial = true; }
    const alerts = operations.filter(o => o.unexpected.size);
    const hash = createHash('sha256').update(source).digest('hex');
    const report = [
        '# API calls in this recording', '',
        '**' + (operations.length - missing.length) + ' of ' + operations.length + ' operations observed**',
        partial ? 'Insufficient evidence or no matching calls. Unknown operations cannot be classified as gaps.' : 'Unseen operations are candidates for review.',
        '', 'Selected OpenAPI SHA-256: ' + hash,
        'The recording is not bound to this spec. Calls and scenario outcomes do not prove assertions.',
        '', 'Outside service: ' + outside + ' · Unmatched: ' + unmatched + ' · Ambiguous: ' + ambiguous,
        '', '## Undocumented response statuses', '',
        ...(alerts.length ? alerts.map(o => '- `' + o.method + ' ' + o.route + '` returned ' +
            [...o.unexpected].join(', ') + ' (declared: ' + (o.statuses.join(', ') || 'none') + ')') :
            ['None found among the matched responses.']),
        '', '## Operation details',
        '', '| Operation | HTTP status · scenario result · source |', '| --- | --- |',
        ...operations.map(o => '| `' + o.method + ' ' + o.route + '` | ' +
            ([...o.hits, ...(o.ambiguous ? ['Unknown: ambiguous call'] : [])].join('<br>') ||
                (partial ? 'Unknown' : 'Not observed')) + ' |')
    ].join('\n');
    // A structural analysis limit must never suppress the independently matched HTTP report.
    let spec;
    try { spec = contract(source); }
    catch {
        return { evidence: {} as Record<string,Evidence>,
            report: report + '\n\nContract analysis unavailable. Freshness is unknown.',
            gaps: partial ? [] : missing.filter(o => o.method !== 'TRACE' && !o.ambiguous) };
    }
    const byKey = new Map(spec.operations.map(o=>[o.key,o]));
    const recordingId = digest(JSON.stringify([2, base.origin, prefix, bundle]));
    const evidence: Record<string,Evidence> = {};
    for (const op of operations) {
        const key = op.method+' '+op.route;
        const info = byKey.get(key);
        evidence[key] = {schemaVersion:1, recordingId, contractFingerprint:spec.hash, operationId:info?.id || key,
            operationFingerprint:info?.fingerprint, observedAt:bundle.startedAt, evaluatedAt:Date.now(),
            evidenceStatus:partial || !bundle.startedAt || op.ambiguous || !info?.fingerprint ? 'unknown' :
                op.hits.size ? 'current' : 'uncovered', fields:op.fields ?? {}};
    }
    const original = bindings.get(recordingId);
    if (!original) {
        if (bindings.size >= 128) {bindings.delete([...bindings.keys()][0]);}
        bindings.set(recordingId, JSON.parse(JSON.stringify(evidence)));
    } else {
        for (const [key, current] of Object.entries(evidence)) {
            if (!original[key]) {current.evidenceStatus = 'unknown';}
            else if (original[key].operationFingerprint !== current.operationFingerprint) {
                evidence[key] = {...original[key], evidenceStatus: 'stale'};
            }
        }
    }
    return { evidence, report, gaps: partial ? [] : missing.filter(o => o.method !== 'TRACE' && !o.ambiguous) };
}

export function gapDraft(operations: Operation[]): string {
    const lines = ['Feature: Review unobserved API operations', '', 'Background:',
        "  * def serviceBase = 'https://example.invalid'", '  # Set a test base URL without a trailing slash and configure authentication.'];
    for (const op of operations) {
        const route = op.route.replace(/\{([\w.-]+)\}/g, 'REPLACE_$1');
        const success = op.statuses.filter(s => s.startsWith('2'));
        lines.push('', '@ignore', 'Scenario: ' + op.method + ' ' + op.route,
            '  # Review parameters, request data and expected outcome before enabling.',
            "  Given url serviceBase + '" + route + "'");
        if (['POST', 'PATCH', 'PUT'].includes(op.method)) { lines.push('  # And request {}'); }
        lines.push('  When method ' + op.method.toLowerCase(),
            success.length === 1 && !success[0].includes('X') ? '  Then status ' + success[0] : '  # TODO: choose a documented status');
    }
    return lines.join('\n') + '\n';
}
