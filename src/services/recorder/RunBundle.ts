import * as fs from 'fs';

/**
 * The run bundle written by the flight recorder (workbench-host/KarateRecorder.java): every scenario, step, HTTP
 * exchange and the variables at each failed step, with secrets already masked. No vscode dependency.
 */
export const RUN_BUNDLE_SCHEMA = 'karate-run-bundle/1';

export type BodyState = 'ok' | 'truncated' | 'empty' | 'binary' | 'unavailable';
export type StepStatus = 'passed' | 'failed' | 'skipped' | 'running' | string;

export interface RecordedRequest {
    method: string;
    url: string;
    params?: Record<string, string>;
    headers: Record<string, string>;
    contentType?: string;
    body?: string;
    bodyState?: BodyState;
    bodyBytes?: number;
}

export interface RecordedResponse {
    status: number;
    timeMs?: number;
    headers: Record<string, string>;
    contentType?: string;
    body?: string;
    bodyState?: BodyState;
    bodyBytes?: number;
}

export interface RecordedExchange {
    request: RecordedRequest;
    response?: RecordedResponse;
}

export interface RecordedStep {
    line?: number;
    file?: string;
    keyword?: string;
    text: string;
    status: StepStatus;
    durationMs?: number;
    startedAt?: number;
    error?: string;
    exchanges: RecordedExchange[];
    exchangesTruncated?: boolean;
    /** Variables at the failure (failed steps only). */
    variables?: Record<string, unknown>;
}

export interface RecordedFailure {
    location?: string;
    line?: number;
    message?: string;
}

/** One executed scenario, or a called feature / callSingle scenario nested under a calling step. */
export interface RecordedRuntime {
    id: string;
    name: string;
    file: string;
    line?: number;
    exampleIndex?: number;
    tags: string[];
    depth: number;
    called: boolean;
    parent?: string;
    calledFromLine?: number;
    status: 'passed' | 'failed' | 'running' | string;
    durationMs?: number;
    failure?: RecordedFailure;
    error?: string;
    steps: RecordedStep[];
    stepsTruncated?: boolean;
}

export interface RunBundle {
    schema: string;
    karateVersion: string;
    startedAt: number;
    finishedAt: number;
    env: string;
    /** False when the JVM stopped before the suite finished; the evidence is partial. */
    complete: boolean;
    runError?: string;
    summary: { scenariosPassed: number; scenariosFailed: number };
    runtimes: RecordedRuntime[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

function stringMap(value: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (isRecord(value)) {
        for (const [key, entry] of Object.entries(value)) { out[key] = typeof entry === 'string' ? entry : JSON.stringify(entry); }
    }
    return out;
}

function toExchange(value: unknown): RecordedExchange | undefined {
    if (!isRecord(value) || !isRecord(value.request)) { return undefined; }
    const req = value.request;
    const exchange: RecordedExchange = {
        request: {
            method: str(req.method),
            url: str(req.url),
            params: isRecord(req.params) ? stringMap(req.params) : undefined,
            headers: stringMap(req.headers),
            contentType: str(req.contentType) || undefined,
            body: typeof req.body === 'string' ? req.body : undefined,
            bodyState: str(req.bodyState) as BodyState || undefined,
            bodyBytes: num(req.bodyBytes)
        }
    };
    if (isRecord(value.response)) {
        const res = value.response;
        exchange.response = {
            status: num(res.status) ?? 0,
            timeMs: num(res.timeMs),
            headers: stringMap(res.headers),
            contentType: str(res.contentType) || undefined,
            body: typeof res.body === 'string' ? res.body : undefined,
            bodyState: str(res.bodyState) as BodyState || undefined,
            bodyBytes: num(res.bodyBytes)
        };
    }
    return exchange;
}

function toStep(value: unknown): RecordedStep | undefined {
    if (!isRecord(value)) { return undefined; }
    return {
        line: num(value.line),
        file: str(value.file) || undefined,
        keyword: str(value.keyword) || undefined,
        text: str(value.text),
        status: str(value.status, 'running'),
        durationMs: num(value.durationMs),
        startedAt: num(value.startedAt),
        error: typeof value.error === 'string' ? value.error : undefined,
        exchanges: (Array.isArray(value.exchanges) ? value.exchanges : []).map(toExchange).filter((e): e is RecordedExchange => !!e),
        exchangesTruncated: value.exchangesTruncated === true ? true : undefined,
        variables: isRecord(value.variables) ? value.variables : undefined
    };
}

function toRuntime(value: unknown): RecordedRuntime | undefined {
    if (!isRecord(value) || typeof value.id !== 'string') { return undefined; }
    const failure = isRecord(value.failure)
        ? { location: str(value.failure.location) || undefined, line: num(value.failure.line), message: str(value.failure.message) || undefined }
        : undefined;
    return {
        id: value.id,
        name: str(value.name),
        file: str(value.file),
        line: num(value.line),
        exampleIndex: num(value.exampleIndex),
        tags: (Array.isArray(value.tags) ? value.tags : []).map(String),
        depth: num(value.depth) ?? 0,
        called: value.called === true,
        parent: str(value.parent) || undefined,
        calledFromLine: num(value.calledFromLine),
        status: str(value.status, 'running'),
        durationMs: num(value.durationMs),
        failure,
        error: typeof value.error === 'string' ? value.error : undefined,
        steps: (Array.isArray(value.steps) ? value.steps : []).map(toStep).filter((s): s is RecordedStep => !!s),
        stepsTruncated: value.stepsTruncated === true ? true : undefined
    };
}

/** Parses a bundle. Returns undefined for anything that is not a version 1 bundle; never throws. */
export function parseRunBundle(text: string): RunBundle | undefined {
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { return undefined; }
    if (!isRecord(raw) || typeof raw.schema !== 'string' || raw.schema !== 'karate-run-bundle/1' || !Array.isArray(raw.runtimes)) {
        return undefined;
    }
    for (const runtime of raw.complete === false ? [] : raw.runtimes) {
        if (!isRecord(runtime) || !Array.isArray(runtime.steps)) {return undefined;}
        for (const step of runtime.steps) {
            if (!isRecord(step) || (step.exchanges !== undefined && (!Array.isArray(step.exchanges) ||
                step.exchanges.some((e: unknown) => !toExchange(e))))) {return undefined;}
        }
    }
    const summary = isRecord(raw.summary) ? raw.summary : {};
    return {
        schema: raw.schema,
        karateVersion: str(raw.karateVersion),
        startedAt: num(raw.startedAt) ?? 0,
        finishedAt: num(raw.finishedAt) ?? 0,
        env: str(raw.env),
        complete: raw.complete !== false,
        runError: typeof raw.runError === 'string' ? raw.runError : undefined,
        summary: { scenariosPassed: num(summary.scenariosPassed) ?? 0, scenariosFailed: num(summary.scenariosFailed) ?? 0 },
        runtimes: raw.runtimes.map(toRuntime).filter((r): r is RecordedRuntime => !!r)
    };
}

export function readRunBundle(file: string): RunBundle | undefined {
    try { return parseRunBundle(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
}

export interface CallFrame { runtimeId: string; scenario: string; file: string; line?: number }

export interface FailedStep {
    runtime: RecordedRuntime;
    step: RecordedStep;
    /** Where the failing step lives, as `file:line`. */
    location: string;
    /** Calling scenarios from the failing runtime up to the top-level scenario, nearest caller first. */
    callChain: CallFrame[];
}

/** Every failed step with its location and the chain of calls that led to it (called features, callSingle). */
export function failedSteps(bundle: RunBundle): FailedStep[] {
    const byId = new Map(bundle.runtimes.map(r => [r.id, r]));
    const out: FailedStep[] = [];
    for (const runtime of bundle.runtimes) {
        for (const step of runtime.steps.filter(s => s.status === 'failed')) {
            const chain: CallFrame[] = [];
            let current = runtime;
            const seen = new Set<string>([runtime.id]);
            while (current.parent && byId.has(current.parent) && !seen.has(current.parent)) {
                const parent = byId.get(current.parent)!;
                seen.add(parent.id);
                chain.push({ runtimeId: parent.id, scenario: parent.name, file: parent.file, line: current.calledFromLine });
                current = parent;
            }
            const file = step.file || runtime.file;
            out.push({ runtime, step, location: step.line ? `${file}:${step.line}` : file, callChain: chain });
        }
    }
    return out;
}

/**
 * A pass rate that never rounds a failing run up to 100%. With any failure the value is floored to one decimal
 * (99.96% shows as 99.9%); without failures it is exact.
 */
export function passRateLabel(passed: number, failed: number): string {
    const total = passed + failed;
    if (total <= 0) { return 'n/a'; }
    const pct = (passed / total) * 100;
    if (failed > 0) { return `${Math.floor(pct * 10) / 10}%`; }
    return `${Math.round(pct * 10) / 10}%`;
}
