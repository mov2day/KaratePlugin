import Ajv, { ValidateFunction } from 'ajv';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { JSON_SCHEMA, load } from 'js-yaml';
import { JsonSchema } from '../../generation/model/TestModel';

export interface Contract { name: string; schema: JsonSchema; modern?: boolean }
function resolve(root: JsonSchema, ref: string): JsonSchema {
    if (!ref.startsWith('#/')) { throw new Error('Mutation testing supports local schema references only.'); }
    let node = root;
    for (const part of ref.slice(2).split('/')) {
        const name = decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~');
        if (!node || !Object.prototype.hasOwnProperty.call(node, name)) { throw new Error('Unresolved OpenAPI reference.'); }
        node = node[name];
    }
    return node;
}

// Keep composition intact for validation. A flattened view is only used to propose candidates.
export function responseSchemas(text: string, method: string, status: number, headers: Record<string, unknown> = {}) {
    if (text.length > 2000000) { throw new Error('Choose an OpenAPI file under 2 MB.'); }
    const root = load(text, { schema: JSON_SCHEMA }) as JsonSchema;
    if (!root?.paths) { throw new Error('Expected an OpenAPI paths object.'); }
    const modern = /^3\.1/.test(root.openapi);
    const choices = [];
    for (const [route, pathItem] of Object.entries(root.paths as Record<string, JsonSchema>)) {
        const item = pathItem.$ref ? resolve(root, pathItem.$ref) : pathItem;
        const responses = item[method.toLowerCase()]?.responses;
        if (!responses) { continue; }
        const code = [String(status), Math.floor(status / 100) + 'XX', 'default'].find(k => responses[k]);
        if (!code) { continue; }
        const res = responses[code].$ref ? resolve(root, responses[code].$ref) : responses[code];
        const actual = String(Object.entries(headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1] ?? '').split(';')[0].trim().toLowerCase();
        const jsonMedia = Object.keys(res.content ?? {}).filter(k => /(?:\/|\+)json(?:;|$)/i.test(k));
        const media = actual ? jsonMedia.find(k => k.split(';')[0].trim().toLowerCase() === actual)
            : jsonMedia.length === 1 ? jsonMedia[0] : undefined;
        if (res.content && !media) {continue;}
        const raw = media ? res.content[media].schema : res.schema;
        if (!raw) { continue; }
        const name = method.toUpperCase() + ' ' + route + ' · ' + code;
        const schema = { ...raw, components: root.components, definitions: root.definitions ?? raw.definitions };
        choices.push({ label: name, name, schema, modern });
    }
    return choices;
}

export function compileContract(contract: Contract, body: unknown) {
    const ajv = contract.modern ? new Ajv2020({ strict: false, ownProperties: true }) : new Ajv({ strict: false, ownProperties: true });
    addFormats(ajv);
    // OpenAPI 3.0/Swagger boolean exclusive bounds predate JSON Schema's numeric keywords.
    const normalize = (node: JsonSchema): JsonSchema => {
        const out = { ...node };
        for (const bound of ['minimum', 'maximum']) {
            const key = bound === 'minimum' ? 'exclusiveMinimum' : 'exclusiveMaximum';
            if (typeof out[key] === 'boolean') {
                if (out[key] && typeof out[bound] === 'number') { out[key] = out[bound]; }
                else { delete out[key]; }
            }
        }
        return out;
    };
    const root = JSON.parse(JSON.stringify(contract.schema), (_, value) =>
        !contract.modern && value && typeof value === 'object' && !Array.isArray(value) ? normalize(value) : value);
    let valid: ValidateFunction;
    try {
        valid = ajv.compile(root);
    } catch {
        throw new Error('Could not compile the selected response schema. Check its constraints and local references.');
    }
    if ('$async' in valid) { throw new Error('Async schemas cannot be replayed.'); }
    if (!valid(body)) {
        throw new Error('Original response violates the selected contract (' + valid.errors?.[0]?.keyword + '). No score.');
    }
    let budget = 3000;
    function project(node: JsonSchema, value: unknown, depth: number): JsonSchema {
        if (!node || depth > 16 || --budget < 0) { return {}; }
        const result = { ...node };
        const branches = [...(node.allOf ?? [])];
        if (node.$ref) { branches.push(resolve(root, node.$ref)); }
        for (const choice of [...(node.anyOf ?? []), ...(node.oneOf ?? [])]) {
            const check = ajv.compile({ ...choice, components: root.components, definitions: root.definitions, $defs: root.$defs });
            if (check(value)) { branches.push(choice); }
        }
        for (const child of branches) {
            const part = project(child, value, depth + 1);
            const properties = { ...result.properties, ...part.properties };
            const required = [...new Set([...(result.required ?? []), ...(part.required ?? [])])];
            Object.assign(result, part, { properties, required });
        }
        if (result.properties && value && typeof value === 'object') {
            result.properties = Object.fromEntries(Object.entries(result.properties as Record<string, JsonSchema>).map(([k, v]) =>
                [k, project(v, (value as JsonSchema)[k], depth + 1)]));
        }
        if (result.items && Array.isArray(value)) { result.items = project(result.items, value[0], depth + 1); }
        return result;
    }
    return { valid, schema: project(root, body, 0) };
}
