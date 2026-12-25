import Ajv from 'ajv/dist/2020';
import formats from 'ajv-formats';
import standalone from 'ajv/dist/standalone';
import type { JsonSchema } from '../model/TestModel';

// Keep simple markers readable. These constraints need evaluation of the entire JSON value.
export function needsValidator(schema: JsonSchema): boolean {
    const json = JSON.stringify(schema);
    return /"(?:patternProperties|propertyNames|unevaluatedProperties|unevaluatedItems|anyOf|oneOf|dependentSchemas|dependentRequired|if|not|prefixItems|contains|minProperties|maxProperties|multipleOf)"\s*:/.test(json)
        || /"additionalProperties":\{|"enum":\s*\[\s*[[{]|"format":"(?:date|ipv6|uri)"|"uniqueItems":true|"pattern":|"const":"#/.test(json)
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
function dateValid(s) {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)) return false;
    var y=Number(s.slice(0,4)), m=Number(s.slice(5,7)), d=Number(s.slice(8));
    var leap=y%4===0 && (y%100!==0 || y%400===0);
    return d>0 && d<=[0,31,leap?29:28,31,30,31,30,31,31,30,31,30,31][m];
}
function require(name) {
    if (name==='ajv/dist/runtime/equal') return {default:same};
    if (name==='ajv/dist/runtime/ucs2length') return {default:function(v){return Array.from(v).length;}};
    if (name==='ajv-formats/dist/formats') return {fullFormats:{'date-time':{validate:function(s){
        return dateValid(s.slice(0,10)) && /^[Tt ](?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:[.][0-9]+)?(?:[Zz]|[+-](?:[01][0-9]|2[0-3]):?[0-5][0-9])$/.test(s.slice(10));
    }},date:{validate:dateValid},uri:function(s){return /^[a-z][a-z0-9+.\\-]*:[^\\s]*$/i.test(s);}}};
    throw new Error('Unsupported validator dependency');
}`;

/** Emit a self-contained Karate JS function or refuse an incomplete conversion. */
export function responseValidator(schema: JsonSchema): string | undefined {
    try {
        const ajv = formats(new Ajv({ strict: false, code: {source:true, es5:true, lines:true}, multipleOfPrecision: 10 }));
        const code = standalone(ajv, ajv.compile(schema));
        if (code.length > 120000 || code.includes('"""') || /\brequire\("(?!ajv\/dist\/runtime\/(equal|ucs2length)"|ajv-formats\/dist\/formats")/.test(code)
            || /\.fullFormats(?!\.(date|uri)\b|\["date-time"\])/.test(code)) {return undefined;}
        return ['function fn(value) {','var module = {exports:{}};',code.includes('require(') ? helpers : '',code,
            'return module.exports(JSON.parse(JSON.stringify(value)));','}'].join('\n');
    } catch {return undefined;}
}
