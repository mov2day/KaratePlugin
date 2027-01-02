import { schemaValidator } from '../core/SchemaValidator';
import { randomUUID } from 'node:crypto';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { synthetic, VariantRequired } from '../core/Data';

type Schema = Parameters<typeof synthetic>[0];
type Media = { schema?: Schema; example?: unknown; examples?: Record<string, { value?: unknown }> };
type Content = { content?: Record<string, Media> };

function resolve<T>(spec: Spec, input: T): T {
    let value: unknown = input;
    const visited = new Set<string>();
    while (value && typeof value === 'object' && '$ref' in value) {
        const ref = value.$ref;
        if (
            typeof ref !== 'string' ||
            !ref.startsWith('#/') ||
            visited.has(ref) ||
            visited.size >= 32 ||
            Object.keys(value).length !== 1
        ) {
            throw Error('Unsupported or cyclic local reference');
        }
        visited.add(ref);
        value = spec;
        for (const segment of decodeURIComponent(ref.slice(2)).split('/')) {
            const key = segment.replace(/~1/g, '/').replace(/~0/g, '~');
            if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, key)) {
                throw Error('Missing local reference');
            }
            value = (value as Record<string, unknown>)[key];
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid local reference');
    }
    return value as T;
}

export class MockChoiceRequired extends Error {
    constructor(
        readonly route: string,
        readonly subject: string,
        readonly labels: string[],
    ) {
        super('Select one ' + subject + ' for ' + route);
    }
    get id() {
        return JSON.stringify([this.route, this.subject]);
    }
}
function select(route: string, subject: string, labels: string[], choices: ReadonlyMap<string, number>) {
    if (!labels.length) throw Error('Missing ' + subject + ' for ' + route);
    if (labels.length === 1) return labels[0];
    const request = new MockChoiceRequired(route, subject, labels);
    const index = choices.get(request.id);
    if (index === undefined) throw request;
    if (!Number.isInteger(index) || !labels[index]) throw Error('Invalid mock selection');
    return labels[index];
}

function mediaType(content: Content | undefined, route: string, subject: string, choices: ReadonlyMap<string, number>) {
    const keys = Object.keys(content?.content ?? {});
    if (!keys.length) return undefined;
    const supported = keys.filter((key) => /^application\/(?:[a-z0-9._-]+\+)?json$/i.test(key));
    return select(route, subject, supported, choices);
}

function generatedBody(schema: Schema, spec: Spec, route: string, choices: ReadonlyMap<string, number>) {
    const selected = new Map<string, number>();
    for (;;) {
        try {
            return synthetic(schema, 42, spec, selected);
        } catch (error) {
            if (!(error instanceof VariantRequired) || selected.has(error.field)) throw error;
            const subject = 'response variant for ' + error.field;
            const labels = error.options.map((s, i) => i + 1 + ' · ' + (s.type ?? s.$ref ?? 'schema'));
            const label = select(route, subject, labels, choices);
            selected.set(error.field, labels.indexOf(label));
        }
    }
}

function example(spec: Spec, route: string, choices: ReadonlyMap<string, number>, media?: Media) {
    if (!media) return undefined;
    const names = Object.keys(media.examples ?? {});
    const named = names.length
        ? [resolve(spec, media.examples![select(route, 'response example', names, choices)])]
        : [];
    if (named.length > 1 || (named.length && Object.prototype.hasOwnProperty.call(media, 'example'))) {
        throw Error('Select one response example');
    }
    if (named.length && !Object.prototype.hasOwnProperty.call(named[0], 'value')) {
        throw Error('An inline example value is required');
    }
    const value = named.length ? named[0].value : media.example;
    if (value === undefined) return undefined;
    const text = JSON.stringify(value);
    if (
        text.length > 65536 ||
        /password|authorization|cookie|secret|token|api[-_]?key|credential|bearer |#\(/i.test(text)
    ) {
        throw Error('Use a small synthetic example without credentials or expressions');
    }
    return JSON.parse(text);
}
function validator(spec: Spec, schema: Schema) {
    const ajv = schemaValidator({ strict: false, multipleOfPrecision: 12 }, spec.openapi?.startsWith('3.1.'));
    if (typeof schema === 'boolean') return ajv.compile(schema);
    return ajv.compile({ ...spec, ...schema });
}
interface Parameter {
    in: 'path' | 'query' | 'header' | 'cookie';
    name: string;
    required?: boolean;
    schema: Schema;
}
type Operation = {
    parameters?: Parameter[];
    responses: Record<string, Content>;
    requestBody?: Content & { required?: boolean };
};
export type Spec = { openapi?: string; paths: Record<string, Record<string, Operation>> };
export type Fault = { route: string; ordinal: number; action: '429' | '503' | 'disconnect' | 'delay' | 'malformed' };

function parametersFor(spec: Spec, parts: string[], shared: Parameter[], local: Parameter[]) {
    const all = new Map<string, Parameter>();
    for (const group of [shared, local]) {
        const names = new Set<string>();
        for (const entry of group) {
            const parameter = resolve(spec, entry);
            const param = { ...parameter, schema: resolve(spec, parameter.schema) };
            if (
                !param.name ||
                !['path', 'query', 'header', 'cookie'].includes(param.in) ||
                typeof param.schema?.type !== 'string' ||
                !['string', 'number', 'integer', 'boolean'].includes(param.schema.type)
            ) {
                throw Error('Unsupported request parameter');
            }
            const key = param.in + ':' + (param.in === 'header' ? param.name.toLowerCase() : param.name);
            if (names.has(key)) throw Error('Duplicate parameter');
            names.add(key);
            all.set(key, param);
        }
    }
    const checks = [...all.values()].map((param) => {
        const position = parts.indexOf('{' + param.name + '}');
        if (param.in === 'path' && position < 0) throw Error('Unknown path parameter');
        const validate = validator(spec, param.schema);
        return (req: IncomingMessage, url: URL, segments: string[]) => {
            let value: unknown;
            if (param.in === 'path') value = segments[position];
            if (param.in === 'query') {
                const values = url.searchParams.getAll(param.name);
                if (values.length > 1) return false;
                value = values[0];
            }
            if (param.in === 'header') value = req.headers[param.name.toLowerCase()];
            if (param.in === 'cookie') {
                const prefix = param.name + '=';
                value = req.headers.cookie
                    ?.split(';')
                    .map((v) => v.trim())
                    .find((v) => v.startsWith(prefix))
                    ?.slice(prefix.length);
            }
            if (value === undefined) return !param.required && param.in !== 'path';
            if (typeof value !== 'string') return false;
            if (param.schema.type === 'boolean') {
                if (value !== 'true' && value !== 'false') return false;
                value = value === 'true';
            } else if (param.schema.type !== 'string') {
                if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) return false;
                value = Number(value);
                if (!Number.isFinite(value)) return false;
            }
            return !!validate(value);
        };
    });
    return (req: IncomingMessage, url: URL, segments: string[]) => checks.every((check) => check(req, url, segments));
}

export function mockRoutes(spec: Spec, choices: ReadonlyMap<string, number> = new Map()) {
    const routes = [];
    const patterns = new Set<string>();
    for (const [pattern, item] of Object.entries(spec.paths)) {
        const methods = resolve(spec, item);
        const parts = pattern.split('/');
        const literal = parts.filter((p) => !p.startsWith('{')).length;
        for (const [method, operation] of Object.entries(methods)) {
            if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) {
                continue;
            }
            const canonical = method + ' ' + pattern.replace(/\{[^}]+\}/g, '{}');
            if (patterns.has(canonical)) throw Error('Ambiguous path template');
            patterns.add(canonical);
            const parameters = parametersFor(
                spec,
                parts,
                (methods.parameters as unknown as Parameter[]) ?? [],
                operation.parameters ?? [],
            );
            const codes = Object.keys(operation.responses).filter((c) => /^2\d\d$/.test(c));
            const key = method.toUpperCase() + ' ' + pattern;
            const code = select(key, 'success status', codes, choices);
            const response = resolve(spec, operation.responses[code]);
            const request = resolve(spec, operation.requestBody);
            const outputType = mediaType(response, key, 'response media type', choices);
            const inputType = mediaType(request, key, 'request media type', choices);
            const media = outputType ? response.content?.[outputType] : undefined;
            const schema = media?.schema;
            const explicit = example(spec, key, choices, media);
            const input = inputType ? request?.content?.[inputType]?.schema : undefined;
            if (operation.requestBody && input === undefined) throw Error('Expected JSON request schema');
            const validate = input === undefined ? undefined : validator(spec, input);
            const responseValidator = schema === undefined ? undefined : validator(spec, schema);
            const body =
                code === '204'
                    ? null
                    : explicit !== undefined
                      ? explicit
                      : schema && typeof schema === 'object'
                        ? generatedBody(schema, spec, key, choices)
                        : null;
            if (code !== '204' && responseValidator && !responseValidator(body)) {
                throw Error('Response does not match schema');
            }
            routes.push({
                key,
                inputType: inputType?.toLowerCase() ?? 'application/json',
                outputType: outputType?.toLowerCase() ?? 'application/json',
                method,
                parameters,
                parts,
                literal,
                body,
                validate,
                responseValidator,
                required: request?.required,
                code: Number(code),
            });
        }
    }
    if (!routes.length) {
        throw Error('No supported routes');
    }
    return routes.sort((a, b) => b.literal - a.literal);
}

export class LocalMock {
    readonly id = randomUUID();
    private generation = 0;
    get revision() {
        return this.generation;
    }
    private events: { route: string; status: number | 'closed'; at: number }[] = [];
    get history() {
        return this.events.map((e) => ({ ...e }));
    }
    async healthy() {
        const address = this.server.address();
        if (!address || typeof address === 'string' || this.closed) return false;
        try {
            const response = await fetch('http://127.0.0.1:' + address.port + '/.well-known/karate-health/' + this.id, {
                signal: AbortSignal.timeout(2000),
            });
            return response.status === 204;
        } catch {
            return false;
        }
    }
    private readonly seed = new Map<string, unknown>();
    snapshot() {
        return JSON.parse(JSON.stringify(Object.fromEntries(this.state)));
    }
    seedState(values: Record<string, unknown>) {
        if (this.closed) throw Error('Session unavailable');
        const rows = Object.entries(values);
        if (
            rows.length > 1000 ||
            JSON.stringify(values).length > 1024 * 1024 ||
            rows.some(([key]) => !key.startsWith('/'))
        ) {
            throw Error('Invalid seed');
        }
        this.seed.clear();
        for (const [k, v] of rows) {
            this.seed.set(k, JSON.parse(JSON.stringify(v)));
        }
        this.reset();
    }
    private readonly state = new Map<string, unknown>();
    private readonly counts = new Map<string, number>();
    private readonly deleted = new Set<string>();
    private readonly timers = new Set<NodeJS.Timeout>();
    private readonly server = createServer((req, res) => {
        this.handle(req, res).catch(() => {
            if (!res.headersSent) {
                res.writeHead(400);
            }
            res.end();
        });
    });
    private readonly faults = new Map<string, Fault>();
    private closed = false;
    get pendingFaults() {
        return [...this.faults.values()].map((f) => ({ ...f, ordinal: f.ordinal - (this.counts.get(f.route) ?? 0) }));
    }
    private children = new Set<LocalMock>();
    async withIsolatedSession<T>(run: (url: string) => Promise<T>): Promise<T> {
        if (this.closed || this.expired) throw Error('Mock unavailable');
        const child = new LocalMock(this.routes);
        this.children.add(child);
        try {
            child.seedState(Object.fromEntries(this.seed));
            for (const f of this.pendingFaults) child.inject(f);
            const url = await child.start();
            if (this.closed || !(await child.healthy())) throw Error('Mock stopped');
            return await run(url);
        } finally {
            this.children.delete(child);
            child.dispose();
        }
    }
    private expiry?: NodeJS.Timeout;
    get expired() {
        return !this.server.listening;
    }
    constructor(readonly routes: ReturnType<typeof mockRoutes>) {}
    reset() {
        this.generation++;
        this.state.clear();
        for (const [key, value] of this.seed) {
            this.state.set(key, value);
        }
        this.counts.clear();
        this.deleted.clear();
        this.faults.clear();
    }
    inject(fault: Fault) {
        if (
            !this.routes.some((r) => r.key === fault.route) ||
            !Number.isSafeInteger(fault.ordinal) ||
            this.closed ||
            this.faults.size >= 100 ||
            !['429', '503', 'disconnect', 'delay', 'malformed'].includes(fault.action) ||
            fault.ordinal < 1
        ) {
            throw Error();
        }
        const ordinal = (this.counts.get(fault.route) ?? 0) + fault.ordinal;
        const id = JSON.stringify([fault.route, ordinal]);
        if (!Number.isSafeInteger(ordinal) || this.faults.has(id)) {
            throw Error('Fault already scheduled or out of range');
        }
        this.generation++;
        this.faults.set(id, { ...fault, ordinal });
    }
    async start(port = 0) {
        if (this.closed || this.server.listening) throw Error('Session unavailable');
        await new Promise<void>((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(port, '127.0.0.1', () => resolve());
        });
        const address = this.server.address();
        if (!address || typeof address === 'string') {
            throw Error();
        }
        this.expiry = setTimeout(() => this.dispose(), 1800000);
        return 'http://127.0.0.1:' + address.port;
    }
    dispose() {
        if (this.closed) return;
        this.closed = true;
        for (const child of this.children) child.dispose();
        this.children.clear();
        clearTimeout(this.expiry);
        for (const timer of this.timers) {
            clearTimeout(timer);
        }
        this.timers.clear();
        this.seed.clear();
        this.server.close();
        this.server.closeAllConnections();
        this.reset();
    }
    private async handle(req: IncomingMessage, res: ServerResponse) {
        const stop = (code: number) => {
            res.writeHead(code);
            res.end();
        };
        if (req.headers.origin || !/^127\.0\.0\.1:\d+$/.test(req.headers.host ?? '')) {
            return stop(403);
        }
        const url = new URL(req.url!, 'http://127.0.0.1');
        if (req.method === 'GET' && url.pathname === '/.well-known/karate-health/' + this.id) return stop(204);
        const generation = this.generation;
        const parts = url.pathname.split('/').map(decodeURIComponent);
        const matches = this.routes.filter(
            (r) =>
                r.method === req.method?.toLowerCase() &&
                r.parts.length === parts.length &&
                r.parts.every((p, i) => p === parts[i] || (/^\{[^}]+\}$/.test(p) && parts[i])),
        );
        const route = matches[0];
        if (route && matches[1]?.literal === route.literal) return stop(409);
        if (!route) {
            return stop(404);
        }
        res.once('close', () => {
            this.events.push({
                route: route.key,
                status: res.writableFinished ? res.statusCode : 'closed',
                at: Date.now(),
            });
            if (this.events.length > 100) this.events.shift();
        });
        if (!route.parameters(req, url, parts)) return stop(400);
        let raw = '';
        req.setEncoding('utf8');
        for await (const chunk of req) {
            raw += chunk;
            if (raw.length > 65536) {
                return stop(413);
            }
        }
        if (this.closed || res.destroyed) return;
        if (generation !== this.generation) return stop(409);
        if (raw && req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== route.inputType) {
            return stop(415);
        }
        const data = raw ? JSON.parse(raw) : undefined;
        if ((route.required && !raw) || (raw && route.validate && !route.validate(data))) {
            return stop(400);
        }
        const count = (this.counts.get(route.key) ?? 0) + 1;
        this.counts.set(route.key, count);
        const faultId = JSON.stringify([route.key, count]);
        const fault = this.faults.get(faultId);
        if (fault) {
            this.faults.delete(faultId);
            switch (fault.action) {
                case '429':
                    res.setHeader('Retry-After', '1');
                    return stop(429);
                case '503':
                    return stop(503);
                case 'disconnect':
                    req.socket.destroy();
                    return;
                case 'malformed':
                    res.setHeader('Content-Type', 'application/json');
                    res.end('{');
                    return;
                case 'delay':
                    await new Promise<void>((resolve) => {
                        const finish = () => {
                            clearTimeout(timer);
                            this.timers.delete(timer);
                            res.off('close', finish);
                            resolve();
                        };
                        const timer = setTimeout(finish, 3000);
                        res.once('close', finish);
                        this.timers.add(timer);
                    });
                    if (res.destroyed) {
                        return;
                    }
            }
        }
        if (generation !== this.generation) return stop(409);
        let key = parts.map(encodeURIComponent).join('/');
        let stored = data;
        if (route.method === 'post') {
            const id = route.body?.id ?? data?.id;
            const itemRoutes = this.routes.filter(r => r.method === 'get' && r.parts.length === route.parts.length + 1 &&
                r.parts.slice(0,-1).every((part,i) => part === route.parts[i]) && /^\{[^}]+\}$/.test(r.parts[r.parts.length-1]));
            if (id !== undefined || itemRoutes.length) {
                if ((typeof id !== 'string' && !Number.isSafeInteger(id)) || !String(id).trim() ||
                    ['.','..'].includes(String(id)) || /[\\/]/.test(String(id)) ||
                    (raw && (!data || typeof data !== 'object' || Array.isArray(data)))) return stop(422);
                key += '/' + encodeURIComponent(String(id));
                if (this.state.has(key)) return stop(409);
                stored = { ...(route.body && typeof route.body === 'object' ? route.body : {}), ...data, id };
                if (itemRoutes.some(r => r.responseValidator && !r.responseValidator(stored))) return stop(422);
            }
        }
        const body = route.method === 'get' && this.state.has(key) ? this.state.get(key) : route.body;
        if (route.method === 'get' && this.deleted.has(key)) return stop(404);
        if (route.code !== 204 && route.responseValidator && !route.responseValidator(body)) return stop(422);
        if (route.method === 'delete') {
            if (this.deleted.size >= 1000) {
                return stop(507);
            }
            this.state.delete(key);
            this.deleted.add(key);
        } else if (['post', 'put', 'patch'].includes(route.method) && (raw || stored !== undefined)) {
            if (this.state.size >= 1000 && !this.state.has(key)) {
                return stop(507);
            }
            this.state.set(key, route.method === 'patch' ? { ...(this.state.get(key) as object), ...data } : stored);
            this.deleted.delete(key);
        } else if (this.deleted.has(key)) {
            return stop(404);
        }
        if (route.code === 204) {
            return stop(204);
        }
        res.writeHead(route.code, { 'Content-Type': route.outputType });
        res.end(JSON.stringify(body));
    }
}

export function renderMock(routes: ReturnType<typeof mockRoutes>) {
    const lines = ['Feature: Synthetic local routes', ''];
    for (const route of routes) {
        const pattern = route.parts.join('/');
        const json = JSON.stringify(route.body);
        if (!/^\/[A-Za-z0-9._/{}-]*$/.test(pattern) || /#\(|##\(|\r|\n/.test(json)) {
            throw Error('Unsupported literal');
        }
        lines.push(
            "Scenario: pathMatches('" + pattern + "') && methodIs('" + route.method + "')",
            '  * def responseStatus = ' + route.code,
        );
        if (route.code !== 204) {
            lines.push("  * def responseHeaders = { 'Content-Type': '" + route.outputType + "' }");
            lines.push('  * def response = ' + json);
        }
        lines.push('');
    }
    return [...lines, 'Scenario:', '  * def responseStatus = 404', ''].join('\n');
}
