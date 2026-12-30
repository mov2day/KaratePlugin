import { parseFeature } from '../generation/quality/FeatureParser';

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
        if (!rootId.trim() || /^[a-z]+:/i.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) {
            throw new Error('Expected root ID and root-relative feature path');
        }
        const key = JSON.stringify([rootId, path]);
        if (seen.has(key)) { throw new Error('Duplicate feature source'); }
        seen.add(key);
        const feature = parseFeature(text);
        for (const scenario of feature.scenarios) {
            if (scenario.ignored) { continue; }
            const declaration: ScenarioId = [rootId, path, scenario.startLine, null];
            if (!scenario.isOutline) {
                ids.push(declaration);
                continue;
            }
            const rows: ScenarioId[] = [];
            let columns = 0;
            let blockRows = 0;
            let incomplete = false;
            let inTable = false;
            let fenced = false;
            for (let line = scenario.startLine + 1; line <= scenario.endLine; line++) {
                const value = feature.lines[line - 1].trim();
                if (value.startsWith('"""')) { fenced = !fenced; continue; }
                if (fenced || !value || value.startsWith('#')) { continue; }
                if (/^Examples\s*:/.test(value)) {
                    if (inTable && !blockRows) { incomplete = true; }
                    inTable = true;
                    columns = blockRows = 0;
                    continue;
                }
                if (!inTable) { continue; }
                if (!/^\|.+\|$/.test(value)) { incomplete = true; break; }
                const width = value.split('|').length - 2;
                if (!columns) { columns = width; continue; }
                if (columns !== width) { incomplete = true; break; }
                rows.push([rootId, path, scenario.startLine, line]);
                blockRows++;
            }
            if (incomplete || !blockRows) { unresolved.push(declaration); }
            else { ids.push(...rows); }
        }
    }
    const compare = (a: ScenarioId, b: ScenarioId): number => {
        for (const i of [0, 1] as const) {
            if (a[i] !== b[i]) { return a[i] < b[i] ? -1 : 1; }
        }
        return a[2] - b[2] || (a[3] ?? 0) - (b[3] ?? 0);
    };
    return { ids: ids.sort(compare), unresolved: unresolved.sort(compare) };
}
