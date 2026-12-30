import { parseFeature } from '../generation/quality/FeatureParser';
import { dependencies } from './Maintenance';

interface Unit {
    file: string;
    source: string;
    links: { line: number; target?: string; tag?: string }[];
}

// Reference locations only. Do not copy expressions, argument values or Examples cells into the manifest.
export function dataFlow(entry: string, units: Unit[], fixtures: string[]) {
    const files = new Map(units.map((u) => [u.file, u]));
    if (!files.has(entry)) throw Error('Feature index is not ready');
    const visited = new Set<string>();
    const stack = new Set<string>();
    const calls: {
        file: string;
        line: number;
        target: string;
        cycle: boolean;
        outputs: { producer: number; consumer: number; binding: string }[];
    }[] = [];
    const unresolved: { file: string; line: number }[] = [];
    const traces: { file: string; scenarios: ReturnType<typeof dependencies> }[] = [];
    const referenced = new Set(units.flatMap((u) => u.links.flatMap((l) => (l.target ? [l.target] : []))));
    const parsed = new Map(units.map((u) => [u.file, parseFeature(u.source)]));
    function visit(file: string, depth: number) {
        const unit = files.get(file)!;
        const feature = parsed.get(file)!;
        visited.add(file);
        stack.add(file);
        const scenarios = dependencies(unit.source);
        traces.push({ file, scenarios });
        for (const link of unit.links) {
            const { target, line } = link;
            if (!target || depth >= 100) {
                unresolved.push({ file, line });
                continue;
            }
            const cycle = stack.has(target);
            const call: (typeof calls)[number] = { file, line, target, cycle, outputs: [] };
            calls.push(call);
            if (!target.endsWith('.feature')) continue;
            const helper = parsed.get(target);
            if (!helper) {
                unresolved.push({ file, line });
                continue;
            }
            const matches = helper.scenarios.filter(
                (s) =>
                    !link.tag ||
                    [...helper.tags, ...s.tags].some((t) => t.name.replace(/^@/, '') === link.tag?.replace(/^@/, '')),
            );
            const assignment = /^\s*(?:\*|Given|When|Then|And|But)\s+def\s+(\w+)\s*=\s*call(?:once)?\s+read\s*\(/.exec(
                feature.lines[line - 1],
            );
            if (!cycle && matches.length === 1 && !matches[0].isOutline && assignment) {
                const producers = new Map<string, number>();
                for (const step of [...(helper.background?.steps ?? []), ...matches[0].steps]) {
                    const name = /^def\s+(\w+)\s*=/.exec(step.text)?.[1];
                    if (name) producers.set(name, step.line);
                    if (/^method\s/.test(step.text)) producers.set('response', step.line);
                }
                for (const trace of scenarios) {
                    for (const edge of trace.edges) {
                        if (edge.from !== line || edge.binding !== assignment[1]) continue;
                        const text = feature.lines[edge.to - 1].replace(/'(?:\\.|[^'])*'|"(?:\\.|[^"])*"/g, ' ');
                        for (const ref of text.matchAll(/\b(\w+)\.(\w+)/g)) {
                            if (ref[1] !== assignment[1]) continue;
                            const producer = producers.get(ref[2]);
                            if (producer) call.outputs.push({ producer, consumer: edge.to, binding: ref[2] });
                            else unresolved.push({ file, line: edge.to });
                        }
                    }
                }
            } else if (!cycle) unresolved.push({ file, line });
            if (!visited.has(target)) visit(target, depth + 1);
        }
        stack.delete(file);
    }
    visit(entry, 0);
    return {
        version: 1,
        entry,
        traces,
        calls,
        unresolved,
        possiblyUnused: fixtures.filter((f) => !referenced.has(f)).sort(),
    };
}
