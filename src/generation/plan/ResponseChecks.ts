// Response-contract checks shared by every flow: Karate step texts (no keyword) asserted after the status line.
// Pure: no vscode, no I/O. 'basic' mode emits nothing except the optional response-time budget.
import type { HeaderModel, JsonSchema, OperationModel, ResponseModel } from '../model/TestModel';
import { jsLiteral } from './dataFactory';

export interface ResponseCheckOptions {
    mode: 'basic' | 'contract';
    /** Response-time budget in ms; 0 disables it. Applies in both modes. */
    responseTimeMs: number;
    /** Literal values the request step sends for query parameters (name -> value). Only these can bound a list size. */
    requestParams?: Record<string, unknown>;
}

const isObj = (v: unknown): v is JsonSchema => typeof v === 'object' && v !== null && !Array.isArray(v);
const IDENT = /^[A-Za-z_$][\w$]*$/;
const MAX_EXAMPLE_FIELDS = 8;

const baseType = (contentType: string): string => contentType.split(';')[0].trim().toLowerCase();

function headerCheck(h: HeaderModel): string | undefined {
    if (!/^[\w-]+$/.test(h.name)) {return undefined;}
    const schema = h.schema ?? {};
    const checks: string[] = [];
    if (schema.type === 'integer' || schema.type === 'number') {
        checks.push(schema.type === 'integer' ? '/^-?[0-9]+$/.test(_)' : '_.trim() != "" && isFinite(Number(_))');
        if (typeof schema.minimum === 'number') {checks.push('Number(_) >= ' + schema.minimum);}
        if (typeof schema.maximum === 'number') {checks.push('Number(_) <= ' + schema.maximum);}
    }
    if (Array.isArray(schema.enum)) {checks.push(JSON.stringify(schema.enum.map(String)) + '.includes(_)');}
    const marker = (h.required ? '#string' : '##string') + (checks.length ? '? ' + checks.join(' && ') : '');
    return 'match header ' + h.name + ' == ' + jsLiteral(marker);
}

/** The property of an object response that holds the list, when it is the only array property and is required. */
function listAccessor(schema: JsonSchema): { accessor: string; items: JsonSchema } | undefined {
    if (schema.type === 'array') {return { accessor: 'response', items: schema };}
    const props = isObj(schema.properties) ? (schema.properties as Record<string, JsonSchema>) : {};
    const required: string[] = Array.isArray(schema.required) ? schema.required : [];
    const arrays = Object.entries(props).filter(([, p]) => isObj(p) && p.type === 'array');
    if (arrays.length !== 1) {return undefined;}
    const [name, items] = arrays[0];
    return IDENT.test(name) && required.includes(name) ? { accessor: `response.${name}`, items } : undefined;
}

function arrayChecks(schema: JsonSchema): string[] {
    const out: string[] = [];
    const list = listAccessor(schema);
    if (!list || schema['x-truncated'] === true) {return out;}
    // Nested list properties get their bounds from the schema match; only a top-level array needs explicit steps.
    if (list.accessor === 'response') {
        if (typeof schema.minItems === 'number' && schema.minItems > 0) {out.push(`assert response.length >= ${schema.minItems}`);}
        if (typeof schema.maxItems === 'number') {out.push(`assert response.length <= ${schema.maxItems}`);}
        if (schema.uniqueItems === true) {out.push('assert new Set(response.map(x => JSON.stringify(x))).size == response.length');}
    }
    return out;
}

/** Identity fields that are `const` / single-value enums in the schema and agree with a small example. */
function exampleChecks(schema: JsonSchema | undefined, example: unknown): string[] {
    if (!isObj(example) || !isObj(schema) || !isObj(schema.properties)) {return [];}
    const keys = Object.keys(example);
    if (keys.length === 0 || keys.length > MAX_EXAMPLE_FIELDS) {return [];}
    if (!keys.every(k => ['string', 'number', 'boolean'].includes(typeof example[k]))) {return [];}
    const out: string[] = [];
    for (const key of keys) {
        const p = (schema.properties as Record<string, JsonSchema>)[key];
        if (!isObj(p) || !IDENT.test(key)) {continue;}
        const fixed = p.const !== undefined ? p.const : Array.isArray(p.enum) && p.enum.length === 1 ? p.enum[0] : undefined;
        if (fixed !== undefined && fixed === example[key]) {out.push(`match response.${key} == ${jsLiteral(fixed)}`);}
    }
    return out;
}

/**
 * Step texts (without keyword) that assert the response contract, in order: Content-Type, declared headers,
 * list bounds, example identity fields, then the response-time budget. Nothing is emitted that the spec or example
 * does not support.
 */
export function responseChecksFor(op: OperationModel, response: ResponseModel, opts: ResponseCheckOptions): string[] {
    const out: string[] = [];
    // HEAD responses carry headers only.
    const hasBody = op.method !== 'HEAD';
    if (opts.mode === 'contract') {
        if (hasBody && response.contentType) {
            const media = baseType(response.contentType).replace(/[.+^$|(){}?]/g, '[$&]').replace(/\*/g, '[^;]*');
            out.push(`match header Content-Type == ${jsLiteral('#regex (?i)' + media + ' *(;.*)?')}`);
        }
        for (const h of response.headers ?? []) {
            const check = headerCheck(h);
            if (check) {out.push(check);}
        }
        if (hasBody && /^2\d\d$/.test(response.status) && isObj(response.schema)) {
            out.push(...arrayChecks(response.schema));
            out.push(...exampleChecks(response.schema, response.example));
        }
    }
    if (opts.responseTimeMs > 0) {out.push(`assert responseTime < ${opts.responseTimeMs}`);}
    return out;
}
