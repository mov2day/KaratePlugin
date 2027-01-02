// Expose only direct identifier paths. Treat other quoted text as opaque.
const direct = /^[a-zA-Z_]\w*(?:\.\w+|\[\d+\])*$/;
export function directReference(value: string) {
    const embedded = /^##?\(\s*(.*?)\s*\)$/.exec(value);
    const path = embedded ? embedded[1] : value;
    return direct.test(path) ? path.split(/[.[]/)[0] : undefined;
}

export function bindingExpression(text: string) {
    return text.replace(/\[\s*(['"])([a-zA-Z_]\w*)\1\s*\]|'(?:\\.|[^'])*'|"(?:\\.|[^"])*"/g, (literal, quote, key) => {
        if (quote) return '.' + key;
        const value = literal.slice(1, -1);
        if (!/^##?\(/.test(value) || !directReference(value)) return ' ';
        return ' ' + value.slice(value.indexOf('(') + 1, -1) + ' ';
    });
}
