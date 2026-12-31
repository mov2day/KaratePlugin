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

/** A unique passing assertion proves which row ran even when the report uses the table header. */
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
                'probe.feature:7',
                '--output',
                path.join(dir, 'reports'),
                '-f',
                'cucumber:json',
            ],
            { cwd: dir, signal, timeout: 30000 },
        );
        const folder = path.join(dir, 'reports', 'cucumber-json');
        const files = (await fs.readdir(folder)).filter((f) => f.endsWith('.json'));
        if (files.length === 1 && verifiedProbe(JSON.parse(await fs.readFile(path.join(folder, files[0]), 'utf8')))) {
            return;
        }
    } catch {
        /* No positive evidence of exact selection. */
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
    throw Error('This runner did not prove exact example targeting. No project scenario was launched.');
}

import { scenarioManifest } from '../../core/ScenarioManifest';

/** Karate 2.1.4 reports the Examples keyword, even for a uniquely selected data row. */
export function exampleHeader(source: string, row: number) {
    const manifest = scenarioManifest([{ rootId: 'selected', relativePath: 'selection.feature', text: source }]);
    const id = manifest.ids.find((item) => item[3] === row);
    if (!id) throw Error('Selected example is no longer a static row');
    const lines = source.split(/\r?\n/);
    for (let i = row - 2; i >= id[2]; i--) {
        if (/^\s*Examples\s*:/.test(lines[i])) return i + 1;
    }
    throw Error('No matching Examples header');
}
export function verifiedProbe(data: unknown) {
    if (!Array.isArray(data) || data.length !== 1) return false;
    const element = data[0]?.elements?.[0];
    return (
        (exactReport(data, 7) || exactReport(data, 4)) &&
        element?.keyword === 'Scenario Outline' &&
        element.steps[0].name?.trim() === 'match 2 == 2'
    );
}
