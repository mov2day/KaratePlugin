import { createHash } from 'crypto';
import { JSON_SCHEMA, load } from 'js-yaml';
import type { SpecDiff } from '../specDiffAnalyzer';

type Dict = Record<string, unknown>;
export type Shape = Record<string, string>;
export interface Operation {
    key: string;
    id?: string;
    fingerprint?: string;
    fields: Shape;
    request: Shape;
    required: string[];
    line: number;
}
export interface Contract {
    hash: string;
    operations: Operation[];
    paths?: string[];
}
export type Snapshot = (Pick<Operation, 'key' | 'fingerprint' | 'fields' | 'required'> & {request?: Shape})[];
export const digest = (s: string) => 'sha256:' + createHash('sha256').update(s).digest('hex');
const dict = (v: unknown): Dict => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Dict) : {});
const empty = (): Shape => Object.create(null);

export function contract(source: string): Contract {
    const root = dict(load(source, { schema: JSON_SCHEMA }));
    if ((!root.openapi && !root.swagger) || !root.paths) {
        throw new Error('Expected OpenAPI paths');
    }
    const operations: Operation[] = [];
    const lines = source.split(/\r?\n/);
    const locations = new Map<string, number>();
    let path = '';
    let pathIndent = -1;
    lines.forEach((s, i) => {
        const indent = s.search(/\S/);
        if (indent >= 0 && indent <= pathIndent) {path = '';}
        const name = /^\s*["']?([^"']+?)["']?\s*:/.exec(s)?.[1];
        if (name?.startsWith('/')) {
            path = name;
            pathIndent = indent;
            locations.set(path, i);
        } else if (path && name && /^(get|put|post|patch|head|delete|options|trace)$/.test(name)) {
            locations.set(name.toUpperCase() + ' ' + path, i);
        }
    });
    let budget = 0;
    let total = 5_000_000;
    function pointer(ref: string): unknown {
        if (!ref.startsWith('#/')) {
            return undefined;
        }
        return ref
            .slice(2)
            .split('/')
            .reduce<unknown>((v, k) => {
                const key = k.replace(/~1/g, '/').replace(/~0/g, '~');
                return Object.prototype.hasOwnProperty.call(dict(v), key) ? dict(v)[key] : undefined;
            }, root);
    }
    function resolve(v: unknown, n = 0): Dict {
        const d = dict(v);
        return typeof d.$ref === 'string' && n < 16 ? resolve(pointer(d.$ref), n + 1) : d;
    }
    function shape(value: unknown, fields: Shape, prefix = '', depth = 0): void {
        if (depth > 7 || --budget < 0) {
            return;
        }
        const schema = resolve(value);
        for (const part of Array.isArray(schema.allOf) ? schema.allOf : []) {
            shape(part, fields, prefix, depth + 1);
        }
        if (schema.items) {
            shape(schema.items, fields, prefix + '[].', depth + 1);
        }
        for (const [k, v] of Object.entries(dict(schema.properties))) {
            if (!/^[\w$-]{1,100}$/.test(k)) {
                continue;
            }
            const item = resolve(v);
            fields[prefix + k] = String(item.type ?? (item.properties ? 'object' : 'unknown'));
            shape(v, fields, prefix + k + '.', depth + 1);
        }
    }
    function requiredFields(value: unknown, found = new Set<string>(), seen = new Set<Dict>(), prefix = '') {
        const schema = resolve(value);
        if (seen.has(schema)) { return found; }
        seen.add(schema);
        if (Array.isArray(schema.required)) {
            for (const key of schema.required) { if (typeof key === 'string') { found.add(prefix + key); } }
        }
        if (Array.isArray(schema.allOf)) {
            for (const part of schema.allOf) { requiredFields(part, found, seen, prefix); }
        }
        for (const [key, child] of Object.entries(dict(schema.properties))) {
            requiredFields(child, found, seen, prefix + key + '.');
        }
        seen.delete(schema);
        return found;
    }
    function schemaOf(value: unknown) {
        const d = resolve(value);
        const content = dict(d.content);
        return resolve(d.schema ?? dict(content['application/json'] ?? Object.values(content)[0]).schema);
    }
    for (const [route, raw] of Object.entries(dict(root.paths))) {
        if (!route.startsWith('/')) {
            continue;
        }
        const item = resolve(raw);
        if (dict(raw).$ref && !Object.keys(item).length) {
            throw new Error('Unsupported path reference');
        }
        for (const [verb, value] of Object.entries(item)) {
            if (!/^(get|put|post|patch|head|delete|options|trace)$/.test(verb)) {
                continue;
            }
            budget = 300000;
            const op = dict(value),
                key = verb.toUpperCase() + ' ' + route;
            const security = op.security ?? root.security;
            const definitions = dict(dict(root.components).securitySchemes ?? root.securityDefinitions);
            const schemes = (Array.isArray(security) ? security : []).flatMap((s) =>
                Object.keys(dict(s)).map((k) => definitions[k])
            );
            let known = true;
            const refs = new Set<string>();
            // Include each referenced definition once. Names within property dictionaries are significant.
            const canonical = (v: unknown, depth = 0, names = false): unknown => {
                if (--budget < 0 || --total < 0 || depth > 64) {
                    throw new Error('Contract exceeds analysis limits');
                }
                if (Array.isArray(v)) {
                    return v.map((x) => canonical(x, depth + 1));
                }
                if (!v || typeof v !== 'object') {
                    return v;
                }
                return Object.keys(dict(v))
                    .sort()
                    .filter(
                        (k) => names || !['description', 'summary', 'example', 'examples', 'externalDocs'].includes(k)
                    )
                    .map((k) => {
                        const x = dict(v)[k];
                        if (!names && k === '$ref' && typeof x === 'string' && !refs.has(x)) {
                            refs.add(x);
                            const target = pointer(x);
                            if (target === undefined) {
                                known = false;
                            }
                            return [k, x, canonical(target, depth + 1)];
                        }
                        return [
                            k,
                            canonical(
                                x,
                                depth + 1,
                                ['properties', 'dependentRequired', 'dependentSchemas', 'patternProperties', 'headers', 'mapping', 'content', 'securitySchemes'].includes(k)
                            )
                        ];
                    });
            };
            const hash = digest(
                JSON.stringify(
                    canonical({
                        key,
                        op,
                        parameters: item.parameters,
                        security,
                        schemes,
                        servers: op.servers ?? item.servers ?? root.servers,
                        basePath: root.basePath,
                        ...(root.swagger ? { host: root.host, schemes: op.schemes ?? root.schemes,
                            consumes: op.consumes ?? root.consumes, produces: op.produces ?? root.produces } : {})
                    })
                )
            );
            const fields = empty(),
                request = empty();
            const responses = dict(op.responses);
            const success = Object.keys(responses).filter((k) => /^2/.test(k));
            const variants = (success.length ? success : ['default']).map((code) => {
                const f = empty();
                shape(schemaOf(responses[code]), f);
                return f;
            });
            for (const [field, type] of Object.entries(variants[0])) {
                if (variants.every((v) => v[field] === type)) {
                    fields[field] = type;
                }
            }
            const body = schemaOf(op.requestBody);
            shape(body, request);
            const required = [...requiredFields(body)];
            operations.push({
                key,
                id: typeof op.operationId === 'string' ? op.operationId : undefined,
                fingerprint: known ? hash : undefined,
                fields,
                request,
                required,
                line: locations.get(key) ?? locations.get(route) ?? 0
            });
        }
    }
    return { hash: digest(source), operations, paths: Object.keys(dict(root.paths)) };
}
export function snapshot(c: Contract): Snapshot {
    return c.operations.map(({ key, fingerprint, fields, required, request }) => ({ key, fingerprint, fields, required, request }));
}
export function compare(before: Snapshot, after: Contract): SpecDiff {
    const diff: SpecDiff = { added: [], removed: [], modified: [], breaking: [], summary: '' };
    const old = new Map(before.map((o) => [o.key, o])),
        next = new Map(after.operations.map((o) => [o.key, o]));
    for (const key of new Set([...old.keys(), ...next.keys()])) {
        const a = old.get(key),
            b = next.get(key);
        if (a?.fingerprint && a.fingerprint === b?.fingerprint) {
            continue;
        }
        const method = key.split(' ')[0],
            path = key.slice(method.length + 1);
        const changeType = !a ? 'added' : !b ? 'removed' : 'modified';
        const details = [];
        if (a && b) {
            if (!a.fingerprint || !b.fingerprint) {
                details.push({
                    field: 'Unknown baseline or unresolved reference',
                    oldValue: null,
                    newValue: null,
                    isBreaking: false
                });
            } else {
                for (const name of b.required.filter((k) => !a.required.includes(k))) {
                    details.push({
                        field: 'New required request field ' + name,
                        oldValue: false,
                        newValue: true,
                        isBreaking: true
                    });
                }
                for (const [name, type] of Object.entries(a.request ?? {})) {
                    const now = b.request[name];
                    if (now && type !== now) {
                        details.push({field:'Request '+name+' '+type+' → '+now,oldValue:type,newValue:now,isBreaking:!(type === 'integer' && now === 'number')});
                    }
                }
                for (const [name, type] of Object.entries(a.fields)) {
                    const now = b.fields[name];
                    if (type !== now) {
                        details.push({
                            field: 'Response ' + name + ' ' + type + ' → ' + (now ?? 'absent or ambiguous'),
                            oldValue: type,
                            newValue: now,
                            isBreaking: true
                        });
                    }
                }
                if (!details.length) {
                    details.push({
                        field: 'Operation contract changed',
                        oldValue: a.fingerprint,
                        newValue: b.fingerprint,
                        isBreaking: false
                    });
                }
            }
        }
        diff[changeType].push({ method, path, changeType, details });
        if (!b || details.some((d) => d.isBreaking)) {
            diff.breaking.push({
                endpoint: key,
                description: b ? details.map((d) => d.field).join(', ') : 'Removed',
                severity: 'high',
                recommendation: 'Review callers and assertions'
            });
        }
    }
    diff.summary = [
        diff.added.length + ' added',
        diff.removed.length + ' removed',
        diff.modified.length + ' changed or requiring review'
    ].join(', ');
    return diff;
}

export interface Evidence {
    schemaVersion: 1;
    recordingId: string;
    contractFingerprint: string;
    operationFingerprint?: string;
    operationId: string;
    observedAt: number;
    evaluatedAt: number;
    evidenceStatus: 'current' | 'stale' | 'unknown' | 'uncovered';
    fields: Shape;
}
export function freshness(e: Evidence | undefined, op: Operation): Evidence['evidenceStatus'] {
    if (
        !e ||
        !['current', 'stale', 'unknown', 'uncovered'].includes(e.evidenceStatus) ||
        e.schemaVersion !== 1 ||
        !e.recordingId ||
        !e.contractFingerprint ||
        !e.operationFingerprint ||
        !op.fingerprint ||
        !e.observedAt ||
        e.evidenceStatus === 'unknown'
    ) {
        return 'unknown';
    }
    if (e.operationFingerprint !== op.fingerprint) {
        return 'stale';
    }
    return e.evidenceStatus;
}

/** Store structural names and primitive types only. Never copy samples, map keys that look like IDs, or credentials. */
export function recordedShape(body: string): Shape {
    const out = empty();
    if (body.length > 200000) {
        return out;
    }
    let count = 0;
    function visit(v: unknown, prefix: string, depth: number) {
        if (depth > 5 || count >= 150) {
            return;
        }
        if (Array.isArray(v)) {
            visit(v[0], prefix + '[].', depth + 1);
            return;
        }
        for (const [key, x] of Object.entries(dict(v))) {
            if (++count > 150) {
                break;
            }
            if (
                !/^[a-zA-Z_][a-zA-Z_0-9]{0,39}$/.test(key) ||
                /token|pass|auth|secret|key|cookie|session|bearer|credential|email|phone|card|[0-9]{5}/i.test(key)
            ) {
                continue;
            }
            out[prefix + key] = Array.isArray(x) ? 'array' : x === null ? 'null' : typeof x;
            visit(x, prefix + key + '.', depth + 1);
        }
    }
    try {
        visit(JSON.parse(body), '', 0);
    } catch {
        /* non-JSON */
    }
    return out;
}
