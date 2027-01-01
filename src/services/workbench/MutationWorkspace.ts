import { createHash } from 'crypto';
import { SAMPLE_LIMIT } from './MutationOperators';
import * as fs from 'fs';
import * as path from 'path';
import { methodVerb, parseFeature, responseScope } from './GherkinSteps';
import { responseSchemas } from './MutationContract';
import { Gates, RunEntry, writeReports } from './MutationReport';
import { BusinessRule } from './MutationRules';
import { Capture, isRequestSetup, prepareReplay, testMutations } from './MutationTesting';
import { HostResponse } from './SessionProtocol';
import { SessionOptions, WorkbenchSession } from './WorkbenchSession';

interface Config {
    include?: string[];
    rules?: BusinessRule[];
    gates?: Gates;
    spec?: string;
    operations?: Record<string, string>;
    dependencies?: boolean;
}
interface Saved extends HostResponse { variables?: Record<string, unknown> }
interface Options {
    live: boolean;
    trust: boolean;
    launch: (feature: string) => Promise<SessionOptions>;
    progress?: (file: string) => void;
    reviewed?: string;
}

function local(root: string, file: string) {
    const real = fs.realpathSync(path.resolve(root, file));
    const relative = path.relative(root, real);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        throw new Error('Mutation inputs must be inside the workspace.');
    }
    return real;
}

export function readMutationConfig(root: string): Config {
    const file = 'karate-mutation.json';
    if (!fs.existsSync(path.join(root, file))) { return {}; }
    const config: Config = JSON.parse(fs.readFileSync(local(root, file), 'utf8'));
    const gates = config?.gates ?? {};
    const percent = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 100;
    if (!config || typeof config !== 'object' || Array.isArray(config)
        || Object.keys(config).some(k => !['include', 'rules', 'gates', 'spec', 'operations', 'dependencies'].includes(k))
        || (config.include !== undefined && (!Array.isArray(config.include) || config.include.some(f => typeof f !== 'string')))
        || (config.rules !== undefined && !Array.isArray(config.rules))
        || (config.dependencies !== undefined && typeof config.dependencies !== 'boolean')
        || config.gates === null || typeof gates !== 'object' || Array.isArray(gates)
        || (gates.categories !== undefined && (!gates.categories || typeof gates.categories !== 'object' || Array.isArray(gates.categories)))
        || Object.keys(gates).some(k => !['minimum', 'categories', 'maxInconclusive', 'maxDrop', 'failOnPartial'].includes(k))
        || (gates.minimum !== undefined && !percent(gates.minimum)) || (gates.maxDrop !== undefined && !percent(gates.maxDrop))
        || (gates.failOnPartial !== undefined && typeof gates.failOnPartial !== 'boolean')
        || (gates.maxInconclusive !== undefined && (!Number.isInteger(gates.maxInconclusive) || gates.maxInconclusive < 0))
        || Object.entries(gates.categories ?? {}).some(([k, v]) => !['Contract', 'Business', 'Dependency', 'Exploratory'].includes(k) || !percent(v))) {
        throw new Error('Invalid karate-mutation.json options or thresholds.');
    }
    return config;
}

function discover(root: string, include: string[]) {
    const files = new Set<string>();
    const visit = (target: string) => {
        if (fs.statSync(target).isFile()) {
            if (target.endsWith('.feature')) { files.add(target); }
            return;
        }
        for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
            if (entry.isSymbolicLink() || entry.name.startsWith('.') || ['node_modules', 'build', 'out', 'target'].includes(entry.name)) { continue; }
            if (entry.isDirectory() || entry.isFile() && entry.name.endsWith('.feature')) { visit(path.join(target, entry.name)); }
        }
    };
    for (const folder of include) { visit(local(root, folder)); }
    return [...files].sort();
}

// Sort object keys, preserving array order (including rule priority). Only the
// digest reaches history. Assertions, line numbers and score thresholds are deliberately
// excluded so edits to the checks are measured against the same workload.
function fingerprint(value: unknown): string {
    const canonical = JSON.stringify(value, (_key, item) =>
        item && typeof item === 'object' && !Array.isArray(item)
            ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
            : item);
    return createHash('sha256').update(canonical).digest('hex');
}

export function reviewWorkspace(folder: string, live: boolean) {
    const root = fs.realpathSync(folder);
    const config = readMutationConfig(root);
    const files = discover(root, config.include ?? ['.']);
    const content = (file: string) => fs.existsSync(file) ? fingerprint(fs.readFileSync(local(root, file), 'utf8')) : null;
    const ids = files.map(file => fingerprint([file, content(file), live ? null : content(file + '.captures.json')]));
    return {ids, target: fingerprint([live, root, config, config.spec && content(local(root, config.spec)), ids])};
}

export async function runWorkspace(folder: string, options: Options) {
    const root = fs.realpathSync(folder);
    const config = readMutationConfig(root);
    if (options.live && (!options.trust || !config.include?.length)) {
        throw new Error('Live execution requires explicit trust and an include list in karate-mutation.json.');
    }
    const files = discover(root, config.include ?? ['.']);
    if (options.reviewed && reviewWorkspace(folder,options.live).target !== options.reviewed) {
        throw Error('Mutation inputs changed. Review the selection again.');
    }
    const spec = config.spec && fs.readFileSync(local(root, config.spec), 'utf8');
    const entries: RunEntry[] = [];
    const targets: string[] = [];
    let comparable = true;
    for (const feature of files) {
        const file = path.relative(root, feature).split(path.sep).join('/');
        options.progress?.(file);
        const parsed = parseFeature(fs.readFileSync(feature, 'utf8'));
        let saved: Record<string, Saved> = {};
        if (!options.live) {
            try { saved = JSON.parse(fs.readFileSync(local(root, feature + '.captures.json'), 'utf8')); }
            catch { entries.push({ file, line: 1, error: 'Missing or invalid .feature.captures.json' }); continue; }
        }
        if (!parsed.scenarios.length) { entries.push({ file, line: 1, error: 'No scenarios' }); }
        for (const scenario of parsed.scenarios) {
            if (scenario.ignored) {continue;}
            let line = scenario.line + 1;
            let session: WorkbenchSession | undefined;
            let issue = 'Cannot initialize mutation runtime';
            try {
                const methods = scenario.steps.flatMap((s, i) => methodVerb(s.text) ? [i] : []);
                if (scenario.outline || !methods.length) {
                    entries.push({ file, line, error: 'Requires a plain scenario with a method step' });
                    continue;
                }
                const launch = await options.launch(feature);
                const frames: (Capture & { variables: Record<string, unknown>; index: number })[] = [];
                if (options.live) {
                    session = (await WorkbenchSession.start(launch)).session;
                    issue = 'Live baseline step failed';
                    for (const step of [...parsed.background, ...scenario.steps]) {
                        line = step.line + 1;
                        const result = await session.step(step.text);
                        if (result.status !== 'PASSED') { throw new Error(issue); }
                        const index = scenario.steps.indexOf(step);
                        if (methods.includes(index)) {
                            if (!result.response) { throw new Error(issue); }
                            frames.push({ index, response: result.response, variables: result.variables, methodLine: line, steps: responseScope(scenario.steps, index) });
                        }
                    }
                    await session.stop();
                    session = undefined;
                } else {
                    for (const index of methods) {
                        line = scenario.steps[index].line + 1;
                        issue = 'Missing or invalid saved response';
                        const capture = saved[line];
                        if (!capture || !Number.isInteger(capture.status) || !capture.headers || !Number.isFinite(capture.timeMs)) { throw new Error(issue); }
                        const { variables, ...response } = capture;
                        frames.push({ index, response, variables: variables ?? {}, methodLine: line, steps: responseScope(scenario.steps, index) });
                    }
                }
                await WorkbenchSession.replayCaptured(launch, async replay => {
                    for (const [i, frame] of frames.entries()) {
                        line = frame.methodLine;
                        issue = 'Cannot prepare assertion replay';
                        const input = prepareReplay(config.dependencies ? frames.slice(i) : [frame], frame.variables,
                            [...parsed.background, ...scenario.steps.slice(0, frame.index)]);
                        if (input.review.length && !options.trust) { issue = 'Expression replay requires explicit trust'; throw new Error(issue); }
                        let contract;
                        if (spec) {
                            issue = 'No unambiguous schema for this capture. Check operations in karate-mutation.json';
                            const choices = responseSchemas(spec, methodVerb(scenario.steps[frame.index].text)!, frame.response.status, frame.response.headers);
                            const name = config.operations?.[file + ':' + line];
                            contract = name ? choices.find(c => c.name === name) : choices.length === 1 ? choices[0] : undefined;
                            if (!contract) { throw new Error(issue); }
                        }
                        issue = 'Baseline, schema or mutation replay failed';
                        const report = await testMutations(input, replay, contract, config.rules);
                        if (options.live && !frame.response.requestId) {
                            issue = 'Cannot verify the live HTTP request identity';
                            throw new Error(issue);
                        }
                        const setup = [...parsed.background, ...scenario.steps.slice(0, frame.index)];
                        const savedInputs: Record<string, unknown> = Object.create(null);
                        if (!options.live && !frame.response.requestId) {
                            // Permit literals and captured bindings. A missing input or an expression
                            // requiring external data cannot establish a comparable saved baseline.
                            for (const step of setup.filter(isRequestSetup)) {
                                const expression = step.text.replace(/^\s*(?:\*|Given|When|Then|And|But)\s+/i, '')
                                    .replace(/^(?:url|path|params|headers|cookies|request|form fields|multipart fields)\s+/i, '')
                                    .replace(/^(?:param|header|cookie|form field|multipart field)\s+[^=]+=\s*/i, '')
                                    .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, '');
                                for (const token of expression.match(/[a-z_$][\w$]*/gi) ?? []) {
                                    if (/^(true|false|null)$/.test(token)) {continue;}
                                    if (Object.prototype.hasOwnProperty.call(frame.variables, token)) {
                                        savedInputs[token] = frame.variables[token];
                                    } else {comparable = false;}
                                }
                            }
                        }
                        targets.push(fingerprint({
                            requestId: frame.response.requestId,
                            savedInputs,
                            file, scenario: scenario.name, method: i, verb: methodVerb(scenario.steps[frame.index].text),
                            request: [...parsed.background, ...scenario.steps.slice(i ? frames[i - 1].index + 1 : 0, frame.index)]
                                .filter(step => isRequestSetup(step) || /^(?:def|copy|text|json|set)\s/i.test(step.text.replace(/^\s*(?:\*|Given|When|Then|And|But)\s+/i, ''))).map(step => step.text),
                            environment: options.live ? launch.env ?? '' : undefined,
                            contract,
                            // Preserve duplicate mutations but ignore traversal order, values and replay outcomes.
                            mutations: report.rows.map(row => JSON.stringify([row.path, row.operation, row.category])).sort()
                        }));
                        entries.push({ file, line, scenarioLine: scenario.line + 1, verb: methodVerb(scenario.steps[frame.index].text), report });
                    }
                });
            } catch {
                // Raw Karate errors can contain response bodies and credentials.
                entries.push({ file, line, error: issue });
            } finally { await session?.stop(); }
        }
    }
    if (options.reviewed && reviewWorkspace(folder,options.live).target !== options.reviewed) {
        throw Error('Mutation inputs changed during replay. Results discarded.');
    }
    const dir = path.join(root, '.karate-mutations');
    if (fs.existsSync(dir)) { local(root, dir); }
    const scopeId = fingerprint({
        version: 6, mode: options.live ? 'live' : 'saved', targets: targets.sort(),
        dependencies: config.dependencies ?? false, rules: config.rules ?? [], limit: SAMPLE_LIMIT
    });
    return { ...writeReports(dir, entries, scopeId, config.gates, comparable), comparable };
}
