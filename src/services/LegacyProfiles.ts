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
    if ([store, dir, manifest].some((file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()))
        {throw Error('Redirected profile store');}
    if (
        fs.existsSync(manifest) &&
        ![1, WORKSPACE_SCHEMA_VERSION].includes(JSON.parse(fs.readFileSync(manifest, 'utf8')).schemaVersion)
    )
        {throw Error('Unknown profile schema');}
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
            )
                {throw Error();}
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

export async function reviewHistoricalRun<T>(
    root: string,
    options: TestExecutionOptions,
    execute: (approved: TestExecutionOptions) => Promise<T>,
) {
    const fixed = structuredClone(options);
    const paths = [
        ...(Array.isArray(fixed.target) ? fixed.target : [fixed.target]),
        ...(fixed.configDir ? [fixed.configDir] : []),
    ];
    if (
        !paths.length ||
        !['feature', 'features', 'folder', 'tags', 'scenario'].includes(fixed.type) ||
        (fixed.parallel !== undefined &&
            (!Number.isInteger(fixed.parallel) || fixed.parallel < 1 || fixed.parallel > 32)) ||
        (fixed.buildTool !== undefined && !['cli', 'maven', 'gradle', 'auto'].includes(fixed.buildTool)) ||
        (fixed.environment !== undefined && !/^[\w.-]{0,64}$/.test(fixed.environment)) ||
        (fixed.tags !== undefined &&
            (!Array.isArray(fixed.tags) || fixed.tags.some((t) => typeof t !== 'string' || /[\r\n]/.test(t)))) ||
        (fixed.type === 'scenario' && (!Number.isSafeInteger(fixed.scenarioLine) || fixed.scenarioLine! < 1))
    )
        {throw Error('Invalid stored run');}
    const policy = new ActionPolicy(
        (r) =>
            vscode.workspace.isTrusted &&
            vscode.workspace.workspaceFolders?.some((f) => f.uri.fsPath === r && f.uri.scheme === 'file') === true,
    );
    policy.register('history.execute', 'execute');
    const scope = () => {
        const base = fs.realpathSync(root);
        const files = paths.map((target) => {
            if (!path.isAbsolute(target)) throw Error('Select an absolute workspace target');
            const real = fs.realpathSync(target);
            const relative = path.relative(base, real);
            if (
                real !== path.resolve(target) ||
                path.isAbsolute(relative) ||
                relative === '..' ||
                relative.startsWith('..' + path.sep)
            )
                {throw Error('Select an in-project target');}
            const stat = fs.statSync(real);
            if (!stat.isDirectory() && !stat.isFile()) throw Error('Unsupported target');
            return [relative, stat.isFile() ? digest(fs.readFileSync(real, 'utf8')) : stat.mtimeMs];
        });
        return {
            version: 1,
            root,
            action: 'history.execute',
            effect: 'execute',
            target: digest(JSON.stringify([fixed, files, readExecutionSettings(root)])),
        } as const;
    };
    const grant = await policy.approve(
        scope(),
        async () =>
            (await vscode.window.showWarningMessage(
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
