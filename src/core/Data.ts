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

export function synthetic(schema: Schema, seed: number, root: unknown = schema, variant?: number) {
    if (!Number.isSafeInteger(seed)) {
        throw Error('Invalid seed');
    }
    let state = seed >>> 0,
        budget = 1000;
    const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
    function build(s: Schema, depth: number): unknown {
        if (--budget < 0 || depth > 16 || !s) {
            throw Error('Cycle or size limit');
        }
        if (s.$ref) {
            if (!s.$ref.startsWith('#/')) {
                throw Error('Local references only');
            }
            let target: unknown = root;
            for (const token of s.$ref.slice(2).split('/')) {
                const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
                if (!target || !Object.prototype.hasOwnProperty.call(target, key)) {
                    throw Error('Missing reference');
                }
                target = (target as Record<string, unknown>)[key];
            }
            const { $ref, ...siblings } = s;
            if (!target || typeof target !== 'object') throw Error('Unsupported reference');
            return build({ ...target, ...siblings }, depth + 1);
        }
        if (s.const !== undefined) return s.const;
        if (Array.isArray(s.type)) {
            const options = s.type.filter((t) => t !== 'null');
            if (options.length !== 1) throw Error('Choose a single non-null type');
            return build({ ...s, type: options[0] }, depth + 1);
        }
        if (s.allOf) {
            const { allOf, ...common } = s;
            let merged: Schema = common;
            for (const branch of allOf) {
                if (branch.$ref || branch.allOf) throw Error('Resolve nested intersections first');
                merged = {
                    ...merged,
                    ...branch,
                    required: [...new Set([...(merged.required ?? []), ...(branch.required ?? [])])],
                    properties:
                        merged.properties || branch.properties
                            ? { ...merged.properties, ...branch.properties }
                            : undefined,
                };
                if (!merged.required?.length) delete merged.required;
            }
            return build(merged, depth + 1);
        }
        if (s.oneOf || s.anyOf) {
            const options = s.oneOf ?? s.anyOf!;
            if (depth !== 0 || variant === undefined || !Number.isInteger(variant) || !options[variant]) {
                throw Error('Choose a variant');
            }
            const common = { ...s };
            delete common.oneOf;
            delete common.anyOf;
            return build({ ...common, ...options[variant] }, depth + 1);
        }
        if (s.enum?.length) {
            return s.enum[next() % s.enum.length];
        }
        if (s.type === 'object' || s.properties) {
            return Object.fromEntries(
                (s.required ?? Object.keys(s.properties ?? {})).map((k) => {
                    if (/password|secret|token|authorization|cookie|api.?key/i.test(k)) {
                        throw Error('Private binding required');
                    }
                    return [k, build(s.properties![k], depth + 1)];
                }),
            );
        }
        if (s.type === 'array') {
            const count = s.minItems ?? Math.min(1, s.maxItems ?? 1);
            if (count > 100) {
                throw Error('Array limit');
            }
            return Array.from({ length: count }, () => build(s.items!, depth + 1));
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
                        Number.isInteger(value / stride)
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
    const value = build(schema, 0);
    const validator = schemaValidator({ strict: false, validateFormats: true });
    if (!validator.validate(root === schema ? schema : { ...(root as object), ...schema }, value)) {
        throw Error('Generated data failed validation');
    }
    return value;
}

export function partitions(schema: Schema, seed: number, precision: number, variant?: number) {
    if (!Number.isInteger(precision) || precision < 0 || precision > 8) {
        throw Error('Unsupported precision');
    }
    const positive = synthetic(schema, seed, schema, variant);
    const validate = schemaValidator({ strict: false, allErrors: true }).compile(schema);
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
    const bounds = (s: Schema, field: string, assign: (v: unknown) => unknown) => {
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
            const item = array && s.items ? synthetic(s.items, seed, schema) : null;
            for (const step of [-1, 0, 1]) {
                const size = limit + step;
                if (size >= 0) append(field, key, assign(array ? Array(size).fill(item) : 'x'.repeat(size)));
            }
        }
        append(field, 'null', assign(null));
    };
    if (schema.properties && positive && typeof positive === 'object' && !Array.isArray(positive)) {
        for (const [name, child] of Object.entries(schema.properties)) {
            if (/password|secret|token|authorization|cookie|api.?key/i.test(name)) continue;
            const absent: Record<string, unknown> = { ...positive };
            delete absent[name];
            append(name, 'absent', absent);
            bounds(child, name, (v) => ({ ...positive, [name]: v }));
        }
    } else {
        bounds(schema, '$', (v) => v);
    }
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
    if (!match || Number(match[1]) > 100 || Number(match[2] ?? 42) > 4294967196)
        {throw Error('Choose 1–100 records and a 32-bit seed');}
    return { count: Number(match[1]), seed: Number(match[2] ?? 42) };
}
export function dataset(schema: Schema, request: string, variant?: number) {
    const plan = datasetPlan(request);
    const rows: unknown[] = [];
    let size = 0;
    for (let i = 0; i < plan.count; i++) {
        const row = synthetic(schema, plan.seed + i, schema, variant);
        size += Buffer.byteLength(JSON.stringify(row));
        if (size > 1000000) throw Error('Reduce the dataset size');
        rows.push(row);
    }
    return { ...plan, variant, rows };
}
