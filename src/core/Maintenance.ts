import { parseFeature, Step } from '../generation/quality/FeatureParser';

interface Proposal {
    kind: 'helper' | 'data';
    content: string;
    replacements: { line: number; text: string }[];
}
const sensitive = /password|secret|token|key|auth|cookie|credential|#\(|\$\{|<[^>]+>|bearer/i;

function literal(step: Step) {
    const match = /^def\s+([a-zA-Z_]\w*)\s*=\s*(.+)$/.exec(step.text);
    if (!match || step.doc.length || sensitive.test(step.text)) {
        return;
    }
    try {
        const value = JSON.parse(match[2]);
        if (typeof value === 'number' && !Number.isSafeInteger(value)) {
            return;
        }
        return { name: match[1], raw: match[2], complex: value !== null && typeof value === 'object' };
    } catch {
        return;
    }
}

export function proposals(source: string, stem: string) {
    if (!/^[\w-]+$/.test(stem)) {
        return [];
    }
    const feature = parseFeature(source);
    const groups = new Map<string, Proposal>();
    const helper = stem + '-setup.feature';
    for (const scenario of feature.scenarios) {
        if (scenario.ignored || scenario.isOutline) {
            continue;
        }
        for (const step of scenario.steps) {
            const item = literal(step);
            if (!item?.complex) {
                continue;
            }
            const group = groups.get(item.raw) ?? {
                kind: 'data' as const,
                content: item.raw + '\n',
                replacements: [] as Proposal['replacements'],
            };
            group.replacements.push({
                line: step.line,
                text: '* def ' + item.name + " = read('this:" + stem + "-data.json')",
            });
            groups.set(item.raw, group);
        }
        const [first, second] = scenario.steps;
        if (
            !second ||
            first.line + 1 !== second.line ||
            scenario.steps.some((step) => /\b(call|callonce|eval|set|remove|configure)\b/.test(step.text))
        ) {
            continue;
        }
        const a = literal(first),
            b = literal(second);
        if (!a || !b || a.name === b.name || a.complex || b.complex || /\bclassicSetup\b/.test(source)) {
            continue;
        }
        const content = [
            '@ignore',
            'Feature: Shared setup',
            '  Scenario: Set values',
            '    * ' + first.text,
            '    * ' + second.text,
            '',
        ].join('\n');
        const group = groups.get(content) ?? {
            kind: 'helper' as const,
            content,
            replacements: [] as Proposal['replacements'],
        };
        group.replacements.push(
            {
                line: first.line,
                text:
                    "* def classicSetup = call read('this:" +
                    helper +
                    "')\n* def " +
                    a.name +
                    ' = classicSetup.' +
                    a.name,
            },
            { line: second.line, text: '* def ' + b.name + ' = classicSetup.' + b.name },
        );
        groups.set(content, group);
    }
    return [...groups.values()].filter((g) => g.replacements.length >= (g.kind === 'helper' ? 4 : 2));
}

export function rewrite(source: string, proposal: Proposal) {
    const lines = source.split(/\r?\n/);
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    for (const change of proposal.replacements) {
        const indent = lines[change.line - 1].match(/^\s*/)?.[0] ?? '';
        lines[change.line - 1] = indent + change.text.split('\n').join(eol + indent);
    }
    return lines.join(eol);
}

export function dependencies(source: string) {
    const feature = parseFeature(source);
    return feature.scenarios.map((s) => {
        const writers = new Map<string, number>();
        const edges: { from: number; to: number; binding: string }[] = [];
        const dynamic: number[] = [];
        for (const step of [...(feature.background?.steps ?? []), ...s.steps]) {
            const expr = step.text.replace(/'(?:\\.|[^'])*'|"(?:\\.|[^"])*"/g, ' ');
            const def = /^def\s+(\w+)\s*=/.exec(expr);
            if (/\bread\(\s*\w/.test(expr)) {
                dynamic.push(step.line);
            }
            for (const word of new Set(expr.slice(def?.[0].length ?? 0).match(/\b\w+\b/g))) {
                const from = writers.get(word);
                if (from) {
                    edges.push({ from, to: step.line, binding: word });
                }
            }
            if (def) {
                writers.set(def[1], step.line);
            }
            if (/^method\s/.test(expr)) {
                writers.set('response', step.line);
            }
        }
        return { scenario: s.startLine, edges, dynamic };
    });
}

export function loadScripts(source: string) {
    const feature = parseFeature(source);
    const omitted: number[] = [];
    const requests: { method: string; path: string; status: number; line: number }[] = [];
    for (const scenario of feature.scenarios) {
        if (scenario.ignored) {
            continue;
        }
        const steps = [...(feature.background?.steps ?? []), ...scenario.steps];
        const [route, method, status] = steps;
        const endpoint = route && /^path\s+['"]([a-zA-Z0-9_./-]+)['"]$/.exec(route.text);
        const verb = method && /^method\s+(get|delete|post|put|patch)$/i.exec(method.text);
        const code = status && /^status\s+([1-5]\d\d)$/.exec(status.text);
        if (scenario.isOutline || steps.length !== 3 || !endpoint || !verb || !code || endpoint[1].includes('..')) {
            omitted.push(scenario.startLine);
            continue;
        }
        requests.push({
            line: scenario.startLine,
            method: verb[1].toUpperCase(),
            path: '/' + endpoint[1].replace(/^\/+/, ''),
            status: Number(code[1]),
        });
    }
    const k6 = [
        "import http from 'k6/http';",
        "import { check } from 'k6';",
        "export const options = { vus: 1, iterations: 1, thresholds: { checks: ['rate==1'] } };",
        "const base = 'http://127.0.0.1:' + __ENV.PORT;",
        'export default function () {',
        ...requests.map(
            (r) =>
                "  check(http.request('" +
                r.method +
                "', base + '" +
                r.path +
                "', null, {redirects:0}), { 'line " +
                r.line +
                "': res => res.status === " +
                r.status +
                ' });',
        ),
        '}',
    ].join('\n');
    const gatling = [
        'import io.gatling.javaapi.core.Simulation;',
        'import static io.gatling.javaapi.core.CoreDsl.*;',
        'import static io.gatling.javaapi.http.HttpDsl.*;',
        'public class KarateSmoke extends Simulation {',
        '  {',
        '    var httpProtocol = http.baseUrl("http://127.0.0.1:" + Integer.parseInt(System.getenv("PORT"))).disableFollowRedirect();',
        '    var flow = scenario("Karate")',
        ...requests.map(
            (r) =>
                '      .exec(http("line ' +
                r.line +
                '").' +
                r.method.toLowerCase() +
                '("' +
                r.path +
                '").check(status().is(' +
                r.status +
                ')))',
        ),
        '      ;',
        '    setUp(flow.injectOpen(atOnceUsers(1))).protocols(httpProtocol);',
        '  }',
        '}',
    ].join('\n');
    return { omitted, requests, k6, gatling };
}
