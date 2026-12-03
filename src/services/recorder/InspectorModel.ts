import { RecordedExchange, RecordedRuntime, RecordedStep, RunBundle, failedSteps, passRateLabel } from './RunBundle';
import { ScenarioComparison, compareScenario, findLastGreen } from './RunDiff';

/** The view model of the Run Inspector: a bundle flattened into one ordered timeline per scenario. No vscode dependency. */

export interface InspectorRow {
    key: string;
    /** `call` rows head the steps of a called feature or callSingle scenario. */
    kind: 'step' | 'call';
    depth: number;
    file: string;
    line?: number;
    label: string;
    status: string;
    durationMs?: number;
    requests: number;
    error?: string;
    exchanges?: RecordedExchange[];
    exchangesTruncated?: boolean;
    variables?: Record<string, unknown>;
    /** For failed steps: the calls that led here, nearest caller first. */
    callChain?: Array<{ scenario: string; file: string; line?: number }>;
}

export interface InspectorScenario {
    id: string;
    title: string;
    file: string;
    line?: number;
    status: string;
    durationMs?: number;
    tags: string[];
    rows: InspectorRow[];
    /** The innermost failing step, which is usually the cause. */
    failureKey?: string;
    /** Set when the scenario failed but no step was recorded as failing. */
    failureMessage?: string;
    truncated?: boolean;
    /** For a failed scenario: what differs from the last earlier run in which it passed. */
    comparison?: ScenarioComparison & { baselineAt: number };
}

export interface InspectorModel {
    summary: {
        passed: number;
        failed: number;
        passRate: string;
        env: string;
        karateVersion: string;
        complete: boolean;
        runError?: string;
        durationMs: number;
        startedAt: number;
    };
    /** Failed scenarios first; run order is kept within each group. */
    scenarios: InspectorScenario[];
}

const MAX_CALL_DEPTH = 32;

function fileName(file: string): string {
    return file.split(/[\\/]/).pop() || file;
}

function stepLabel(step: RecordedStep): string {
    const keyword = step.keyword && step.keyword !== 'null' ? `${step.keyword} ` : '';
    return `${keyword}${step.text}`.trim();
}

function scenarioTitle(runtime: RecordedRuntime): string {
    return runtime.name || `Scenario at line ${runtime.line ?? '?'}`;
}

export function buildInspectorModel(bundle: RunBundle): InspectorModel {
    const byParent = new Map<string, RecordedRuntime[]>();
    const known = new Set(bundle.runtimes.map(r => r.id));
    for (const runtime of bundle.runtimes) {
        if (runtime.parent && known.has(runtime.parent)) {
            const list = byParent.get(runtime.parent) ?? [];
            list.push(runtime);
            byParent.set(runtime.parent, list);
        }
    }
    const failures = new Map(failedSteps(bundle).map(f => [f.step, f]));
    const visited = new Set<string>();

    const rowsFor = (runtime: RecordedRuntime, depth: number, rows: InspectorRow[]): void => {
        visited.add(runtime.id);
        const children = (byParent.get(runtime.id) ?? []).filter(c => !visited.has(c.id));
        // A called feature belongs to the step on the calling line that had started most recently when it ran.
        const childrenOfStep = new Map<number, RecordedRuntime[]>();
        const unplaced: RecordedRuntime[] = [];
        for (const child of children) {
            const firstStart = child.steps[0]?.startedAt;
            let owner = -1;
            runtime.steps.forEach((step, index) => {
                if (step.line === child.calledFromLine && (firstStart === undefined || step.startedAt === undefined || step.startedAt <= firstStart)) {
                    owner = index;
                }
            });
            if (owner < 0) { unplaced.push(child); continue; }
            childrenOfStep.set(owner, [...(childrenOfStep.get(owner) ?? []), child]);
        }
        const addCall = (child: RecordedRuntime): void => {
            if (visited.has(child.id) || depth + 1 > MAX_CALL_DEPTH) { return; }
            rows.push({
                key: `${child.id}:call`, kind: 'call', depth: depth + 1, file: child.file, line: child.line,
                label: `called ${fileName(child.file)}${child.name ? ` · ${child.name}` : ''}`,
                status: child.status, durationMs: child.durationMs, requests: 0
            });
            rowsFor(child, depth + 1, rows);
        };
        runtime.steps.forEach((step, index) => {
            const failure = failures.get(step);
            rows.push({
                key: `${runtime.id}:${index}`,
                kind: 'step',
                depth,
                file: step.file || runtime.file,
                line: step.line,
                label: stepLabel(step),
                status: step.status,
                durationMs: step.durationMs,
                requests: step.exchanges.length,
                error: step.error,
                exchanges: step.exchanges.length ? step.exchanges : undefined,
                exchangesTruncated: step.exchangesTruncated,
                variables: step.variables,
                callChain: failure?.callChain.map(c => ({ scenario: c.scenario, file: c.file, line: c.line }))
            });
            (childrenOfStep.get(index) ?? []).forEach(addCall);
        });
        unplaced.forEach(addCall);
    };

    const scenarios = bundle.runtimes
        .filter(r => !r.called && !(r.parent && known.has(r.parent)))
        .map((runtime): InspectorScenario => {
            const rows: InspectorRow[] = [];
            rowsFor(runtime, 0, rows);
            let failureKey: string | undefined;
            let deepest = -1;
            for (const row of rows) {
                if (row.kind === 'step' && row.status === 'failed' && row.depth > deepest) {
                    deepest = row.depth;
                    failureKey = row.key;
                }
            }
            return {
                id: runtime.id,
                title: scenarioTitle(runtime),
                file: runtime.file,
                line: runtime.line,
                status: runtime.status,
                durationMs: runtime.durationMs,
                tags: runtime.tags,
                rows,
                failureKey,
                failureMessage: runtime.status === 'failed' && !failureKey ? runtime.failure?.message || runtime.error : undefined,
                truncated: runtime.stepsTruncated
            };
        });

    const rank = (s: InspectorScenario): number => (s.status === 'failed' ? 0 : s.status === 'passed' ? 2 : 1);
    scenarios.sort((a, b) => rank(a) - rank(b));

    const { scenariosPassed: passed, scenariosFailed: failed } = bundle.summary;
    return {
        summary: {
            passed,
            failed,
            passRate: passRateLabel(passed, failed),
            env: bundle.env,
            karateVersion: bundle.karateVersion,
            complete: bundle.complete,
            runError: bundle.runError,
            durationMs: Math.max(0, bundle.finishedAt - bundle.startedAt),
            startedAt: bundle.startedAt
        },
        scenarios
    };
}

/** Every file the bundle mentions: the only files the Inspector is allowed to open. */
export function inspectorFiles(model: InspectorModel): Set<string> {
    const files = new Set<string>();
    for (const scenario of model.scenarios) {
        if (scenario.file) { files.add(scenario.file); }
        for (const row of scenario.rows) {
            if (row.file) { files.add(row.file); }
            for (const frame of row.callChain ?? []) { if (frame.file) { files.add(frame.file); } }
        }
    }
    return files;
}

/** Adds "compared with the last passing run" to every failed scenario that has one. `older` is newest first. */
export function addLastGreenComparisons(model: InspectorModel, bundle: RunBundle, older: RunBundle[]): void {
    for (const scenario of model.scenarios) {
        if (scenario.status !== 'failed') { continue; }
        const green = findLastGreen(bundle, scenario.id, older);
        const runtime = bundle.runtimes.find(r => r.id === scenario.id);
        if (green && runtime) {
            scenario.comparison = { ...compareScenario(green.bundle, green.runtime, bundle, runtime), baselineAt: green.bundle.startedAt };
        }
    }
}

export interface ReplayTarget {
    /** The top-level feature to run, and the line of the step (or call) inside it. */
    feature: string;
    featureLine?: number;
    /** The step itself, which may be inside a called feature. */
    file: string;
    line?: number;
}

export function replayTarget(model: InspectorModel, scenarioId: string, key: string): ReplayTarget | undefined {
    const row = model.scenarios.find(s => s.id === scenarioId)?.rows.find(r => r.key === key && r.kind === 'step');
    if (!row || !row.file) { return undefined; }
    const chain = row.callChain;
    if (row.depth === 0) { return { feature: row.file, featureLine: row.line, file: row.file, line: row.line }; }
    const top = chain?.[chain.length - 1];
    return top ? { feature: top.file, featureLine: top.line, file: row.file, line: row.line } : undefined;
}

/** Recorded lines count from 1 (as Karate reports them); Workbench and the editor count from 0. */
export function editorLine(recordedLine: number | undefined): number | undefined {
    return recordedLine && recordedLine > 0 ? recordedLine - 1 : undefined;
}

/** The scenario to open on: the one at this file and line, else the one with this name. */
export function findScenario(model: InspectorModel, focus: { file?: string; line?: number; name?: string }): string | undefined {
    const inFile = model.scenarios.filter(s => !focus.file || s.file === focus.file);
    return (inFile.find(s => focus.line !== undefined && s.line === focus.line) ?? inFile.find(s => !!focus.name && s.title === focus.name))?.id;
}
