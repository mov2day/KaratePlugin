export interface PatchEntry {
    path: string;
    before: string | null;
    after: string;
}
export interface Journal {
    version: 1;
    phase: 'prepared' | 'applied' | 'restoring';
    files: PatchEntry[];
}

export function prepare(files: PatchEntry[]): Journal {
    if (!files.length || files.length > 32 || new Set(files.map((x) => x.path.toLowerCase())).size !== files.length) {
        throw Error('Invalid group');
    }
    for (const f of files) {
        if (
            typeof f.after !== 'string' ||
            (f.before !== null && typeof f.before !== 'string') ||
            f.before === f.after ||
            /[\\:\0]/.test(f.path) ||
            f.path.split('/').some((p) => !p || p === '.' || p === '..') ||
            !/\.(?:json|xml|feature)$/.test(f.path)
        ) {
            throw Error('Invalid edit');
        }
    }
    return { version: 1, phase: 'prepared', files: files.map((f) => ({ ...f })) };
}

export function restorePlan(journal: Journal, read: (file: string) => string | null) {
    if (journal.version !== 1 || !['prepared', 'applied', 'restoring'].includes(journal.phase)) {
        throw Error('Unknown journal');
    }
    const restore: PatchEntry[] = [];
    const conflicts: string[] = [];
    for (const entry of prepare(journal.files).files) {
        const value = read(entry.path);
        if (value === entry.before) {
            continue;
        }
        if (value === entry.after) {
            restore.push(entry);
        } else {
            conflicts.push(entry.path);
        }
    }
    return { restore, conflicts };
}

// A preview links to the local recovery journal without embedding any source or fixture values.
export function patchPreview(
    rootId: string,
    revision: string,
    journal: Journal,
    affected: string[],
    hash: (value: string) => string,
) {
    if (journal.version !== 1 || journal.phase !== 'prepared' || !rootId || !revision || affected.some((id) => !id))
        {throw Error('Invalid patch scope');}
    const paths = prepare(journal.files).files.map((f) => ({
        path: f.path,
        action: f.before === null ? 'create' : 'edit',
        before: f.before === null ? null : hash(f.before),
        after: hash(f.after),
    }));
    const scenarios = [...new Set(affected)].sort();
    const group = hash(JSON.stringify([rootId, revision, paths, scenarios]));
    return {
        version: 1 as const,
        rootId,
        revision,
        paths,
        scenarios,
        group,
        rollback: hash(JSON.stringify([rootId, group, 'restore'])),
    };
}
