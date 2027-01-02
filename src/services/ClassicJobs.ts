import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import { Queue, SharedQueue } from '../core/Planner';
import { digest } from './language/Contracts';

const scheduler = new SharedQueue<boolean>(new Queue());
interface Job {
    id: string;
    root: string;
    profile: string;
    scope: string;
    message: string;
    finished: Promise<boolean>;
    cancel: () => void;
}
const prerequisites = new WeakMap<Job, Promise<void>>();
const jobs = new Map<string, Job>();

export async function dependencies(root: string) {
    const active = [...jobs.values()].filter((j) => j.root === root);
    if (!active.length) return [];
    return vscode.window
        .showQuickPick(
            active.map((j) => ({
                label: j.profile + ' · ' + j.id.slice(0, 8),
                description: j.message,
                job: j,
            })),
            { canPickMany: true, title: 'Wait for successful runs · select none for independent scheduling' },
        )
        .then((items) => items?.map((i) => i.job));
}

export async function manageJobs(root: string) {
    const active = [...jobs.values()].filter((j) => j.root === root);
    if (!active.length) {
        await vscode.window.showInformationMessage('No active or queued regression jobs.');
        return;
    }
    const pick = await vscode.window.showQuickPick(
        active.map((j) => ({
            label: j.profile + ' · ' + j.id.slice(0, 8),
            description: j.message,
            detail: 'Scope ' + j.scope.slice(-12),
            job: j,
        })),
        { title: 'Execution queue · select a subscription to cancel' },
    );
    if (
        pick &&
        jobs.get(pick.job.id) === pick.job &&
        (await vscode.window.showWarningMessage(
            'Cancel this subscription?',
            { modal: true, detail: 'Shared execution continues for other subscribers.' },
            'Cancel subscription',
        )) === 'Cancel subscription'
    )
        {pick.job.cancel();}
}

export async function submitJob(
    root: string,
    profile: string,
    scope: string,
    controller: AbortController,
    parents: Job[],
    progress: (message: string) => void,
    work: (signal: AbortSignal, notify: (message: string) => void) => Promise<boolean>,
    options: { priority?: number; resources?: string[] },
) {
    const id = randomUUID();
    let finish!: (ok: boolean) => void;
    const finished = new Promise<boolean>((resolve) => {
        finish = resolve;
    });
    const job: Job = {
        id,
        root,
        profile,
        scope,
        finished,
        message: parents.length ? 'Waiting for dependencies' : 'Queued',
        cancel: () => controller.abort(),
    };
    jobs.set(id, job);
    const notify = (message: string) => {
        job.message = message;
        progress(message);
    };
    notify(job.message);
    let ok = false;
    try {
        const dependencies = parents.map((p) => {
            const existing = prerequisites.get(p);
            if (existing) return existing;
            const required = p.finished.then((success) => {
                if (!success) throw Error('Required job did not pass');
            });
            prerequisites.set(p, required);
            return required;
        });
        ok = await scheduler.submit(
            root,
            digest(JSON.stringify([scope, parents.map((p) => p.id)])),
            controller.signal,
            notify,
            work,
            { ...options, dependsOn: dependencies },
        );
        return ok;
    } finally {
        jobs.delete(id);
        finish(ok);
    }
}

export function cancelJobs() {
    for (const job of jobs.values()) job.cancel();
}

export function secretKey(root: string, alias: string, name: string) {
    return 'classic.binding.' + digest(JSON.stringify([root, alias.toLowerCase(), name]));
}
export async function manageSecrets(
    context: vscode.ExtensionContext,
    root: string,
    aliases: Iterable<{ alias: string; secretVariables?: string[] }>,
) {
    const items = [...aliases].flatMap((a) =>
        (a.secretVariables ?? []).map((name) => ({
            label: name,
            description: a.alias,
            key: secretKey(root, a.alias, name),
        })),
    );
    if (!items.length) {
        await vscode.window.showInformationMessage(
            'Declare secretVariables in Classic environments first. Use names beginning with KARATE_SECRET_.',
        );
        return;
    }
    const selected = await vscode.window.showQuickPick(items, { title: 'Local secret · ' + root });
    if (!selected) return;
    const action = await vscode.window.showQuickPick(['Store or replace', 'Remove'], {
        title: selected.label + ' · ' + selected.description,
    });
    if (action === 'Remove') {
        if (
            (await vscode.window.showWarningMessage('Remove this local binding?', { modal: true }, 'Remove')) ===
            'Remove'
        )
            {await context.secrets.delete(selected.key);}
    }
    if (action === 'Store or replace') {
        const value = await vscode.window.showInputBox({
            password: true,
            prompt: 'Local secret for ' + selected.label,
            ignoreFocusOut: true,
        });
        if (value && !value.includes('\0') && vscode.workspace.isTrusted)
            {await context.secrets.store(selected.key, value);}
    }
}
