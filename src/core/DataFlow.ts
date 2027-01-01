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
        inputs: { producer: number; consumer: number; binding: string }[];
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
            const call: (typeof calls)[number] = { file, line, target, cycle, inputs: [], outputs: [] };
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
                // Map only a single unambiguous binding or literal object fields. Dynamic
                // expressions remain unresolved and their source never enters the manifest.
                const args = /read\s*\(\s*['"][^'"]+['"]\s*\)\s*(.*?)\s*$/.exec(feature.lines[line - 1])?.[1];
                if (args) {
                    const references = new Map<string, string>();
                    if (/^\w+$/.test(args)) references.set('__arg', args);
                    else if (args.startsWith('{') && args.endsWith('}')) {
                        const masked = args.slice(1, -1).replace(/'(?:\\.|[^'])*'|"(?:\\.|[^"])*"/g, "''");
                        for (const part of masked.split(',')) {
                            if (!part.trim()) continue;
                            const pair = /^\s*(\w+)\s*:\s*(\w+)\s*$/.exec(part);
                            if (pair && !/^(true|false|null|\d+)$/.test(pair[2])) references.set(pair[1], pair[2]);
                            else if (!/^\s*\w+\s*:\s*(?:''|true|false|null|-?\d+(?:\.\d+)?)\s*$/.test(part))
                                {unresolved.push({ file, line });}
                        }
                    } else unresolved.push({ file, line });
                    for (const [binding, name] of references) {
                        const writers = new Set(
                            scenarios.flatMap((t) =>
                                t.edges.filter((e) => e.to === line && e.binding === name).map((e) => e.from),
                            ),
                        );
                        const source = [...writers][0];
                        if (writers.size !== 1) {
                            unresolved.push({ file, line });
                            continue;
                        }
                        for (const step of [...(helper.background?.steps ?? []), ...matches[0].steps]) {
                            if (step.text.match(/^def\s+(\w+)\s*=/)?.[1] === binding) break;
                            const text = step.text.replace(/'(?:\\.|[^'])*'|"(?:\\.|[^"])*"/g, ' ');
                            if (text.match(/\b\w+\b/g)?.includes(binding))
                                {call.inputs.push({ producer: source, consumer: step.line, binding });}
                        }
                    }
                }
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
