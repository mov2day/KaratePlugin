import { typeMarker, valueAtPath } from './AssertionBuilder';
import { Mutation } from './MutationOperators';
import { maskDeep } from './Redaction';
import { HostResponse } from './SessionProtocol';

export interface MutationDetail {
    before: string;
    after: string;
    recommendation: string;
    assertion?: string;
}

function display(value: unknown): string {
    if (value === undefined) { return '(missing)'; }
    const text = JSON.stringify(maskDeep(value), null, 2);
    return text.length > 3000 ? text.slice(0, 3000) + '\n…' : text;
}

// Keep previews out of persisted reports. Never synthesize executable code from response values.
export function describeChange(original: HostResponse, changed: HostResponse, mutation: Mutation): MutationDetail {
    const { path, segments = [] } = mutation;
    const field = (r: HostResponse) => {
        if (path === 'responseStatus') { return r.status; }
        if (path === 'responseTime') { return r.timeMs; }
        return valueAtPath(path.startsWith('responseHeaders') ? r.headers : r.body, segments);
    };
    const before = field(original);
    const after = field(changed);
    let assertion: string | undefined;
    let recommendation = 'Check the business rule for this field before adding an assertion.';
    if (path === 'responseStatus') {
        assertion = 'status ' + original.status;
    } else if (path === 'responseTime') {
        recommendation = 'Use assert responseTime < your agreed latency limit in milliseconds.';
    } else if (path.startsWith('responseHeaders')) {
        const name = String(segments[0]);
        if (/^[\w-]+$/.test(name) && after === undefined) { assertion = 'match header ' + name + " == '#notnull'"; }
        else { recommendation = 'Check the required header value or media type.'; }
    } else if (/^response(?:\.[a-zA-Z_$][\w$]*|\[\d+\])*$/.test(path)) {
        if (after === undefined) { assertion = "match " + path + " == '#present'"; }
        else if (before === null) { assertion = 'match ' + path + ' == null'; }
        else if (after === null || typeof before !== typeof after || Array.isArray(before) !== Array.isArray(after)) {
            assertion = "match " + path + " == '" + typeMarker(before) + "'";
        } else if (Array.isArray(before) && Array.isArray(after) && before.length && !after.length) {
            assertion = 'assert ' + path + '.length > 0';
        } else if (typeof before === 'string' && before && after === '') {
            assertion = "match " + path + " == '#string? _.length > 0'";
        } else if (typeof before === 'number' && before >= 0 && typeof after === 'number' && after < 0) {
            assertion = "match " + path + " == '#number? _ >= 0'";
        } else if (Array.isArray(before)) {
            recommendation = 'Check the expected item count, order or uniqueness for this collection.';
        } else if (mutation.category === 'Contract') {
            recommendation = 'Check the schema constraint for this path, including allowed values and bounds.';
        }
    }
    return { before: display(before), after: display(after), assertion, recommendation: assertion ?? recommendation };
}
