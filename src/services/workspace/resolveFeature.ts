import * as fs from 'fs';
import * as path from 'path';
import { bestPathMatch } from '../recorder/RunHistory';

/**
 * Finds the feature file behind a path taken from run results. Those paths depend on where and how Karate ran: they
 * may be relative to a nested build project rather than the workspace, classpath-relative, or (Karate 1.x) a dotted
 * package name. Only files inside the workspace are ever returned. No vscode dependency.
 */
const SOURCE_ROOTS = ['', 'src/test/resources', 'src/test/java', 'src/test/karate', 'src/test'];

export interface FeatureLookup {
    workspaceRoot: string;
    value: string;
    /** Folders earlier runs executed in (absolute, or relative to the workspace). */
    workingDirectories?: string[];
    /** Every feature file in the workspace; consulted only when the direct locations miss. */
    allFeatures?: () => Promise<string[]>;
}

function inside(root: string, file: string): boolean {
    const relative = path.relative(root, file);
    return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function isFile(file: string): boolean {
    try { return fs.statSync(file).isFile(); } catch { return false; }
}

/** Spellings a recorded value can stand for, most literal first. */
function spellings(value: string): string[] {
    const clean = value.trim().replace(/\\/g, '/').replace(/^classpath:\/?/, '').replace(/^file:\/*/, '/').replace(/:\d+$/, '');
    if (!clean) { return []; }
    if (clean.toLowerCase().endsWith('.feature')) { return [clean]; }
    // A dotted package name such as "src.test.users".
    return /^[\w$-]+(?:\.[\w$-]+)+$/.test(clean) ? [`${clean.replace(/\./g, '/')}.feature`] : [`${clean}.feature`];
}

export async function resolveFeatureFile(lookup: FeatureLookup): Promise<string | undefined> {
    const root = path.resolve(lookup.workspaceRoot);
    const candidates = spellings(lookup.value);
    const bases = [root, ...(lookup.workingDirectories ?? []).map(dir => path.resolve(root, dir))];
    for (const candidate of candidates) {
        const direct = path.isAbsolute(candidate) ? [candidate] : bases.flatMap(base => SOURCE_ROOTS.map(source => path.resolve(base, source, candidate)));
        const found = direct.find(file => inside(root, file) && isFile(file));
        if (found) { return found; }
    }
    if (!lookup.allFeatures) { return undefined; }
    const all = (await lookup.allFeatures()).filter(file => inside(root, file));
    for (const candidate of candidates) {
        // An ambiguous name is not guessed at.
        const match = bestPathMatch(candidate, all);
        if (match) { return match; }
    }
    return undefined;
}
