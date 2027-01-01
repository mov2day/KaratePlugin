import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Profile, profiles } from '../core/Profile';
import { ActionPolicy } from '../core/ActionPolicy';
import { digest } from './language/Contracts';
import { WorkspaceEntityStore, WORKSPACE_SCHEMA_VERSION } from './workspace/WorkspaceEntityStore';
import { readExecutionSettings } from './execution/ExecutionSettings';
import type { TestExecutionOptions } from '../types';

// Discovery must not initialize or migrate a project merely to populate a picker.
export function legacyProfiles(root: string, runner: Profile['runner']) {
    const store = path.join(root, WorkspaceEntityStore.DIRECTORY);
    const dir = path.join(store, 'run-profiles');
    const manifest = path.join(store, 'manifest.json');
    const available: { label: string; description: string; profile: Profile; id: string }[] = [];
    const rejected: string[] = [];
    if (!fs.existsSync(dir)) return { available, rejected };
    if ([store, dir, manifest].some((file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())) {
        throw Error('Redirected profile store');
    }
    if (
        fs.existsSync(manifest) &&
        ![1, WORKSPACE_SCHEMA_VERSION].includes(JSON.parse(fs.readFileSync(manifest, 'utf8')).schemaVersion)
    ) {
        throw Error('Unknown profile schema');
    }
    for (const file of fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()) {
        const full = path.join(dir, file);
        try {
            const stat = fs.lstatSync(full);
            if (!stat.isFile() || stat.size > 65536) throw Error();
            const row = JSON.parse(fs.readFileSync(full, 'utf8'));
            const id = file.slice(0, -5);
            if (
                !/^[a-zA-Z0-9-]+$/.test(id) ||
                row.id !== id ||
                typeof row.name !== 'string' ||
                !row.name.trim() ||
                row.name.length > 128 ||
                /[\r\n]/.test(row.name)
            ) {
                throw Error();
            }
            // The management view supports spaces in names and an inherited environment.
            const [base] = profiles(
                [
                    {
                        name: 'legacy',
                        environment:
                            row.environment === '' || row.environment === undefined ? 'default' : row.environment,
                        parallel: row.parallel ?? 1,
                    },
                ],
                '',
                runner,
            );
            const profile = Object.freeze({ ...base, name: row.name, environment: row.environment ?? '' });
            available.push({
                id,
                label: profile.name,
                description:
                    'Saved run profile · ' +
                    (profile.environment || 'inherit environment') +
                    ' · ' +
                    profile.parallel +
                    ' threads',
                profile,
            });
        } catch {
            rejected.push(file);
        }
    }
    return { available, rejected };
}

const editorActions = {
    feature: 'editor.feature',
    scenario: 'editor.scenario',
    folder: 'editor.folder',
    tags: 'editor.tags',
} as const;

// A direct command carries only its selected editor target. Saved profiles must
// go through the separate review dialog, including overrides and runner settings.
export async function executeEditorSelection<T>(
    options: TestExecutionOptions,
    execute: (approved: TestExecutionOptions) => Promise<T>,
) {
    const fixed = structuredClone(options);
    if (
        !fixed.workingDirectory ||
        fixed.type === 'features' ||
        !Object.prototype.hasOwnProperty.call(editorActions, fixed.type) ||
        typeof fixed.target !== 'string' ||
        Object.keys(fixed).some(
            (key) =>
                ![
                    'type',
                    'target',
                    'workingDirectory',
                    'buildTool',
                    'scenarioLine',
                    'scenarioName',
                    'tags',
                    'parallel',
                ].includes(key),
        ) ||
        (fixed.type !== 'tags' && fixed.tags !== undefined) ||
        (fixed.type === 'tags' && !fixed.tags?.length) ||
        (fixed.type !== 'scenario' && (fixed.scenarioLine !== undefined || fixed.scenarioName !== undefined)) ||
        (fixed.type !== 'folder' && fixed.parallel !== undefined)
    )
        {throw Error('Invalid editor selection');}
    return dispatchSelection(fixed.workingDirectory, fixed, execute, editorActions[fixed.type]);
}

// A directory timestamp alone does not detect edits inside an existing file.
function reviewedInputs(base: string, paths: string[], saved: boolean) {
    const dirty = new Set(vscode.workspace.textDocuments.filter((d) => d.isDirty).map((d) => d.fileName));
    const entries = new Map<string, string>();
    let bytes = 0,
        count = 0;
    function inspect(file: string, descend: boolean) {
        if (++count > 30000) throw Error('Select a smaller project folder');
        const rel = path.relative(base, file);
        if (entries.has(rel)) return;
        const stat = fs.lstatSync(file);
        if (stat.isSymbolicLink()) throw Error('Redirected run input');
        if (stat.isDirectory()) {
            entries.set(rel, 'folder');
            if (!descend) return;
            for (const name of fs.readdirSync(file).sort()) {
                if (
                    /^(?:\.git|\.gradle|\.karate-mutations|\.karate-test-management|node_modules|target|build|karate-reports)$/.test(
                        name,
                    )
                )
                    {continue;}
                const child = path.join(file, name);
                if (
                    /\.(?:feature|js|json|xml|csv|tsv|yaml|yml|txt|properties|java|gradle|kts|groovy|graphql|gql|sql)$/i.test(
                        name,
                    ) ||
                    /^(?:mvnw|gradlew)(?:\.cmd|\.bat)?$/.test(name) ||
                    fs.lstatSync(child).isDirectory()
                )
                    {inspect(child, true);}
            }
            return;
        }
        bytes += stat.size;
        if (!stat.isFile() || dirty.has(file) || bytes > 64000000) throw Error('Save inputs or reduce the selection');
        entries.set(rel, digest(fs.readFileSync(file, 'utf8')));
    }
    for (const file of paths) {
        if (!path.isAbsolute(file)) throw Error('Select an absolute workspace target');
        const real = fs.realpathSync(file);
        const relative = path.relative(base, real);
        if (
            real !== path.resolve(file) ||
            path.isAbsolute(relative) ||
            relative === '..' ||
            relative.startsWith('..' + path.sep)
        )
            {throw Error('Select an in-project target');}
        inspect(real, saved);
    }
    return [...entries];
}

export async function reviewHistoricalRun<T>(
    root: string,
    options: TestExecutionOptions,
    execute: (approved: TestExecutionOptions) => Promise<T>,
) {
    return dispatchSelection(root, options, execute, 'history.execute');
}

async function dispatchSelection<T>(
    root: string,
    options: TestExecutionOptions,
    execute: (approved: TestExecutionOptions) => Promise<T>,
    action: string,
) {
    const saved = action === 'history.execute';
    const fixed = structuredClone(options);
    const paths = [
        ...(Array.isArray(fixed.target) ? fixed.target : [fixed.target]),
        ...(fixed.configDir ? [fixed.configDir] : []),
    ];
    if (
        !paths.length ||
        (fixed.workingDirectory !== undefined && path.resolve(fixed.workingDirectory) !== path.resolve(root)) ||
        (Array.isArray(fixed.target) && !fixed.target.length) ||
        (fixed.runnerClass !== undefined && !/^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(fixed.runnerClass)) ||
        (fixed.runnerMethod !== undefined && !/^[a-zA-Z_$][\w$]*$/.test(fixed.runnerMethod)) ||
        Object.keys(fixed).some(
            (key) =>
                ![
                    'type',
                    'target',
                    'workingDirectory',
                    'buildTool',
                    'scenarioLine',
                    'scenarioName',
                    'tags',
                    'parallel',
                    'environment',
                    'runnerClass',
                    'runnerMethod',
                    'configDir',
                ].includes(key),
        ) ||
        !['feature', 'features', 'folder', 'tags', 'scenario'].includes(fixed.type) ||
        (fixed.parallel !== undefined &&
            (!Number.isInteger(fixed.parallel) || fixed.parallel < 1 || fixed.parallel > 32)) ||
        (fixed.buildTool !== undefined && !['cli', 'maven', 'gradle', 'auto'].includes(fixed.buildTool)) ||
        (fixed.environment !== undefined && !/^[\w.-]{0,64}$/.test(fixed.environment)) ||
        (fixed.tags !== undefined &&
            (!Array.isArray(fixed.tags) || fixed.tags.some((t) => typeof t !== 'string' || /[\r\n]/.test(t)))) ||
        (fixed.type === 'scenario' && (!Number.isSafeInteger(fixed.scenarioLine) || fixed.scenarioLine! < 1))
    ) {
        throw Error('Invalid stored run');
    }
    const policy = new ActionPolicy(
        (r) =>
            vscode.workspace.isTrusted &&
            vscode.workspace.workspaceFolders?.some((f) => f.uri.fsPath === r && f.uri.scheme === 'file') === true,
    );
    policy.register(action, 'execute');
    const scope = () => {
        const base = fs.realpathSync(root);
        const files = reviewedInputs(base, paths, saved);
        for (const file of Array.isArray(fixed.target) ? fixed.target : [fixed.target]) {
            if (
                ['feature', 'features', 'scenario'].includes(fixed.type) &&
                (!file.endsWith('.feature') || !fs.statSync(file).isFile())
            )
                {throw Error('Select a feature file');}
            if (fixed.type === 'folder' && !fs.statSync(file).isDirectory()) throw Error('Select a folder');
        }
        return {
            version: 1,
            root,
            action,
            effect: 'execute',
            target: digest(JSON.stringify([fixed, files, readExecutionSettings(root)])),
        } as const;
    };
    const grant = await policy.approve(scope(), async () =>
        !saved
            ? vscode.workspace.isTrusted && fixed.buildTool === readExecutionSettings(paths[0]).defaultBuildTool
            : (await vscode.window.showWarningMessage(
                  'Execute the saved Karate selection?',
                  {
                      modal: true,
                      detail: [
                          root,
                          ...paths.map((file) => path.relative(root, file) || 'Entire workspace folder'),
                          'Runner · ' +
                              (fixed.buildTool ?? 'auto') +
                              ' ' +
                              (fixed.runnerClass ?? '') +
                              ' ' +
                              (fixed.runnerMethod ?? ''),
                          'Line · ' +
                              (fixed.scenarioLine ?? 'all') +
                              ' · environment · ' +
                              (fixed.environment || 'inherited'),
                          'Threads · ' + (fixed.parallel ?? 1) + ' · tags · ' + (fixed.tags?.join(', ') || 'none'),
                      ].join('\n'),
                  },
                  'Run',
              )) === 'Run',
    );
    return policy.dispatch(scope(), grant, () => execute(fixed));
}
