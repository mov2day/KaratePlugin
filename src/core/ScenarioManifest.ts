import { parseFeature, ParsedFeature, ParsedScenario } from '../generation/quality/FeatureParser';

/** Adapters supply a stable root ID and root-relative paths, never host URIs. */
export interface FeatureSource {
    rootId: string;
    relativePath: string;
    text: string;
}

export type ScenarioId = readonly [rootId: string, path: string, declaration: number, example: number | null];

export interface ScenarioManifest {
    ids: ScenarioId[];
    unresolved: ScenarioId[];
}

/** Source coordinates are one-based and scoped to this revision. Never execute Examples expressions. */
export function scenarioManifest(sources: readonly FeatureSource[]): ScenarioManifest {
    const ids: ScenarioId[] = [];
    const unresolved: ScenarioId[] = [];
    const seen = new Set<string>();
    for (const { rootId, relativePath, text } of sources) {
        const path = relativePath.replace(/\\/g, '/');
        if (
            !rootId.trim() ||
            /^[a-z]+:/i.test(path) ||
            path.split('/').some((part) => !part || part === '.' || part === '..')
        ) {
            throw new Error('Expected root ID and root-relative feature path');
        }
        const key = JSON.stringify([rootId, path]);
        if (seen.has(key)) {
            throw new Error('Duplicate feature source');
        }
        seen.add(key);
        const feature = parseFeature(text);
        for (const scenario of feature.scenarios) {
            if (scenario.ignored) {
                continue;
            }
            const declaration: ScenarioId = [rootId, path, scenario.startLine, null];
            if (!scenario.isOutline) {
                ids.push(declaration);
                continue;
            }
            const rows = staticExamples(feature, scenario);
            if (!rows) unresolved.push(declaration);
            else for (const row of rows) ids.push([rootId, path, scenario.startLine, row.line]);
        }
    }
    const compare = (a: ScenarioId, b: ScenarioId): number => {
        for (const i of [0, 1] as const) {
            if (a[i] !== b[i]) {
                return a[i] < b[i] ? -1 : 1;
            }
        }
        return a[2] - b[2] || (a[3] ?? 0) - (b[3] ?? 0);
    };
    return { ids: ids.sort(compare), unresolved: unresolved.sort(compare) };
}

export interface ExampleRow {
    line: number;
    header: number;
    index: number;
    tags: string[];
}

export function tableCells(value: string) {
    if (!value.startsWith('|')) return undefined;
    const cells: string[] = [];
    let cell = '',
        escaped = false;
    for (const ch of value.slice(1)) {
        if (escaped) {
            cell += ch === '|' || ch === '\\' ? ch : '\\' + ch;
            escaped = false;
        } else if (ch === '\\') escaped = true;
        else if (ch === '|') {
            cells.push(cell.trim());
            cell = '';
        } else cell += ch;
    }
    return !escaped && !cell && cells.length ? cells : undefined;
}

// Karate 2 numbers examples from zero within each individual Examples table.
export function staticExamples(feature: ParsedFeature, scenario: ParsedScenario): ExampleRow[] | undefined {
    const rows: ExampleRow[] = [];
    let header = 0,
        columns = 0,
        index = 0,
        fenced = false;
    let pending: string[] = [],
        tags: string[] = [];
    for (let line = scenario.startLine + 1; line <= scenario.endLine; line++) {
        const value = feature.lines[line - 1].trim();
        if (value.startsWith('"""')) {
            fenced = !fenced;
            continue;
        }
        if (fenced || !value || value.startsWith('#')) continue;
        if (value.startsWith('@')) {
            pending.push(...value.split(/\s+/).filter((t) => t.startsWith('@')));
            continue;
        }
        if (/^Examples\s*:/.test(value)) {
            if (header && !index) return;
            header = line;
            columns = index = 0;
            tags = [...feature.tags.map((t) => t.name), ...scenario.tags.map((t) => t.name), ...pending];
            pending = [];
            continue;
        }
        if (!header) continue;
        const cells = tableCells(value);
        if (!cells || pending.length) return;
        if (!columns) {
            if (cells.some((c) => !c) || new Set(cells).size !== cells.length) return;
            columns = cells.length;
            continue;
        }
        if (cells.length !== columns) return;
        if (!tags.includes('@ignore')) rows.push({ line, header, index, tags: [...new Set(tags)] });
        index++;
    }
    return header && index && !fenced ? rows : undefined;
}
