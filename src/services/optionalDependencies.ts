// Keep these dependencies inside the VSIX bundle. Initialize their module graphs
// only when a command actually needs an HTTP client or a parser. Node and
// esbuild both cache the result, including Axios defaults and interceptors.
export function httpClient(): typeof import('axios').default {
    return require('axios');
}

export function openApiReader(): typeof import('@apidevtools/swagger-parser') {
    return require('@apidevtools/swagger-parser');
}

export function htmlParser(): typeof import('parse5') {
    return require('parse5');
}
