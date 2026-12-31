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
