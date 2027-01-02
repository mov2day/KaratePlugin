import { parseFeature, Step } from '../generation/quality/FeatureParser';

interface Occurrence {
    file: string;
    scope: number;
    start: number;
    end: number;
    tags: string[];
}

// Only literal arguments vary. Keep assertion operands, route names and binding
// expressions in the comparison. Never return the comparison keys to the UI.
function token(step: Step) {
    if (step.doc.length || /#\(|\$\{|\b(?:password|token|secret|authorization|cookie)\b/i.test(step.text)) return;
    const def = /^def\s+([a-zA-Z_]\w*)\s*=\s*('[^'\\]*'|"[^"\\]*"|-?\d+(?:\.\d+)?|true|false|null|response(?:\.\w+)+)$/.exec(step.text);
    if (def) {
        const value = def[2];
        const type = /^['"]/.test(value) ? 'string' : /^-?\d/.test(value) ? 'number' :
            /^(true|false)$/.test(value) ? 'boolean' : value;
        return { exact: ['def', def[1], value], shape: ['def', def[1], type] };
    }
    const route = /^path\s+('[\w./-]+'|"[\w./-]+")(?:\s*,\s*(\d+|'[\w.-]+'|"[\w.-]+"|[A-Za-z_]\w*))?$/.exec(step.text);
    if (route) {
        const arg = route[2] ?? '';
        return { exact: ['path', route[1], arg], shape: ['path', route[1], /^\d+$/.test(arg) ? '#number' :
            /^['"]/.test(arg) ? '#string' : arg] };
    }
    const fixed = /^(method\s+get|status\s+[1-5]\d\d)$/i.exec(step.text);
    if (fixed) {
        const words = fixed[1].toLowerCase().split(/\s+/);
        return { exact: words, shape: words };
    }
    const match = /^match\s+([\w.]+)\s*==\s*('[^'\\]*'|"[^"\\]*"|[\w.-]+)$/.exec(step.text);
    if (match) return { exact: ['match', ...match.slice(1)], shape: ['match', ...match.slice(1)] };
}

export function duplicateBlocks(units: { file: string; source: string }[]) {
    const groups = new Map<string, Map<string, Occurrence[]>>();
    for (const { file, source } of units) {
        const feature = parseFeature(source);
        for (const scenario of feature.scenarios) {
            if (scenario.ignored) continue;
            const tags = [...feature.tags, ...scenario.tags].map(t => t.name.split('=')[0]);
            let block: { step: Step; item: NonNullable<ReturnType<typeof token>> }[] = [];
            const flush = () => {
                const steps = block;
                block = [];
                if (steps.length < 2) return;
                const kinds = steps.map(s => s.item.exact[0]);
                if (kinds.some((k,i) => (k === 'path' && kinds[i+1] !== 'method') ||
                    (k === 'method' && (kinds[i-1] !== 'path' || kinds[i+1] !== 'status')) ||
                    (k === 'status' && kinds[i-1] !== 'method'))) return;
                const shape = JSON.stringify([scenario.isOutline, steps.map(s => s.item.shape)]);
                const exact = JSON.stringify(steps.map(s => s.item.exact));
                const variants = groups.get(shape) ?? new Map<string, Occurrence[]>();
                const matches = variants.get(exact) ?? [];
                matches.push({ file, scope: scenario.startLine, start: steps[0].step.line,
                    end: steps[steps.length - 1].step.line, tags });
                variants.set(exact, matches);
                groups.set(shape, variants);
            };
            for (const step of scenario.steps) {
                const item = token(step);
                if (!item || (block.length && block[block.length-1].step.line + 1 !== step.line)) flush();
                if (item) block.push({ step, item });
            }
            flush();
        }
    }
    const exact: Occurrence[][] = [], approximate: Occurrence[][] = [];
    for (const variants of groups.values()) {
        for (const matches of variants.values()) if (matches.length > 1) exact.push(matches);
        if (variants.size > 1) approximate.push([...variants.values()].flat());
    }
    return { exact, approximate };
}
