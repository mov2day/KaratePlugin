import { bindingExpression } from './BindingExpression';
import { staticExamples, tableCells } from './ScenarioManifest';
import { parseFeature, Step } from '../generation/quality/FeatureParser';

interface Proposal {
    kind: 'request' | 'helper' | 'data' | 'xml' | 'parameterized' | 'examples';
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
        if (sensitive.test(JSON.stringify(value)) || (typeof value === 'number' && !Number.isSafeInteger(value))) {
            return;
        }
        return { name: match[1], raw: match[2], complex: value !== null && typeof value === 'object' };
    } catch {
        return;
    }
}

// Only literal, balanced elements. Leave entities, attributes, embedded
// expressions and mixed documents in place instead of reparsing them.
function literalXml(value: string) {
    const stack: string[] = [];
    const token = /<(\/?)([A-Za-z_][\w.-]*)(\/?)>|[^<>&#{}$]+/gy;
    let offset = 0;
    while (offset < value.length) {
        const part = token.exec(value);
        if (!part) return false;
        if (part[2]) {
            if (part[1]) {
                if (part[3] || stack.pop() !== part[2]) return false;
            } else if (!part[3]) stack.push(part[2]);
        } else if (!stack.length) return false;
        offset = token.lastIndex;
        if (!stack.length && offset !== value.length) return false;
    }
    return offset > 0 && !stack.length;
}

function exampleGroups(source: string, stem: string): Proposal[] {
    const feature = parseFeature(source);
    const groups = new Map<string, Proposal>();
    for (const scenario of feature.scenarios) {
        if (!scenario.isOutline || scenario.ignored) continue;
        const last = scenario.steps[scenario.steps.length - 1];
        if (!last) continue;
        const end = Math.max(last.line, ...last.doc.map((d) => d.line));
        const lines = feature.lines.slice(end, scenario.endLine);
        if (lines.filter((l) => /^\s*Examples\s*:/.test(l)).length !== 1) continue;
        const index = lines.findIndex((l) => /^\s*Examples\s*:\s*$/.test(l));
        if (index < 0) continue;
        const table = lines.slice(index + 1);
        while (table.length && !table[table.length - 1].trim()) table.pop();
        if (
            table.length < 2 ||
            table.some((l) => !/^\s*\|.+\|\s*$/.test(l) || sensitive.test(l) || /[\\{}!#]/.test(l))
        ) {
            continue;
        }
        const [headers, ...rows] = table.map((l) =>
            l
                .trim()
                .slice(1, -1)
                .split('|')
                .map((v) => v.trim()),
        );
        if (
            headers.some((h) => !/^\w+$/.test(h) || h.startsWith('__')) ||
            new Set(headers).size !== headers.length ||
            rows.some((row) => row.length !== headers.length || row.some((v) => !v || /["'`]/.test(v)))
        ) {
            continue;
        }
        const data = rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]])));
        const content = JSON.stringify(data, null, 2) + '\n';
        const group = groups.get(content) ?? {
            kind: 'examples' as const,
            content,
            replacements: [] as Proposal['replacements'],
        };
        table.forEach((_, i) =>
            group.replacements.push({
                line: end + index + 2 + i,
                text: i ? '' : "| read('this:" + stem + "-data.json') |",
            }),
        );
        groups.set(content, group);
    }
    return [...groups.values()].filter((g) => g.replacements.filter((r) => r.text).length >= 2);
}

// A scoped call has its own HTTP builder. Re-establish a static URL and
// explicitly return both values. Never cache or coalesce a request.
function requestGroups(source: string, stem: string): Proposal[] {
    if (/\b(?:classicSetup|classicPath|classicUrl)\b/.test(source)) return [];
    const feature = parseFeature(source);
    const groups = new Map<string, Proposal>();
    const background = feature.background?.steps ?? [];
    if (background.some(s=>!/^(?:url |def )/.test(s.text))) return [];
    for (const scenario of feature.scenarios) {
        if (scenario.ignored || scenario.isOutline) continue;
        const steps = scenario.steps;
        const at = steps.findIndex(s=>/^path /.test(s.text));
        if (at < 0 || steps.length < at+5 || steps.slice(0,at).some(s=>!/^url /.test(s.text) && !literal(s))) continue;
        const block = steps.slice(at,at+5);
        if (block.some((s,i)=>s.line !== block[0].line+i || s.doc.length || sensitive.test(s.text))) continue;
        const [pathStep,method,status,...outputs] = block;
        if (!/^method get$/i.test(method.text) || !/^status [1-5]\d\d$/.test(status.text)) continue;
        const path = /^path\s+(['"][\w./-]+['"])(?:\s*,\s*('[\w.-]+'|"[\w.-]+"|\d+|[a-zA-Z_]\w*))?$/.exec(pathStep.text);
        if (!path || path[1][0] !== path[1].slice(-1)) continue;
        const url = [...background,...steps.slice(0,at)].filter(s=>/^url /.test(s.text)).pop()?.text;
        if (url && (!/^url (?:[a-zA-Z_]\w*|'https?:\/\/[\w.:/-]+'|"https?:\/\/[\w.:/-]+")$/.test(url) || sensitive.test(url))) continue;
        const names = outputs.map(s=>/^def\s+([a-zA-Z_]\w*)\s*=\s*response(?:\.\w+)+$/.exec(s.text)?.[1]);
        if (!names[0] || !names[1] || names[0]===names[1] || names.some(n=>/^(?:response\w*|karate|__.*)$/.test(n!))) continue;
        if (steps.slice(at+5).some(s=>/\b(?:response\w*|request|callonce|eval|configure)\b/.test(s.text) ||
            names.some(n=>new RegExp('^def\\\\s+'+n+'\\\\s*=').test(s.text)))) continue;
        const arg = path[2];
        const content = ['@ignore','Feature: Shared request','Scenario: Read setup',
            ...(url ? ['* '+url] : []),'* path '+path[1]+(arg ? ', classicPath' : ''),
            ...block.slice(1).map(s=>'* '+s.text),''].join('\n');
        const group = groups.get(content) ?? {kind:'request',content,replacements:[] as Proposal['replacements']};
        const value = arg && /^[a-zA-Z_]/.test(arg) ? "'#("+arg+")'" : arg;
        const call = "* def classicSetup = call read('this:"+stem+"-setup.feature')" + (arg ? ' { classicPath: '+value+' }' : '');
        const replacement = [call,'','',...names.map(n=>'* def '+n+' = classicSetup.'+n)];
        block.forEach((s,i)=>group.replacements.push({line:s.line,text:replacement[i]}));
        groups.set(content,group);
    }
    return [...groups.values()].filter(g=>g.replacements.length>=10);
}

export function proposals(source: string, stem: string) {
    if (!/^[\w-]+$/.test(stem)) {
        return [];
    }
    const feature = parseFeature(source);
    const groups = new Map<string, Proposal>();
    const helper = stem + '-setup.feature';
    const variants = new Map<string, { proposal: Proposal; values: Set<string> }>();
    for (const scenario of feature.scenarios) {
        if (scenario.ignored || scenario.isOutline) {
            continue;
        }
        for (const step of scenario.steps) {
            const xml = /^def\s+([a-zA-Z_]\w*)\s*=\s*(<.*>)$/.exec(step.text);
            if (xml && literalXml(xml[2]) && !step.doc.length && !sensitive.test(step.text.replace(/[<>]/g, ' '))) {
                const group = groups.get(xml[2]) ?? {
                    kind: 'xml' as const,
                    content: xml[2] + '\n',
                    replacements: [] as Proposal['replacements'],
                };
                group.replacements.push({
                    line: step.line,
                    text: '* def ' + xml[1] + " = read('this:" + stem + "-data.xml')",
                });
                groups.set(xml[2], group);
            }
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
        if (
            [a, b].some(
                (v) =>
                    ['__arg', '__loop', 'karate', 'response', 'responseStatus'].includes(v.name) ||
                    scenario.steps.slice(2).some((step) => new RegExp('^def\\s+' + v.name + '\\s*=').test(step.text)),
            )
        ) {
            continue;
        }
        const values = JSON.stringify({ inputA: JSON.parse(a.raw), inputB: JSON.parse(b.raw) });
        if (![a.raw, b.raw].includes('null') && !/\b(?:inputA|inputB|__arg)\b/.test(source)) {
            const key = JSON.stringify([a.name, b.name, typeof JSON.parse(a.raw), typeof JSON.parse(b.raw)]);
            const variant = variants.get(key) ?? {
                values: new Set<string>(),
                proposal: {
                    kind: 'parameterized' as const,
                    content: [
                        '@ignore',
                        'Feature: Shared setup',
                        '  Scenario: Set values',
                        '    * def ' + a.name + ' = __arg.inputA',
                        '    * def ' + b.name + ' = __arg.inputB',
                        '',
                    ].join('\n'),
                    replacements: [] as Proposal['replacements'],
                },
            };
            variant.values.add(values);
            variant.proposal.replacements.push(
                {
                    line: first.line,
                    text:
                        "* def classicSetup = call read('this:" +
                        helper +
                        "') " +
                        values +
                        '\n* def ' +
                        a.name +
                        ' = classicSetup.' +
                        a.name,
                },
                { line: second.line, text: '* def ' + b.name + ' = classicSetup.' + b.name },
            );
            variants.set(key, variant);
        }
        const content = [
            '@ignore',
            'Feature: Shared setup',
            '  Scenario: Set values',
            '    * def ' + a.name + ' = ' + a.raw,
            '    * def ' + b.name + ' = ' + b.raw,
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
    const exact = [...groups.values()].filter((g) => g.replacements.length >= (g.kind === 'helper' ? 4 : 2));
    return [
        ...requestGroups(source,stem),
        ...exact,
        ...exampleGroups(source, stem),
        ...[...variants.values()].filter((v) => v.values.size > 1).map((v) => v.proposal),
    ];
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
        const columns = new Map<string, number[]>();
        if (s.isOutline) {
            const rows = staticExamples(feature, s);
            if (!rows) dynamic.push(s.startLine);
            for (const header of new Set(rows?.map((row) => row.header))) {
                for (let line = header + 1; line <= s.endLine; line++) {
                    const text = feature.lines[line - 1].trim();
                    if (!text || text.startsWith('#')) continue;
                    for (const cell of tableCells(text) ?? []) {
                        const name = cell.replace(/!$/, '');
                        if (/^[a-zA-Z_]\w*$/.test(name)) columns.set(name, [...(columns.get(name) ?? []), line]);
                    }
                    break;
                }
            }
        }
        for (const step of [...(feature.background?.steps ?? []), ...s.steps]) {
            const expr = bindingExpression(step.text);
            const def = /^def\s+(\w+)\s*=/.exec(expr);
            if (/\bread\s*\(/.test(expr) && !/\bread\s*\(\s*(['"])[^'"]+\1\s*\)/.test(step.text)) {
                dynamic.push(step.line);
            }
            const placeholders = s.isOutline ? [...step.text.matchAll(/<([a-zA-Z_]\w*)>/g)].map((m) => m[1]) : [];
            for (const word of new Set([
                ...placeholders,
                ...(expr
                    .slice(def?.[0].length ?? 0)
                    .replace(/\.\w+|\b\w+\s*:/g, ' ')
                    .match(/\b\w+\b/g) ?? []),
            ])) {
                const from = writers.get(word);
                if (from && !placeholders.includes(word)) edges.push({ from, to: step.line, binding: word });
                else
                    {for (const header of columns.get(word) ?? [])
                        {edges.push({ from: header, to: step.line, binding: word });}}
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

interface ExportRequest {
    line: number;
    method: string;
    path: string;
    status: number;
    body?: string;
    extractId?: string;
    useId?: string;
    query?: string;
}

function requestPlan(steps: Step[], line: number): ExportRequest[] | undefined {
    const plan: ExportRequest[] = [];
    const variables = new Map<string, string>();
    let cursor = 0;
    while (cursor < steps.length) {
        const route = /^path\s+(['"])([a-zA-Z0-9_./-]+)\1(?:\s*,\s*(\w+))?$/.exec(steps[cursor++].text);
        if (!route || route[2].includes('..') || sensitive.test(route[2]) || (route[3] && !variables.has(route[3]))) {
            return;
        }
        const params: string[] = [];
        while (steps[cursor]?.text.startsWith('param ')) {
            const param =
                /^param\s+([A-Za-z_][\w.-]*)\s*=\s*(?:(['"])([A-Za-z0-9_. -]*)\2|(-?\d+(?:\.\d+)?|true|false))$/.exec(
                    steps[cursor++].text,
                );
            if (!param || sensitive.test(param[0]) || params.some((p) => p.startsWith(param[1] + '='))) return;
            params.push(param[1] + '=' + encodeURIComponent(param[3] ?? param[4]));
        }
        const request = steps[cursor]?.text.match(/^request\s+(.+)$/);
        let body: string | undefined;
        if (request) {
            try {
                if (sensitive.test(request[1]) || /#\{|\$\{/.test(request[1])) {
                    return;
                }
                const parsed = JSON.parse(request[1]);
                if (sensitive.test(JSON.stringify(parsed))) {
                    return;
                }
                body = request[1];
                cursor++;
            } catch {
                return;
            }
        }
        const verb = steps[cursor++]?.text.match(/^method\s+(get|delete|post|put|patch)$/i);
        const code = steps[cursor++]?.text.match(/^status\s+([1-5]\d\d)$/);
        if (!verb || !code) {
            return;
        }
        const extract = steps[cursor]?.text.match(/^def\s+(\w+)\s*=\s*response\.id$/);
        const entry: ExportRequest = {
            line,
            method: verb[1].toUpperCase(),
            path: '/' + route[2].replace(/^\/+/, ''),
            status: Number(code[1]),
            body,
            useId: variables.get(route[3]),
            ...(params.length ? { query: '?' + params.join('&') } : {}),
        };
        if (extract) {
            entry.extractId = 'id' + line + '_' + plan.length;
            variables.set(extract[1], entry.extractId);
            cursor++;
        }
        plan.push(entry);
    }
    return plan;
}

export function loadScripts(source: string) {
    const feature = parseFeature(source);
    const omitted: number[] = [];
    const requests: ExportRequest[] = [];
    for (const scenario of feature.scenarios) {
        if (scenario.ignored) {
            continue;
        }
        const steps = [...(feature.background?.steps ?? []), ...scenario.steps];
        if (scenario.isOutline) {
            const rows = staticExamples(feature, scenario);
            if (!rows || rows.length > 500 || steps.some((s) => s.doc.length)) {
                omitted.push(scenario.startLine);
                continue;
            }
            for (const row of rows) {
                const header = feature.lines.slice(row.header, row.line - 1).find((l) => l.trim().startsWith('|'));
                const keys = header && tableCells(header.trim());
                const cells = tableCells(feature.lines[row.line - 1].trim());
                if (
                    !keys ||
                    !cells ||
                    keys.some((k) => !/^\w+$/.test(k) || sensitive.test(k)) ||
                    cells.some((v) => !/^[-A-Za-z0-9_.]+$/.test(v) || sensitive.test(v))
                ) {
                    omitted.push(row.line);
                    continue;
                }
                const expanded = steps.map((s) => ({
                    ...s,
                    text: s.text.replace(/<(\w+)>/g, (token, key) => cells[keys.indexOf(key)] ?? token),
                }));
                const plan = requestPlan(expanded, row.line);
                if (plan?.length) requests.push(...plan);
                else omitted.push(row.line);
            }
            continue;
        }
        const plan = steps.some((s) => s.doc.length) ? undefined : requestPlan(steps, scenario.startLine);
        if (!plan?.length) {
            omitted.push(scenario.startLine);
            continue;
        }
        requests.push(...plan);
    }
    const k6 = [
        "import http from 'k6/http';",
        "import { check } from 'k6';",
        "export const options = { vus: 1, iterations: 1, thresholds: { checks: ['rate==1'] } };",
        "if (!/^\\d{1,5}$/.test(__ENV.PORT) || Number(__ENV.PORT) > 65535) throw Error('Invalid loopback port');",
        "const base = 'http://127.0.0.1:' + __ENV.PORT;",
        'export default function () {',
        ...requests.flatMap((r, i) => {
            const url =
                JSON.stringify(r.path) +
                (r.useId ? " + '/' + encodeURIComponent(" + r.useId + ')' : '') +
                (r.query ? ' + ' + JSON.stringify(r.query) : '');
            const args =
                r.body === undefined
                    ? 'null, {redirects:0}'
                    : JSON.stringify(r.body) + ", {redirects:0, headers:{'Content-Type':'application/json'}}";
            const rows = [
                '  const res' + i + " = http.request('" + r.method + "', base + " + url + ', ' + args + ');',
                '  if (!check(res' +
                    i +
                    ", { 'line " +
                    r.line +
                    ' step ' +
                    i +
                    "': res => res.status === " +
                    r.status +
                    ' })) return;',
            ];
            if (r.extractId) {
                rows.push(
                    '  const ' + r.extractId + ' = res' + i + ".json('id');",
                    '  if (' + r.extractId + " == null) throw Error('Missing id');",
                );
            }
            return rows;
        }),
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
        ...requests.map((r, i) => {
            const url = JSON.stringify(r.path + (r.useId ? '/#{' + r.useId + '}' : '') + (r.query ?? ''));
            const body = r.body === undefined ? '' : '.body(StringBody(' + JSON.stringify(r.body) + ')).asJson()';
            const check = r.extractId ? '.check(jsonPath("$.id").saveAs("' + r.extractId + '"))' : '';
            return (
                '      .exec(http("line ' +
                r.line +
                ' step ' +
                i +
                '").' +
                r.method.toLowerCase() +
                '(' +
                url +
                ')' +
                body +
                '.check(status().is(' +
                r.status +
                '))' +
                check +
                ').exitHereIfFailed()'
            );
        }),
        '      ;',
        '    setUp(flow.injectOpen(atOnceUsers(1))).protocols(httpProtocol).assertions(global().failedRequests().count().is(0L));',
        '  }',
        '}',
    ].join('\n');
    return {
        omitted,
        requests,
        k6,
        gatling,
        instructions: [
            'Review every omission. Only supported scenarios are included.',
            'Start a disposable loopback mock and set PORT to its port number.',
            'Save the JavaScript as smoke.js and run k6 run smoke.js.',
            'Place KarateSmoke.java in src/test/java in a Gatling Maven project and run mvn gatling:test -Dgatling.simulationClass=KarateSmoke.',
        ],
    };
}

// A generated edit may replace only a literal binding or a complete static table.
// Compare ordered effectful steps, scenario boundaries, tags and assertions again
// after rendering the diff. Refuse a changed action, even on a different line.
export function compareTransform(before: string, after: string, proposal: Proposal) {
    const parse = (source: string) => {
        const parsed = parseFeature(source);
        const structure = parsed.scenarios.map((s) => [
            s.name,
            s.tags.map((t) => t.name),
            s.isOutline,
            s.steps
                .filter((step) => !/^def\s+/.test(step.text))
                .map((step) => [step.keyword, step.text, step.doc.map((d) => d.text)]),
        ]);
        const steps = parsed.scenarios.flatMap((s) => s.steps);
        return {
            structure,
            scenarios: parsed.scenarios.length,
            requests: steps.filter((s) => /^method\s/.test(s.text)).length,
            assertions: steps.filter((s) => /^(?:match|assert|status)\s/.test(s.text)).length,
        };
    };
    const left = parse(before),
        right = parse(after);
    if (proposal.kind === 'request') {
        const stem = /read\('this:([\w-]+)-setup\.feature'\)/.exec(proposal.replacements[0]?.text)?.[1];
        const equivalent = !!stem && requestGroups(before,stem).some(p =>
            JSON.stringify(p) === JSON.stringify(proposal) && rewrite(before,p) === after);
        return {equivalent, scenarios:left.scenarios, requests:left.requests, assertions:left.assertions};
    }
    const allowed = proposals(before, 'preview').some(
        (p) =>
            p.content === proposal.content &&
            p.kind === proposal.kind &&
            JSON.stringify(p.replacements.map((x) => x.line)) ===
                JSON.stringify(proposal.replacements.map((x) => x.line)),
    );
    return {
        equivalent: allowed && rewrite(before, proposal) === after && JSON.stringify(left) === JSON.stringify(right),
        scenarios: left.scenarios,
        requests: left.requests,
        assertions: left.assertions,
    };
}
