/** Format strict JSON tokens without serializing values (large numbers, escapes and duplicate keys must survive). */
function json(body: string, indent: string, base: string): string[] | undefined {
    if (!/^\s*[{[]/.test(body) || body.includes('#(')) {
        return;
    }
    try {
        JSON.parse(body);
    } catch {
        return;
    }
    const tokens = body.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g);
    if (!tokens) {
        return;
    }
    const rows: string[] = [];
    let depth = 0;
    let row = base;
    let size = 0;
    const flush = () => {
        rows.push(row);
        size += row.length;
        row = base + indent.repeat(depth);
    };
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (depth > 40 || size > 1000000) {
            return;
        }
        if (token === '[' || token === '{') {
            row += token;
            if (tokens[i + 1] === ']' || tokens[i + 1] === '}') {
                row += tokens[++i];
            } else {
                depth++;
                flush();
            }
        } else if (token === '}' || token === ']') {
            depth--;
            flush();
            row += token;
        } else if (token === ',') {
            row += token;
            flush();
        } else {
            row += token === ':' ? ': ' : token;
        }
    }
    return [...rows, row];
}

/** XML text nodes include indentation. Only normalize attribute separators in simple, single-line elements. */
function xml(body: string): string[] | undefined {
    if (/[#!?]\s*\(|<!|<\?|\r|\n/.test(body)) {
        return;
    }
    const stack: string[] = [];
    let roots = 0;
    let end = 0;
    let result = '';
    for (const m of body.matchAll(
        /<([/]?)([\w:.-]+)((?:[ \t]+[\w:.-]+[ \t]*=[ \t]*(?:"[^"<]*"|'[^'<]*'))*)[ \t]*(\/?)>/g
    )) {
        const text = body.slice(end, m.index);
        if (text.includes('<') || (!stack.length && text.trim())) {
            return;
        }
        if (m[1]) {
            if (stack.pop() !== m[2] || m[3] || m[4]) {
                return;
            }
        } else {
            if (!stack.length) {
                roots++;
            }
            if (!m[4]) {
                stack.push(m[2]);
            }
        }
        const attrs = [...m[3].matchAll(/([\w:.-]+)[ \t]*=[ \t]*("[^"]*"|'[^']*')/g)];
        if (new Set(attrs.map((a) => a[1])).size !== attrs.length) {
            return;
        }
        result += text + '<' + m[1] + m[2] + attrs.map((a) => ' ' + a[1] + '=' + a[2]).join('') + (m[4] ? ' />' : '>');
        end = m.index! + m[0].length;
    }
    if (stack.length || roots !== 1 || body.slice(end).trim()) {
        return;
    }
    return [result + body.slice(end)];
}

export function embedded(step: string, body: string, indent: string, depth: number) {
    if (
        body.length > 200000 ||
        !/^\s*(?:\*|Given|And|When|Then|But)\s+(?:(?:json|xml|def)\s+\w+\s*=|request)\s*$/.test(step)
    ) {
        return;
    }
    if (/^\s*</.test(body)) {
        return xml(body);
    }
    return json(body, indent, indent.repeat(depth + 1));
}
