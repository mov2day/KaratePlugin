import { matchStep, schemaStep } from '../services/workbench/AssertionBuilder';

export function assertionChoices(text: string) {
    if (text.length > 262144) { throw new Error('Sample too large'); }
    const root: unknown = JSON.parse(text);
    if (!root || typeof root !== 'object') { throw new Error('Expected object or array'); }
    const choices: { label: string; picked: boolean }[] = [];
    function visit(value: unknown, path: string[]) {
        if (path.length > 20 || choices.length >= 500) { throw new Error('Sample too complex'); }
        const entries = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];
        if (entries.length) {
            for (const [key, child] of entries) {
                if (!/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) {
                    throw new Error('Unsupported key');
                }
                visit(child, [...path, key]);
            }
        } else {
            const array = Array.isArray(value);
            choices.push({ label: 'And ' + matchStep(path, value, 'type'), picked: true });
            // Infer each-object checks only if every sample produces the same one-line schema.
            if (array && value.length && value.every(item => item && typeof item === 'object' && !Array.isArray(item))) {
                const keys = Object.keys(value[0]);
                if (keys.length && keys.every(k => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)) &&
                    value.every(item => Object.keys(item).length === keys.length && keys.every(k =>
                        Object.hasOwnProperty.call(item, k) && item[k] !== null && typeof item[k] !== 'object' &&
                        matchStep([], item[k], 'type') === matchStep([], value[0][k], 'type')))) {
                    const schema = schemaStep(path, value);
                    if (!schema.includes('\n')) { choices.push({ label: 'And ' + schema, picked: false }); }
                }
            }
        }
    }
    visit(root, []);
    return choices;
}
