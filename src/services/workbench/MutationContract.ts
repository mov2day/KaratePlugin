import { JSON_SCHEMA, load } from 'js-yaml';
import { buildOpenApiModel } from '../../generation/adapters/openapi';

// Use the same local-only reference resolution as the generator. Never fetch a remote spec.
export function responseSchemas(text: string, method: string, status: number) {
    if (text.length > 2000000) { throw new Error('Choose an OpenAPI file under 2 MB.'); }
    const model = buildOpenApiModel(load(text, { schema: JSON_SCHEMA }), 'Mutation test');
    const choices = [];
    for (const op of model.operations) {
        if (op.method !== method.toUpperCase()) { continue; }
        const response = [String(status), Math.floor(status / 100) + 'XX', 'default']
            .map(key => op.responses.find(r => r.status === key)).find(Boolean);
        if (response?.schema) {
            const name = op.method + ' ' + op.path + ' · ' + response.status;
            choices.push({ label: name, name, schema: response.schema });
        }
    }
    return choices;
}
