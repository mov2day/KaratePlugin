import { parseFeature } from '../generation/quality/FeatureParser';
import { scenarioManifest, staticExamples } from './ScenarioManifest';
import type { NodeFacts } from './Planner';

export interface IndexedInput {
    file: string;
    source: string;
    dependencies: { line: number; target?: string }[];
    assertions: { line: number; scope: number }[];
    operations: { line: number; scope: number; key?: string }[];
}
export interface IndexedFeature extends NodeFacts {
    dependencies: IndexedInput['dependencies'];
    scenarios: {
        id: string;
        line: number;
        declaration: number;
        tags: string[];
        assertions: number[];
        operations: string[];
    }[];
    unresolved: number[];
    unresolvedOutlines: number[];
}

export function projectIndex(
    rootId: string,
    inputs: IndexedInput[],
    contract: string | null,
    hash: (s: string) => string,
) {
    const features: IndexedFeature[] = [];
    const seen = new Set<string>();
    for (const input of inputs) {
        if (seen.has(input.file)) {
            throw Error('Duplicate index file');
        }
        seen.add(input.file);
        const manifest = scenarioManifest([{ rootId, relativePath: input.file, text: input.source }]);
        const unresolved = [
            ...manifest.unresolved.map((id) => id[2]),
            ...input.dependencies.filter((d) => !d.target).map((d) => d.line),
            ...input.operations.filter((op) => !op.key).map((op) => op.line),
        ];
        const parsed = parseFeature(input.source);
        const tags = new Map(
            parsed.scenarios.map((s) => [s.startLine, [...parsed.tags, ...s.tags].map((t) => t.name)]),
        );
        for (const scenario of parsed.scenarios) {
            if (scenario.isOutline)
                {for (const row of staticExamples(parsed, scenario) ?? []) tags.set(row.line, row.tags);}
        }
        const scenarios = manifest.ids.map(([, file, declaration, row]) => {
            const line = row ?? declaration;
            const belongs = (item: { scope: number }) => item.scope === 0 || item.scope === declaration;
            return {
                id: hash(JSON.stringify([file, line])),
                line,
                declaration,
                tags: tags.get(line) ?? [],
                assertions: input.assertions.filter(belongs).map((a) => a.line),
                operations: input.operations.filter(belongs).flatMap((op) => (op.key ? [op.key] : [])),
            };
        });
        features.push({
            unresolvedOutlines: manifest.unresolved.map((id) => id[2]),
            file: input.file,
            digest: hash(input.source),
            scenarios,
            dependencies: input.dependencies,
            runnable: !!(manifest.ids.length + manifest.unresolved.length),
            unknown: !!(manifest.unresolved.length || input.dependencies.some((d) => !d.target)),
            calls: input.dependencies.flatMap((d) => (d.target ? [d.target] : [])),
            unresolved,
        });
    }
    features.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    return {
        version: 1 as const,
        rootId,
        contract,
        features,
        revision: hash(JSON.stringify([rootId, contract, features])),
    };
}

// Retain only the reverse-traversal inputs. Tags, operations and fixture contents
// are rebuilt from the live index, never read from a previous workspace session.
export function impactSnapshot(index: ReturnType<typeof projectIndex>, hash: (text: string) => string) {
    const nodes = index.features.map(({ file, digest, calls, unknown, runnable, scenarios }) => ({
        file, digest, calls, unknown, runnable, callers: scenarios.map(({ id, line }) => ({ id, line })),
    }));
    const { rootId, revision } = index;
    return { version: 1, rootId, revision, nodes, checksum: hash(JSON.stringify([rootId, revision, nodes])) };
}

export function previousImpact(value: unknown, root: string, hash: (text: string) => string): NodeFacts[] {
    if (value === undefined) return [];
    // A damaged or unowned graph must broaden selection even if Git has a matching filename.
    const unavailable = [{ file: '', digest: '', calls: [], unknown: true, runnable: false }];
    const safe = (file: unknown) => typeof file === 'string' && !/[\\:\0]/.test(file) &&
        file.split('/').every((part) => part && part !== '.' && part !== '..');
    try {
        const saved = value as ReturnType<typeof impactSnapshot>;
        const { nodes, revision, rootId } = saved;
        if (saved.version !== 1 || rootId !== root || !revision || !Array.isArray(nodes) ||
            saved.checksum !== hash(JSON.stringify([rootId, revision, nodes]))) return unavailable;
        const seen = new Set<string>();
        const ids = new Set<string>();
        for (const n of nodes) {
            if (!safe(n.file) || seen.has(n.file) || typeof n.digest !== 'string' || !n.digest ||
                typeof n.unknown !== 'boolean' || typeof n.runnable !== 'boolean' ||
                !Array.isArray(n.calls) || !n.calls.every(safe) || !Array.isArray(n.callers)) return unavailable;
            seen.add(n.file);
            for (const { id, line } of n.callers) {
                if (!Number.isSafeInteger(line) || line < 1 || ids.has(id) ||
                    id !== hash(JSON.stringify([n.file, line]))) return unavailable;
                ids.add(id);
            }
        }
        return nodes;
    } catch {
        return unavailable;
    }
}
