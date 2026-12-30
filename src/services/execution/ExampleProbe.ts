import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

export function exactReport(data: unknown, line: number): boolean {
    if (!Array.isArray(data) || data.length !== 1 || !Array.isArray(data[0]?.elements)) {
        return false;
    }
    const elements = data[0].elements;
    return (
        elements.length === 1 &&
        elements[0]?.line === line &&
        elements[0].steps?.length === 1 &&
        elements[0].steps[0].result?.status === 'passed'
    );
}

/** Reject runners that select an entire outline or report declaration lines instead of row lines. */
export async function proveExampleSelection(jar: string, signal: AbortSignal) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'karate example '));
    try {
        const feature = path.join(dir, 'probe.feature');
        await fs.writeFile(
            feature,
            [
                'Feature: example selection',
                'Scenario Outline: same name',
                '* match <id> == 2',
                'Examples:',
                '| id |',
                '| 1 |',
                '| 2 |',
                '',
            ].join('\n'),
        );
        await promisify(execFile)(
            'java',
            [
                '-cp',
                path.resolve(jar),
                'com.intuit.karate.Main',
                feature + ':7',
                '--output',
                path.join(dir, 'reports'),
                '-f',
                'cucumber:json',
            ],
            { cwd: dir, signal, timeout: 30000 },
        );
        const folder = path.join(dir, 'reports', 'cucumber-json');
        const files = (await fs.readdir(folder)).filter((f) => f.endsWith('.json'));
        if (files.length === 1 && exactReport(JSON.parse(await fs.readFile(path.join(folder, files[0]), 'utf8')), 7)) {
            return;
        }
    } catch {
        /* No positive evidence of exact selection. */
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
    throw Error('This runner did not prove exact example targeting. No project scenario was launched.');
}
