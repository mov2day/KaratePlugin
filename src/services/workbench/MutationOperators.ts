import { JsonSchema } from '../../generation/model/TestModel';
import { jsPath, PathSegment } from './AssertionBuilder';
import { isSecretKey, isSecretValue } from './Redaction';
import { HostResponse } from './SessionProtocol';

export type Category = 'Contract' | 'Exploratory' | 'Business' | 'Dependency';
export interface Mutation {
    path: string;
    segments?: PathSegment[];
    operation: string;
    category: Category;
    apply(): HostResponse;
}

export const SAMPLE_LIMIT = 100;
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// Changes are materialized only for the current replay batch. Paths and operator labels
// are the only parts that can reach the report. Never send captured values to the view.
export function generateMutations(source: HostResponse, schema?: JsonSchema,
    dependencies = new Set<string>(), relationships = new Set<string>()): Mutation[] {
    const changes: Mutation[] = [];
    function add(path: string, operation: string, category: Category, apply: Mutation['apply'], segments?: PathSegment[]): void {
        changes.push({ path, operation, category, apply, segments });
    }
    const status = source.status === 500 ? 200 : 500;
    add('responseStatus', 'Change HTTP status', 'Exploratory', () => ({ ...source, status }));
    add('responseTime', 'Simulate a long delay', 'Exploratory', () => ({ ...source, timeMs: Math.max(3600000, source.timeMs + 60000) }));
    for (const [key, value] of Object.entries(source.headers)) {
        if (isSecretKey(key) || changes.length > 30) { continue; }
        const path = jsPath('responseHeaders', [key]);
        add(path, 'Remove header', 'Exploratory', () => {
            const headers = { ...source.headers };
            delete headers[key];
            return { ...source, headers };
        }, [key]);
        const content = key.toLowerCase() === 'content-type';
        const replacement = content ? 'text/plain' : 'mutated';
        const next = String(value) === replacement ? 'application/octet-stream' : replacement;
        add(path, content ? 'Change Content-Type' : 'Change header', 'Exploratory', () =>
            ({ ...source, headers: { ...source.headers, [key]: Array.isArray(value) ? [next] : next } }), [key]);
    }

    function visit(value: unknown, segments: PathSegment[], spec: JsonSchema = {}, required = false): void {
        if (changes.length > SAMPLE_LIMIT || isSecretValue(value)) { return; }
        if (spec['x-note'] || spec['x-truncated']) { spec = {}; }
        const path = jsPath('response', segments);
        const key = segments[segments.length - 1];
        const contract = (condition: boolean): Category => condition ? 'Contract' : 'Exploratory';
        const seen = new Set<string>();
        function replace(operation: string, next: unknown, category: Category = 'Exploratory'): void {
            const signature = JSON.stringify(next);
            if (equal(value, next) || seen.has(signature) || typeof next === 'number' && !Number.isFinite(next)) { return; }
            seen.add(signature);
            add(path, operation, category, () => {
                if (!segments.length) { return { ...source, body: next }; }
                const body = copy(source.body);
                let parent = body as Record<PathSegment, unknown>;
                for (const segment of segments.slice(0, -1)) {
                    parent = parent[segment] as Record<PathSegment, unknown>;
                }
                if (next === undefined) { delete parent[key]; } else { parent[key] = next; }
                return { ...source, body };
            }, segments);
        }
        if (typeof key === 'string') { replace('Remove field', undefined, contract(required)); }
        const typed = typeof spec.type === 'string' && !spec['x-note'] && !spec['x-truncated'];
        if (relationships.has(path)) {
            if (typeof value === 'number') { replace('Change one side of a relationship', value + 1, 'Business'); }
            if (typeof value === 'string') { replace('Change one side of a relationship', value + '-changed', 'Business'); }
        }
        replace('Set to null', null, contract(typed && !spec.nullable && spec.type !== 'null'));
        if (Array.isArray(spec.enum) && spec.enum.some((v: unknown) => equal(v, value))) {
            let outside: number | string = typeof value === 'number' ? 0 : '__outside_enum__';
            const allowed = new Set(spec.enum);
            while (allowed.has(outside)) { outside = typeof outside === 'number' ? outside + 1 : outside + '_'; }
            replace('Outside enum', outside, 'Contract');
        }
        if (Array.isArray(value)) {
            const min = spec.minItems;
            const max = spec.maxItems;
            if (Number.isInteger(min) && min > 0 && value.length >= min) {
                replace('Below minItems', value.slice(0, min - 1), 'Contract');
            }
            if (Number.isInteger(max) && value.length <= max && max < 1000 &&
                (max + 1) * JSON.stringify(value[0] ?? null).length <= 100000) {
                replace('Above maxItems', [...value, ...Array(max + 1 - value.length).fill(value[0] ?? null)], 'Contract');
            }
            replace('Empty array', [], contract(min > 0));
            if (value.length) {
                replace('Duplicate item', [...value, value[0]], contract(spec.uniqueItems === true || value.length === max));
                replace('Remove item', value.slice(1), contract(value.length === min));
                replace('Reorder items', [...value.slice(1), value[0]]);
            }
            value.forEach((v, i) => visit(v, [...segments, i], spec.items ?? {}));
        } else if (object(value)) {
            let extra = 'unexpectedField';
            while (Object.prototype.hasOwnProperty.call(value, extra) || Object.prototype.hasOwnProperty.call(spec.properties ?? {}, extra)) { extra += '_'; }
            replace('Add unexpected field', { ...value, [extra]: true }, contract(spec.additionalProperties === false && !spec.patternProperties));
            for (const [name, child] of Object.entries(value)) {
                if (!isSecretKey(name) && !['__proto__', 'constructor', 'prototype'].includes(name)) {
                    visit(child, [...segments, name], spec.properties?.[name] || {}, Array.isArray(spec.required) && spec.required.includes(name));
                }
            }
        } else if (typeof value === 'number') {
            const min = typeof spec.exclusiveMinimum === 'number' ? spec.exclusiveMinimum : spec.minimum;
            const max = typeof spec.exclusiveMaximum === 'number' ? spec.exclusiveMaximum : spec.maximum;
            if (Number.isFinite(min) && value >= min) {
                replace('Below minimum', spec.exclusiveMinimum === true || typeof spec.exclusiveMinimum === 'number' ? min : min - 1, 'Contract');
            }
            if (Number.isFinite(max) && value <= max) {
                replace('Above maximum', spec.exclusiveMaximum === true || typeof spec.exclusiveMaximum === 'number' ? max : max + 1, 'Contract');
            }
            if (dependencies.has(path)) { replace('Change value used by later request', value + 1, 'Dependency'); }
            replace('Change number', value === 0 ? 1 : 0);
            replace('Negative number', -1);
            replace('Fractional number', 0.5, contract(spec.type === 'integer'));
        } else if (typeof value === 'string') {
            if (dependencies.has(path)) { replace('Change value used by later request', value + '-changed', 'Dependency'); }
            if (typeof spec.pattern === 'string') {
                const pattern = new RegExp(spec.pattern, 'u');
                const invalid = ['!', '0', 'a', ' ', '', 'INVALID', value + '!'].find(v => !pattern.test(v));
                if (invalid !== undefined) { replace('Violate pattern', invalid, 'Contract'); }
            }
            if (Number.isInteger(spec.minLength) && spec.minLength > 0 && spec.minLength <= value.length) {
                replace('Below minLength', 'x'.repeat(spec.minLength - 1), 'Contract');
            }
            if (Number.isInteger(spec.maxLength) && spec.maxLength >= value.length && spec.maxLength < 100000) {
                replace('Above maxLength', 'x'.repeat(spec.maxLength + 1), 'Contract');
            }
            if (spec.format === 'uuid' || /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
                replace('Invalid UUID', 'not-a-uuid', contract(spec.format === 'uuid'));
            }
            if (['date', 'date-time'].includes(spec.format) || /^\d{4}-\d\d-\d\d(?:T|$)/.test(value)) {
                replace('Invalid date', '2025-13-40', contract(['date', 'date-time'].includes(spec.format)));
            }
            replace(value ? 'Empty string' : 'Fill string', value ? '' : 'changed');
            replace('Long string', 'x'.repeat(256));
        } else if (typeof value === 'boolean') {
            replace('Flip boolean', !value, dependencies.has(path) ? 'Dependency' : relationships.has(path) ? 'Business' : 'Exploratory');
        }
        replace('Change type', typeof value === 'string' ? 0 : 'mutated', contract(typed && value !== null));
    }
    visit(source.body, [], schema);
    return changes;
}
