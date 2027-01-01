import { parseFeature } from '../generation/quality/FeatureParser';
import { dependencies } from './Maintenance';

interface Unit {
    file: string;
    source: string;
    links: { line: number; target?: string; tag?: string }[];
}

// Parse only reference paths and literal scalars. Never evaluate the argument expression.
export function argumentReferences(text: string) {
    const refs = new Map<string, string>();
    if (!text) return refs;
    if (/^[a-zA-Z_]\w*(?:\.\w+)*$/.test(text)) {
        refs.set('__arg', text.split('.')[0]);
        return refs;
    }
    if (!text.startsWith('{') || !text.endsWith('}')) return;
    const tokens = text.slice(1, -1);
    const field =
        /\s*(?:([a-zA-Z_]\w*)|"([a-zA-Z_]\w*)"|'([a-zA-Z_]\w*)')\s*:\s*(?:(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?)|([a-zA-Z_]\w*(?:\.\w+)*))\s*(,|$)/y;
    const keys = new Set<string>();
    while (field.lastIndex < tokens.length) {
        const part = field.exec(tokens);
        if (!part || part[0].includes('#(') || part[0].includes('${')) return;
        const key = part[1] || part[2] || part[3];
        if (keys.has(key)) return;
        keys.add(key);
        if (part[4] && !['true', 'false', 'null'].includes(part[4])) refs.set(key, part[4].split('.')[0]);
    }
    return refs;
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
            const assignment =
                /^\s*(?:\*|Given|When|Then|And|But)\s+(?:def\s+(\w+)\s*=\s*)?call(?:once)?\s+read\s*\(/.exec(
                    feature.lines[line - 1],
                );
            if (!cycle && matches.length === 1 && !matches[0].isOutline && assignment) {
                // Map only a single unambiguous binding or literal object fields. Dynamic
                // expressions remain unresolved and their source never enters the manifest.
                const args = /read\s*\(\s*['"][^'"]+['"]\s*\)\s*(.*?)\s*$/.exec(feature.lines[line - 1])?.[1];
                if (args) {
                    const references = argumentReferences(args);
                    if (!references) unresolved.push({ file, line });
                    for (const [binding, name] of references ?? []) {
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
                            if (
                                text
                                    .replace(/\.\w+|\b\w+\s*:/g, ' ')
                                    .match(/\b\w+\b/g)
                                    ?.includes(binding)
                            ) {
                                call.inputs.push({ producer: source, consumer: step.line, binding });
                            }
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
                        if (!assignment[1] || edge.from !== line || edge.binding !== assignment[1]) continue;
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
        unresolved: [...new Map(unresolved.map((e) => [JSON.stringify([e.file, e.line]), e])).values()],
        possiblyUnused: fixtures.filter((f) => !referenced.has(f)).sort(),
    };
}
