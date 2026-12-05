import * as fs from 'fs';
import * as path from 'path';
import { RUN_BUNDLE_FILE } from './RunRecorder';

/** The recordings under `target/karate-plugin-runs`. No vscode dependency. */

export interface RecordingFile {
    path: string;
    modified: number;
}

/** Recordings below a runs directory, newest first. */
export function listRecordings(runsDirectory: string): RecordingFile[] {
    let entries: string[];
    try { entries = fs.readdirSync(runsDirectory); } catch { return []; }
    const found: RecordingFile[] = [];
    for (const entry of entries) {
        const file = path.join(runsDirectory, entry, RUN_BUNDLE_FILE);
        try { found.push({ path: file, modified: fs.statSync(file).mtimeMs }); } catch { /* run without a recording */ }
    }
    return found.sort((a, b) => b.modified - a.modified);
}

/** Deletes only the recording files beyond the newest `keep`; reports in the same folders are left alone. */
export function pruneRecordings(runsDirectory: string, keep: number): number {
    const limit = Math.max(1, Number.isFinite(keep) ? Math.floor(keep) : 20);
    let removed = 0;
    for (const old of listRecordings(runsDirectory).slice(limit)) {
        try { fs.unlinkSync(old.path); removed++; } catch { /* already gone */ }
    }
    return removed;
}

/**
 * Finds the local file behind a path recorded on another machine (a CI runner): the candidate sharing the longest run
 * of trailing path segments. Needs at least the file name to match.
 */
export function bestPathMatch(recorded: string, candidates: string[]): string | undefined {
    const parts = recorded.split(/[\\/]/).filter(Boolean).reverse();
    let best: { file: string; score: number; tied: boolean } | undefined;
    for (const candidate of candidates) {
        const other = candidate.split(/[\\/]/).filter(Boolean).reverse();
        let score = 0;
        while (score < parts.length && score < other.length && parts[score] === other[score]) { score++; }
        if (score === 0) { continue; }
        if (!best || score > best.score) { best = { file: candidate, score, tied: false }; }
        else if (score === best.score) { best.tied = true; }
    }
    return best && !best.tied ? best.file : undefined;
}
