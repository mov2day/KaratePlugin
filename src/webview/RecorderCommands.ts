import { digest } from '../services/language/Contracts';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ScenarioResult, TestExecutionResult } from '../types';
import { logger } from '../utils/logger';
import { CiFailureExtractor } from '../services/ci/CiFailureExtractor';
import { GitHubActionsClient } from '../services/ci/GitHubActionsClient';
import { ConfigDiscovery } from '../services/execution/ConfigDiscovery';
import { KarateCliExecutor } from '../services/execution/KarateCliExecutor';
import { readExecutionSettings } from '../services/execution/ExecutionSettings';
import { runtimeCoverage, serviceBase, gapDraft } from '../services/recorder/RuntimeCoverage';
import { mockFromRun } from '../services/recorder/MockFromRun';
import { parseRunBundle, passRateLabel, readRunBundle } from '../services/recorder/RunBundle';
import { compareRuns, comparisonMarkdown } from '../services/recorder/RunDiff';
import { RECORDING_KARATE_VERSION, shouldOfferRecording } from '../services/recorder/RecordingOffer';
import { RUN_BUNDLE_FILE, karateSupportsRecorder, recorderBootDirectory, recorderHostDirectory, unsupportedKarateReason } from '../services/recorder/RunRecorder';
import { RunInspectorPanel } from './RunInspectorPanel';

const DISMISSED_KEY = 'karateDsl.recording.offerDismissed';
const STORED = 'Recordings hold requests and responses and stay on your machine; secret-looking values are masked, but not every secret can be recognised.';
const GITHUB_TOKEN_KEY = 'karateDsl.github.token';

/** The flight recorder's commands: set up, inspect, compare, mock, and recordings from CI. */
export class RecorderCommands implements vscode.Disposable {
    readonly inspector = new RunInspectorPanel();
    private offered = false;
    private readonly subscriptions: vscode.Disposable[] = [this.inspector];

    constructor(private readonly context: vscode.ExtensionContext) {
        const command = (id: string, run: (arg?: unknown) => Promise<unknown>): vscode.Disposable =>
            vscode.commands.registerCommand(id, async (arg?: unknown) => {
                try { await run(arg); } catch (error) {
                    logger.error(`${id} failed`, error as Error);
                    vscode.window.showErrorMessage((error as Error).message);
                }
            });
        this.subscriptions.push(
            command('karate-dsl.openRunInspector', arg => this.inspector.show(typeof arg === 'string' ? arg : undefined)),
            // The result lens above a Scenario.
            vscode.commands.registerCommand('karate-dsl.showScenarioDetails', (scenario?: ScenarioResult, recording?: string, file?: string) =>
                this.showScenario(scenario, recording, file)),
            command('karate-dsl.enableRunRecording', () => this.enableRecording()),
            // Internal: lets Test Explorer runs make the same offer.
            command('karate-dsl.offerRecording', async result => this.offerAfterRun(result as TestExecutionResult)),
            command('karate-dsl.browseRecordedRuns', async () => {
                const picked = await this.pickRun('Select a recorded run to inspect');
                if (picked) { await this.inspector.show(picked); }
            }),
            command('karate-dsl.openRecordingFile', async () => {
                const picked = await vscode.window.showOpenDialog({ title: 'Open a run recording', filters: { 'Run recording': ['json'] }, canSelectMany: false });
                if (picked?.[0]) { await this.inspector.show(picked[0].fsPath); }
            }),
            command('karate-dsl.runtimeCoverage', () => this.checkCoverage()),
            command('karate-dsl.createMockFromRun', () => this.createMock()),
            command('karate-dsl.compareRecordedRuns', () => this.compare()),
            command('karate-dsl.openCiRecording', () => this.openCiRecording()),
            command('karate-dsl.exportRecorderForCi', () => this.exportForCi())
        );
    }

    private async showScenario(scenario?: ScenarioResult, recording?: string, file?: string): Promise<void> {
        if (!scenario) { return; }
        if (recording && fs.existsSync(recording)) {
            await this.inspector.show(recording, { file, line: scenario.line, name: scenario.name });
            return;
        }
        const runs = 'Open Runs';
        const summary = `${scenario.name}: ${scenario.status} in ${(scenario.duration / 1000).toFixed(2)}s`;
        const message = scenario.error ? `${summary}. ${scenario.error.split(/\r?\n/)[0].slice(0, 300)}` : summary;
        const show = scenario.status === 'failed' ? vscode.window.showErrorMessage : vscode.window.showInformationMessage;
        if (await show(message, runs) === runs) { await vscode.commands.executeCommand('karate-dsl.showExecutionReport'); }
    }

    /** After a failed run that was not recorded, offers to set recording up, once per window. */
    async offerAfterRun(result: TestExecutionResult): Promise<void> {
        const target = Array.isArray(result.options.target) ? result.options.target[0] : result.options.target;
        const scope = target ? vscode.Uri.file(target.replace(/:(\d+)$/, '')) : vscode.workspace.workspaceFolders?.[0]?.uri;
        const chosen = vscode.workspace.getConfiguration('karateDsl.execution', scope).inspect<boolean>('recordRuns');
        if (!shouldOfferRecording({
            status: result.status, notSetUp: !!result.recordingNotSetUp,
            turnedOff: [chosen?.globalValue, chosen?.workspaceValue, chosen?.workspaceFolderValue].includes(false),
            dismissed: this.context.globalState.get<boolean>(DISMISSED_KEY, false), offeredThisSession: this.offered
        })) { return; }
        this.offered = true;
        const setUp = 'Set up recording';
        const never = "Don't ask again";
        const choice = await vscode.window.showInformationMessage(
            `See the request, response and variables behind a failure like this: turn on run recording. ${STORED}`, setUp, 'Not now', never);
        if (choice === never) { await this.context.globalState.update(DISMISSED_KEY, true); }
        if (choice === setUp) { await this.enableRecording(); }
    }

    /** Opting in: turns recording on for a folder, switching it to Karate 2.1 only when its runs could not be recorded. */
    private async enableRecording(): Promise<void> {
        const folder = vscode.window.activeTextEditor && vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri)
            || vscode.workspace.workspaceFolders?.[0];
        if (!folder) { vscode.window.showWarningMessage('Open a workspace folder first.'); return; }
        const config = vscode.workspace.getConfiguration('karateDsl.execution', folder.uri);
        const settings = readExecutionSettings(folder.uri.fsPath);
        const turnOn = async (note = ''): Promise<void> => {
            await config.update('recordRuns', true, vscode.ConfigurationTarget.WorkspaceFolder);
            void vscode.window.showInformationMessage(`Run recording is on for "${folder.name}". ${note}${STORED}`);
        };
        // A build file alone is not enough: without a Java runner, runs fall back to the standalone jar.
        if (['pom.xml', 'build.gradle', 'build.gradle.kts'].some(f => fs.existsSync(path.join(folder.uri.fsPath, f)))
            && settings.defaultBuildTool !== 'cli' && ConfigDiscovery.findRunnerClasses(folder.uri.fsPath).length > 0) {
            await turnOn('Maven and Gradle runs are recorded when the project itself uses Karate 2.1 or newer. ');
            return;
        }
        const jar = KarateCliExecutor.resolveJar(this.context.extensionPath, settings, folder.uri.fsPath);
        if (karateSupportsRecorder(jar.version)) {
            await turnOn();
            return;
        }
        if (settings.jarPath.trim()) {
            vscode.window.showWarningMessage(`Recording was not set up: ${unsupportedKarateReason(jar.version, jar.jarPath)}. karateDsl.execution.jarPath takes priority: point it at a Karate 2.1 or newer jar, or clear it.`);
            return;
        }
        const java = await KarateCliExecutor.javaMajorVersion();
        if (java === undefined || java < 21) {
            vscode.window.showWarningMessage(`Run recording uses Karate ${RECORDING_KARATE_VERSION}, which needs Java 21 or newer${java ? ` (found Java ${java})` : ''}.`);
            return;
        }
        const use = `Use Karate ${RECORDING_KARATE_VERSION} and record`;
        const choice = await vscode.window.showInformationMessage(
            `Turn on run recording for "${folder.name}" with Karate ${RECORDING_KARATE_VERSION}?`,
            { modal: true, detail: `${STORED}\n\nThis sets karateDsl.execution.karateVersion and recordRuns for this folder. Some Karate 1.x features need changes (see "Karate: Migrate Feature to v2"). Clear the settings to go back.` },
            use);
        if (choice !== use) { return; }
        const previous = config.inspect<string>('karateVersion')?.workspaceFolderValue;
        await config.update('karateVersion', RECORDING_KARATE_VERSION, vscode.ConfigurationTarget.WorkspaceFolder);
        try {
            await KarateCliExecutor.ensureKarateJar(this.context.extensionPath, undefined, folder.uri.fsPath);
        } catch (error) {
            // No jar, no switch: leave the folder as it was.
            await config.update('karateVersion', previous, vscode.ConfigurationTarget.WorkspaceFolder);
            throw error;
        }
        await turnOn('Run your tests again, then use "Karate: Inspect Last Run". ');
    }

    private async pickRun(placeHolder: string, exclude?: string): Promise<string | undefined> {
        const runs = (await RunInspectorPanel.findBundles()).filter(r => r.path !== exclude).slice(0, 50);
        if (!runs.length) {
            vscode.window.showInformationMessage(exclude ? 'There is no other recorded run.' : 'No recorded runs yet.');
            return undefined;
        }
        const items = runs.map(run => {
            const bundle = readRunBundle(run.path);
            const s = bundle?.summary;
            return {
                label: new Date(run.modified).toLocaleString(),
                description: s ? `${s.scenariosPassed} passed, ${s.scenariosFailed} failed (${passRateLabel(s.scenariosPassed, s.scenariosFailed)})${bundle!.env ? ` · ${bundle!.env}` : ''}` : 'unreadable',
                detail: bundle?.runtimes.filter(r => !r.called).slice(0, 3).map(r => `${path.basename(r.file)} ${r.name}`).join(', '),
                run: run.path
            };
        });
        return (await vscode.window.showQuickPick(items, { placeHolder, matchOnDetail: true }))?.run;
    }

    private async checkCoverage(): Promise<void> {
        const file = await this.pickRun('Select the recording to check against OpenAPI');
        if (!file) { return; }
        const bundle = readRunBundle(file);
        if (!bundle) { throw new Error('Cannot read this recording.'); }
        const selected = await vscode.window.showOpenDialog({
            title: 'Select an OpenAPI 3 document', filters: { OpenAPI: ['json', 'yaml', 'yml'] }, canSelectMany: false
        });
        if (!selected?.length) { return; }
        const input = await vscode.window.showInputBox({
            title: 'Service base URL used in this run', placeHolder: 'https://api.example.org/v1',
            prompt: 'Include any prefix before the OpenAPI paths. Omit credentials and query parameters.',
            validateInput: value => {
                try { serviceBase(value); return undefined; }
                catch { return 'Enter an HTTP(S) origin with an optional path prefix.'; }
            }
        });
        if (!input) { return; }
        const source = await vscode.workspace.fs.readFile(selected[0]);
        let result;
        try {
            result = runtimeCoverage(Buffer.from(source).toString('utf8'), bundle, serviceBase(input));
        } catch {
            throw new Error('Use an OpenAPI 3.0 or 3.1 file with inline paths and simple whole-segment parameters.');
        }
        const key = 'karate.evidence:' + selected[0].fsPath;
        const id = Object.values(result.evidence)[0]?.recordingId;
        if (id) {
            const legacy = digest(JSON.stringify(bundle));
            const binding = 'karate.recordingEvidence:v2:' + id;
            const original = this.context.workspaceState.get<typeof result.evidence>(binding)
                ?? this.context.workspaceState.get<typeof result.evidence>(key + ':' + id)
                ?? this.context.workspaceState.get<typeof result.evidence>('karate.recordingEvidence:' + legacy)
                ?? this.context.workspaceState.get<typeof result.evidence>(key + ':' + legacy);
            if (!original) {await this.context.workspaceState.update(binding, result.evidence);}
            else {
                for (const [operation, evidence] of Object.entries(result.evidence)) {
                    const prior = original[operation];
                    if (!prior) {evidence.evidenceStatus = 'unknown';}
                    else if (prior.operationFingerprint !== evidence.operationFingerprint) {
                        result.evidence[operation] = { ...prior, evidenceStatus: 'stale' };
                    }
                }
            }
        }
        if (Object.keys(result.evidence).length) {await this.context.workspaceState.update(key, result.evidence);}
        result.report += '\n\n## Contract evaluation (this recording only)\n\n' +
            Object.entries(result.evidence).map(([key,e])=>'    '+key+' — '+e.evidenceStatus).join('\n') +
            '\n\nFreshness is relative to the selected spec at evaluation. It does not establish the contract used during execution.';
        const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: result.report });
        await vscode.window.showTextDocument(doc, { preview: false });
        if (!result.gaps.length) { return; }
        const action = 'Draft missing scenarios';
        const choice = await vscode.window.showInformationMessage('Review unobserved operations in this run.', action);
        if (choice !== action) { return; }
        const picked = await vscode.window.showQuickPick(result.gaps.map(op => ({
            label: op.method + ' ' + op.route, op
        })), { canPickMany: true, placeHolder: 'Select operations for an ignored draft' });
        if (!picked?.length) { return; }
        const content = gapDraft(picked.map(item => item.op));
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'karate-dsl', content }));
    }

    private async createMock(): Promise<void> {
        const file = await this.pickRun('Select the run to turn into a mock');
        const bundle = file ? readRunBundle(file) : undefined;
        if (!bundle) { return; }
        const mock = mockFromRun(bundle);
        if (!mock.routes) { vscode.window.showWarningMessage('This run recorded no responses that can be mocked.'); return; }
        const document = await vscode.workspace.openTextDocument({ content: mock.feature, language: 'karate-dsl' });
        await vscode.window.showTextDocument(document);
        const notes = [mock.skipped.length ? `${mock.skipped.length} request(s) left out` : '', mock.masked ? 'some values are masked' : ''].filter(Boolean);
        vscode.window.showInformationMessage(`Mock with ${mock.routes} route(s)${notes.length ? `; ${notes.join(', ')}` : ''}. Review and save it, then run it with "karate mock -m <file>".`);
    }

    private async compare(): Promise<void> {
        const baseline = await this.pickRun('Baseline run (the behaviour you trust)');
        if (!baseline) { return; }
        const candidate = await this.pickRun('Candidate run (what you are checking)', baseline);
        if (!candidate) { return; }
        const before = readRunBundle(baseline);
        const after = readRunBundle(candidate);
        if (!before || !after) { vscode.window.showErrorMessage('One of these recordings could not be read.'); return; }
        const report = comparisonMarkdown(compareRuns(before, after), {
            baseline: `${new Date(before.startedAt).toLocaleString()} ${before.env}`.trim(),
            candidate: `${new Date(after.startedAt).toLocaleString()} ${after.env}`.trim()
        });
        const document = await vscode.workspace.openTextDocument({ content: report, language: 'markdown' });
        await vscode.window.showTextDocument(document);
    }

    private async openCiRecording(): Promise<void> {
        const config = vscode.workspace.getConfiguration('karateDsl');
        const owner = config.get<string>('ciRepair.github.owner', '').trim();
        const repo = config.get<string>('ciRepair.github.repo', '').trim();
        const token = await this.context.secrets.get(GITHUB_TOKEN_KEY);
        if (!owner || !repo || !token) {
            vscode.window.showWarningMessage('Set karateDsl.ciRepair.github.owner and .repo, and run "Karate: Set GitHub Token". Or download the artifact yourself and use "Karate: Open Run Recording File".');
            return;
        }
        const client = new GitHubActionsClient(token);
        const runs = await client.listFailedRuns({
            owner, repo,
            workflow: config.get<string>('ciRepair.github.workflow', '').trim() || undefined,
            branch: config.get<string>('ciRepair.github.branch', 'main').trim() || undefined,
            lookbackMinutes: 7 * 24 * 60
        });
        if (!runs.length) { vscode.window.showInformationMessage('No failed workflow runs in the last 7 days.'); return; }
        const run = await vscode.window.showQuickPick(
            runs.map(r => ({ label: r.display_title || r.name || String(r.id), description: `${r.head_branch ?? ''} ${r.updated_at ?? ''}`.trim(), id: r.id })),
            { placeHolder: 'Failed workflow run' });
        if (!run) { return; }
        const saved = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Looking for run recordings in the artifacts…' }, async () => {
            const files: string[] = [];
            const extractor = new CiFailureExtractor();
            for (const artifact of await client.listRunArtifacts(owner, repo, run.id)) {
                const entries = extractor.zipEntries(await client.downloadArtifactArchive(owner, repo, artifact.id), RUN_BUNDLE_FILE);
                for (const entry of entries) {
                    if (!parseRunBundle(entry.text)) { continue; }
                    const target = path.join(this.context.globalStorageUri.fsPath, 'ci-recordings', String(run.id), `${artifact.id}-${files.length}`, RUN_BUNDLE_FILE);
                    fs.mkdirSync(path.dirname(target), { recursive: true });
                    fs.writeFileSync(target, entry.text);
                    files.push(target);
                }
            }
            return files;
        });
        if (!saved.length) {
            vscode.window.showInformationMessage('That run uploaded no recording. "Karate: Export Recorder for CI" sets one up.');
            return;
        }
        const file = saved.length === 1 ? saved[0] : (await vscode.window.showQuickPick(
            saved.map(f => { const s = readRunBundle(f)!.summary; return { label: `${s.scenariosPassed} passed, ${s.scenariosFailed} failed`, file: f }; }),
            { placeHolder: 'Recording' }))?.file;
        if (file) { await this.inspector.show(file); }
    }

    /** Copies the recorder classes into the repository, with the steps that record a run on a CI runner. */
    private async exportForCi(): Promise<void> {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) { vscode.window.showWarningMessage('Open a workspace folder first.'); return; }
        const target = path.join(folder.uri.fsPath, '.karate-recorder');
        const go = 'Add files';
        const choice = await vscode.window.showInformationMessage('Add the run recorder to this repository for CI?',
            { modal: true, detail: `Writes compiled Java classes and instructions to ${target}. Recordings uploaded from CI contain request and response data; secret-looking values are masked, but review who can read your artifacts.` }, go);
        if (choice !== go) { return; }
        const host = recorderHostDirectory(this.context.extensionPath);
        fs.mkdirSync(path.join(target, 'host'), { recursive: true });
        for (const name of fs.readdirSync(host).filter(f => /^(?:KarateRecorder|KarateWorkbenchHost\$Json)/.test(f))) {
            fs.copyFileSync(path.join(host, name), path.join(target, 'host', name));
        }
        fs.cpSync(recorderBootDirectory(this.context.extensionPath), path.join(target, 'boot'), { recursive: true });
        const readme = path.join(target, 'README.md');
        fs.writeFileSync(readme, ciReadme());
        await vscode.window.showTextDocument(vscode.Uri.file(readme));
    }

    dispose(): void {
        this.subscriptions.forEach(s => s.dispose());
    }
}

export function ciReadme(): string {
    return `# Karate run recorder for CI

Compiled recorder classes from the Karate extension (Java 21+, Karate 2.1+). Secret-looking values are masked before
anything is written, but a recording still holds request and response data: check who can read your artifacts.

## GitHub Actions with the standalone jar

\`\`\`yaml
- name: Run Karate
  run: |
    java -DkarateRecorder.out=target/karate-recording/run-bundle.json \\
      -cp karate.jar:.karate-recorder/host com.intuit.karate.Main \\
      --listener KarateRecorderListener src/test
- name: Upload the run recording
  if: always()
  uses: actions/upload-artifact@v4
  with:
    name: karate-recording
    path: target/karate-recording/run-bundle.json
\`\`\`

## Maven

\`\`\`bash
mvn test -Dmaven.test.additionalClasspath=$PWD/.karate-recorder/boot,$PWD/.karate-recorder/host -DkarateRecorder.out=$PWD/target/karate-recording/run-bundle.json
\`\`\`

If your project already has a \`karate-boot.js\`, add \`boot.ext('flightrecorder');\` to it.

## Gradle

Add to the test task, then upload the same file:

\`\`\`groovy
test {
    classpath += files("$rootDir/.karate-recorder/boot", "$rootDir/.karate-recorder/host")
    systemProperty 'karateRecorder.out', "$buildDir/karate-recording/run-bundle.json"
}
\`\`\`

Open a failed run in the editor with **Karate: Open Recording from GitHub Actions**.
`;
}
