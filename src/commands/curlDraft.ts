// Parse a small literal subset. Never invoke curl, a shell, or a file reader.
function check(ok: unknown): asserts ok {
    if (!ok) { throw new Error('Unsupported cURL request'); }
}

function tokenize(input: string): string[] {
    check(input.length <= 65536);
    const normalized = input.replace(/\r\n/g, '\n');
    for (const c of normalized) {
        check((c >= ' ' || c === '\t' || c === '\n') && !/[\x7f\u2028\u2029]/.test(c));
    }
    const source = normalized.trim();
    const tokens: string[] = [];
    let word = '', quote = '';
    for (let i = 0; i < source.length; i++) {
        const c = source[i];
        if (c === '\\' && quote !== "'") {
            const next = source[++i];
            if (next === '\n') { continue; }
            check(next && (!quote || '"\\$`'.includes(next)));
            word += next;
        } else if (quote && c === quote) {
            quote = '';
        } else if (!quote && (c === '"' || c === "'")) {
            quote = c;
        } else if (!quote && /[ \t]/.test(c)) {
            if (word) { tokens.push(word); word = ''; }
        } else {
            check(c !== '\n' && (quote === "'" || !'$`'.includes(c)) && (quote || !';&|<>()'.includes(c)));
            word += c;
        }
    }
    check(!quote);
    if (word) { tokens.push(word); }
    check(tokens.shift() === 'curl');
    return tokens;
}

const field = /^[a-zA-Z_][a-zA-Z0-9_.-]*$/;
function shape(value: unknown, depth = 0): unknown {
    check(depth < 32);
    if (Array.isArray(value)) { return value.map(item => shape(item, depth + 1)); }
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => {
            check(field.test(key) && !['__proto__', 'constructor', 'prototype'].includes(key));
            return [key, shape(item, depth + 1)];
        }));
    }
    return value === null ? null : typeof value === 'boolean' ? false : typeof value === 'number' ? 0 : 'REPLACE_ME';
}

export function curlDraft(input: string): string {
    const tokens = tokenize(input);
    let url = '', method = '', body: string | undefined;
    const headers = new Map<string, string>();
    for (let i = 0; i < tokens.length; i++) {
        const flag = tokens[i];
        if (flag === '-i' || flag === '--compressed' || flag === '-s' || flag === '--silent') { continue; }
        if (flag === '-X' || flag === '--request') {
            check(!method && tokens[i + 1]);
            method = tokens[++i].toUpperCase();
            check(/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method));
        } else if (flag === '-H' || flag === '--header') {
            const match = /^([a-zA-Z0-9_-]+):\s*(.+)$/.exec(tokens[++i] || '');
            check(match);
            const name = match[1].toLowerCase();
            if (/^(host|connection|content-length|accept-encoding|user-agent|sec-.*)$/.test(name)) { continue; }
            check(!headers.has(name));
            const json = /^(accept|content-type)$/.test(name) && /^application\/json(?:;\s*charset=utf-8)?$/i.test(match[2]);
            headers.set(name, json ? 'application/json' : 'REPLACE_ME');
        } else if (flag === '-b' || flag === '--cookie') {
            check(tokens[++i]?.includes('=') && !headers.has('cookie'));
            headers.set('cookie', 'REPLACE_ME');
        } else if (['--data', '--data-raw', '--data-binary', '-d'].includes(flag)) {
            check(body === undefined && /^\s*[[{]/.test(tokens[++i] || ''));
            try { body = JSON.stringify(shape(JSON.parse(tokens[i]))); }
            catch { throw new Error('Unsupported JSON body'); }
        } else {
            check(!url && /^https?:\/\//i.test(flag) && !/[\s\\#]/.test(flag));
            url = flag;
        }
    }
    let target: URL;
    try { target = new URL(url); } catch { throw new Error('Invalid URL'); }
    check(!target.username && !target.password && !/[{}[\]]/.test(target.pathname));
    const lines = [
        'Feature: Imported request', '',
        '@ignore',
        'Scenario: Review imported request',
        '  # Replace sample values, check the URL and assertions, then remove @ignore.',
        '  Given url ' + JSON.stringify(target.origin + target.pathname)
    ];
    const params = new Set<string>();
    for (const key of target.searchParams.keys()) {
        check(field.test(key) && !params.has(key));
        params.add(key);
        lines.push("  And param " + key + " = 'REPLACE_ME'");
    }
    for (const [name, value] of headers) {
        lines.push("  And header " + name + " = '" + value + "'");
    }
    if (body !== undefined) { lines.push('  And request ' + body); }
    lines.push('  When method ' + (method || (body ? 'POST' : 'GET')).toLowerCase());
    return lines.join('\n') + '\n';
}
