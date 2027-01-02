import { CopilotProvider } from './ai/CopilotProvider';
import { legacyProfiles } from './LegacyProfiles';
import { selectEvidence, QualityFilter } from '../core/QualitySelection';
import { gitHistoryIndex } from './GitHistoryIndex';
import { executeModules } from './execution/ModuleBatch';
import { inspectRuntime, wrapperVersion } from '../core/RuntimeDoctor';
import { qualityView } from '../core/QualityView';
import { compareObservations, linkRecorder } from '../core/Corroboration';
import { resolveRecordedRows } from './recorder/RecordedTiming';
import { readRunBundle } from './recorder/RunBundle';
import { withoutRunLogs } from '../utils/logger';
import { mutationKey, ReplayRecord, replayGate } from '../core/MutationEvidence';
import { ActionPolicy, classicResources as resources } from '../core/ActionPolicy';
import { applyGroup, recover } from './Recovery';
import { prepare, patchPreview } from '../core/Patch';
import { randomUUID } from 'crypto';
import { containerFeature, workerImage } from './ContainerWorker';
import { isolatedFeature } from './RestrictedWorker';
import { trends, recommendations, activeDismissals, dismissalScope } from '../core/Performance';
import { profiles, environments, resolveTags, resolveBase } from '../core/Profile';
import { ProjectExecutionResolver } from './execution/ProjectExecutionResolver';
import { ConfigDiscovery } from './execution/ConfigDiscovery';
import { RunRecord, investigate, retain, recordRun } from '../core/RunEvidence';
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { WorkspaceFactsService } from './language/smart/WorkspaceFacts';
import { digest } from './language/Contracts';
import { TestHistoryService } from './execution/TestHistoryService';
import { policyFor, saveRun, captureRun, inputScope, updateRuns } from './RunLedger';
import { TestExecutor } from './execution/TestExecutor';
import { readExecutionSettings } from './execution/ExecutionSettings';
import { KarateCliExecutor } from './execution/KarateCliExecutor';
import { coverageView, snapshot } from './ProjectSnapshot';
import {
    cancelJobs,
    dependencies as chooseDependencies,
    manageJobs,
    manageSecrets,
    secretKey,
    submitJob,
} from './ClassicJobs';
import { impactSnapshot, previousImpact } from '../core/ProjectIndex';
import { impacted } from '../core/Planner';
import { changesSincePass } from '../core/ClassicEvidence';
import { exchangeFor } from '../core/HttpEvidence';
import { latency, reports, externalReports, evaluate } from '../core/Quality';

const ui = vscode.window;
const workspace = vscode.workspace;
async function presentGate(input: unknown) {
    const report = externalReports(input);
    const decision = JSON.parse(report.json);
    const format = await ui.showQuickPick(['Decision and rules', 'Gate input', 'json', 'html', 'junit'] as const, {
        title: 'Gate exit ' + report.exit + ' · ' + decision.decisionId.slice(-12),
    });
    if (!format) return;
    if (format === 'Gate input') return show(JSON.stringify(input, null, 2), 'json');
    if (format === 'Decision and rules') {
        const rows = decision.rules.map(
            (r: { id: string; result: string; actual: number | null; threshold: number; reason: string }) => ({
                label: r.result + ' · ' + r.id,
                description: (r.actual ?? 'unknown') + ' / ' + r.threshold,
                detail: r.reason,
            }),
        );
        await ui.showQuickPick(rows, { title: 'Decision ' + decision.decisionId + ' · exit ' + report.exit });
        return;
    }
    if (format === 'json' || format === 'junit' || format === 'html') {
        await show(report[format], format === 'junit' ? 'xml' : format);
    }
}

const policy = new ActionPolicy(
    (root) =>
        workspace.isTrusted &&
        !!workspace.workspaceFolders?.some((f) => f.uri.fsPath === root && f.uri.scheme === 'file'),
);
policy.register('regression.run', 'execute');
policy.register('maintenance.apply', 'apply');
policy.register('mock.start', 'execute');
policy.register('runtime.java', 'execute');
const execute = promisify(execFile);
const show = async (content: string, language = 'markdown') =>
    ui.showTextDocument(await workspace.openTextDocument({ content, language }), { preview: false });

async function evidenceHistory(
    context: vscode.ExtensionContext,
    root: string,
    facts: WorkspaceFactsService,
    runner: TestExecutor,
    filtered = false,
) {
    await facts.ready;
    const index = snapshot(facts, root);
    const freshness = (r: RunRecord) =>
        !r.revision || facts.incomplete
            ? 'Unknown revision'
            : r.contract !== index.contract
              ? 'Contract changed'
              : r.revision !== index.revision
                ? 'Feature index changed'
                : 'Index matches';
    const key = 'classic.records.1.' + digest(root);
    const records = retain(context.workspaceState.get<RunRecord[]>(key, []), Date.now(), index.rootId);
    if (!records.length) {
        await ui.showInformationMessage('Run a feature or selective regression to record evidence.');
        return;
    }
    const filter: QualityFilter = {};
    if (filtered) {
        const operations = [...new Set(index.features.flatMap((f) => f.scenarios.flatMap((s) => s.operations)))].sort();
        const operation = await ui.showQuickPick(['All operations', ...operations], {
            title: 'Select an operation · only matching revisions can be linked',
        });
        if (!operation) return;
        if (operation !== 'All operations') filter.operation = operation;
        const aliases = environments(
            workspace.getConfiguration('karateDsl', vscode.Uri.file(root)).get('classic.environments', []),
        );
        const labels = new Map([...aliases.values()].map((e) => [digest(e.environment), e.alias]));
        labels.set(digest(''), 'default');
        const choices = [...new Set(records.map((r) => r.snapshot?.environment).filter((x): x is string => !!x))];
        const environment = await ui.showQuickPick(
            [
                { label: 'All environments', key: '' },
                ...choices.map((key) => ({ label: labels.get(key) ?? 'Environment ' + key.slice(-8), key })),
            ],
            { title: 'Choose an environment' },
        );
        if (!environment) return;
        filter.environment = environment.key;
        const gate = await ui.showQuickPick(
            ['All gate results', 'Passed', 'Failed', 'Incomplete', 'Infrastructure error'].map((label, i) => ({
                label,
                exit: i - 1,
            })),
            { title: 'Whole-run quality gate' },
        );
        if (!gate) return;
        if (gate.exit >= 0) filter.exit = gate.exit;
    }
    const matches = selectEvidence(index, records, filter, facts.incomplete);
    if (!matches.length) {
        await ui.showInformationMessage('No matching evidence. Missing observations are unknown.');
        return;
    }
    const selected = await ui.showQuickPick(
        matches.map(({ run: r, exit, observed, expected, failed }) => ({
            label: new Date(r.timestamp).toLocaleString() + (r.pinned ? ' · pinned' : ''),
            description:
                'Gate ' +
                exit +
                ' · ' +
                observed +
                '/' +
                expected +
                ' observed · ' +
                failed +
                ' failed · ' +
                freshness(r),
            detail:
                (r.snapshot?.origin ?? 'legacy') +
                ' · ' +
                (r.snapshot?.engine ?? 'unknown engine') +
                ' · ' +
                r.id.slice(-12),
            r,
        })),
        { title: 'Run evidence · ' + root, matchOnDetail: true, matchOnDescription: true },
    );
    if (!selected) {
        return;
    }
    const r = selected.r;
    const action = await ui.showQuickPick([
        'Investigate',
        'Review decision and export',
        'Open scenario evidence',
        'Review a rerun',
        'Propose maintenance',
        r.investigation ? 'Close investigation' : 'Keep investigation open',
        'Compare CI summary',
        'Edit failure groups',
        'Performance trends',
        'Recommendations',
        'Open gate input',
        r.pinned ? 'Unpin' : 'Pin',
    ]);
    if (!action) {
        return;
    }
    if (action === 'Review decision and export') return presentGate(r.evidence);
    if (['Open scenario evidence', 'Review a rerun', 'Propose maintenance'].includes(action)) {
        if (freshness(r) !== 'Index matches') {
            await ui.showWarningMessage('Source changed. Open the recorded snapshot instead.');
            return show(JSON.stringify(r.snapshot ?? {}, null, 2), 'json');
        }
        const actual = new Map(r.evidence.actual.map((row) => [row.id, row.outcome]));
        const expected = new Set(r.evidence.expected);
        const rows = index.features.flatMap((f) =>
            f.scenarios
                .filter((s) => expected.has(s.id) && (!filter.operation || s.operations.includes(filter.operation)))
                .map((s) => ({
                    label: (actual.get(s.id) ?? 'unobserved') + ' · ' + f.file + ':' + s.line,
                    description: s.operations.join(', '),
                    id: s.id,
                    file: f.file,
                    line: s.line,
                    hash: f.digest,
                })),
        );
        const item = await ui.showQuickPick(rows, { title: 'Scenario evidence · ' + r.id.slice(-12) });
        if (!item) return;
        const file = path.resolve(root, item.file);
        if (
            fs.realpathSync(file) !== file ||
            path.relative(root, file).startsWith('..') ||
            digest(fs.readFileSync(file, 'utf8')) !== item.hash
        ) {
            throw Error();
        }
        const doc = await workspace.openTextDocument(file);
        if (doc.isDirty || digest(doc.getText()) !== item.hash) throw Error();
        if (action === 'Review a rerun')
            {return regression(context, facts, runner, root, { id: item.id, revision: index.revision });}
        const line = item.line - 1;
        await ui.showTextDocument(doc, { selection: new vscode.Range(line, 0, line, 0) });
        if (action === 'Propose maintenance' && ui.activeTextEditor?.document === doc)
            {return maintenance(context, root, facts);}
        return;
    }
    if (action === 'Close investigation' || action === 'Keep investigation open') {
        await updateRuns(context, root, (latest) =>
            latest.map((x) => (x.id === r.id ? { ...x, investigation: action === 'Keep investigation open' } : x)),
        );
        return;
    }
    const groupsKey = 'classic.groups.' + r.id;
    const groups = context.workspaceState.get<Record<string, string>>(groupsKey, {});
    if (action === 'Edit failure groups') {
        const choice = await ui.showQuickPick([
            'Merge selected failures',
            'Split selected failures',
            'Restore automatic groups',
        ]);
        if (!choice) return;
        if (choice === 'Restore automatic groups') {
            await context.workspaceState.update(groupsKey, undefined);
            return;
        }
        const items = await ui.showQuickPick(
            r.failures.map((f) => ({
                label: f.category + ' · ' + f.scenario.slice(-12),
                description: 'Group ' + (groups[f.scenario] ?? f.key).slice(-12),
                scenario: f.scenario,
            })),
            { canPickMany: true, title: 'Select affected scenario IDs' },
        );
        if (!items?.length) return;
        const merged = randomUUID();
        const updated = { ...groups };
        for (const item of items) updated[item.scenario] = choice.startsWith('Merge') ? merged : randomUUID();
        await context.workspaceState.update(groupsKey, updated);
        return;
    }
    if (action === 'Performance trends') {
        await show(JSON.stringify(trends(records, r), null, 2), 'json');
        return;
    }
    if (action === 'Recommendations') {
        const dismissKey = 'classic.dismiss.' + digest(dismissalScope(index.rootId, r));
        const previous = context.workspaceState.get<Record<string, number>>(dismissKey, {});
        const dismissed = activeDismissals(previous, Date.now());
        const items = recommendations(r, records).filter((x) => !Object.prototype.hasOwnProperty.call(dismissed, x.key));
        const picked = await ui.showQuickPick(
            [
                ...items.map((x) => ({ label: x.reason + ' · ' + x.severity,
                    description: x.count + ' observations · ' + x.effort + ' effort' +
                        (x.affectedScenarios ? ' · ' + x.affectedScenarios + ' scenarios' : ''),
                    detail: x.action, id: x.key })),
                { label: 'Restore dismissed recommendations', description: 'This cohort only', id: '' },
            ],
            { title: 'Select a finding to inspect or dismiss' },
        );
        if (picked) {
            if (picked.id) {
                const row = items.find((f) => f.key === picked.id)!;
                const action = await ui.showQuickPick(['Review supporting evidence', 'Dismiss for 30 days'], {
                    title: row.action,
                });
                if (!action) return;
                if (action === 'Review supporting evidence') {
                    const evidence = {
                        decision: r.decision,
                        run: r.id,
                        cohort: r.cohort,
                        reason: row.reason,
                        action: row.action,
                        occurrences: row.count,
                        severity: row.severity,
                        estimatedEffort: row.effort,
                        affectedScenarios: row.affectedScenarios,
                        failures: r.failures.filter((f) => f.key === picked.id).map((f) => f.scenario),
                        mutation: r.evidence.mutations?.find((m) => 'mutation:' + m.id === picked.id),
                        requests: r.samples?.filter((s) => s.operation === picked.id).length,
                        rules: evaluate(r.evidence).rules.filter((rule) => rule.result !== 'passed'),
                    };
                    return show(JSON.stringify(evidence, null, 2), 'json');
                }
            }
            await context.workspaceState.update(
                dismissKey,
                picked.id ? { ...dismissed, [picked.id]: Date.now() + 30 * 86400000 } : {},
            );
        }
        return;
    }
    if (action === 'Pin' || action === 'Unpin') {
        await updateRuns(context, root, (latest) =>
            latest.map((x) => (x.id === r.id ? { ...x, pinned: action === 'Pin' } : x)),
        );
    } else {
        const ci = action === 'Compare CI summary' ? compareObservations(r, 'ci', activeInput()) : undefined;
        const analysis = investigate(records, r, groups, ci);

        await show(
            JSON.stringify(
                action === 'Investigate' || ci
                    ? {
                          ...analysis,
                          snapshot: r.snapshot,
                          differences: changesSincePass(records, r, ci),
                          baseline: analysis.baseline ?? 'No comparable passing run',
                      }
                    : r.evidence,
                null,
                2,
            ),
            'json',
        );
    }
}

async function history(root: string) {
    const runs = await new TestHistoryService(root).getHistory();
    if (!runs.length) {
        await ui.showInformationMessage('No recorded runs in this project.');
        return;
    }
    const selected = await ui.showQuickPick(
        runs.map((run) => ({
            label: new Date(run.timestamp).toLocaleString() + ' · ' + run.status,
            description: [
                run.options.environment || 'default',
                run.options.buildTool,
                run.summary.totalScenarios + ' scenarios',
            ].join(' · '),
            run,
        })),
        { title: 'Quality Center · ' + path.basename(root) },
    );
    if (!selected) {
        return;
    }
    const { run } = selected;
    if (!run.features?.length) {
        await show(
            JSON.stringify(
                {
                    version: 1,
                    id: run.id,
                    timestamp: run.timestamp,
                    source: 'migrated or summary only',
                    freshness: 'unknown',
                    total: run.summary.totalScenarios,
                    passed: run.summary.passed,
                    failed: run.summary.failed,
                    skipped: run.summary.skipped,
                },
                null,
                2,
            ),
            'json',
        );
        return;
    }
    const items = run.features.flatMap((f) =>
        (f.scenarios ?? []).map((s) => {
            const timings = (s.steps ?? []).flatMap((step) =>
                step.httpResponse?.duration === undefined ? [] : [step.httpResponse.duration],
            );
            const metrics = latency(timings);
            const failure = (s.steps ?? []).find((step) => step.status === 'failed');
            return {
                label: s.status + ' · ' + f.relativePath + ':' + s.line,
                description:
                    'HTTP samples ' +
                    metrics.count +
                    ' · median ' +
                    (metrics.median ?? 'unknown') +
                    ' · p95 ' +
                    (metrics.p95 ?? 'unknown') +
                    ' · p99 ' +
                    (metrics.p99 ?? 'unknown'),
                file: f.relativePath,
                line: failure?.line ?? s.line,
            };
        }),
    );
    const item = await ui.showQuickPick(items, {
        title: 'Historical evidence · source freshness unknown · select to open',
    });
    if (item) {
        const file = fs.realpathSync(path.resolve(root, item.file));
        if (
            path.isAbsolute(path.relative(fs.realpathSync(root), file)) ||
            path.relative(fs.realpathSync(root), file).startsWith('..') ||
            !file.endsWith('.feature')
        ) {
            throw Error();
        }
        const doc = await workspace.openTextDocument(file);
        await ui.showTextDocument(doc, { selection: new vscode.Range(item.line - 1, 0, item.line - 1, 0) });
    }
}

function javaOnPath() {
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
        if (!path.isAbsolute(dir)) continue;
        const file = path.join(dir, process.platform === 'win32' ? 'java.exe' : 'java');
        try {
            fs.accessSync(file, fs.constants.X_OK);
            if (fs.statSync(file).isFile()) return fs.realpathSync(file);
        } catch { /* Missing or inaccessible PATH entry */ }
    }
}

function wrapperInfo(root: string, tool: 'gradle' | 'maven') {
    const relative = tool === 'gradle' ? 'gradle/wrapper/gradle-wrapper.properties' : '.mvn/wrapper/maven-wrapper.properties';
    const file = path.join(root, relative);
    try {
        const stat = fs.statSync(file);
        if (stat.isFile() && stat.size <= 65536 && fs.realpathSync(file) === file) {
            const version = wrapperVersion(tool, fs.readFileSync(file, 'utf8'));
            if (version) return tool + ' ' + version + ' declared in ' + relative + ' · local cache unverified';
        }
    } catch { /* Offline inspection only */ }
    return tool + ' version unknown · check ' + relative + ' and the offline cache';
}

async function setup(context: vscode.ExtensionContext, root: string) {
    const settings = readExecutionSettings(root);
    const jar = KarateCliExecutor.resolveJar(context.extensionPath, settings, root);
    let java = '';
    const executable = javaOnPath();
    if (executable) {
        const probeIntent = () => {
            const stat = fs.statSync(executable);
            return { version: 1 as const, action: 'runtime.java', effect: 'execute' as const, root,
                target: digest(JSON.stringify([javaOnPath(), executable, stat.size, stat.ctimeMs, stat.ino])) };
        };
        try {
            const intent = probeIntent();
            const grant = await policy.approve(intent, async () =>
                await ui.showWarningMessage('Check the local Java version?', {
                    modal: true, detail: executable + ' -version\n' + root
                }, 'Check Java') === 'Check Java');
            const probe = await policy.dispatch(probeIntent(), grant, () =>
                execute(executable, ['-version'], { timeout: 5000, maxBuffer: 65536 }));
            java = probe.stderr + '\n' + probe.stdout;
        } catch { /* Declined, changed or unavailable. Keep static inspection available. */ }
    }
    const choices = [
        'pom.xml',
        'mvnw',
        'mvnw.cmd',
        'gradlew',
        'gradlew.bat',
        'build.gradle',
        'build.gradle.kts',
        'karate-config.js',
    ].filter((file) => fs.existsSync(path.join(root, file)));
    const stat = fs.statSync(jar.jarPath, { throwIfNoEntry: false });
    const check = inspectRuntime({
        java,
        jarVersion: jar.version,
        jarAvailable: !!stat?.isFile() && stat.size > 0,
        configuredVersion: settings.karateVersion,
        tools: choices,
        runner: settings.defaultBuildTool ?? 'auto',
    });
    const action = await ui.showInformationMessage(
        'Karate runtime · ' + settings.defaultBuildTool,
        {
            modal: true,
            detail: [
                root,
                'Java · ' + (executable ?? 'missing from PATH') + ' · ' + (check.major ?? 'unverified'),
                ...(['maven','gradle'] as const).filter(tool => choices.includes(tool === 'gradle'
                    ? (process.platform === 'win32' ? 'gradlew.bat' : 'gradlew')
                    : (process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw'))).map(tool => wrapperInfo(root,tool)),
                'JAR ' + jar.version + ' · ' + jar.jarPath,
                'Configuration · ' + (settings.configPath || 'project discovery'),
                ...check.notes,
                vscode.env.appName + ' ' + vscode.version + ' · ' + process.platform,
                'Test Explorer · ' +
                    (typeof vscode.tests?.createTestController === 'function' ? 'available' : 'unavailable'),
                'Language model API · ' + (CopilotProvider.supported ? 'available, consent unchecked' : 'unavailable'),
                'Input · text',
                choices.join(', ') || 'No build files at root',
                'Unattended execution unavailable',
            ].join('\n'),
        },
        'Execution settings',
        'Review host capabilities',
        'Recheck',
        'Check isolated worker',
        'Check local Docker worker',
    );
    if (action === 'Recheck' && workspace.isTrusted && workspace.workspaceFolders?.some((f) => f.uri.fsPath === root)) {
        await setup(context, root);
        return;
    }
    if (action === 'Review host capabilities') {
        const rows = [
            vscode.env.appName + ' ' + vscode.version + ' · ' + process.platform,
            'Text input available',
            vscode.extensions.getExtension('ms-vscode.vscode-speech')
                ? 'Speech extension installed · microphone access unverified'
                : 'Speech extension unavailable',
        ];
        try {
            const models = await CopilotProvider.accessSummary(context);
            if (!models?.length) rows.push('No chat models available');
            for (const model of models ?? []) {
                const consent = model.consent;
                rows.push(
                    model.vendor +
                        ' / ' +
                        model.name +
                        ' · ' +
                        (consent === true ? 'allowed' : consent === false ? 'denied' : 'consent unknown'),
                );
            }
        } catch {
            rows.push('Model discovery unavailable');
        }
        await show(rows.join('\n'), 'plaintext');
        return;
    }
    const checkWorker = <T>(run: (signal: AbortSignal) => Promise<T>) =>
        ui.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: 'Checking isolated Karate fixture',
                cancellable: true,
            },
            async (_, token) => {
                const controller = new AbortController();
                const listener = token.onCancellationRequested(() => controller.abort());
                if (token.isCancellationRequested) controller.abort();
                try {
                    return await run(controller.signal);
                } finally {
                    listener.dispose();
                }
            },
        );
    if (action === 'Check local Docker worker') {
        try {
            const result = await checkWorker((signal) =>
                containerFeature(
                    jar.jarPath,
                    'Feature: Worker check\nScenario: Synthetic fixture\n* match 2 + 2 == 4\n',
                    signal,
                ),
            );
            await ui.showInformationMessage('Isolated fixture passed · ' + result.image);
        } catch {
            await ui.showWarningMessage(
                'Docker check unavailable. Requires a local Linux Docker engine or Docker Desktop on macOS or Windows, the cached ' +
                    workerImage +
                    ' image and verified Karate 2.1.4. No image was pulled.',
            );
        }
        return;
    }
    if (action === 'Check isolated worker') {
        try {
            await checkWorker((signal) =>
                isolatedFeature(
                    jar.jarPath,
                    'Feature: Worker check\nScenario: Synthetic fixture\n* match 2 + 2 == 4\n',
                    signal,
                ),
            );
            await ui.showInformationMessage('Isolated synthetic fixture passed. Manual execution only.');
        } catch {
            await ui.showWarningMessage(
                'Isolation unavailable or unconfirmed. Requires Linux, bubblewrap, system Java 21 and the pinned Karate 2.1.4 JAR. No fallback executed.',
            );
        }
        return;
    }
    if (action) {
        await vscode.commands.executeCommand('workbench.action.openSettings', 'karateDsl.execution');
    }
}

async function regression(
    context: vscode.ExtensionContext,
    facts: WorkspaceFactsService,
    runner: TestExecutor,
    root: string,
    rerun?: { id: string; revision: string },
) {
    await facts.ready;
    if (facts.incomplete) {
        throw Error();
    }
    const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');
    const key = 'classic.index.1.' + digest(root);
    const index = snapshot(facts, root);
    let previous = previousImpact(context.workspaceState.get(key), index.rootId, digest);
    const current = index.features;
    const byName = new Map(current.map((n) => [n.file, n]));
    if (rerun && rerun.revision !== index.revision) throw Error('Stale rerun');
    const mode = rerun
        ? 'One scenario or example'
        : await ui.showQuickPick(
              [
                  'Working tree and staged changes',
                  'Working tree only',
                  'Staged changes',
                  'Compare branch',
                  'Contract operation',
                  'One scenario or example',
                  'All features',
              ],
              { title: 'Selective regression · ' + root },
          );
    if (!mode) {
        return;
    }
    const git = async (...args: string[]) =>
        (await execute('git', args, { cwd: root, timeout: 10000, maxBuffer: 8000000 })).stdout;
    let changes: string[] = [];
    if (mode === 'Contract operation') {
        const operations = [...new Set(current.flatMap((n) => n.scenarios.flatMap((s) => s.operations)))].sort();
        if (!operations.length) {
            await ui.showWarningMessage('Select an OpenAPI contract and index mapped requests first.');
            return;
        }
        const operation = await ui.showQuickPick(operations, { title: 'Select an indexed operation' });
        if (!operation) {
            return;
        }
        changes = current
            .filter((n) => n.scenarios.some((s) => s.operations.includes(operation)) || n.unresolved.length)
            .map((n) => n.file);
    } else if (mode !== 'All features' && mode !== 'One scenario or example') {
        let base = 'HEAD';
        if (mode === 'Compare branch') {
            const branch = await ui.showInputBox({ prompt: 'Base branch or commit' });
            if (!branch || !/^[\w][\w./-]*$/.test(branch)) {
                return;
            }
            try {
                base = (await git('merge-base', branch, 'HEAD')).trim();
            } catch {
                if (
                    (await ui.showWarningMessage(
                        'No merge base available. Review all features instead?',
                        'All features',
                    )) !== 'All features'
                ) {
                    return;
                }
                base = '';
            }
        }
        if (base) {
            const flags = mode === 'Staged changes' ? ['--cached'] : [];
            const revision = (await git('rev-parse', '--verify', base + '^{commit}')).trim();
            if (!/^[a-f0-9]{40,64}$/.test(revision)) throw Error('Unknown revision');
            try {
                previous = [...previous, ...(await gitHistoryIndex(root, revision))];
            } catch {
                if (
                    (await ui.showWarningMessage('Base history unavailable. Review every feature?', 'All features')) !==
                    'All features'
                ) {
                    return;
                }
                previous = [];
                changes = ['karate-config.js'];
            }
            changes.push(
                ...(
                    await git(
                        'diff',
                        '--no-ext-diff',
                        '--relative',
                        '--no-renames',
                        '--name-only',
                        '-z',
                        ...flags,
                        ...(mode === 'Working tree only' ? [] : [revision]),
                        '--',
                        '.',
                    )
                )
                    .split('\0')
                    .filter(Boolean),
            );
            const source = flags.length
                ? 'Tracked files only'
                : await ui.showQuickPick(['Include untracked files', 'Tracked files only'], {
                      title: 'Git change sources',
                  });
            if (!source) return;
            if (source === 'Include untracked files') {
                changes.push(
                    ...(await git('ls-files', '--others', '--exclude-standard', '-z', '--', '.'))
                        .split('\0')
                        .filter(Boolean),
                );
            }
        }
    }
    const targets = impacted(current, previous, changes);
    if (!targets.length) {
        await ui.showWarningMessage('No runnable scope. Check indexing and the selected project.');
        return;
    }
    const candidates =
        mode === 'One scenario or example'
            ? current.flatMap((n) =>
                  n.scenarios.map((s) => ({
                      label: n.file + ':' + s.line,
                      description: s.line === s.declaration ? 'Scenario' : 'Example from outline at ' + s.declaration,
                      file: n.file,
                      scenario: s,
                  })),
              )
            : [];
    const exact = rerun
        ? candidates.find((c) => c.scenario.id === rerun.id)
        : mode === 'One scenario or example'
          ? await ui.showQuickPick(candidates, { title: 'Select one exact source line' })
          : undefined;
    if (mode === 'One scenario or example' && !exact) return;
    let selected = exact
        ? [{ label: exact.file, description: exact.description, picked: true }]
        : await ui.showQuickPick(
              targets.map((t) => ({ label: t.file, description: t.reason, picked: true })),
              { canPickMany: true, title: 'Review whole features · ' + targets.length + ' selected' },
          );
    if (!selected?.length) {
        return;
    }
    const profileKey = 'classic.profile.' + digest(root);
    const settings = readExecutionSettings(root);
    const fixed = settings.systemProperties['karate.env'] || '';
    const readProfiles = () =>
        workspace.getConfiguration('karateDsl', vscode.Uri.file(root)).get('classic.profiles', []);
    const rows = readProfiles();
    const readCatalog = () =>
        workspace.getConfiguration('karateDsl', vscode.Uri.file(root)).get('classic.environments', []);
    const catalog = readCatalog();
    const aliases = environments(catalog);
    const available = profiles(rows, '', settings.defaultBuildTool ?? 'auto');
    const saved = () => legacyProfiles(root, settings.defaultBuildTool ?? 'auto');
    const legacy = saved();
    if (legacy.rejected.length) {
        await ui.showWarningMessage(
            legacy.rejected.length + ' invalid legacy profiles skipped. Review the project run profiles.',
        );
    }
    const choices = [
        ...available.map((p) => ({
            label: p.name,
            description: 'Settings · ' + p.runner + ' · ' + p.environment,
            profile: p,
            id: '',
        })),
        ...legacy.available,
        ...(!available.length && legacy.available.length
            ? [{ label: 'Use execution settings', description: 'No saved profile', profile: undefined, id: '' }]
            : []),
    ];
    const chosen = choices.length ? await ui.showQuickPick(choices, { title: 'Run profile' }) : undefined;
    if (choices.length && !chosen) return;
    const profile = chosen?.profile;
    const unchangedProfile = () =>
        !chosen?.id ||
        JSON.stringify(saved().available.find((p) => p.id === chosen.id)?.profile) === JSON.stringify(profile);
    if (
        profile?.targets &&
        selected.some(({ label }) => !profile.targets!.some((t) => label === t || label.startsWith(t + '/')))
    ) {
        await ui.showWarningMessage('Selected features are outside this profile’s allowed targets.');
        return;
    }
    const legacyMatches =
        chosen?.id && profile?.environment
            ? [...aliases.values()].filter((e) => e.environment === profile.environment)
            : [];
    if (legacyMatches.length > 1) {
        await ui.showWarningMessage(
            'More than one alias resolves to this legacy environment. Select a Classic profile with an explicit alias.',
        );
        return;
    }
    const alias =
        (legacyMatches[0]?.alias || profile?.environment || undefined) ??
        (aliases.size
            ? await ui
                  .showQuickPick(
                      [...aliases.values()].map((e) => ({
                          label: e.alias,
                          description: [
                              e.environment,
                              e.production ? 'production' : '',
                              e.requiredVariables.length + ' required bindings',
                          ].join(' · '),
                      })),
                      { title: 'Select environment' },
                  )
                  .then((x) => x?.label)
            : fixed ||
              (await ui.showInputBox({
                  prompt: 'Karate environment · empty uses project default',
                  value: context.workspaceState.get(profileKey, ''),
                  validateInput: (v) => (/^[\w.-]*$/.test(v) ? undefined : 'Invalid alias'),
              })));
    if (alias === undefined) {
        return;
    }
    const binding = aliases.get(alias.toLowerCase());
    const environment = binding?.environment ?? alias;
    if ((aliases.size && !binding) || (fixed && fixed !== environment)) {
        await ui.showWarningMessage('Unknown alias or conflicting karate.env override.');
        return;
    }
    const tagsInput = profile
        ? await ui.showInputBox({
              prompt: 'One-run tag filter · comma-separated OR, empty runs all',
              value: profile.tags?.join(',') ?? '',
              validateInput: (v) => {
                  try {
                      resolveTags(v);
                      return undefined;
                  } catch {
                      return 'Invalid tags';
                  }
              },
          })
        : '';
    if (tagsInput === undefined) {
        return;
    }
    const tags = resolveTags(tagsInput);
    const required = new Set([...(profile?.requiredVariables ?? []), ...(binding?.requiredVariables ?? [])]);
    const initialBindings = new Map([...required].map((name) => [name, process.env[name]]));
    const bound = () =>
        [...required].every(
            (name) =>
                Object.prototype.hasOwnProperty.call(process.env, name) &&
                !!process.env[name] &&
                process.env[name] === initialBindings.get(name),
        );
    const initialMock = binding?.mock ? sessions.get(root)?.mock : undefined;
    if (!bound()) {
        await ui.showWarningMessage('Required environment variable missing. No process started.');
        return;
    }
    const base = () => {
        const session = sessions.get(root);
        return resolveBase(
            binding?.baseUrlVariable,
            binding?.mock ?? false,
            session && !session.mock.expired ? session.url : undefined,
        );
    };
    const mockRevision = initialMock?.revision;
    const baseUrl = base();
    const config = digest(
        JSON.stringify([settings, rows, profile, catalog, tags, baseUrl, initialMock?.id, mockRevision]),
    );
    const buildTool = profile?.runner ?? settings.defaultBuildTool ?? 'auto';
    const modules = new Map<string, typeof selected>();
    for (const entry of selected) {
        const module = ProjectExecutionResolver.resolve(
            { type: 'feature', target: path.join(root, entry.label), buildTool },
            root,
            settings,
        );
        const members = modules.get(module.projectRoot) ?? [];
        members.push(entry);
        modules.set(module.projectRoot, members);
    }
    const requested = [...modules].map(([folder, members]) => ({
        label: relative(folder) || '.',
        description: members.length + ' features',
        detail: members.map((m) => m.label).join(', '),
        members,
        folder,
        picked: true,
    }));
    const chosenModules =
        modules.size === 1
            ? requested
            : await ui.showQuickPick(requested, {
                  canPickMany: true,
                  title: 'Review modules · run selected modules in order',
              });
    if (!chosenModules?.length) return;
    selected = chosenModules.flatMap((m) => m.members);
    const files = selected.map((t) => path.join(root, t.label));
    const resolvePlan = () =>
        chosenModules.map(({ folder, members }) => {
            const targets = members.map((t) => path.join(root, t.label));
            const project = ProjectExecutionResolver.resolve(
                { type: 'features', target: targets, buildTool },
                root,
                settings,
            );
            if (project.projectRoot !== folder) throw Error('Module changed');
            const strategy = ProjectExecutionResolver.chooseRunnableStrategy(
                project,
                buildTool,
                project.strategy === 'cli' ? 0 : ConfigDiscovery.findRunnerClasses(folder).length,
            ).strategy;
            const buildInputs = [
                'pom.xml',
                'build.gradle',
                'build.gradle.kts',
                'mvnw',
                'mvnw.cmd',
                'gradlew',
                'gradlew.bat',
            ]
                .map((name) => path.join(folder, name))
                .filter((file) => fs.existsSync(file))
                .map((file) => {
                    if (
                        fs.realpathSync(file) !== file ||
                        workspace.textDocuments.some((d) => d.fileName === file && d.isDirty)
                    ) {
                        throw Error('Changed build input');
                    }
                    return [file, digest(fs.readFileSync(file, 'utf8'))];
                });
            return { folder, strategy, targets, buildInputs };
        });
    const plan = resolvePlan();
    const strategy = plan[0].strategy;
    const secretNames: string[] = binding?.secretVariables ?? [];
    if (secretNames.length && (plan.some((s) => s.strategy !== 'cli') || settings.recordRuns)) {
        await ui.showWarningMessage('Local secret bindings require standalone CLI with recording off.');
        return;
    }
    const readSecrets = async () =>
        Promise.all(secretNames.map((name) => context.secrets.get(secretKey(root, alias, name))));
    const secrets = await readSecrets();
    if (secrets.some((value) => !value)) {
        await ui.showWarningMessage('Missing local binding. Open Quality Center → Manage local secrets.');
        return;
    }
    const parents = await chooseDependencies(root);
    if (!parents) return;
    const selectedFeatures = selected.map((t) => byName.get(t.label)!);
    if (exact && (strategy !== 'cli' || tags.length || settings.karateArgs.length || settings.jvmArgs.length)) {
        await ui.showWarningMessage(
            'Choose an unfiltered CLI profile for an exact line. No broader scope was launched.',
        );
        return;
    }
    const expected = exact
        ? [exact.scenario.id]
        : selectedFeatures.flatMap((n) =>
              n.scenarios.filter((s) => !tags.length || tags.some((t) => s.tags.includes(t))).map((s) => s.id),
          );
    if (tags.length && !expected.length) {
        await ui.showWarningMessage('No static scenarios match the tag selection.');
        return;
    }
    const unresolved = !exact && selectedFeatures.some((n) => n.unresolvedOutlines.length > 0);
    const gate = policyFor(root);
    const scope = () =>
        inputScope(
            root,
            index,
            selectedFeatures.map((f) => f.file),
            facts,
        );
    const { files: inputFiles, digest: inputs } = scope();
    const contractDigest = () => (facts.selected(root) ? digest(fs.readFileSync(facts.selected(root)!, 'utf8')) : null);
    const contract = contractDigest();
    const reviewedSources = new Map(files.map((file) => [file, fs.readFileSync(file, 'utf8')]));
    const contractOperations = facts.active(files[0])?.data.operations.map((op) => op.key) ?? [];
    const runtime = digest(
        JSON.stringify([
            config,
            plan.map((p) => [p.strategy, p.buildInputs]),
            settings.karateVersion,
            process.versions.node,
        ]),
    );
    const cohort = digest(
        JSON.stringify([root, runtime, alias, environment, plan, contract, index.revision, inputs, expected]),
    );
    const confirmation = await ui.showWarningMessage(
        'Execute ' + files.length + ' feature files?',
        {
            modal: true,
            detail: [
                'Profile · ' +
                    (profile?.name ?? 'execution settings') +
                    ' · ' +
                    expected.length +
                    ' expected scenarios',
                ...parents.map((p) => 'Requires success · ' + p.profile + ' ' + p.id.slice(0, 8)),
                ...secretNames.map((n) => 'Local secret · ' + n),
                ...plan.map((step) => step.folder + ' · ' + step.strategy + ' · ' + step.targets.length + ' files'),
                (binding?.production || /^(prod|production|live)$/i.test(environment) ? 'PRODUCTION · ' : '') +
                    (environment || 'default') +
                    (binding ? ' · alias ' + alias : ''),
                'Source · ' + (chosen?.id ? 'saved run profile' : profile ? 'workspace profile' : 'execution settings'),
                tags.join(', ') || 'No tag filter',
                (profile?.parallel ?? 1) + ' threads · ' + (profile?.timeoutSeconds ?? 600) + 's',
                baseUrl
                    ? binding?.mock
                        ? binding.isolateMock
                            ? 'Private loopback session · seeded before launch and destroyed on exit'
                            : 'Mock Studio loopback'
                        : 'Base URL from ' + binding?.baseUrlVariable
                    : 'Project URL configuration',
                ...selected.map((t) => t.label + (exact ? ':' + exact.scenario.line : '')),
            ].join('\n'),
        },
        'Run',
    );
    if (!confirmation) {
        return;
    }
    const intent = { version: 1, action: 'regression.run', effect: 'execute', root, target: cohort } as const;
    const grant = await policy.approve(intent, async () => confirmation === 'Run');
    await context.workspaceState.update(profileKey, alias);
    await ui.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Karate regression', cancellable: true },
        async (progress, token) => {
            const controller = new AbortController();
            const listener = token.onCancellationRequested(() => controller.abort());
            const progressKey = 'classic.pending.' + randomUUID();
            await context.workspaceState.update(progressKey, { scope: cohort, count: files.length, time: Date.now() });
            try {
                if (token.isCancellationRequested) controller.abort();
                await submitJob(
                    root,
                    profile?.name ?? (environment || 'default'),
                    digest(JSON.stringify([cohort, files, unresolved, secretNames.length ? randomUUID() : null])),
                    controller,
                    parents,
                    (message) => progress.report({ message }),
                    async (shared, notify) => {
                        notify('Running selected files');
                        const cancellation = new vscode.CancellationTokenSource();
                        const cancel = () => cancellation.cancel();
                        shared.addEventListener('abort', cancel, { once: true });
                        if (shared.aborted) cancel();
                        let timedOut = false;
                        const timer = setTimeout(
                            () => {
                                timedOut = true;
                                cancellation.cancel();
                            },
                            (profile?.timeoutSeconds ?? 600) * 1000,
                        );
                        const valid = () =>
                            !(
                                shared.aborted ||
                                timedOut ||
                                !unchangedProfile() ||
                                JSON.stringify(resolvePlan()) !== JSON.stringify(plan) ||
                                !workspace.isTrusted ||
                                context.workspaceState.get(profileKey) !== alias ||
                                (binding?.mock &&
                                    (sessions.get(root)?.mock !== initialMock ||
                                        initialMock?.expired ||
                                        initialMock?.revision !== mockRevision)) ||
                                contractDigest() !== contract ||
                                scope().digest !== inputs ||
                                JSON.stringify(policyFor(root)) !== JSON.stringify(gate) ||
                                snapshot(facts, root).revision !== index.revision ||
                                !bound() ||
                                digest(
                                    JSON.stringify([
                                        readExecutionSettings(root),
                                        readProfiles(),
                                        profile,
                                        readCatalog(),
                                        tags,
                                        base(),
                                        initialMock?.id,
                                        mockRevision,
                                    ]),
                                ) !== config
                            );
                        let runUrl = baseUrl;
                        const launch = () =>
                            executeModules(
                                root,
                                plan,
                                {
                                    type: exact ? 'scenario' : 'features',
                                    target: exact ? files[0] : files,
                                    scenarioLine: exact?.scenario.line,
                                    workingDirectory: root,
                                    environment: environment || undefined,
                                    tags,
                                    buildTool: plan.length === 1 ? strategy : buildTool,
                                    parallel: profile?.parallel ?? 1,
                                },
                                valid,
                                async (options) => {
                                    const latest = await readSecrets();
                                    if (latest.some((v, i) => secrets[i] !== v) || !valid()) {
                                        throw Error('Binding changed');
                                    }
                                    notify(
                                        'Running ' +
                                            (Array.isArray(options.target) ? options.target.length : 1) +
                                            ' files · ' +
                                            options.buildTool,
                                    );
                                    const result = await runner.execute(
                                        options,
                                        cancellation.token,
                                        runUrl ? { 'classic.baseUrl': runUrl } : {},
                                        !!exact && exact.scenario.declaration !== exact.scenario.line,
                                        true,
                                        secretNames.length
                                            ? Object.fromEntries(secretNames.map((n, i) => [n, latest[i]]))
                                            : undefined,
                                        batch,
                                    );
                                    notify(
                                        'Observed ' + result.summary.totalScenarios + ' scenarios · ' + result.status,
                                    );
                                    return result;
                                },
                            );
                        const batch = {
                            kind: 'execution',
                            target: cohort,
                            ids: expected.length ? expected : files,
                            paths: [],
                        } as const;
                        const result = await Promise.resolve()
                            .then(() =>
                                policy.dispatch(intent, grant, async () => {
                                    if (!binding?.isolateMock) return withoutRunLogs(launch);
                                    if (!initialMock || !valid()) throw Error('Mock binding changed');
                                    return initialMock.withIsolatedSession(async (url) => {
                                        runUrl = url;
                                        return withoutRunLogs(launch);
                                    });
                                }),
                            )
                            .finally(() => {
                                clearTimeout(timer);
                                shared.removeEventListener('abort', cancel);
                                cancellation.dispose();
                            });
                        // Store only structural metadata for new selective runs. Never persist raw request or failure text here.
                        await new TestHistoryService(root).saveResult({
                            id: result.id,
                            timestamp: result.timestamp,
                            options: result.options,
                            summary: result.summary,
                            status: result.status,
                            duration: result.duration,
                            features: result.features.map((f) => ({
                                name: path.basename(f.relativePath),
                                absolutePath: f.absolutePath,
                                relativePath: f.relativePath,
                                status: f.status,
                                duration: f.duration,
                                passed: f.passed,
                                failed: f.failed,
                                skipped: f.skipped,
                                scenarios: f.scenarios.map((s) => ({
                                    name: 'Line ' + s.line,
                                    line: s.line,
                                    status: s.status,
                                    duration: s.duration,
                                    steps: s.steps.map((step) => ({
                                        keyword: '*',
                                        text: '',
                                        line: step.line,
                                        status: step.status,
                                        duration: step.duration,
                                        httpResponse: exchangeFor(step) ?? step.httpResponse,
                                    })),
                                })),
                            })),
                        });
                        const record = recordRun(
                            result,
                            cohort,
                            expected,
                            unresolved || shared.aborted || timedOut,
                            (file) => relative(path.resolve(root, file)),
                            digest,
                            profile?.warmupRequests,
                            contractOperations,
                        );
                        if (result.recording) {
                            const bundle = readRunBundle(result.recording);
                            if (bundle) {
                                record.recorder = linkRecorder(
                                    record,
                                    resolveRecordedRows(bundle, reviewedSources),
                                    (file, line) => digest(JSON.stringify([relative(path.resolve(root, file)), line])),
                                );
                            }
                        }
                        record.revision = index.revision;
                        record.contract = contract;
                        const coverage = coverageView(context, facts, root);
                        if (coverage && coverage.contract === contract) {
                            record.evidence.coverage = {
                                covered: coverage.covered,
                                total: coverage.total,
                                current: !coverage.rows.some((row) => row.state === 'stale' || row.state === 'unknown'),
                            };
                        }
                        record.inputs = inputs;
                        record.snapshot = {
                            version: 1,
                            root: index.rootId,
                            selection: digest(JSON.stringify([alias, expected.slice().sort()])),
                            runtime,
                            engine: settings.karateVersion || 'project',
                            environment: digest(environment),
                            origin: 'selective',
                            files: inputFiles,
                        };
                        let stale = true;
                        try {
                            stale = !valid();
                        } catch {
                            /* Changed or removed inputs stay incomplete */
                        }
                        await saveRun(context, root, record, gate, stale);
                        const decision = evaluate(record.evidence);
                        if (!stale && !record.incomplete && result.status !== 'error') {
                            await context.workspaceState.update(key, impactSnapshot(index, digest));
                        }
                        const message = shared.aborted
                            ? 'Cancelled'
                            : record.incomplete && result.status !== 'error'
                              ? 'Incomplete'
                              : result.status;
                        void ui
                            .showInformationMessage(
                                'Karate · ' +
                                    message +
                                    ' · ' +
                                    result.summary.totalScenarios +
                                    ' scenarios · gate ' +
                                    decision.exit,
                                'Review gate',
                            )
                            .then((choice) => {
                                if (choice === 'Review gate') void presentGate(record.evidence);
                            });
                        return !record.incomplete && result.status === 'success' && reports(record.evidence).exit === 0;
                    },
                    { priority: profile?.priority, resources: profile?.resources?.map((k) => 'resource:' + k) },
                );
            } finally {
                listener.dispose();
                await context.workspaceState.update(progressKey, undefined);
            }
        },
    );
}

export function registerClassic(context: vscode.ExtensionContext, facts: WorkspaceFactsService, runner: TestExecutor) {
    context.subscriptions.push(
        { dispose: cancelJobs },
        TestExecutor.observe((options, properties) => captureRun(context, facts, options, properties, stage => TestExecutor.traceEvidence(stage))),
    );
    const interrupted = context.workspaceState.keys().filter((key) => key.startsWith('classic.pending.'));
    if (interrupted.length) {
        void ui
            .showWarningMessage(
                interrupted.length + ' interrupted regression jobs. Review and run again explicitly.',
                'Acknowledge',
            )
            .then((choice) => {
                if (choice) {
                    for (const id of interrupted) {
                        void context.workspaceState.update(id, undefined);
                    }
                }
            });
    }
    const commands: Record<string, (root: string) => Promise<unknown>> = {
        dataStudio,
        mockStudio: mocks(context),

        runtimeSetup: (root) => setup(context, root),
        selectiveRegression: (root) => regression(context, facts, runner, root),
        qualityGates: async () => {
            const document = ui.activeTextEditor?.document;
            if (!document) {
                await ui.showInformationMessage('Open an evidence JSON file first.');
                return;
            }
            await presentGate(JSON.parse(document.getText()));
        },
    };
    function command(id: string, handler: (root: string) => Promise<unknown>) {
        context.subscriptions.push(
            vscode.commands.registerCommand(id, async () => {
                if (!workspace.isTrusted) {
                    await ui.showWarningMessage('This command requires a trusted workspace.');
                    return;
                }
                const folders = workspace.workspaceFolders;
                const folder = folders?.length === 1 ? folders[0] : await ui.showWorkspaceFolderPick();
                if (!folder || folder.uri.scheme !== 'file') {
                    return;
                }
                try {
                    await handler(folder.uri.fsPath);
                } catch {
                    await ui.showWarningMessage(
                        'Karate action stopped. Check input, saved files, runtime and Git base. For missing history choose All features.',
                    );
                }
            }),
        );
    }
    command('karate-dsl.regressionEvidence', (root) => evidenceHistory(context, root, facts, runner));
    command('karate-dsl.qualityCenter', async (root) => {
        const choice = await ui.showQuickPick(
            [
                'Quality trends',
                'Execution history',
                'Regression evidence',
                'Filter quality evidence',
                'Contract coverage',
                'Project index',
                'Compare environments',
                'Manage local secrets',
                'Execution queue',
                'Mutation evidence',
                'Run selective regression',
            ],
            {
                title: 'Quality Center · ' + path.basename(root),
            },
        );
        if (choice === 'Filter quality evidence') return evidenceHistory(context, root, facts, runner, true);
        if (choice === 'Run selective regression') return regression(context, facts, runner, root);
        if (choice === 'Mutation evidence') {
            const records = context.workspaceState
                .get<ReplayRecord[]>(mutationKey(root), [])
                .filter((r) => r.timestamp >= Date.now() - 30 * 86400000);
            if (!records.length) {
                await ui.showInformationMessage('Run workspace mutations to capture evidence.');
                return;
            }
            const selected = await ui.showQuickPick(
                records.map((r) => ({
                    label: new Date(r.timestamp).toISOString(),
                    description:
                        (r.evidence.mutations?.length ?? 0) +
                        ' mutations · ' +
                        (r.eligible ? 'baseline eligible' : 'excluded from baselines'),
                    r,
                })),
                { title: 'Workspace mutation replays · select a run to review the gate input' },
            );
            if (!selected) return;
            const input = replayGate(records, selected.r);
            const mode = await ui.showQuickPick(['Gate input', 'Recommendations', 'Decision'], {
                title: input.baseline
                    ? 'Compare previous matching workload'
                    : 'No comparable baseline · drop is unknown',
            });
            if (!mode) return;
            if (mode === 'Recommendations') {
                const rows = recommendations({
                    version: 1,
                    id: selected.r.id,
                    timestamp: selected.r.timestamp,
                    cohort: input.cohort!,
                    evidence: input,
                    incomplete: !!input.incomplete,
                    failures: [],
                });
                await show(JSON.stringify(rows, null, 2), 'json');
            } else await show(mode === 'Decision' ? reports(input).json : JSON.stringify(input, null, 2), 'json');
            return;
        }
        if (choice === 'Quality trends') {
            const file = path.join(root, '.karate-mutations', 'history.json');
            let history: unknown = [];
            if (fs.existsSync(file)) {
                if (fs.realpathSync(file) !== file || fs.statSync(file).size > 1000000) throw Error();
                history = JSON.parse(fs.readFileSync(file, 'utf8'));
            }
            const records = retain(
                context.workspaceState.get<RunRecord[]>('classic.records.1.' + digest(root), []),
                Date.now(),
                digest(root),
            );
            const html = qualityView(records, history);
            const panel = ui.createWebviewPanel('karate.classic.trends', 'Quality trends', vscode.ViewColumn.Active, {
                enableScripts: false,
                localResourceRoots: [],
            });
            panel.webview.html = html;
            return;
        }
        if (choice === 'Execution queue') return manageJobs(root);
        if (choice === 'Manage local secrets') {
            return manageSecrets(
                context,
                root,
                environments(
                    workspace.getConfiguration('karateDsl', vscode.Uri.file(root)).get('classic.environments', []),
                ).values(),
            );
        }
        if (choice === 'Compare environments') {
            const catalog = environments(
                workspace.getConfiguration('karateDsl', vscode.Uri.file(root)).get('classic.environments', []),
            );
            const rows = await Promise.all(
                [...catalog.values()].map(async (e) => {
                    const locallyBound = await Promise.all(
                        (e.secretVariables ?? []).map(async (name: string) => ({
                            name,
                            available: !!(await context.secrets.get(secretKey(root, e.alias, name))),
                        })),
                    );
                    return {
                        locallyBound,
                        alias: e.alias,
                        environment: e.environment,
                        production: e.production,
                        source: e.mock ? 'Mock Studio' : (e.baseUrlVariable ?? 'project'),
                        required: e.requiredVariables.map((name) => ({ name, available: !!process.env[name] })),
                        ready:
                            locallyBound.every((v) => v.available) &&
                            e.requiredVariables.every((name) => !!process.env[name]) &&
                            (e.mock
                                ? sessions.get(root)?.mock.expired === false
                                : !e.baseUrlVariable || !!process.env[e.baseUrlVariable]),
                    };
                }),
            );
            await show(JSON.stringify(rows, null, 2), 'json');
            return;
        }
        if (choice === 'Execution history') {
            await history(root);
        }
        if (choice === 'Regression evidence') {
            await evidenceHistory(context, root, facts, runner);
        }
        if (choice === 'Contract coverage') {
            await facts.ready;
            const coverage = coverageView(context, facts, root);
            if (!coverage) {
                await ui.showInformationMessage('Select an OpenAPI contract to inspect operation coverage.');
                return;
            }
            const op = await ui.showQuickPick(
                coverage.rows.map((row) => ({ label: row.key, description: row.state + ' · ' + row.reason })),
                { title: coverage.covered + ' / ' + coverage.total + ' operations with current evidence' },
            );
            if (!op) {
                return;
            }
            const callers = snapshot(facts, root).features.flatMap((f) =>
                f.scenarios
                    .filter((s) => s.operations.includes(op.label))
                    .map((s) => ({ label: f.file, description: 'Line ' + s.line, line: s.line })),
            );
            if (!callers.length) {
                await ui.showInformationMessage('No directly mapped scenario. Check helper and dynamic paths.');
                return;
            }
            const picked = await ui.showQuickPick(callers, { title: 'Open direct caller' });
            if (!picked) {
                return;
            }
            const file = path.resolve(root, picked.label);
            const rel = path.relative(fs.realpathSync(root), fs.realpathSync(file));
            if (path.isAbsolute(rel) || rel.startsWith('..')) {
                throw Error();
            }
            const line = picked.line - 1;
            await ui.showTextDocument(vscode.Uri.file(file), { selection: new vscode.Range(line, 0, line, 0) });
        }
        if (choice === 'Project index') {
            await facts.ready;
            await show(JSON.stringify(snapshot(facts, root), null, 2), 'json');
        }
    });
    command('karate-dsl.qualityGates', commands.qualityGates);
    command('karate-dsl.selectiveRegression', commands.selectiveRegression);
    command('karate-dsl.runtimeSetup', commands.runtimeSetup);
    command('karate-dsl.dataStudio', commands.dataStudio);
    command('karate-dsl.mockStudio', commands.mockStudio);
    command('karate-dsl.maintenanceStudio', (root) => maintenance(context, root, facts));
    command('karate-dsl.recoverMaintenance', (root) => recover(context, root));
}

import { LocalMock, MockChoiceRequired, mockRoutes, renderMock } from './LocalMock';
import { VariantRequired, synthetic, pairwise, partitions, karateExamples, dataset, datasetPlan } from '../core/Data';
import { load, JSON_SCHEMA } from 'js-yaml';

function activeInput() {
    const document = ui.activeTextEditor?.document;
    if (!document || document.getText().length > 1000000) {
        throw Error();
    }
    return load(document.getText(), { schema: JSON_SCHEMA });
}
async function dataStudio() {
    const model = activeInput() as Parameters<typeof synthetic>[0] & {
        factors?: Parameters<typeof pairwise>[0];
        exclude?: Parameters<typeof pairwise>[1];
        cap?: number;
    };
    if (model.factors) {
        const result = pairwise(model.factors, model.exclude, model.cap);
        await show(JSON.stringify(result, null, 2), 'json');
        if (
            result.rows.length &&
            (await ui.showQuickPick(['Preview Karate Examples', 'Keep report only'])) === 'Preview Karate Examples'
        ) {
            await show(karateExamples(result.rows), 'karate-dsl');
        }
        return;
    }
    async function preview(build: (choices: Map<string,number>) => unknown) {
        const choices = new Map<string,number>();
        for (;;) {
            try {
                await show(JSON.stringify(build(choices),null,2),'json');
                return;
            } catch (error) {
                if (!(error instanceof VariantRequired) || choices.has(error.field)) throw error;
                const variant = await ui.showQuickPick(
                    error.options.map((s,i) => ({
                        label: 'Variant ' + (i+1),
                        description: Array.isArray(s.type) ? s.type.join(' or ') : (s.type ?? s.$ref ?? 'schema'),
                        i,
                    })),
                    { title: 'Select a schema branch for ' + error.field },
                );
                if (!variant) return;
                choices.set(error.field,variant.i);
            }
        }
    }
    const mode = await ui.showQuickPick(['Valid example', 'Boundary and negative cases', 'Plan a dataset']);
    if (!mode) return;
    if (mode === 'Plan a dataset') {
        const request = await ui.showInputBox({
            prompt: 'Describe the count and optional seed',
            value: 'Generate 10 valid records with seed 42',
            validateInput: (v) => {
                try {
                    datasetPlan(v);
                    return undefined;
                } catch {
                    return 'Use 1–100 rows and an optional seed, e.g. 8 rows seed 42';
                }
            },
        });
        if (!request) return;
        const plan = datasetPlan(request);
        if (
            (await ui.showInformationMessage(
                'Preview ' + plan.count + ' validated rows starting at seed ' + plan.seed + '?',
                { modal: true, detail: 'Each row increments the seed. Values may repeat. No files are changed.' },
                'Preview',
            )) === 'Preview'
        ) {
            await preview(choices => dataset(model, request, choices));
        }
        return;
    }
    const seed = await ui.showInputBox({
        prompt: 'Synthetic dataset seed',
        value: '42',
        validateInput: (v) => (/^\d+$/.test(v) ? undefined : 'Enter a number'),
    });
    if (seed !== undefined) {
        if (mode === 'Valid example') {
            await preview(choices => synthetic(model, Number(seed), model, choices));
            return;
        }
        const precision = await ui.showInputBox({
            prompt: 'Number of decimal places (0–8)',
            value: '2',
            validateInput: (v) => (/^[0-8]$/.test(v) ? undefined : 'Choose 0–8'),
        });
        if (precision !== undefined) {
            await preview(choices => partitions(model, Number(seed), Number(precision), choices));
        }
    }
}

const sessions = new Map<string, { mock: LocalMock; url: string }>();
function mocks(context: vscode.ExtensionContext) {
    context.subscriptions.push({
        dispose() {
            for (const session of sessions.values()) {
                session.mock.dispose();
            }
        },
    });
    return async (root: string) => {
        if (sessions.get(root)?.mock.expired) {
            sessions.delete(root);
        }
        const current = sessions.get(root);
        if (!current) {
            const spec = activeInput() as Parameters<typeof mockRoutes>[0];
            const choices = new Map<string,number>();
            let routes: ReturnType<typeof mockRoutes>;
            for (;;) {
                try {
                    routes = mockRoutes(spec,choices);
                    break;
                } catch (error) {
                    if (!(error instanceof MockChoiceRequired) || choices.has(error.id)) throw error;
                    const choice = await ui.showQuickPick(error.labels.map((label,i)=>({label,i})), {title:error.message});
                    if (!choice) return;
                    choices.set(error.id,choice.i);
                }
            }
            const ok = await ui.showWarningMessage(
                'Start an isolated loopback mock for 30 minutes?',
                { modal: true, detail: [root, ...routes.map((r) => r.key + ' → ' + r.code + ' · ' + r.outputType)].join('\n') },
                'Start',
                'Preview Karate feature',
            );
            if (ok === 'Preview Karate feature') {
                await show(renderMock(routes), 'karate-dsl');
                return;
            }
            if (!ok || sessions.has(root)) {
                return;
            }
            const port = await ui.showInputBox({
                prompt: 'Loopback port · use 0 for automatic allocation',
                value: '0',
                validateInput: (v) => (/^\d+$/.test(v) && Number(v) <= 65535 ? undefined : 'Invalid port'),
            });
            if (port === undefined || sessions.has(root)) {
                return;
            }
            const mock = new LocalMock(routes);
            const start = async (portNumber: number, approved: boolean) => {
                const intent = {
                    version: 1,
                    action: 'mock.start',
                    effect: 'execute',
                    root,
                    target: digest(JSON.stringify([portNumber, routes])),
                } as const;
                const grant = await policy.approve(intent, async () => approved);
                return policy.dispatch(intent, grant, () => mock.start(portNumber));
            };
            let url: string;
            try {
                url = await start(Number(port), ok === 'Start');
            } catch (error) {
                if (
                    (error as NodeJS.ErrnoException).code !== 'EADDRINUSE' ||
                    !(await ui.showWarningMessage(
                        'Port in use. Leave the existing process running and choose another port?',
                        'Allocate port',
                    ))
                ) {
                    return;
                }
                url = await start(0, true);
            }
            if (sessions.has(root)) {
                mock.dispose();
                return;
            }
            if (!(await mock.healthy()) || sessions.has(root)) {
                mock.dispose();
                return;
            }
            sessions.set(root, { mock, url });
            await ui.showInformationMessage('Mock listening on ' + url + ' · reopen Mock Studio to stop or reset');
            return;
        }
        const action = await ui.showQuickPick(
            [
                'Stop',
                'Health check',
                'Reset',
                'Inject fault',
                'Copy URL',
                'Seed from active JSON',
                'Snapshot synthetic state',
                'Request history',
            ],
            {
                title:
                    current.url +
                    ' · ' +
                    (current.mock.pendingFaults.map((f) => f.route + ' #' + f.ordinal + ' ' + f.action).join(', ') ||
                        'No fault'),
            },
        );
        if (action === 'Health check') {
            await ui.showInformationMessage(
                'Mock ' + current.mock.id + ' · ' + ((await current.mock.healthy()) ? 'healthy' : 'unavailable'),
            );
        }
        if (action === 'Request history') await show(JSON.stringify(current.mock.history, null, 2), 'json');
        if (action === 'Seed from active JSON') {
            current.mock.seedState(activeInput() as Record<string, unknown>);
        }
        if (action === 'Snapshot synthetic state') {
            await show(JSON.stringify(current.mock.snapshot(), null, 2), 'json');
        }
        if (action === 'Stop') {
            current.mock.dispose();
            sessions.delete(root);
        }
        if (action === 'Reset') {
            current.mock.reset();
        }
        if (action === 'Copy URL') {
            await vscode.env.clipboard.writeText(current.url);
        }
        if (action === 'Inject fault') {
            const route = await ui.showQuickPick(current.mock.routes.map((r) => r.key));
            if (!route) {
                return;
            }
            const fault = await ui.showQuickPick(['429', '503', 'delay', 'disconnect', 'malformed'] as const);
            if (!fault) {
                return;
            }
            const ordinal = await ui.showInputBox({ prompt: 'Matching request number from now', value: '2' });
            if (!ordinal) {
                return;
            }
            current.mock.inject({
                route,
                ordinal: Number(ordinal),
                action: fault as import('./LocalMock').Fault['action'],
            });
        }
    };
}

import { dataFlow } from '../core/DataFlow';
import { duplicateBlocks } from '../core/DuplicateScanner';
import { proposals, rewrite, loadScripts, compareTransform } from '../core/Maintenance';
async function maintenance(context: vscode.ExtensionContext, root: string, facts: WorkspaceFactsService) {
    const doc = ui.activeTextEditor?.document;
    if (
        !doc ||
        doc.isDirty ||
        doc.uri.scheme !== 'file' ||
        !doc.fileName.endsWith('.feature') ||
        workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath !== root
    ) {
        throw Error();
    }
    const source = doc.getText(),
        version = doc.version;
    const stem = path.basename(doc.fileName, '.feature');
    let availableStem = stem;
    for (
        let i = 2;
        ['-data.xml', '-data.json', '-setup.feature'].some((suffix) => {
            const file = path.join(path.dirname(doc.fileName), availableStem + suffix);
            return fs.existsSync(file) || workspace.textDocuments.some((d) => d.fileName === file);
        });
        i++
    ) {
        if (i > 1000) throw Error('No free target');
        availableStem = stem + '-' + i;
    }
    const choices = proposals(source, availableStem).map((p) => ({
        label: {
            data: 'Extract JSON',
            xml: 'Extract XML',
            examples: 'Extract repeated Examples tables',
            request: 'Extract repeated GET and two response bindings',
            helper: 'Extract identical setup',
            parameterized: 'Extract parameterized setup',
        }[p.kind],
        description: 'Lines ' + p.replacements.map((r) => r.line).join(', '),
        proposal: p,
    }));
    const choice = await ui.showQuickPick(
        [
            { label: 'Find repeated setup', description: 'Exact and approximate matches in this project', proposal: undefined },
            { label: 'Trace data dependencies', description: 'Source references only', proposal: undefined },
            { label: 'Export loopback load scripts', description: 'k6 and Gatling', proposal: undefined },
            ...choices,
        ],
        { title: 'Maintenance Studio · ' + choices.length + ' repeated literal groups' },
    );
    if (!choice) {
        return;
    }
    if (!choice.proposal) {
        if (choice.label.startsWith('Trace') || choice.label === 'Find repeated setup') {
            await facts.ready;
            const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');
            const scoped = [...facts.index.units.values()].filter(
                (u) => facts.index.roots.get(u.file) === root && u.file.endsWith('.feature'),
            );
            if (doc.version !== version || !scoped.some((u) => u.file === doc.fileName && u.source === source)) {
                throw Error('Index changed');
            }
            if (choice.label === 'Find repeated setup') {
                const groups = duplicateBlocks(scoped.map(u => ({file: relative(u.file), source: u.source})));
                return show(JSON.stringify({ partial: facts.incomplete, ...groups }, null, 2), 'json');
            }
            const units = scoped.map((u) => ({
                file: relative(u.file),
                source: u.source,
                links: u.links.map((link) => {
                    const targets = facts.index.resolve(link);
                    return {
                        line: link.line + 1,
                        target: targets.length === 1 ? relative(targets[0]) : undefined,
                        tag: link.tag,
                    };
                }),
            }));
            const fixtures = [...facts.index.roots]
                .filter(([file, folder]) => folder === root && /\.(?:csv|json|xml)$/i.test(file))
                .map(([file]) => relative(file));
            await show(
                JSON.stringify(
                    { ...dataFlow(relative(doc.fileName), units, fixtures), partialIndex: facts.incomplete },
                    null,
                    2,
                ),
                'json',
            );
            return;
        }
        const { omitted, requests, k6, gatling, instructions } = loadScripts(source);
        await show(
            JSON.stringify(
                { complete: requests.length > 0 && !omitted.length, omitted, requests, instructions },
                null,
                2,
            ),
            'json',
        );
        if (requests.length) {
            await show(k6, 'javascript');
            await show(gatling, 'java');
        }
        return;
    }
    const proposal = choice.proposal;
    const name =
        availableStem +
        (proposal.kind === 'data' || proposal.kind === 'examples'
            ? '-data.json'
            : proposal.kind === 'xml'
              ? '-data.xml'
              : '-setup.feature');
    const target = vscode.Uri.file(path.join(path.dirname(doc.fileName), name));
    const updated = rewrite(source, proposal);
    const review = compareTransform(source, updated, proposal);
    if (!review.equivalent) throw Error('Changed control flow');
    const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');
    const group = prepare([
        { path: relative(target.fsPath), before: null, after: proposal.content },
        { path: relative(doc.fileName), before: source, after: updated },
    ]);
    await facts.ready;
    const index = snapshot(facts, root);
    const original = index.features.find((f) => f.file === relative(doc.fileName));
    if (facts.incomplete || !original || original.digest !== digest(source)) throw Error('Snapshot unavailable');
    const callers = impacted(index.features, [], [original.file]);
    const affected = new Set(callers.map((c) => c.file));
    const ids = index.features.filter((f) => affected.has(f.file)).flatMap((f) => f.scenarios.map((s) => s.id));
    const preview = patchPreview(index.rootId, index.revision, group, ids, digest);
    const references = () => inputScope(root, index, [original.file, ...affected], facts).digest;
    const inputs = references();
    const valid = () => {
        const real = fs.realpathSync(doc.fileName);
        const relative = path.relative(fs.realpathSync(root), real);
        return (
            workspace.isTrusted &&
            !doc.isClosed &&
            !doc.isDirty &&
            doc.version === version &&
            !facts.incomplete &&
            snapshot(facts, root).revision === preview.revision &&
            references() === inputs &&
            real === doc.fileName &&
            !relative.startsWith('..') &&
            !path.isAbsolute(relative) &&
            fs.readFileSync(real, 'utf8') === source &&
            !fs.lstatSync(target.fsPath, { throwIfNoEntry: false }) &&
            !workspace.textDocuments.some((d) => d.uri.toString() === target.toString())
        );
    };
    if (!valid()) {
        throw Error();
    }
    const after = await workspace.openTextDocument({ content: updated, language: doc.languageId });
    await vscode.commands.executeCommand('vscode.diff', doc.uri, after.uri, 'Review ' + stem + ' · ' + name);
    const ok = await ui.showWarningMessage(
        'Create ' + name + ' and update ' + path.basename(doc.fileName) + '?',
        {
            modal: true,
            detail:
                preview.scenarios.length +
                ' potentially affected scenarios in ' +
                callers.length +
                ' runnable files · group ' +
                preview.group.slice(-12) +
                '\n' +
                review.scenarios +
                ' scenarios · ' +
                review.requests +
                ' requests · ' +
                review.assertions +
                ' assertions unchanged\n' +
                proposal.content,
        },
        'Apply',
    );
    if (!ok) {
        return;
    }
    if (!valid() || after.getText() !== updated) {
        const retry = await ui.showWarningMessage('Preview expired. Save changes before rebuilding.', 'Rebuild preview');
        if (retry && !doc.isDirty && !doc.isClosed) {
            await ui.showTextDocument(doc);
            await maintenance(context,root,facts);
        }
        return;
    }
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(target, { overwrite: false, ignoreIfExists: false });
    edit.insert(target, new vscode.Position(0, 0), proposal.content);
    edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(source.length)), updated);
    const intent = {
        version: 1,
        action: 'maintenance.apply',
        effect: 'apply',
        root,
        target: digest(JSON.stringify([preview, inputs])),
    } as const;
    const grant = await policy.approve(intent, async () => ok === 'Apply');
    await policy.dispatch(intent, grant, () =>
        resources.use(
            {
                kind: 'edit',
                target: intent.target,
                ids: preview.scenarios.length ? preview.scenarios : [intent.target],
                paths: group.files.map((f) => f.path),
            },
            () => applyGroup(context, root, group, () => valid() && after.getText() === updated, edit, preview),
        ),
    );
}
