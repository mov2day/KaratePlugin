// Pure Postman collection -> GenerationModel + planned features adapter. No vscode, no logger, no I/O.
// Reuses the pure script/body conversion in ./postmanScript (also used by the legacy PostmanToKarateConverter).
import type { KarateScenario, KarateStep } from '../../types';
import type { PostmanAuth, PostmanBody, PostmanCollection, PostmanEnvironment, PostmanItem, PostmanRequest } from '../../services/postmanParser';
import type { GeneratorConfig, ScenarioCategory } from '../config/GeneratorConfig';
import type { GenerationModel, OperationModel, ResponseModel, SecurityScheme } from '../model/TestModel';
import { observedResponse } from './observedResponse';
import { responseChecksFor } from '../plan/ResponseChecks';
import { planAuth, unsupportedReason } from '../plan/AuthSchemes';
import type { PlannedFeature } from '../plan/OpenApiPlanner';
import { slug } from '../plan/slug';
import { camelName, containsCredentialValue, credentialKeys, isOversized, oversizedReason, redactCredentialText, SECRET_HEADER, SECRET_NAME, upperSnake } from './secrets';
import { analyzePreRequestScript, analyzeTestScript, convertBody } from './postmanScript';
import type { ScriptAnalysis } from './postmanScript';

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface PostmanModelOptions {
    config: GeneratorConfig;
    collectionName: string;
}

export interface PostmanBuild {
    model: GenerationModel;
    features: PlannedFeature[];
    /** Classpath-relative files (`data/<collection>-variables.json`); the caller prefixes the classpath root. */
    files: { path: string; content: string; owner: 'user' }[];
    unsupported: { sourceRef: string; reason: string }[];
    warnings: string[];
}

const MAX_COMMENT = 120;

const st = (keyword: KarateStep['keyword'], text: string, extra: Partial<KarateStep> = {}): KarateStep => ({ keyword, text, ...extra });
const q = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n')}'`;
const idn = (name: string): string => {
    const s = name.replace(/[^A-Za-z0-9_]/g, '_');
    return /^\d/.test(s) ? `_${s}` : s || '_';
};
const camel = camelName;
const normTag = (t: string): string => (t.startsWith('@') ? t : `@${t}`);
const isNumberLiteral = (s: string): boolean => /^(?:0|[1-9]\d{0,14})(?:\.\d+)?$/.test(s);
// Variable names are bounded (200 chars) so an unclosed `{{` run cannot rescan the rest of the text.
const VAR_RE = /\{\{([^}]{1,200})\}\}/g;
const decoded = (value: string): string => {
    try {return decodeURIComponent(value);} catch {return value;}
};
const namesIn = (s: string): string[] => [...s.matchAll(VAR_RE)].map(m => m[1].trim());
const safeComment = (s: string): string => s.replace(/\s+/g, ' ').replace(/\bTODO\b/g, 'todo').trim();

interface Entry {
    name: string;
    folders: string[];
    request: PostmanRequest;
    auth?: PostmanAuth;
    pre: string;
    test: string;
    method: string;
    pathLabel: string;
    sourceRef: string;
    /** Saved response examples (`item.response[]`), one per status. */
    saved: ResponseModel[];
    /** Model-only business text: folder path, request description, `pm.test` titles, saved example names. Already scrubbed. */
    about?: string;
}

type UrlSplit =
    | { kind: 'var'; name: string; rest: string; query: string }
    | { kind: 'literal'; origin: string; full: string; rest: string; query: string }
    | { kind: 'relative'; rest: string; query: string };

function execText(item: { event?: { listen: string; script?: { exec?: string[] | string } }[] }, listen: 'prerequest' | 'test'): string {
    const parts: string[] = [];
    for (const e of item.event ?? []) {
        if (e.listen !== listen) {continue;}
        const ex = e.script?.exec;
        parts.push(Array.isArray(ex) ? ex.join('\n') : typeof ex === 'string' ? ex : '');
    }
    return parts.join('\n').trim();
}

const textOf = (d: unknown): string => (typeof d === 'string' ? d : d && typeof (d as { content?: unknown }).content === 'string' ? (d as { content: string }).content : '');

/** Titles of `pm.test("title", ...)` calls (script code is never copied, only the quoted title). */
function pmTestTitles(script: string): string[] {
    const out: string[] = [];
    for (const m of script.matchAll(/pm\.test\(\s*(["'`])((?:\\.|(?!\1)[^\\\n]){1,200})\1/g)) {out.push(m[2]);}
    return [...new Set(out)].slice(0, 8);
}

/** Business description for the model from folders, descriptions, test titles and saved example names, with credential text redacted. */
function aboutText(item: PostmanItem, folders: string[], request: PostmanRequest, test: string): string | undefined {
    const parts: string[] = [];
    if (folders.length > 0) {parts.push(`Folder: ${folders.join(' > ')}`);}
    const desc = textOf(request.description) || textOf(item.description);
    if (desc.trim()) {parts.push(desc.trim());}
    const titles = pmTestTitles(test);
    if (titles.length > 0) {parts.push(`Checks: ${titles.join('; ')}`);}
    const examples = (Array.isArray(item.response) ? item.response : []).filter(r => r && Number.isInteger(r.code) && typeof r.name === 'string' && r.name.trim()).map(r => `${r.code} ${r.name!.trim()}`);
    if (examples.length > 0) {parts.push(`Saved examples: ${[...new Set(examples)].slice(0, 6).join('; ')}`);}
    if (parts.length === 0) {return undefined;}
    return redactCredentialText(parts.join('\n').replace(/[ \t]+/g, ' ')).text.trim() || undefined;
}

function rawUrl(request: PostmanRequest): string {
    const u: any = request.url;
    if (typeof u === 'string') {return u;}
    if (u?.raw) {return String(u.raw);}
    const host = Array.isArray(u?.host) ? u.host.join('.') : String(u?.host ?? '');
    const path = Array.isArray(u?.path) ? u.path.join('/') : '';
    return `${u?.protocol ? `${u.protocol}://` : ''}${host}${path ? `/${path}` : ''}`;
}

function splitUrl(raw: string): UrlSplit {
    const cut = raw.search(/[?#]/);
    const noQuery = cut < 0 ? raw : raw.slice(0, cut);
    const query = cut >= 0 && raw[cut] === '?' ? raw.slice(cut + 1).split('#')[0] : '';
    const v = /^\{\{([^}]+)\}\}(.*)$/.exec(noQuery);
    if (v) {return { kind: 'var', name: v[1].trim(), rest: v[2], query };}
    const l = /^(https?:\/\/[^/?#]+)(.*)$/i.exec(noQuery);
    if (l) {return { kind: 'literal', origin: l[1], full: noQuery, rest: l[2], query };}
    return { kind: 'relative', rest: noQuery, query };
}

const authBlock = (auth: PostmanAuth, key: string): string | undefined => {
    const arr = (auth as any)[auth.type] as { key: string; value: unknown }[] | undefined;
    const v = arr?.find(a => a.key === key)?.value;
    return v === undefined || v === null ? undefined : String(v);
};

interface Member {
    entry: Entry;
    pre: ScriptAnalysis | null;
    test: ScriptAnalysis | null;
}

/** Saved Postman examples as response models (status, headers, content type, JSON body). */
function savedResponses(item: PostmanItem): ResponseModel[] {
    const out: ResponseModel[] = [];
    for (const r of Array.isArray(item.response) ? item.response : []) {
        if (!r || typeof r !== 'object' || !Number.isInteger(r.code)) {continue;}
        const headers = (Array.isArray(r.header) ? r.header : []).filter(h => h && typeof h.key === 'string' && typeof h.value === 'string' && !h.disabled);
        const model = observedResponse(String(r.code), headers, r.body);
        if (!out.some(o => o.status === model.status)) {out.push(model);}
    }
    return out;
}

// Scan assignment targets without consuming the RHS. A single script line can
// contain several statements, and unsupported expressions may contain semicolons.
function redactPreRequestLine(line: string, sensitive: ReadonlySet<string>): string {
    const targets = /(?:pm\.\w+\.set|postman\.set\w+Variable)\s*\(\s*(['"])([^'"]+)\1\s*,/g;
    for (const [, , name] of line.matchAll(targets)) {
        if (sensitive.has(name) || SECRET_NAME.test(name)) {return '[REDACTED]';}
    }
    return line;
}

// Follow sensitive value references before emitting variables or collection evidence.
function credentialVariables(collection: PostmanCollection, vars: Map<string,string>): Set<string> {
    const sensitive = new Set([...vars.keys()].filter(k => SECRET_NAME.test(k)));
    const visit = (item: PostmanItem) => {
        item.item?.forEach(visit);
        const r = item.request;
        if (!r) {return;}
        const pre = analyzePreRequestScript(execText(item, 'prerequest'));
        const field = (key: string, value: unknown) => {
            const name = key.replace(VAR_RE, (_, raw: string) => {
                const k = raw.trim();
                if (pre.unsupported.length) {return 'password';}
                const line = pre.lines.filter(l => l.startsWith('* def ' + k + ' = ')).pop();
                return line ? line.match(/^\* def \S+ = (['"])([\w.-]+)\1$/)?.[2] ?? 'password' : vars.get(k) || 'password';
            });
            if (SECRET_HEADER.test(name) || SECRET_NAME.test(name)) {
                for (const n of namesIn(JSON.stringify(value ?? ''))) {sensitive.add(n);}
            }
        };
        for (const h of [...(r.header ?? []), ...(r.body?.urlencoded ?? []), ...(r.body?.formdata ?? []), ...((r.url as any)?.query ?? [])]) {
            if (!h.disabled && h.key) {field(h.key,h.value);}
        }
        for (const pair of (splitUrl(rawUrl(r)).query ?? '').split('&')) {
            const [key,...rest] = pair.split('=');
            field(decoded(key),decoded(rest.join('=')));
        }
        if (r.body?.raw) {
            try {
                const normalized = r.body.raw.replace(/([:\[,]\s*)(\{\{[^}]{1,200}\}\})(?=\s*[,}\]])/g, '$1"$2"');
                JSON.parse(normalized,(key,value) => {if (key) {field(key,value);} return value;});}
            catch {if (/password|secret|token|api[-_]?key|\{\{[^}]{1,200}\}\}\s*"?\s*:/i.test(r.body.raw)) {
                namesIn(r.body.raw).forEach(n => sensitive.add(n));
            }}
        }
    };
    collection.item?.forEach(visit);
    for (const key of sensitive) {namesIn(vars.get(key) ?? '').forEach(n => sensitive.add(n));}
    return sensitive;
}

export function buildPostmanModel(collection: PostmanCollection, env?: PostmanEnvironment | null, opts?: PostmanModelOptions): PostmanBuild {
    if (!opts?.config) {throw new Error('buildPostmanModel: "opts.config" is required');}
    const config = opts.config;
    const collectionName = opts.collectionName || collection.info?.name || 'collection';
    const urlVar = config.config.urlVariable;
    const checkOpts = { mode: config.scenarios.responseChecks ?? 'basic', responseTimeMs: config.scenarios.responseTimeMs ?? 0 } as const;
    const stubOp = (e: Entry): OperationModel => ({ id: '', method: e.method, path: e.pathLabel, tags: [], pathParams: [], queryParams: [], headerParams: [], responses: [], security: 'none', sourceRef: e.sourceRef });
    const warnings: string[] = [];
    const warned = new Set<string>();
    const warnOnce = (m: string): void => { if (!warned.has(m)) { warned.add(m); warnings.push(m); } };
    const unsupported: { sourceRef: string; reason: string }[] = [];

    // ---- variables (environment current value wins over the collection value)
    const vars = new Map<string, string>();
    for (const v of collection.variable ?? []) {
        if (!v.disabled && v.key) {vars.set(v.key, v.value === undefined || v.value === null ? '' : String(v.value));}
    }
    for (const v of env?.values ?? []) {
        if (v.enabled !== false && v.key) {vars.set(v.key, v.value === undefined || v.value === null ? '' : String(v.value));}
    }

    // ---- walk the collection (order preserved, auth inherited, disabled items skipped)
    const entries: Entry[] = [];
    const scriptNotes = (where: string, item: { event?: any[] }): void => {
        if (execText(item, 'prerequest') || execText(item, 'test')) {
            unsupported.push({ sourceRef: where, reason: `${where}-level pm script is not converted; copy its logic into the scenarios that need it` });
            warnings.push(`${where}-level Postman script was not converted`);
        }
    };
    scriptNotes('collection', collection as any);
    const walk = (items: PostmanItem[], folders: string[], inherited: PostmanAuth | undefined): void => {
        for (const item of items ?? []) {
            if ((item as any).disabled === true) {continue;}
            if (item.item) {
                scriptNotes(`folder "${item.name}"`, item);
                walk(item.item, [...folders, item.name], ((item as any).auth as PostmanAuth | undefined) ?? inherited);
                continue;
            }
            if (!item.request) {continue;}
            const request: PostmanRequest = typeof (item.request as any) === 'string' ? { method: 'GET', url: item.request as unknown as string } : item.request;
            const method = String(request.method || 'GET').toUpperCase();
            const split = splitUrl(rawUrl(request));
            const segs = split.rest.split('/').filter(Boolean);
            const pathLabel = `/${segs.join('/')}`;
            entries.push({
                name: item.name, folders, request, auth: request.auth ?? inherited,
                pre: execText(item, 'prerequest'), test: execText(item, 'test'),
                method, pathLabel, sourceRef: `${method} ${pathLabel}`, saved: savedResponses(item),
                about: aboutText(item, folders, request, execText(item, 'test'))
            });
        }
    };
    walk(collection.item ?? [], [], collection.auth);

    // ---- secret names: by key, plus any variable referenced from a secret-looking header
    const secret = credentialVariables(collection, vars);
    for (const k of vars.keys()) {if (SECRET_NAME.test(k)) {secret.add(k);}}
    const markSecretRefs = (text: string): void => { for (const n of namesIn(text)) {secret.add(n);} };
    for (const e of entries) {
        for (const h of e.request.header ?? []) {if (!h.disabled && SECRET_HEADER.test(h.key)) {markSecretRefs(h.value ?? '');}}
    }
    const secretDefs = new Map<string, string>(); // karate var -> env var
    const secretVar = (name: string): string => {
        const v = idn(name);
        if (!secretDefs.has(v)) {secretDefs.set(v, upperSnake(name));}
        return v;
    };

    // ---- base URL
    let baseVar: string | undefined;
    let baseOrigin: string | undefined;
    let baseUrl: string | undefined;
    if (entries.length > 0) {
        const first = splitUrl(rawUrl(entries[0].request));
        if (first.kind === 'var') {
            baseVar = first.name;
            baseUrl = vars.get(baseVar) || undefined;
            if (!baseUrl) {warnOnce(`Base URL variable "${baseVar}" has no value; karate-config falls back to its default, set -DbaseUrl or ${upperSnake(baseVar)}`);}
        } else if (first.kind === 'literal') {
            baseOrigin = first.origin;
            baseUrl = first.origin;
            warnOnce('The first request uses a literal host; it was moved into karate-config as the base URL');
        }
    }

    // ---- security schemes
    const schemes: SecurityScheme[] = [];
    const schemeOf = (auth: PostmanAuth | undefined): SecurityScheme | undefined => {
        if (!auth || auth.type === 'noauth') {return undefined;}
        let s: SecurityScheme | undefined;
        if (auth.type === 'bearer') {s = { name: 'bearer', kind: 'bearer' };}
        else if (auth.type === 'basic') {s = { name: 'basic', kind: 'basic' };}
        else if (auth.type === 'apikey') {
            const key = authBlock(auth, 'key') || 'X-API-Key';
            const where = authBlock(auth, 'in') === 'query' ? 'query' : 'header';
            s = { name: `apikey-${slug(key) || 'key'}`, kind: 'apiKey', in: where, paramName: key };
        } else if (auth.type === 'oauth2') {
            const grant = authBlock(auth, 'grant_type') ?? 'authorization_code';
            const flow = /client/.test(grant) ? 'clientCredentials' : /password/.test(grant) ? 'password' : /implicit/.test(grant) ? 'implicit' : 'authorizationCode';
            const rawToken = authBlock(auth, 'accessTokenUrl') ?? '';
            const tokenUrl = rawToken.replace(VAR_RE, (m, n: string) => (vars.has(n.trim()) && !secret.has(n.trim()) ? vars.get(n.trim())! : m));
            const scopes = (authBlock(auth, 'scope') ?? '').split(/[\s,]+/).filter(x => x && !x.includes('{{'));
            s = { name: 'oauth2', kind: 'oauth2', flow, tokenUrl: tokenUrl.includes('{{') ? '' : tokenUrl, ...(scopes.length > 0 ? { scopes } : {}) };
        }
        if (!s) {return undefined;}
        if (!schemes.some(x => x.name === s!.name)) {schemes.push(s);}
        return s;
    };
    // Each request names its own scheme, so the primary one is chosen by how many requests use it.
    const usage = entries.flatMap(e => {
        const sch = schemeOf(e.auth);
        return sch ? [{ security: [sch.name] } as OperationModel] : [];
    });
    const authPlan = planAuth(schemes, usage);
    for (const s of authPlan.unsupported) {
        const reason = unsupportedReason(s);
        unsupported.push({ sourceRef: `auth:${s.name}`, reason });
        warnings.push(`Auth "${s.name}": ${reason}`);
    }

    // ---- variable usage
    const varsOut = new Map<string, string>();

    // ---- script analysis (once per request)
    const analysed = new Map<Entry, Member>();
    let pmTests = 0;
    for (const e of entries) {
        const m: Member = {
            entry: e,
            pre: e.pre ? analyzePreRequestScript(e.pre) : null,
            test: e.test ? analyzeTestScript(e.test) : null
        };
        analysed.set(e, m);
        for (const w of [...(m.pre?.warnings ?? []), ...(m.test?.warnings ?? [])]) {warnOnce(`${e.sourceRef}: ${w}`);}
        pmTests += (e.test.match(/pm\.test\(/g) ?? []).length;
    }
    if (pmTests > 0) {warnOnce(`${pmTests} pm.test block(s) were flattened into plain assertions; test titles are not kept as comments`);}

    const referenced = (e: Entry): Set<string> => {
        const out = new Set<string>();
        const add = (s: string | undefined): void => { for (const n of namesIn(s ?? '')) {out.add(n);} };
        add(rawUrl(e.request));
        for (const h of e.request.header ?? []) {if (!h.disabled) {add(h.value);}}
        for (const p of (e.request.url as any)?.query ?? []) {if (!p.disabled) {add(p.value);}}
        const b = e.request.body;
        if (b) {
            add(b.raw);
            for (const f of b.urlencoded ?? []) {if (!f.disabled) {add(f.value);}}
            for (const f of b.formdata ?? []) {if (!f.disabled) {add(f.value);}}
        }
        return out;
    };

    // ---- feature grouping (folders -> features) and chaining of dependent requests
    const flat = config.layout.strategy !== 'domain';
    // Group by the folder's actual path; slugs are only used for file names (distinct folders can slug alike).
    const groupKey = (e: Entry): string => (flat ? '' : e.folders.join('\u0000'));
    const groups = new Map<string, Entry[]>();
    for (const e of entries) {
        const k = groupKey(e);
        groups.set(k, [...(groups.get(k) ?? []), e]);
    }

    const operations: OperationModel[] = [];
    const features: PlannedFeature[] = [];
    const usedPaths = new Set<string>();
    const collSlug = slug(collectionName) || 'collection';

    for (const [key, groupEntries] of groups) {
        // chain: a request consuming a variable set by an earlier request's script joins that scenario
        const chains: Member[][] = [];
        const producerChain = new Map<string, Member[]>();
        for (const e of groupEntries) {
            const m = analysed.get(e)!;
            const own = new Set([...(m.pre?.setVars ?? [])].map(idn));
            let target: Member[] | undefined;
            for (const n of referenced(e)) {
                const v = idn(n);
                if (own.has(v) || secret.has(n) || n === baseVar || n.startsWith('$')) {continue;}
                const c = producerChain.get(v);
                if (!c) {continue;}
                if (!target) {target = c;}
                else if (c !== target) {
                    warnOnce(`${e.sourceRef} (${e.name}) depends on variables set by more than one earlier request; it was chained to "${target[0].entry.name}" and "${n}" falls back to vars.${v} (set it in the variables file)`);
                }
            }
            const chain = target ?? [];
            if (!target) {chains.push(chain);}
            chain.push(m);
            for (const v of [...(m.pre?.setVars ?? []), ...(m.test?.setVars ?? [])]) {
                producerChain.set(idn(v), chain);
            }
        }

        for (const c of chains) {
            if (c.length > 1) {warnings.push(`Merged into one scenario because later requests consume variables set by earlier ones: ${c.map(x => x.entry.name).join(', ')}`);}
        }

        const leaf = groupEntries[0].folders;
        const featureName = flat ? collectionName : (leaf.length > 0 ? leaf[leaf.length - 1] : collectionName);
        const scenarios: { scenario: KarateScenario; secured: boolean; secretsUsed: Set<string>; varsUsed: Set<string> }[] = [];
        const names = new Set<string>();

        for (const chain of chains) {
            const secretsUsed = new Set<string>();
            const varsUsed = new Set<string>();
            const local = new Set<string>();
            const steps: KarateStep[] = [];
            const comments: string[] = [];
            const reasons: string[] = [];
            const statuses: string[] = [];
            const unsupportedBits: string[] = [];
            let lostAssertion = false;
            let secured = false;

            const ref = (rawName: string): string => {
                const name = rawName.trim();
                if (name.startsWith('$')) {
                    if (/^\$(guid|randomUUID)$/.test(name)) {return 'karate.uuid()';}
                    if (name === '$timestamp') {return 'java.lang.System.currentTimeMillis()';}
                    if (name === '$randomInt') {return 'karate.faker.randomInt()';}
                    warnOnce(`Postman dynamic variable {{${name}}} has no Karate equivalent; its placeholder was left empty`);
                    return "''";
                }
                const id = idn(name);
                if (local.has(id)) {return id;}
                if (name === baseVar) {return urlVar;}
                if (secret.has(name)) {
                    secretsUsed.add(secretVar(name));
                    return id;
                }
                varsUsed.add(id);
                if (!varsOut.has(id)) {
                    const value = vars.get(name);
                    if (value === undefined) {
                        warnOnce(`Variable "${name}" has no value in the collection or environment; add it to data/${collSlug}-variables.json`);
                    }
                    varsOut.set(id, value ?? '');
                }
                return `vars.${id}`;
            };
            const tpl = (text: string): string => {
                const parts: string[] = [];
                let last = 0;
                for (const m of text.matchAll(VAR_RE)) {
                    if (m.index! > last) {parts.push(q(text.slice(last, m.index)));}
                    parts.push(ref(m[1]));
                    last = m.index! + m[0].length;
                }
                if (last < text.length) {parts.push(q(text.slice(last)));}
                return parts.length === 0 ? "''" : parts.join(' + ');
            };
            const valueExpr = (text: string): string => (isNumberLiteral(text) ? text : tpl(text));
            /** Literal secret values never reach a feature: they become a sysenv-backed placeholder variable. */
            const guardSecret = (key: string, value: string): string => {
                if ((!SECRET_HEADER.test(key) && key !== 'unresolvedCredential') || value === '' || value.includes('{{')) {return value;}
                const v = camel(key);
                secretDefs.set(v, secretDefs.get(v) ?? upperSnake(key));
                secretsUsed.add(v);
                secret.add(v);
                warnOnce(`A literal value for "${key}" in the collection was replaced with karate.sysenv('${secretDefs.get(v)}')`);
                return `{{${v}}}`;
            };

            chain.forEach((m, idx) => {
                const e = m.entry;
                const r = e.request;
                const bits: string[] = [];
                const emit = (kw: KarateStep['keyword'], text: string, extra: Partial<KarateStep> = {}): void => { steps.push(st(kw, text, extra)); };
                if (idx > 0) {comments.push(`Chained request: ${e.sourceRef} (${e.name}) consumes a variable set by an earlier request in this scenario`);}

                // pre-request script
                for (const l of m.pre?.lines ?? []) {
                    const assigned = /^\* def ([^ ]+) =/.exec(l)?.[1];
                    if (assigned && secret.has(assigned)) {
                        secretsUsed.add(secretVar(assigned));
                        continue;
                    }
                    const fixed = l.replace(/^\* def ([^ ]+) =/, (_x, n: string) => `* def ${idn(n)} =`);
                    emit('*', fixed.slice(2));
                    const defName = /^\* def ([^ ]+) =/.exec(l)?.[1];
                    if (defName) {local.add(idn(defName));}
                }
                if (m.pre) {
                    bits.push(...m.pre.unsupported.map(line => redactPreRequestLine(line, secret)));
                    if (m.pre.unsupported.some(line => /(?:\.set\s*\(|\.unset\s*\(|setEnvironmentVariable|setGlobalVariable)/i.test(line))) {
                        reasons.push('A pre-request assignment requires manual conversion');
                    }
                }

                // Resolve names before classifying values. Never fall back to stale collection
                // values when a script changed the binding and we cannot prove the result.
                const effectiveKey = (name: string): string => {
                    let unresolved = false;
                    const result = name.replace(VAR_RE, (_, raw: string) => {
                        const key = raw.trim();
                        const assignment = m.pre?.lines.filter(line => line.startsWith('* def ' + key + ' = ')).pop();
                        const literal = assignment?.match(/^\* def \S+ = (['"])([\w.-]+)\1$/)?.[2];
                        const unknown = secret.has(key) || m.pre?.unsupported.some(line => /\.(?:set|unset|clear)\s*\(/i.test(line));
                        const value = unknown ? undefined : local.has(idn(key)) ? literal : vars.get(key);
                        if (!value || /[\r\n{}]/.test(value)) {unresolved = true;}
                        return value ?? '';
                    });
                    if (!unresolved) {return result;}
                    reasons.push('Resolve the dynamic request key before running');
                    return 'unresolvedCredential';
                };

                // url / path / params / headers
                const split = splitUrl(rawUrl(r));
                const req: string[] = [];
                let rest = split.rest;
                if (split.kind === 'var' && split.name !== baseVar) {
                    const val = vars.get(split.name);
                    if (secret.has(split.name)) {
                        reasons.push(`request base URL comes from secret-looking variable ${split.name}`);
                    } else if (!val) {
                        reasons.push(`request base URL variable ${split.name} has no value; it is not the base URL`);
                        unsupported.push({ sourceRef: e.sourceRef, reason: `base URL variable ${split.name} has no value` });
                    } else if (val !== (baseVar ? vars.get(baseVar) : undefined)) {
                        req.push(`url ${ref(split.name)}`);
                    }
                } else if (split.kind === 'literal') {
                    const base = baseUrl ?? baseOrigin;
                    if (base && split.full.startsWith(base)) {rest = split.full.slice(base.length);}
                    else {
                        reasons.push('request targets a different host than the base URL; set it in karate-config');
                        unsupported.push({ sourceRef: e.sourceRef, reason: 'request targets a different host than the base URL (host not written to the feature)' });
                    }
                }
                const pathVars = new Map<string, string>();
                for (const pv of ((r.url as any)?.variable ?? []) as { key: string; value?: string }[]) {if (pv.key) {pathVars.set(pv.key, pv.value ?? '');}}
                const segs = rest.split('/').filter(Boolean).map(seg => {
                    if (seg.startsWith(':')) {
                        const val = pathVars.get(seg.slice(1));
                        if (val) {return tpl(val);}
                        warnOnce(`Path variable "${seg}" has no value; set it in data/${collSlug}-variables.json`);
                        varsUsed.add(idn(seg.slice(1)));
                        if (!varsOut.has(idn(seg.slice(1)))) {varsOut.set(idn(seg.slice(1)), '');}
                        return `vars.${idn(seg.slice(1))}`;
                    }
                    return seg.includes('{{') ? tpl(seg) : q(decoded(seg));
                });
                if (segs.length > 0) {req.push(`path ${segs.join(', ')}`);}

                const queryPairs: { key: string; value: string }[] = [];
                const urlQuery = (r.url as any)?.query as { key: string; value: string; disabled?: boolean }[] | undefined;
                if (urlQuery) {
                    for (const p of urlQuery) {if (!p.disabled && p.key) {queryPairs.push({ key: p.key, value: p.value ?? '' });}}
                } else if (split.query) {
                    for (const part of split.query.split('&').filter(Boolean)) {
                        const eq = part.indexOf('=');
                        queryPairs.push({ key: eq < 0 ? part : part.slice(0, eq), value: eq < 0 ? '' : part.slice(eq + 1) });
                    }
                }
                const pname = (k: string): string => (/^\w+$/.test(k) ? k : q(k));
                for (const p of queryPairs) {
                    const key = effectiveKey(decoded(p.key));
                    req.push(`param ${pname(key)} = ${valueExpr(guardSecret(key, decoded(p.value)))}`);
                }
                for (const h of r.header ?? []) {
                    if (h.disabled || !h.key) {continue;}
                    const key = effectiveKey(h.key);
                    req.push(`header ${/^[\w-]+$/.test(key) ? key : q(key)} = ${valueExpr(guardSecret(key, h.value ?? ''))}`);
                }

                // auth
                const sch = schemeOf(e.auth);
                if (idx === 0) {secured = Boolean(sch);}
                if (sch && sch.kind === 'apiKey' && (sch.in !== 'header' || authPlan.headerKeys.length > 1) && authPlan.apiKeyVars.has(sch.name)) {
                    req.push(`${sch.in === 'header' ? 'header' : 'param'} ${pname(sch.paramName ?? 'api_key')} = ${authPlan.apiKeyVars.get(sch.name)!.variable}`);
                }

                // body
                const body: PostmanBody | undefined = r.body;
                let bodyLines: string[] = [];
                let bodyDoc: string | undefined;
                /** Raw bodies: JSON gets `#(expr)` placeholders (typed substitution); anything else is a docstring text body. */
                const rawBody = (raw: string): { lines: string[]; doc?: string } => {
                    if (isOversized(raw)) {
                        // Unscannable: never written (JSON or not); drafted instead.
                        reasons.push(oversizedReason(raw.length));
                        comments.push('Body omitted: larger than the scan limit');
                        warnOnce(`${e.sourceRef}: ${oversizedReason(raw.length)}`);
                        return { lines: [] };
                    }
                    const names: string[] = [];
                    let text = '';
                    let inStr = false;
                    let esc = false;
                    for (let i = 0; i < raw.length; i++) {
                        const ch = raw[i];
                        if (raw.startsWith('{{', i)) {
                            const rel = raw.slice(i + 2, i + 203).indexOf('}}');
                            const end = rel >= 0 ? i + 2 + rel : -1;
                            if (end > i) {
                                names.push(raw.slice(i + 2, end).trim());
                                text += inStr ? `__PM_VAR_${names.length - 1}__` : `"__PM_VAR_${names.length - 1}__"`;
                                i = end + 1;
                                continue;
                            }
                        }
                        if (inStr) {
                            if (esc) {esc = false;} else if (ch === '\\') {esc = true;} else if (ch === '"') {inStr = false;}
                        } else if (ch === '"') {inStr = true;}
                        text += ch;
                    }
                    let parsed: any;
                    let isJsonBody = true;
                    try { parsed = JSON.parse(text); } catch { isJsonBody = false; }
                    if (isJsonBody) {
                        const str = (val: string, key: string): string => {
                            const restored = val.replace(/__PM_VAR_(\d+)__/g, (_x, n: string) => `{{${names[Number(n)]}}}`);
                            const guarded = guardSecret(key, restored);
                            if (!guarded.includes('{{')) {return guarded;}
                            return /^\{\{[^}]+\}\}$/.test(guarded) ? `#(${ref(guarded.slice(2, -2))})` : `#(${tpl(guarded)})`;
                        };
                        const walk = (v: any, key: string): any => {
                            if (Array.isArray(v)) {return v.map(x => walk(x, key));}
                            if (v && typeof v === 'object') {return Object.fromEntries(Object.entries(v).map(([k, x]) => {
                                const key = effectiveKey(k.replace(/__PM_VAR_(\d+)__/g, (_, i) => `{{${names[Number(i)]}}}`));
                                return [key, walk(x, key)];
                            }));}
                            return typeof v === 'string' || (v != null && SECRET_HEADER.test(key)) ? str(String(v), key) : v;
                        };
                        return { lines: [`And request ${JSON.stringify(walk(parsed, ''), null, 2)}`] };
                    }
                    // Not cleanly parseable JSON (text, XML, form, malformed JSON). Fail safe: never rewrite the text; if it
                    // mentions any credential-like key the whole body is omitted and the scenario is drafted.
                    const keys = credentialKeys(raw);
                    if (keys.length > 0 || containsCredentialValue(raw)) {
                        reasons.push(`Request body contains credential-like ${keys.length > 0 ? `fields (${keys.join(', ')})` : 'values'}; provide the body via data/${collSlug}-variables.json or karate.sysenv`);
                        comments.push('Body omitted: contains credential-like fields');
                        return { lines: [] };
                    }
                    return { lines: [], doc: raw.replace(VAR_RE, (_x, n: string) => `#(${ref(n)})`) };
                };
                if (body && (body.mode === 'graphql' || body.mode === 'file')) {
                    reasons.push(`${body.mode} request bodies are not converted`);
                    unsupported.push({ sourceRef: e.sourceRef, reason: `${body.mode} request body is not converted` });
                } else if (body && body.mode === 'raw') {
                    if (body.raw) {
                        const converted = rawBody(body.raw);
                        bodyLines = converted.lines;
                        bodyDoc = converted.doc;
                    }
                } else if (body) {
                    const guarded = { ...body };
                    const subst = (text: string): string => text.replace(VAR_RE, (_x, n: string) => `#(${ref(n)})`);
                    if (guarded.formdata) {
                        guarded.formdata = guarded.formdata.filter(pair => !pair.disabled).map(pair => ({ ...pair, key: effectiveKey(pair.key) }));
                    }
                    if (guarded.urlencoded) {
                        guarded.urlencoded = guarded.urlencoded.filter(pair => !pair.disabled).map(pair => ({ ...pair, key: effectiveKey(pair.key) }));
                    }
                    bodyLines = convertBody(guardBody(guarded, guardSecret), subst);
                }

                req.forEach((text, i) => emit(i === 0 ? 'Given' : 'And', text));
                if (bodyDoc !== undefined) {emit(req.length === 0 ? 'Given' : 'And', 'request', { docString: bodyDoc });}
                bodyLines.forEach((line, i) => {
                    const m2 = /^And ([\s\S]*)$/.exec(line);
                    const content = m2 ? m2[1] : line;
                    const nl = content.indexOf('\n');
                    const kw: KarateStep['keyword'] = req.length === 0 && i === 0 ? 'Given' : 'And';
                    if (nl > 0 && content.startsWith('request ')) {emit(kw, 'request', { docString: content.slice('request '.length) });}
                    else {emit(kw, content.replace(/\n/g, ' '));}
                });
                emit(req.length === 0 && bodyLines.length === 0 && bodyDoc === undefined ? 'Given' : 'When', `method ${e.method.toLowerCase()}`);

                // assertions
                const test = m.test;
                const lines = (test?.lines ?? []).filter(l => !l.startsWith('#'));
                const isStatus = (l: string): boolean => /^(?:Then|And) (?:status \d+|assert responseStatus)/.test(l);
                const ordered = [...lines.filter(isStatus), ...lines.filter(l => !isStatus(l))];
                ordered.forEach((l, i) => {
                    const fixed = l.replace(/^\* def ([^ ]+) =/, (_x, n: string) => `* def ${idn(n)} =`);
                    const parsed = /^(Then|And|Given|When|But|\*)\s+([\s\S]*)$/.exec(fixed);
                    if (!parsed) {return;}
                    emit(parsed[1] === '*' ? '*' : i === 0 ? 'Then' : 'And', parsed[2]);
                    const sm = /^status (\d+)$/.exec(parsed[2]);
                    if (sm) {
                        statuses.push(sm[1]);
                        const checks = responseChecksFor(stubOp(e), e.saved.find(r => r.status === sm[1]) ?? { status: sm[1] }, checkOpts);
                        for (const c of checks) {emit('And', c);}
                    }
                    const def = /^def (\w+) =/.exec(parsed[2]);
                    if (parsed[1] === '*' && def) {local.add(def[1]);}
                });
                if (!ordered.some(isStatus)) {
                    // No status assertion survived (no test script, or a script that only checks bodies/variables):
                    // the status cannot be inferred, so assert only that the call succeeded (below 400) instead of
                    // guessing `status 200`. The scenario stays active; only a LOST assertion drafts it (below).
                    emit(ordered.length === 0 ? 'Then' : 'And', 'assert responseStatus < 400');
                }
                if (test) {
                    bits.push(...test.unsupported.filter(u => !bits.includes(u)));
                    if (test.lostAssertions.length > 0) {lostAssertion = true;}
                }
                unsupportedBits.push(...bits);
                if (bits.length > 0) {
                    unsupported.push({ sourceRef: e.sourceRef, reason: `pm script not converted: ${safeComment(redactCredentialText(bits.join(' ')).text).slice(0, MAX_COMMENT)}` });
                }
                for (const v of [...(m.test?.setVars ?? [])]) {local.add(idn(v));}

                // operation
                const opSec: string[] | 'none' = sch ? [sch.name] : 'none';
                operations.push({
                    id: `${e.method.toLowerCase()}-${slug(e.name) || 'request'}`, method: e.method, path: e.pathLabel, summary: e.name,
                    ...(e.about ? { description: e.about } : {}),
                    tags: e.folders.map(f => slug(f)).filter(Boolean).slice(-1), pathParams: [], queryParams: [], headerParams: [],
                    responses: [...statuses.map(s => e.saved.find(r => r.status === s) ?? { status: s }), ...e.saved.filter(r => !statuses.includes(r.status))], security: opSec, sourceRef: e.sourceRef
                });
            });

            if (unsupportedBits.length > 0) {
                comments.unshift(`UNSUPPORTED (pm script): ${safeComment(redactCredentialText(unsupportedBits.join(' ')).text).slice(0, MAX_COMMENT)}`);
            }
            if (lostAssertion) {reasons.push('a Postman test assertion could not be converted');}

            const first = chain[0].entry;
            const category: ScenarioCategory = statuses.some(s => s === '401' || s === '403') ? 'security' : statuses.some(s => Number(s) >= 400) ? 'negative' : 'positive';
            const tags = config.tags.auto ? [normTag(config.tags.taxonomy[category])] : [];
            let name = flat && first.folders.length > 0 ? `${first.folders.join(' > ')} > ${first.name}` : first.name;
            const base = name;
            for (let n = 2; names.has(name); n++) {name = `${base} (${n})`;}
            names.add(name);
            const scenario: KarateScenario = {
                name, steps, tags, category, source: first.sourceRef,
                domain: first.folders.length > 0 ? slug(first.folders[first.folders.length - 1]) : collSlug,
                ...(comments.length > 0 ? { comments } : {}),
                ...(reasons.length > 0 ? { draftReason: [...new Set(reasons)].join('; ') } : {})
            };
            scenarios.push({ scenario, secured, secretsUsed, varsUsed });
        }

        // assemble the feature(s): authenticated and unauthenticated scenarios never share a Background
        const basePath = flat || key === '' ? collSlug : groupEntries[0].folders.map(f => slug(f) || 'folder').join('/');
        const hasAuth = schemes.length > 0;
        const buckets: { suffix: string; list: typeof scenarios; auth: boolean }[] = [];
        const securedList = scenarios.filter(s => s.secured);
        const openList = scenarios.filter(s => !s.secured);
        if (!hasAuth || securedList.length === 0) {buckets.push({ suffix: '', list: scenarios, auth: false });}
        else {
            buckets.push({ suffix: '', list: securedList, auth: true });
            if (openList.length > 0) {buckets.push({ suffix: '-public', list: openList, auth: false });}
        }
        for (const b of buckets) {
            if (b.list.length === 0) {continue;}
            const bg: KarateStep[] = [st('*', `url ${urlVar}`)];
            if (b.auth) {bg.push(st('*', "call read('classpath:common/auth.feature')"));}
            if (b.list.some(s => s.varsUsed.size > 0)) {bg.push(st('*', `def vars = read('classpath:data/${collSlug}-variables.json')`));}
            const used: string[] = [];
            for (const s of b.list) {for (const v of s.secretsUsed) {if (!used.includes(v)) {used.push(v);}}}
            for (const v of used) {bg.push(st('*', `def ${v} = karate.sysenv(${q(secretDefs.get(v) ?? upperSnake(v))}, '')`));}
            const leafSeg = basePath.split('/').pop()!;
            const stem = flat ? `${collSlug}` : `${basePath}/${leafSeg}`;
            let rel = `${stem}${b.suffix}.feature`;
            for (let n = 2; usedPaths.has(rel); n++) {rel = `${stem}-${n}${b.suffix}.feature`;}
            usedPaths.add(rel);
            features.push({
                relativePath: rel,
                feature: {
                    name: `${featureName}${b.suffix === '-public' ? ' - Public' : ''}`,
                    description: `Generated from ${collectionName} (postman)`,
                    background: { steps: bg },
                    scenarios: b.list.map(s => s.scenario)
                }
            });
        }
    }

    const files: PostmanBuild['files'] = [];
    if (varsOut.size > 0) {
        files.push({ path: `data/${collSlug}-variables.json`, content: `${JSON.stringify(Object.fromEntries(varsOut), null, 2)}\n`, owner: 'user' });
    }

    const model: GenerationModel = {
        source: 'postman', name: collectionName, ...(baseUrl ? { baseUrl } : {}), schemes, operations, unsupported
    };
    return { model, features, files, unsupported, warnings };
}

/** Replace literal values of secret-looking keys in form bodies with `{{placeholder}}` variables. */
function guardBody(body: PostmanBody, guard: (key: string, value: string) => string): PostmanBody {
    const out: PostmanBody = { ...body };
    if (body.urlencoded) {out.urlencoded = body.urlencoded.map(f => (f.disabled ? f : { ...f, value: guard(f.key, f.value ?? '') }));}
    if (body.formdata) {out.formdata = body.formdata.map(f => (f.disabled || f.type === 'file' ? f : { ...f, value: guard(f.key, f.value ?? '') }));}
    return out;
}

/** Collection JSON for AI evidence with credential values removed. */
export function redactedCollectionText(collection: PostmanCollection): string {
    const sensitive = credentialVariables(collection, new Map((collection.variable ?? []).map(v => [v.key, String(v.value ?? '')])));
    const clone = JSON.parse(JSON.stringify(collection));
    const red = (node: any): void => {
        if (Array.isArray(node)) {node.forEach(red); return;}
        if (!node || typeof node !== 'object') {return;}
        if (typeof node.key === 'string' && 'value' in node && (sensitive.has(node.key) || SECRET_NAME.test(node.key) || node.key.includes("{{"))) {node.value = '[REDACTED]';}
        if (typeof node.type === 'string' && ['bearer', 'basic', 'apikey', 'oauth2'].includes(node.type)) {
            const arr = node[node.type];
            if (Array.isArray(arr)) {for (const a of arr) {if (a && 'value' in a) {a.value = '[REDACTED]';}}}
        }
        if (typeof node.key === 'string' && 'value' in node && SECRET_HEADER.test(node.key)) {node.value = '[REDACTED]';}
        if (typeof node.raw === 'string' && node.mode === 'raw') {
            try {
                const parsed = JSON.parse(node.raw, (key, value) => SECRET_HEADER.test(key) || key.includes('{{') ? '[REDACTED]' : value);
                node.raw = JSON.stringify(parsed);
            } catch { node.raw = redactCredentialText(node.raw); }
        }
        if (node.listen === 'prerequest' && node.script?.exec) {
            const clean = (line: string) => redactPreRequestLine(line, sensitive);
            const script = node.script.exec;
            node.script.exec = Array.isArray(script) ? script.map(clean) : clean(String(script));
        }
        // A raw URL can duplicate a templated query even if the parsed pairs were masked.
        for (const field of ['url', 'raw']) {
            if (typeof node[field] === 'string' && (field === 'url' || !node.mode)) {
                node[field] = node[field].replace(/([?&][^&=]*(?:\{\{|%7B%7B)[^&=]*=)[^&#]*/gi, '$1[REDACTED]');
            }
        }
        Object.values(node).forEach(red);
    };
    red(clone);
    return JSON.stringify(clone, null, 2);
}
