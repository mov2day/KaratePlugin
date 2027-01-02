import type { Options } from 'ajv';

function addFormats(): typeof import('ajv-formats').default {
    return require('ajv-formats');
}

// Avoid initializing both schema dialects and compiling meta-schemas at activation.
// Only module code is shared. Each caller retains its own options and schema cache.
export function schemaValidator(options: Options, modern = false) {
    const Validator: typeof import('ajv').default | typeof import('ajv/dist/2020').default =
        modern ? require('ajv/dist/2020') : require('ajv');
    const formats = addFormats();
    return formats(new Validator(options));
}
