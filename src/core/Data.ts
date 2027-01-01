import { schemaValidator } from './SchemaValidator';

type Value = string | boolean | number | null;
type Row = Record<string, Value>;

export function pairwise(factors: Record<string, Value[]>, exclude: Row[] = [], cap = 50) {
    const keys = Object.keys(factors).sort();
    if (
        keys.length < 2 ||
        keys.length > 16 ||
        !Number.isInteger(cap) ||
        cap < 0 ||
        cap > 500 ||
        keys.some(
            (k) =>
                !/^[a-zA-Z]\w*$/.test(k) ||
                !Array.isArray(factors[k]) ||
                !factors[k].length ||
                factors[k].some((v) =>
                    typeof v === 'number'
                        ? !Number.isFinite(v)
                        : v !== null && !['string', 'boolean'].includes(typeof v),
                ),
        ) ||
        keys.reduce((n, k) => n * factors[k].length, 1) > 4096
    ) {
        throw Error('Unsupported factor model');
    }
    if (
        !Array.isArray(exclude) ||
        exclude.length > 4096 ||
        exclude.some(
            (row) =>
                !row ||
                typeof row !== 'object' ||
                Array.isArray(row) ||
                !Object.keys(row).length ||
                Object.entries(row).some(([k, v]) => !keys.includes(k) || !factors[k].includes(v)),
        )
    ) {
        throw Error('Invalid factor exclusion');
    }
    let candidates: Row[] = [{}];
    for (const k of keys) {
        candidates = candidates.flatMap((r) => factors[k].map((v) => ({ ...r, [k]: v })));
    }
    const pairs = (r: Row) => keys.flatMap((k, i) => keys.slice(i + 1).map((j) => JSON.stringify([k, r[k], j, r[j]])));
    const allowed = candidates
        .filter((r) => !exclude.some((e) => Object.entries(e).every(([k, v]) => r[k] === v)))
        .map((row) => ({ row, pairs: pairs(row) }));
    if (!allowed.length) {
        throw Error('No allowed rows');
    }
    const remaining = new Set(allowed.flatMap((r) => r.pairs));
    const total = remaining.size;
    const rows: Row[] = [];
    while (remaining.size && rows.length < cap) {
        let best = allowed[0],
            score = -1;
        for (const c of allowed) {
            const count = c.pairs.reduce((n, p) => n + Number(remaining.has(p)), 0);
            if (count > score) {
                best = c;
                score = count;
            }
        }
        rows.push(best.row);
        best.pairs.forEach((p) => remaining.delete(p));
    }
    return { rows, total, covered: total - remaining.size, missing: [...remaining].map((p) => JSON.parse(p)) };
}

interface Schema {
    type?: string | string[];
    const?: Value;
    exclusiveMinimum?: number;
    exclusiveMaximum?: number;
    multipleOf?: number;
    allOf?: Schema[];
    $ref?: string;
    enum?: Value[];
    properties?: Record<string, Schema>;
    required?: string[];
    items?: Schema;
    minimum?: number;
    maximum?: number;
    minItems?: number;
    maxItems?: number;
    minLength?: number;
    maxLength?: number;
    format?: string;
    oneOf?: Schema[];
    anyOf?: Schema[];
}

export type Choices = number | ReadonlyMap<string, number>;

export class VariantRequired extends Error {
    constructor(
        readonly field: string,
        readonly options: Schema[],
    ) {
        super('Choose a variant for ' + field);
    }
}

function pointer(field: string, key: string) {
    return field + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1');
}

// Intersect constraints for construction. Always validate against the unmodified input afterwards.
function intersect(a: Schema, b: Schema): Schema {
    const result = { ...a, ...b };
    if (a.type && b.type) {
        const types = [a.type].flat().filter((t) => [b.type].flat().includes(t));
        if (!types.length && [a.type, b.type].flat().includes('integer') && [a.type, b.type].flat().includes('number'))
            {types.push('integer');}
        if (!types.length) throw Error('Incompatible schema types');
        result.type = types.length === 1 ? types[0] : types;
    }
    for (const k of ['minimum', 'exclusiveMinimum', 'minLength', 'minItems'] as const) {
        if (a[k] !== undefined && b[k] !== undefined) result[k] = Math.max(a[k], b[k]);
    }
    for (const k of ['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems'] as const) {
        if (a[k] !== undefined && b[k] !== undefined) result[k] = Math.min(a[k], b[k]);
    }
    if (a.required && b.required) result.required = [...new Set([...a.required, ...b.required])];
    if (a.enum && b.enum) result.enum = a.enum.filter((v) => b.enum!.includes(v));
    if (a.properties && b.properties) {
        result.properties = { ...a.properties, ...b.properties };
        for (const [k, v] of Object.entries(a.properties)) {
            if (Object.prototype.hasOwnProperty.call(b.properties, k))
                {result.properties[k] = { allOf: [v, b.properties[k]] };}
        }
    }
    if (a.items && b.items) result.items = { allOf: [a.items, b.items] };
    return result;
}

function resolver(root: unknown, choices?: Choices) {
    let remaining = 4096;
    function resolve(input: Schema, field: string, depth = 0): Schema {
        if (!input || typeof input !== 'object' || depth > 32 || --remaining < 0) throw Error('Cycle or size limit');
        const { $ref, allOf, oneOf, anyOf, ...base } = input;
        let s: Schema = base;
        if ($ref) {
            if (!$ref.startsWith('#/') && $ref !== '#') throw Error('Local references only');
            let target: unknown = root;
            for (const token of $ref === '#' ? [] : $ref.slice(2).split('/')) {
                const key = decodeURIComponent(token).replace(/~1/g, '/').replace(/~0/g, '~');
                if (!target || !Object.prototype.hasOwnProperty.call(target as object, key))
                    {throw Error('Missing reference');}
                target = (target as Record<string, unknown>)[key];
            }
            s = intersect(s, resolve(target as Schema, field, depth + 1));
        }
        for (const part of allOf ?? []) s = intersect(s, resolve(part, field, depth + 1));
        if (Array.isArray(s.type)) {
            const types = s.type.filter((t) => t !== 'null');
            if (types.length < 2) s.type = types[0] ?? 'null';
            else {
                if (oneOf || anyOf) throw Error('Multiple union constraints');
                return resolve({ ...s, type: undefined, anyOf: types.map((type) => ({ type })) }, field, depth + 1);
            }
        }
        if (oneOf && anyOf) throw Error('Multiple union constraints');
        const options = oneOf ?? anyOf;
        if (options) {
            const index = typeof choices === 'number' ? (field === '$' ? choices : undefined) : choices?.get(field);
            if (index === undefined) throw new VariantRequired(field, options);
            if (!Number.isInteger(index) || !options[index]) throw Error('Invalid variant');
            s = intersect(s, resolve(options[index], field, depth + 1));
        }
        return s;
    }
    return resolve;
}

function fixtureValidator(root: unknown) {
    const modern = /2020-12/.test(String((root as { $schema?: string })?.$schema));
    return schemaValidator({ strict: false, allErrors: true, validateFormats: true, multipleOfPrecision: 12 }, modern);
}

export function synthetic(schema: Schema, seed: number, root: unknown = schema, variant?: Choices, start = '$') {
    if (!Number.isSafeInteger(seed)) {
        throw Error('Invalid seed');
    }
    let state = seed >>> 0,
        budget = 1000;
    const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
    const resolve = resolver(root, variant);
    function build(input: Schema, depth: number, field = '$'): unknown {
        if (--budget < 0 || depth > 16) throw Error('Cycle or size limit');
        const s = resolve(input, field);
        if (s.const !== undefined) return s.const;
        if (s.enum?.length) {
            return s.enum[next() % s.enum.length];
        }
        if (s.type === 'object' || s.properties) {
            return Object.fromEntries(
                (s.required ?? Object.keys(s.properties ?? {})).map((k) => {
                    if (/password|secret|token|authorization|cookie|api.?key/i.test(k)) {
                        throw Error('Private binding required');
                    }
                    return [k, build(s.properties?.[k] ?? {}, depth + 1, pointer(field, k))];
                }),
            );
        }
        if (s.type === 'array') {
            const count = s.minItems ?? Math.min(1, s.maxItems ?? 1);
            if (count > 100) {
                throw Error('Array limit');
            }
            return Array.from({ length: count }, () => build(s.items!, depth + 1, field + '/*'));
        }
        if (s.type === 'null') {
            return null;
        }
        if (s.type === 'boolean') {
            return !!(next() % 2);
        }
        if (s.type === 'integer' || s.type === 'number') {
            const lower = Math.max(s.minimum ?? -Infinity, s.exclusiveMinimum ?? -Infinity);
            const upper = Math.min(s.maximum ?? Infinity, s.exclusiveMaximum ?? Infinity);
            if (lower > upper) throw Error('Contradictory bounds');
            const stride = s.multipleOf ?? (s.type === 'integer' ? 1 : undefined);
            if (stride !== undefined) {
                if (!Number.isFinite(stride) || stride <= 0) throw Error('Invalid multiple');
                const first = Number.isFinite(lower)
                    ? Math.ceil(lower / stride)
                    : Math.floor(Math.min(upper, 0) / stride);
                for (let offset = 0; offset <= 100; offset++) {
                    const value = Number(
                        ((first + (Number.isFinite(lower) ? offset : -offset)) * stride).toPrecision(15),
                    );
                    if (
                        value >= lower &&
                        value <= upper &&
                        value !== s.exclusiveMinimum &&
                        value !== s.exclusiveMaximum &&
                        (s.type !== 'integer' || Number.isInteger(value)) &&
                        Math.abs(value / stride - Math.round(value / stride)) < 1e-12
                    ) {
                        return value;
                    }
                }
                throw Error('No representable multiple within bounds');
            }
            if (lower !== -Infinity && lower !== s.exclusiveMinimum) return lower;
            if (upper !== Infinity && upper !== s.exclusiveMaximum) return upper;
            if (Number.isFinite(lower) && Number.isFinite(upper)) return lower / 2 + upper / 2;
            if (Number.isFinite(lower)) return lower + 1;
            return Number.isFinite(upper) ? upper - 1 : 0;
        }
        if (s.type !== 'string' || (s.minLength ?? 0) > 4096) {
            throw Error('Unsupported schema');
        }
        const id = next().toString(16).padStart(8, '0');
        if (s.format === 'email') {
            return id + '@example.invalid';
        }
        if (s.format === 'uuid') {
            return id + '-0000-4000-8000-000000000000';
        }
        if (s.format === 'hostname') return 'fixture-' + id + '.example.invalid';
        if (s.format === 'uri') return 'https://example.invalid/' + id;
        if (s.format === 'ipv4') return '192.0.2.' + ((next() % 254) + 1);
        if (s.format === 'ipv6') return '2001:db8::' + id.slice(0, 4);
        if (s.format === 'time') return '00:00:00Z';
        if (s.format === 'date') {
            return '2026-01-01';
        }
        if (s.format === 'date-time') {
            return '2026-01-01T00:00:00Z';
        }
        if (s.format) {
            throw Error('Unsupported format');
        }
        return ('sample-' + id).padEnd(s.minLength ?? 0, 'x').slice(0, s.maxLength);
    }
    const value = build(schema, 0, start);
    const validator = fixtureValidator(root);
    if (!validator.validate(root === schema ? schema : { ...(root as object), ...schema }, value)) {
        throw Error('Generated data failed validation');
    }
    return value;
}

export function partitions(schema: Schema, seed: number, precision: number, variant?: Choices) {
    if (!Number.isInteger(precision) || precision < 0 || precision > 8) {
        throw Error('Unsupported precision');
    }
    const positive = synthetic(schema, seed, schema, variant);
    const validate = fixtureValidator(schema).compile(schema);
    const cases: { field: string; rule: string; value: unknown; valid: boolean; violations: string[] }[] = [];
    const append = (field: string, rule: string, value: unknown) => {
        if (cases.length >= 500) {
            throw Error('Partition limit');
        }
        const valid = !!validate(value);
        cases.push({
            field,
            rule,
            value,
            valid,
            violations: (validate.errors ?? []).map((e) => e.instancePath + '/' + e.keyword),
        });
    };
    const bounds = (s: Schema, field: string, assign: (v: unknown) => unknown, current: unknown) => {
        const scale = s.type === 'integer' ? 1 : 10 ** precision;
        for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'] as const) {
            const limit = s[key];
            if (limit === undefined) {
                continue;
            }
            const base = Math.round(limit * scale);
            if (!Number.isSafeInteger(base) || base / scale !== limit) {
                throw Error('Precision cannot represent boundary');
            }
            for (const step of [-1, 0, 1]) {
                append(field, key, assign((base + step) / scale));
            }
        }
        for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems'] as const) {
            const limit = s[key];
            if (limit === undefined) continue;
            const array = key.endsWith('Items');
            if (!Number.isSafeInteger(limit) || limit < 0 || limit > (array ? 100 : 4096)) {
                throw Error('Boundary exceeds fixture limit');
            }
            const item =
                array && s.items
                    ? Array.isArray(current) && current.length
                        ? current[0]
                        : synthetic(s.items, seed, schema, variant, (field === '$' ? '$' : '$/' + field) + '/*')
                    : null;
            for (const step of [-1, 0, 1]) {
                const size = limit + step;
                if (size >= 0) append(field, key, assign(array ? Array(size).fill(item) : 'x'.repeat(size)));
            }
        }
        append(field, 'null', assign(null));
    };
    const resolve = resolver(schema, variant);
    function visit(input: Schema, current: unknown, path: string, assign: (v: unknown) => unknown) {
        const s = resolve(input, path);
        const label = path.startsWith('$/') ? path.slice(2) : path;
        if (path !== '$' || !s.properties) bounds(s, label, assign, current);
        if (Array.isArray(current) && current.length && s.items) {
            visit(s.items, current[0], path + '/*', (v) => assign([v, ...current.slice(1)]));
        }
        if (!s.properties || !current || typeof current !== 'object' || Array.isArray(current)) return;
        const row = current as Record<string, unknown>;
        for (const [key, child] of Object.entries(s.properties)) {
            if (/password|secret|token|authorization|cookie|api.?key/i.test(key)) continue;
            const absent = { ...row };
            delete absent[key];
            const next = pointer(path, key);
            append(next.slice(2), 'absent', assign(absent));
            visit(child, Object.prototype.hasOwnProperty.call(row, key) ? row[key] : undefined, next, (v) =>
                assign({ ...row, [key]: v }),
            );
        }
    }
    visit(schema, positive, '$', (v) => v);
    return { seed, positive, cases };
}

export function karateExamples(rows: Row[]) {
    if (!rows.length) throw Error('No rows');
    const keys = Object.keys(rows[0]);
    if (keys.some((k) => !/^[A-Za-z]\w*$/.test(k))) throw Error('Unsupported column');
    const header = '| ' + keys.map((k) => k + '!').join(' | ') + ' |';
    const body = rows.map(
        (row) =>
            '| ' +
            keys
                .map((k) => {
                    const text = JSON.stringify(row[k]);
                    if (text === undefined || /\||#\(|\$\{|<[^>]*>/.test(text)) throw Error('Unsafe table value');
                    return text;
                })
                .join(' | ') +
            ' |',
    );
    return ['Examples:', header, ...body].join('\n');
}

export function datasetPlan(request: string) {
    const match =
        /^(?:(?:generate|create|preview)\s+)?([1-9]\d{0,2})\s+(?:valid\s+)?(?:examples|records|rows|fixtures)(?:\s+(?:with\s+)?seed\s+(\d+))?$/i.exec(
            request.trim(),
        );
    if (!match || Number(match[1]) > 100 || Number(match[2] ?? 42) > 4294967196) {
        throw Error('Choose 1–100 records and a 32-bit seed');
    }
    return { count: Number(match[1]), seed: Number(match[2] ?? 42) };
}
export function dataset(schema: Schema, request: string, variant?: Choices) {
    const plan = datasetPlan(request);
    const rows: unknown[] = [];
    let size = 0;
    for (let i = 0; i < plan.count; i++) {
        const row = synthetic(schema, plan.seed + i, schema, variant);
        size += Buffer.byteLength(JSON.stringify(row));
        if (size > 1000000) throw Error('Reduce the dataset size');
        rows.push(row);
    }
    return { ...plan, variant: typeof variant === 'object' ? Object.fromEntries(variant) : variant, rows };
}
