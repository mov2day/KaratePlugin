import { schemaValidator } from '../../core/SchemaValidator';
import { formatRuntime } from './FormatRuntime';
import type { JsonSchema } from '../model/TestModel';

function standaloneCompiler(): typeof import('ajv/dist/standalone').default {
    return require('ajv/dist/standalone');
}

// Keep simple markers readable. These constraints need evaluation of the entire JSON value.
export function needsValidator(schema: JsonSchema): boolean {
    if (schema.type === 'array' && (!schema.items || typeof schema.items !== 'object' || !(schema.items as JsonSchema).properties)) {return true;}
    const json = JSON.stringify(schema);
    return /"(?:allOf|x-union-types|patternProperties|propertyNames|unevaluatedProperties|unevaluatedItems|anyOf|oneOf|dependentSchemas|dependentRequired|if|not|prefixItems|contains|minProperties|maxProperties|multipleOf)"\s*:/.test(json)
        || /"additionalProperties":\{|"enum":\s*\[\s*[[{]|"format":"(?:date|date-time|time|duration|ipv4|ipv6|uri|uri-reference|uri-template|json-pointer|relative-json-pointer|regex|byte|hostname)"|"uniqueItems":true|"pattern":|"const":"#/.test(json)
        || /"items":false|"additionalProperties":false|"const":[[{]/.test(json)
        || (Array.isArray(schema.enum) && schema.enum.some((v: unknown) => (v !== null && typeof v === 'object') || (typeof v === 'string' && v.startsWith('#'))))
        || (schema.items && typeof schema.items === 'object' && needsValidator(schema.items as JsonSchema))
        || schema.type === 'null'
        || Object.values(schema.properties ?? {}).some(child => !!child && typeof child === 'object' && needsValidator(child))
        || (Array.isArray(schema.required) && schema.required.some((k: string) => !schema.properties?.[k]));
}

// Ajv emits references to Node modules for a few operations. Supply local equivalents in
// the generated function. Never load modules or evaluate source from a specification.
const helpers = `
function same(a,b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    var keys=Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(function(k){return Object.prototype.hasOwnProperty.call(b,k) && same(a[k],b[k]);});
}
function require(name) {
    if (name==='ajv/dist/runtime/equal') return {default:same};
    if (name==='ajv/dist/runtime/ucs2length') return {default:function(v){return Array.from(v).length;}};
    if (name==='ajv-formats/dist/formats') return {fullFormats:{'date-time':{validate:getDateTime(true)},time:{validate:getTime(true)},date:{validate:date},uri:uri,regex:regex,byte:byte}};
    throw new Error('Unsupported validator dependency');
}`;

/** Emit a self-contained Karate JS function or refuse an incomplete conversion. */
export function responseValidator(schema: JsonSchema): string | undefined {
    try {
        const standalone = standaloneCompiler();
        const ajv = schemaValidator({ strict: false, code: {source:true, es5:true, lines:true}, multipleOfPrecision: 10 }, true);
        const code = standalone(ajv, ajv.compile(schema));
        if (code.length > 120000 || code.includes('"""') || /\brequire\("(?!ajv\/dist\/runtime\/(equal|ucs2length)"|ajv-formats\/dist\/formats")/.test(code)
            || /\.fullFormats(?!\.(date|time|uri|regex|byte)\b|\["date-time"\])/.test(code)) {return undefined;}
        return ['function fn(value) {','var module = {exports:{}};',code.includes('ajv-formats/dist/formats') ? formatRuntime : '',code.includes('require(') ? helpers : '',code,
            'return module.exports(JSON.parse(JSON.stringify(value)));','}'].join('\n');
    } catch {return undefined;}
}
