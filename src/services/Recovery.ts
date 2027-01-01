import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { digest } from './language/Contracts';
import { classicResources } from '../core/ActionPolicy';
import { Journal, prepare, restorePlan, patchPreview } from '../core/Patch';

const key = (root: string) => 'classic.patch.v1.' + digest(root);
function read(root: string, name: string) {
    const file = path.join(root, name);
    const parent = path.dirname(file);
    if (
        !vscode.workspace.isTrusted ||
        fs.realpathSync(parent) !== parent ||
        vscode.workspace.textDocuments.some((d) => d.uri.fsPath === file && d.isDirty)
    ) {
        throw Error('Dirty or redirected path');
    }
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) {
        return null;
    }
    if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(file) !== file) {
        throw Error('File identity changed');
    }
    return fs.readFileSync(file, 'utf8');
}
const locks = new Set<string>();
async function exclusive(root: string, work: () => Promise<void>) {
    if (locks.has(root)) {
        throw Error('Edit already pending');
    }
    locks.add(root);
    try {
        await work();
    } finally {
        locks.delete(root);
    }
}
export async function applyGroup(
    context: vscode.ExtensionContext,
    root: string,
    journal: Journal,
    valid: () => boolean,
    edit: vscode.WorkspaceEdit,
    preview?: ReturnType<typeof patchPreview>,
) {
    await exclusive(root, async () => {
        const id = key(root);
        if (await context.secrets.get(id)) {
            await vscode.window.showWarningMessage(
                'Review the previous change in Recover Maintenance Edit before applying another.',
            );
            return;
        }
        const prepared = { ...prepare(journal.files), preview };
        if (
            preview &&
            JSON.stringify(preview) !==
                JSON.stringify(patchPreview(digest(root), preview.revision, prepared, preview.scenarios, digest))
        )
            {throw Error('Review changed');}
        const unchanged = () => valid() && prepared.files.every((f) => read(root, f.path) === f.before);
        if (!unchanged()) {
            throw Error();
        }
        await context.secrets.store(id, JSON.stringify(prepared));
        if (!unchanged() || !(await vscode.workspace.applyEdit(edit))) {
            throw Error('Review pending edit');
        }
        await context.secrets.store(id, JSON.stringify({ ...prepared, phase: 'applied' }));
        await vscode.window.showInformationMessage(
            'Review and save the changed files. Use Recover Maintenance Edit to keep or restore the group.',
        );
    });
}
export async function recover(context: vscode.ExtensionContext, root: string) {
    await exclusive(root, async () => {
        const id = key(root);
        const stored = await context.secrets.get(id);
        if (!stored) {
            await vscode.window.showInformationMessage('No maintenance edit to recover.');
            return;
        }
        const journal: Journal & { preview?: ReturnType<typeof patchPreview> } = JSON.parse(stored);
        const preview = journal.preview;
        if (
            preview &&
            JSON.stringify(preview) !==
                JSON.stringify(
                    patchPreview(digest(root), preview.revision, prepare(journal.files), preview.scenarios, digest),
                )
        )
            {throw Error('Inconsistent recovery manifest');}
        const check = () => restorePlan(journal, (name) => read(root, name));
        const first = check();
        const detail = [
            ...(preview
                ? ['Rollback ' + preview.rollback.slice(-12) + ' · ' + preview.scenarios.length + ' affected scenarios']
                : []),
            ...journal.files.map((f) => f.path),
            ...first.conflicts.map((file) => 'Changed since preview: ' + file),
        ].join('\n');
        const choices = [
            ...(first.conflicts.length ? ['Review conflicts'] : first.restore.length ? ['Restore'] : []),
            'Keep current files',
        ];
        const choice = await vscode.window.showWarningMessage(
            'Review saved maintenance edit · ' + journal.phase,
            { modal: true, detail },
            ...choices,
        );
        if (!choice || (await context.secrets.get(id)) !== stored) {
            return;
        }
        if (choice === 'Review conflicts') {
            const name = await vscode.window.showQuickPick(first.conflicts, {
                title: 'Compare current contents to the saved preimage · no write',
            });
            const file = journal.files.find((f) => f.path === name);
            if (!file) return;
            const before = await vscode.workspace.openTextDocument({
                content: file.before ?? '',
                language: 'plaintext',
            });
            const current = await vscode.workspace.openTextDocument({
                content: read(root, file.path) ?? '',
                language: 'plaintext',
            });
            await vscode.commands.executeCommand('vscode.diff', before.uri, current.uri, 'Conflict · ' + file.path);
            return;
        }
        if (choice === 'Keep current files') {
            await context.secrets.delete(id);
            return;
        }
        if (choice !== 'Restore' || first.conflicts.length || !first.restore.length) return;
        await classicResources.use(
            { kind: 'edit', target: id, ids: [id], paths: first.restore.map((f) => f.path) },
            async () => {
                const restoring = JSON.stringify({ ...journal, phase: 'restoring' });
                await context.secrets.store(id, restoring);
                const edit = new vscode.WorkspaceEdit();
                for (const f of first.restore) {
                    const uri = vscode.Uri.file(path.join(root, f.path));
                    if (f.before === null) {
                        edit.deleteFile(uri, { recursive: false });
                    } else {
                        const doc = await vscode.workspace.openTextDocument(uri);
                        if (doc.getText() !== f.after) {
                            throw Error();
                        }
                        edit.replace(
                            uri,
                            new vscode.Range(doc.positionAt(0), doc.positionAt(f.after.length)),
                            f.before,
                        );
                    }
                }
                if (
                    (await context.secrets.get(id)) !== restoring ||
                    JSON.stringify(check()) !== JSON.stringify(first) ||
                    !(await vscode.workspace.applyEdit(edit))
                ) {
                    throw Error();
                }
                await vscode.window.showInformationMessage(
                    'Save restored files, then use Recover Maintenance Edit to close the journal.',
                );
            },
        );
    });
}
