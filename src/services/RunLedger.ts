import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { gatePolicy, GatePolicy, runGate, RunSnapshot } from '../core/ClassicEvidence';
import { mutationKey, ReplayRecord } from '../core/MutationEvidence';
import { evaluate } from '../core/Quality';
import { linkRecorder } from '../core/Corroboration';
import { readRunBundle } from './recorder/RunBundle';
import { resolveRecordedRows } from './recorder/RecordedTiming';
import { recordRun, retain, RunRecord } from '../core/RunEvidence';
import { resolveTags } from '../core/Profile';
import { TestExecutionOptions, TestExecutionResult } from '../types';
import { digest } from './language/Contracts';
import type { WorkspaceFactsService } from './language/smart/WorkspaceFacts';
import { snapshot, coverageView } from './ProjectSnapshot';
import { readExecutionSettings } from './execution/ExecutionSettings';

export const policyFor = (root: string) =>
    gatePolicy(JSON.parse(JSON.stringify(vscode.workspace.getConfiguration('karateDsl', vscode.Uri.file(root)).get('classic.gates', {}))));

// Serialize read-modify-write operations, including pins changed while another run finishes.
const pending = new Map<string, Promise<void>>();
export async function updateRuns(
    context: vscode.ExtensionContext,
    root: string,
    transform: (prior: RunRecord[]) => RunRecord[],
) {
    const rootId = digest(root);
    const key = 'classic.records.1.' + rootId;
    const previous = pending.get(key) ?? Promise.resolve();
    const write = previous
        .catch(() => undefined)
        .then(async () => {
            const now = Date.now();
            const prior = retain(context.workspaceState.get<RunRecord[]>(key, []), now, rootId);
            await context.workspaceState.update(key, retain(transform(prior), now, rootId));
        });
    pending.set(key, write);
    try {
        await write;
    } finally {
        if (pending.get(key) === write) pending.delete(key);
    }
}

export async function saveRun(
    context: vscode.ExtensionContext,
    root: string,
    record: RunRecord,
    policy: GatePolicy,
    stale: boolean,
) {
    record.incomplete ||= stale;
    await updateRuns(context, root, (prior) => {
        record.evidence = runGate(
            prior,
            record,
            context.workspaceState.get<ReplayRecord[]>(mutationKey(root), []),
            policy,
            stale,
        );
        record.decision = evaluate(record.evidence).decisionId;
        return [record, ...prior];
    });
}

type Index = ReturnType<typeof snapshot>;
export function inputScope(root: string, index: Index, selected: string[], facts: WorkspaceFactsService) {
    const files = new Map(index.features.map((f) => [f.file, f]));
    const targets = new Set(selected);
    const dependencies = new Set(selected);
    for (const name of dependencies) for (const child of files.get(name)?.calls ?? []) dependencies.add(child);
    for (const [file, folder] of facts.index.roots) {
        if (folder === root && /^karate-config.*\.js$/.test(path.basename(file))) {
            dependencies.add(path.relative(root, file).split(path.sep).join('/'));
        }
    }
    const base = fs.realpathSync(root);
    const dirty = new Set(vscode.workspace.textDocuments.filter((d) => d.isDirty).map((d) => d.fileName));
    const entries: RunSnapshot['files'] = [];
    const hashes = [];
    for (const name of [...dependencies].sort()) {
        const file = path.resolve(root, name);
        const rel = path.relative(base, fs.realpathSync(file));
        const stat = fs.lstatSync(file);
        if (
            path.isAbsolute(rel) ||
            rel === '..' ||
            rel.startsWith('..' + path.sep) ||
            !stat.isFile() ||
            dirty.has(file) ||
            stat.size > 16000000
        ) {
            throw Error('Unavailable input');
        }
        const value = digest(fs.readFileSync(file, 'utf8'));
        if (files.has(name) && files.get(name)!.digest !== value) throw Error('Stale input');
        entries.push({
            id: digest(name),
            digest: value,
            kind: /^karate-config.*\.js$/.test(path.basename(name))
                ? 'configuration'
                : targets.has(name)
                  ? 'feature'
                  : name.endsWith('.feature')
                    ? 'helper'
                    : 'fixture',
        });
        hashes.push([name, value]);
    }
    return { files: entries, digest: digest(JSON.stringify(hashes)) };
}

// Capture a manifest before execution. Never use the returned report as the expected population.
export async function captureRun(
    context: vscode.ExtensionContext,
    facts: WorkspaceFactsService,
    options: TestExecutionOptions,
    properties: Record<string, string>,
    trace: (stage: string) => void = () => undefined,
) {
    const targets = Array.isArray(options.target) ? options.target : [options.target];
    const absolute = targets.map((f) => path.resolve(options.workingDirectory ?? '', f));
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(absolute[0]));
    if (!folder || folder.uri.scheme !== 'file' || !vscode.workspace.isTrusted) return;
    const root = folder.uri.fsPath;
    const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');
    if (absolute.some((f) => vscode.workspace.getWorkspaceFolder(vscode.Uri.file(f))?.uri.fsPath !== root)) {
        throw Error('Mixed roots');
    }
    trace('root ' + digest(root).slice(7,15));
    await facts.ready;
    const index = snapshot(facts, root);
    trace('index ' + index.features.length);
    const directories = options.type === 'folder' || options.type === 'tags';
    const names = absolute.map(relative);
    const selected = index.features.filter((f) =>
        names.some((n) => (directories ? !n || f.file.startsWith(n + '/') : f.file === n)),
    );
    let uncertain = facts.incomplete || !selected.length || (!directories && selected.length !== names.length);
    let tags: string[] = [];
    try {
        tags = resolveTags((options.tags ?? []).join(','));
    } catch {
        uncertain = true;
    }
    const line = options.scenarioLine;
    if (options.type === 'scenario' && !line) uncertain = true;
    const scenarios = selected.flatMap((f) =>
        f.scenarios.filter(
            (s) =>
                (!line || s.line === line || s.declaration === line) &&
                (!tags.length || tags.some((t) => s.tags.includes(t))),
        ),
    );
    const expected = scenarios.map((s) => s.id).sort();
    uncertain ||= selected.some((f) => f.unresolvedOutlines.some((n) => !line || n === line));
    const scope = () =>
        inputScope(
            root,
            index,
            selected.map((f) => f.file),
            facts,
        );
    const inputs = scope();
    trace('inputs ' + inputs.digest.slice(7,15));
    const policy = policyFor(root);
    trace('policy');
    const settings = () => readExecutionSettings(absolute[0]);
    const runtime = digest(
        JSON.stringify([
            settings(),
            properties,
            options.environment,
            options.parallel,
            options.runnerClass,
            options.runnerMethod,
            options.configDir,
        ]),
    );
    const currentSettings = JSON.stringify(settings());
    const environment =
        properties['karate.env'] || settings().systemProperties['karate.env'] || options.environment || '';
    const operations = selected.length
        ? (facts.active(path.resolve(root, selected[0].file))?.data.operations.map((op) => op.key) ?? [])
        : [];
    const contractFile = facts.selected(root);
    const contractValid = () =>
        !contractFile ||
        (!vscode.workspace.textDocuments.some((d) => d.isDirty && d.fileName === contractFile) &&
            digest(fs.readFileSync(contractFile, 'utf8')) === index.contract);
    uncertain ||= !contractValid();
    const reviewed = new Map<string, string>();
    for (const f of selected) {
        const file = path.resolve(root, f.file);
        const unit = facts.index.units.get(file);
        if (unit && digest(unit.source) === f.digest) reviewed.set(file, unit.source);
        else uncertain = true;
    }
    return {
        reviewed,
        finish: async (result: TestExecutionResult, interrupted: boolean) => {
            let stale = true;
            try {
                stale =
                    !vscode.workspace.isTrusted ||
                    facts.incomplete ||
                    facts.selected(root) !== contractFile ||
                    !contractValid() ||
                    snapshot(facts, root).revision !== index.revision ||
                    scope().digest !== inputs.digest ||
                    JSON.stringify(settings()) !== currentSettings ||
                    JSON.stringify(policyFor(root)) !== JSON.stringify(policy);
            } catch {
                /* Deleted or dirty inputs invalidate the comparison. */
            }
            trace(stale ? 'stale' : 'finish');
            const engine = result.options.buildTool ?? 'auto';
            const cohort = digest(
                JSON.stringify(['editor', index.rootId, index.revision, inputs.digest, runtime, engine, expected]),
            );
            const record = recordRun(
                result,
                cohort,
                expected,
                uncertain || interrupted || stale,
                (file) => relative(path.resolve(result.options.workingDirectory ?? root, file)),
                digest,
                0,
                operations,
            );
            if (result.recording) {
                const bundle = readRunBundle(result.recording);
                if (bundle) {
                    record.recorder = linkRecorder(record, resolveRecordedRows(bundle, reviewed), (file, line) =>
                        digest(JSON.stringify([relative(path.resolve(root, file)), line])),
                    );
                }
            }
            record.revision = index.revision;
            record.inputs = inputs.digest;
            record.contract = index.contract;
            record.snapshot = {
                version: 1,
                root: index.rootId,
                selection: digest(JSON.stringify([environment, expected])),
                runtime,
                engine,
                files: inputs.files,
                environment: digest(environment),
                origin: 'editor',
            };
            const coverage = coverageView(context, facts, root);
            if (!stale && coverage && coverage.contract === index.contract) {
                record.evidence.coverage = {
                    covered: coverage.covered,
                    total: coverage.total,
                    current: !coverage.rows.some((row) => row.state === 'stale' || row.state === 'unknown'),
                };
            }
            trace('persistence');
            await saveRun(context, root, record, policy, stale);
        },
    };
}
