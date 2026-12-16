import { jsPath, PathSegment } from './AssertionBuilder';
import type { Mutation } from './MutationOperators';
import { isSecretKey, isSecretValue } from './Redaction';
import { HostResponse } from './SessionProtocol';

type Scalar = number | string | boolean | null;
export interface BusinessRule {
    path: string;
    when?: { path: string; equals: Scalar };
    set?: Scalar;
    from?: string;
    add?: number;
    multiply?: number;
}

function segments(path: string): PathSegment[] {
    if (typeof path !== 'string' || !/^response(?:\.[\w$]+|\[\d+\])+$/.test(path)) {
        throw new Error('Use response.field or response.items[0].field in mutation rules.');
    }
    const parts = [...path.matchAll(/\.([\w$]+)|\[(\d+)\]/g)].map(m => m[1] ?? Number(m[2]));
    if (parts.some(p => isSecretKey(p) || ['constructor', 'prototype', '__proto__'].includes(String(p)))) {
        throw new Error('Mutation rule references a restricted field.');
    }
    return parts;
}

function scalar(value: unknown): value is Scalar {
    return value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
}

function lookup(body: unknown, path: string): unknown {
    let value = body;
    for (const key of segments(path)) {
        if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, key)) { return undefined; }
        value = (value as Record<PathSegment, unknown>)[key];
    }
    if (isSecretValue(value)) { throw new Error('Mutation rule references sensitive data.'); }
    return value;
}

export function businessMutations(source: HostResponse, rules: BusinessRule[]): Mutation[] {
    if (!Array.isArray(rules) || rules.length > 50) { throw new Error('Specify at most 50 mutation rules.'); }
    const changes: Mutation[] = [];
    for (const [index, rule] of rules.entries()) {
        const invalid = () => new Error('Invalid mutation rule ' + (index + 1) + '. Check the operation, condition and value types.');
        if (!rule || typeof rule !== 'object' || Object.keys(rule).some(k => !['path', 'set', 'from', 'multiply', 'add', 'when'].includes(k))
            || ('set' in rule && (!scalar(rule.set) || ['add', 'multiply', 'from'].some(k => k in rule)))
            || !['set', 'from', 'add', 'multiply'].some(k => k in rule)
            || ('add' in rule && !Number.isFinite(rule.add)) || ('multiply' in rule && !Number.isFinite(rule.multiply))) { throw invalid(); }
        const keys = segments(rule.path);
        if ('when' in rule) {
            if (!rule.when || !scalar(rule.when.equals)) { throw invalid(); }
            if (lookup(source.body, rule.when.path) !== rule.when.equals) { continue; }
        }
        const value = lookup(source.body, rule.path);
        if (value === undefined) { continue; }
        const base = lookup(source.body, rule.from ?? rule.path);
        if (!scalar(base) || !scalar(value)) { throw invalid(); }
        let next = 'set' in rule ? rule.set : base;
        if ('multiply' in rule || 'add' in rule) {
            if (typeof base !== 'number') { throw invalid(); }
            next = base * (rule.multiply ?? 1) + (rule.add ?? 0);
        }
        if (!scalar(next) || isSecretValue(next)) { throw invalid(); }
        if (next === value) { continue; }
        changes.push({
            path: jsPath('response', keys), segments: keys, operation: 'Business rule ' + (index + 1), category: 'Business',
            apply: () => {
                const body = JSON.parse(JSON.stringify(source.body));
                let parent = body;
                for (const key of keys.slice(0, -1)) { parent = parent[key]; }
                parent[keys[keys.length - 1]] = next;
                return { ...source, body };
            }
        });
    }
    return changes;
}
