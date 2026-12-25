import { RecordedExchange, RunBundle } from './RunBundle';

/** Turns the responses of a recorded run into a Karate mock feature. No vscode dependency. */
const MASK = '••••••';

export interface MockResult {
    feature: string;
    routes: number;
    /** Requests that could not be turned into a route, with the reason. */
    skipped: string[];
    /** True when recorded values were masked, so the mock returns the mask in their place. */
    masked: boolean;
}

const quote = (text: string): string => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ')}'`;

function parseUrl(url: string): { path: string; query: Array<[string, string]> } {
    const rest = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '') || '/';
    const [path, search = ''] = rest.split('?', 2);
    const query: Array<[string, string]> = [];
    for (const [key, value] of new URLSearchParams(search)) { query.push([key, value]); }
    return { path: path || '/', query };
}

export function mockFromRun(bundle: RunBundle): MockResult {
    const routes = new Map<string, { condition: string; exchange: RecordedExchange; queries: number }>();
    const skipped: string[] = [];
    let masked = false;
    for (const runtime of bundle.runtimes) {
        for (const step of runtime.steps) {
            for (const exchange of step.exchanges) {
                const method = exchange.request.method.toUpperCase();
                const parsed = parseUrl(exchange.request.url);
                const params = Object.entries(exchange.request.params ?? {}).map(([k, v]) => [k, v.replace(/^\[|\]$/g, '')] as [string, string]);
                const query = (parsed.query.length ? parsed.query : params).filter(([, v]) => !v.includes(MASK)).sort(([a], [b]) => a.localeCompare(b));
                const label = `${method} ${parsed.path}`;
                const response = exchange.response;
                if (!response) { skipped.push(`${label}: no response was recorded`); continue; }
                if (response.bodyState && !['ok', 'empty'].includes(response.bodyState)) { skipped.push(`${label}: response body is ${response.bodyState}`); continue; }
                if (response.body?.includes('"""')) { skipped.push(`${label}: response body cannot be written as a doc string`); continue; }
                const condition = [`pathMatches(${quote(parsed.path.replace(/\{/g, '%7B').replace(/\}/g, '%7D'))})`, `methodIs(${quote(method.toLowerCase())})`,
                    ...[...new Set(query.map(([key]) => key))].map(key => {
                        const values = query.filter(([name]) => name === key).map(([, value]) => value);
                        return values.length === 1 ? `paramValue(${quote(key)}) == ${quote(values[0])}` :
                            `karate.match(requestParams[${quote(key)}], ${JSON.stringify(values)}).pass`;
                    })].join(' && ');
                // The first successful response wins; otherwise the first response seen.
                const existing = routes.get(condition);
                if (!existing || ((existing.exchange.response?.status ?? 500) >= 400 && response.status < 400)) {
                    routes.set(condition, { condition, exchange, queries: query.length });
                }
            }
        }
    }
    // More specific routes first: Karate takes the first scenario that matches.
    const ordered = [...routes.values()].sort((a, b) => b.queries - a.queries);
    const lines = ['Feature: mock recorded from a Karate run', ''];
    for (const { condition, exchange } of ordered) {
        const response = exchange.response!;
        const type = (response.contentType ?? '').split(';')[0].trim();
        const body = response.bodyState === 'empty' ? '' : response.body ?? '';
        if (body.includes(MASK) || condition.includes(MASK)) { masked = true; }
        lines.push(`  Scenario: ${condition}`, `    * def responseStatus = ${response.status}`);
        if (type) { lines.push(`    * def responseHeaders = { 'Content-Type': ${quote(type)} }`); }
        if (body) {
            let json: string | undefined;
            try {
                const parsed = JSON.parse(body);
                json = /(?:^|[^\d])\d{16,}/.test(body) ? body : JSON.stringify(parsed, null, 2);
            } catch { json = undefined; }
            lines.push(json !== undefined ? '    * def response =' : '    * text response =', '      """',
                ...(json ?? body).split(/\r?\n/).map(l => `      ${l}`), '      """');
        } else {
            lines.push("    * def response = ''");
        }
        lines.push('');
    }
    lines.push('  Scenario:', '    * def responseStatus = 404', "    * def response = { error: 'no recorded response for this request' }", '');
    const notes = [
        '# Generated from a run recording. Review before relying on it: it replays what was seen, not how the API behaves.',
        ...(masked ? [`# Secret-looking values were masked while recording and appear here as ${MASK}.`] : []),
        ...skipped.slice(0, 20).map(s => `# Not included: ${s.replace(/\r?\n/g, ' ')}`)
    ];
    return { feature: [...notes, ...lines].join('\n'), routes: ordered.length, skipped, masked };
}
