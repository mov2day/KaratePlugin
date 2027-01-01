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
