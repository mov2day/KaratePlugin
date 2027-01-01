import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseFeature } from '../../generation/quality/FeatureParser';
import { staticExamples } from '../../core/ScenarioManifest';

interface NativeRow {
    isOutlineExample: boolean;
    exampleIndex: number;
    line: number;
    startTime: number;
    steps: { line: number; status: string; keyword: string; text: string }[];
}
interface Element {
    line: number;
    keyword: string;
    start_timestamp: string;
    steps: { keyword?: string; line: number; name: string; result?: { status?: string } }[];
}
const clean = (value: string) => value.trim().replace(/\s+/g, ' ');

// Cucumber flattens nested calls into the parent. Native reports keep them separate.
const topLevel = (e: Element) => e.steps.filter((s) => !s.keyword?.trim().startsWith('>'));

// Index per Examples block. Parallel completion order, scenario names, values and
// Cucumber IDs are not row identities. Only the native report has exampleIndex.
export function exampleIdentities(
    directory: string,
    file: string,
    uri: string,
    sourceFile: string,
    elements: Element[],
    reviewed?: ReadonlyMap<string, string>,
) {
    const mapped = new Map<Element, number>();
    if (!elements.some((e) => e?.keyword === 'Scenario Outline')) return mapped;
    try {
        if (!fs.existsSync(sourceFile) || !uri) return mapped;
        const stem = path.basename(file, '.json');
        // Karate sanitizes the HTML filename independently of Cucumber JSON.
        // An existing filename is never sufficient proof of report ownership.
        const names = new Set([stem, stem.replace(/\s/g, '_'), stem.replace(/[^\w.-]/g, '_')]);
        const candidates = [];
        for (const name of names) {
            const html = path.join(path.dirname(directory), 'feature-html', name + '.html');
            if (!fs.existsSync(html)) continue;
            const stat = fs.lstatSync(html);
            if (!stat.isFile() || stat.size > 64 * 1024 * 1024 || fs.realpathSync(html) !== path.resolve(html))
                {continue;}
            const marker = /<script id="karate-data" type="application\/json">([\s\S]*?)<\/script>/.exec(
                fs.readFileSync(html, 'utf8'),
            );
            if (!marker) continue;
            const native = JSON.parse(marker[1]);
            if (native.relativePath === uri || native.path === uri) candidates.push(native);
        }
        if (candidates.length !== 1) return mapped;
        const data = candidates[0];
        if (!Array.isArray(data.scenarios) || !/^2\./.test(data.karateVersion)) return mapped;
        if (reviewed && !reviewed.has(sourceFile)) return mapped;
        if (
            !sourceFile.endsWith('.feature') ||
            !fs.statSync(sourceFile).isFile() ||
            fs.statSync(sourceFile).size > 5000000
        ) {
            return mapped;
        }
        const source = fs.readFileSync(sourceFile, 'utf8');
        if (reviewed && reviewed.get(sourceFile) !== source) return mapped;
        const parsed = parseFeature(source);
        for (const scenario of parsed.scenarios) {
            if (!scenario.isOutline || scenario.ignored) continue;
            const rows = staticExamples(parsed, scenario);
            if (!rows) continue;
            for (const header of new Set(rows.map((r) => r.header))) {
                const block = rows.filter((r) => r.header === header);
                const native: NativeRow[] = data.scenarios.filter(
                    (r: NativeRow) => r.line === header && r.isOutlineExample === true,
                );
                const reported = elements.filter((e) => e.line === header && e.keyword === 'Scenario Outline');
                if (
                    !reported.length ||
                    reported.length !== native.length ||
                    new Set(native.map((r) => r.exampleIndex)).size !== native.length
                ) {
                    continue;
                }
                const pairs = new Map<Element, number>();
                const remaining = new Set(reported);
                for (const n of native) {
                    const row = block.find((r) => r.index === n.exampleIndex);
                    if (!row || !Number.isSafeInteger(n.startTime)) break;
                    const matches = [...remaining].filter(
                        (e) =>
                            Date.parse(e.start_timestamp) === n.startTime &&
                            topLevel(e).length === n.steps.length &&
                            topLevel(e).every((s, i) => {
                                const step = n.steps[i];
                                return (
                                    s.line === step.line &&
                                    s.result?.status === step.status &&
                                    clean(s.name) === clean(step.keyword + ' ' + step.text)
                                );
                            }),
                    );
                    if (!matches.length) break;
                    // Identical cases may share a millisecond. Use each native step's
                    // elapsed time to separate otherwise indistinguishable results.
                    const candidates =
                        matches.length === 1
                            ? matches
                            : matches.filter((e) =>
                                  topLevel(e).every((s, i) => {
                                      const ns = (s.result as { duration?: number })?.duration;
                                      const ms = (n.steps[i] as { durationMillis?: number }).durationMillis;
                                      return ns !== undefined && Math.floor(ns / 1e6) === ms;
                                  }),
                              );
                    if (!candidates.length) break;
                    if (
                        candidates.length > 1 &&
                        candidates.some(
                            (e) =>
                                JSON.stringify(
                                    e.steps.map((s) => [
                                        s.line,
                                        s.name,
                                        s.result?.status,
                                        (s as { embeddings?: unknown }).embeddings,
                                    ]),
                                ) !==
                                JSON.stringify(
                                    candidates[0].steps.map((s) => [
                                        s.line,
                                        s.name,
                                        s.result?.status,
                                        (s as { embeddings?: unknown }).embeddings,
                                    ]),
                                ),
                        )
                    ) {
                        break;
                    }
                    pairs.set(candidates[0], row.line);
                    remaining.delete(candidates[0]);
                }
                if (!remaining.size) for (const [e, line] of pairs) mapped.set(e, line);
            }
        }
    } catch {
        return new Map<Element, number>();
    }
    return mapped;
}

// An all-green prefix can still be a truncated report. Compare only top-level
// source coordinates because calls can add arbitrarily many nested steps.
export function reviewedSteps(source: string | undefined) {
    const lines = new Map<number, number[]>();
    const setup = new Set<number>();
    if (source === undefined) return { lines, setup };
    const parsed = parseFeature(source);
    for (const step of parsed.background?.steps ?? []) setup.add(step.line);
    for (const s of parsed.scenarios) {
        const steps = [...(parsed.background?.steps ?? []), ...s.steps].map((t) => t.line);
        if (!s.isOutline) lines.set(s.startLine, steps);
        else {
            for (const row of staticExamples(parsed, s) ?? []) {
                lines.set(row.line, steps);
                lines.set(row.header, steps);
            }
        }
    }
    return { lines, setup };
}
