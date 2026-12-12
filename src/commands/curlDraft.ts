// Parse a small literal subset. Never invoke curl, a shell, or a file reader.
function check(ok: unknown): asserts ok {
    if (!ok) { throw new Error('Unsupported cURL request'); }
}

const dataFlags = new Set(['--data', '--data-raw', '--data-binary', '-d', '--json']);
const ignoredFlags = new Set([
    '--compressed', '--silent', '--show-error', '--location', '--insecure', '--verbose', '--fail'
]);

// Chrome uses Bash ANSI-C quoting ($'…') for bodies, headers and cookies with apostrophes, `!` or control characters.
const ansiFlags = new Set([...dataFlags, '-H', '--header', '-b', '--cookie']);
function readAnsiC(source: string, start: number): [string, number] {
    const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', "'": "'", '"': '"', '\\': '\\' };
    const part = /[^'\\]+|'|\\(u[\da-fA-F]{4}|x[\da-fA-F]{1,2}|[0-7]{1,3}|[nrt'"\\])/y;
    part.lastIndex = start;
    const bytes: number[] = [];
    for (let match; (match = part.exec(source));) {
        if (match[0] === "'") {
            const body = Buffer.from(bytes).toString('utf8');
            check(!body.includes('\uFFFD') && !body.includes('\0'));
            return [body, part.lastIndex - 1];
        }
        const code = match[1];
        if (code && !escapes[code] && !code.startsWith('u')) {
            const byte = code.startsWith('x') ? parseInt(code.slice(1), 16) : parseInt(code, 8);
            check(byte <= 255);
            bytes.push(byte);
            continue;
        }
        const literal = !code ? match[0] : escapes[code] ?? String.fromCharCode(parseInt(code.slice(1), 16));
        for (const byte of Buffer.from(literal)) { bytes.push(byte); }
    }
    throw new Error('Unsupported cURL request');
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
        if (!quote && c === '$' && source[i + 1] === "'") {
            const previous = tokens[tokens.length - 1];
            check(!word && ansiFlags.has(previous));
            [word, i] = readAnsiC(source, i + 2);
            // JSON may contain whitespace escapes; a header or cookie value may not contain control characters.
            check(dataFlags.has(previous) || ![...word].some(ch => {
                const code = ch.charCodeAt(0);
                return (code < 0x20 && code !== 0x09) || (code >= 0x7f && code <= 0x9f);
            }));
        } else if (c === '\\' && quote !== "'") {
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
            check((quote || c !== '\n') && (quote === "'" || !'$`'.includes(c)) && (quote || !';&|<>()'.includes(c)));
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
            check(/^[a-zA-Z_][a-zA-Z0-9_. -]*$/.test(key) && !['__proto__', 'constructor', 'prototype'].includes(key));
            return [key, shape(item, depth + 1)];
        }));
    }
    return value === null ? null : typeof value === 'boolean' ? false : typeof value === 'number' ? 0 : 'REPLACE_ME';
}

export function curlDraft(input: string): string {
    const tokens = tokenize(input);
    let url = '', method = '', body: string | undefined;
    let jsonDefaults = false;
    // An omitted browser Accept still overrides the implicit --json default.
    const headers = new Map<string, string | undefined>();
    for (let i = 0; i < tokens.length; i++) {
        const flag = tokens[i];
        if (ignoredFlags.has(flag) || /^-[ifsSLkv]+$/.test(flag)) { continue; }
        // -X may close a bundle of ignored switches (-sX, -sXPOST) and may hold its value.
        const bundledMethod = /^-[ifsSLkv]*X(.*)$/.exec(flag);
        if (bundledMethod || flag === '--request') {
            const verb = bundledMethod?.[1] || tokens[++i];
            check(!method && verb);
            method = verb.toUpperCase();
            check(/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method));
        } else if (flag === '-H' || flag === '--header') {
            const match = /^([a-zA-Z0-9_-]+):[ \t]*(.+)$/.exec(tokens[++i] || '');
            check(match);
            const name = match[1].toLowerCase();
            if (/^(host|connection|content-length|accept-encoding|user-agent|sec-.*|origin|referer|accept-language|priority)$/.test(name)) { continue; }
            check(!headers.has(name));
            const value = match[2].trim();
            // Omit wildcards and negotiation lists (axios, browsers); a single media type is kept below.
            if (name === 'accept' && (value === '*/*' || value.includes(','))) {
                headers.set(name, undefined);
            } else if (name === 'accept' || name === 'content-type') {
                const media = /^(application\/(?:[a-z0-9][a-z0-9.+_-]*\+)?json|application\/xml|text\/plain)(?:;\s*charset=utf-8)?$/i.exec(value);
                headers.set(name, media ? media[1].toLowerCase() : 'REPLACE_ME');
            } else {
                headers.set(name, 'REPLACE_ME');
            }
        } else if (flag === '-u' || flag === '--user') {
            check(/^[^:\n]+:.*$/.test(tokens[++i] || '') && !headers.has('authorization'));
            headers.set('authorization', 'REPLACE_ME');
        } else if (flag === '-b' || flag === '--cookie') {
            const cookie = tokens[++i];
            check(cookie?.includes('=') && !cookie.includes('\n') && !headers.has('cookie'));
            headers.set('cookie', 'REPLACE_ME');
        } else if (dataFlags.has(flag)) {
            check(body === undefined && /^\s*[[{]/.test(tokens[++i] || ''));
            jsonDefaults = flag === '--json';
            try { body = JSON.stringify(shape(JSON.parse(tokens[i]))); }
            catch { throw new Error('Unsupported JSON body'); }
        } else {
            const address = flag === '--url' ? tokens[++i] : flag;
            check(!url && /^https?:\/\//i.test(address) && !/[\s\\#]/.test(address));
            url = address;
        }
    }
    let target: URL;
    try { target = new URL(url); } catch { throw new Error('Invalid URL'); }
    // URL() percent-encodes braces, so test the copied path for documentation placeholders such as /users/{id}.
    check(!target.username && !target.password && !/[{}]/.test(url.split('?')[0]) && !/[[\]]/.test(target.pathname));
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
    if (jsonDefaults) {
        for (const name of ['accept', 'content-type']) {
            if (!headers.has(name)) { headers.set(name, 'application/json'); }
        }
    }
    for (const [name, value] of headers) {
        if (value === undefined) { continue; }
        lines.push("  And header " + name + " = '" + value + "'");
    }
    if (body !== undefined) { lines.push('  And request ' + body); }
    lines.push('  When method ' + (method || (body ? 'POST' : 'GET')).toLowerCase());
    return lines.join('\n') + '\n';
}
