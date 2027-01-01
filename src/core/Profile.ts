export interface Profile {
    name: string;
    environment: string;
    runner: 'auto' | 'cli' | 'gradle' | 'maven';
    parallel: number;
    warmupRequests?: number;
    timeoutSeconds: number;
    priority?: number;
    tags?: string[];
    resources?: string[];
    targets?: string[];
    requiredVariables: string[];
}

export function profiles(input: unknown, fixed: string, runner: Profile['runner']): Profile[] {
    if (!Array.isArray(input)) {
        throw Error('Expected profiles');
    }
    const names = new Set<string>();
    const alias = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_][\w.-]{0,63}$/.test(value);
    return input.map((row) => {
        const profile: Profile = { runner, parallel: 1, timeoutSeconds: 600, requiredVariables: [], ...row };
        if (
            !alias(profile.name) ||
            names.has(profile.name.toLowerCase()) ||
            !alias(profile.environment) ||
            (fixed && fixed !== profile.environment) ||
            !['auto', 'cli', 'gradle', 'maven'].includes(profile.runner) ||
            !Number.isInteger(profile.warmupRequests ?? 0) ||
            (profile.warmupRequests ?? 0) < 0 ||
            (profile.warmupRequests ?? 0) > 10000 ||
            !Number.isInteger(profile.parallel) ||
            profile.parallel < 1 ||
            profile.parallel > 32 ||
            !Number.isInteger(profile.timeoutSeconds) ||
            profile.timeoutSeconds < 1 ||
            profile.timeoutSeconds > 86400 ||
            !Array.isArray(profile.tags ?? []) ||
            profile.tags?.some((t) => typeof t !== 'string' || !/^@?\w[\w.-]{0,63}(?:=[\w.-]{1,64})?$/.test(t)) ||
            !Number.isInteger(profile.priority ?? 0) ||
            Math.abs(profile.priority ?? 0) > 100 ||
            (profile.targets !== undefined &&
                (!Array.isArray(profile.targets) ||
                    !profile.targets.length ||
                    profile.targets.some(
                        (t) =>
                            typeof t !== 'string' ||
                            /[\\:]/.test(t) ||
                            t.includes('\0') ||
                            t.split('/').some((part) => !part || part === '.' || part === '..'),
                    ))) ||
            !Array.isArray(profile.resources ?? []) ||
            profile.resources?.some((k) => !alias(k)) ||
            !Array.isArray(profile.requiredVariables) ||
            profile.requiredVariables.some((k) => !alias(k))
        ) {
            throw Error('Invalid or conflicting profile');
        }
        names.add(profile.name.toLowerCase());
        for (const list of [profile.targets, profile.resources, profile.tags, profile.requiredVariables]) {
            if (list) Object.freeze(list);
        }
        return Object.freeze(profile);
    });
}

export function resolveTags(value: string) {
    if (!value.trim()) {
        return [];
    }
    const names = value.split(',').map((t) => t.trim().replace(/^@/, ''));
    if (names.some((t) => !/^\w[\w.-]{0,63}(?:=[\w.-]{1,64})?$/.test(t))) {
        throw Error('Use comma-separated tag names');
    }
    return [...new Set(names)].map((t) => '@' + t);
}

export function environments(input: unknown) {
    if (!Array.isArray(input)) {
        throw Error('Invalid environments');
    }
    const result = new Map<
        string,
        {
            alias: string;
            environment: string;
            requiredVariables: string[];
            production: boolean;
            secretVariables?: string[];
            baseUrlVariable?: string;
            mock: boolean;
            isolateMock?: boolean;
        }
    >();
    for (const row of input) {
        if (
            !row ||
            typeof row.alias !== 'string' ||
            typeof row.environment !== 'string' ||
            !/^[\w.-]{1,64}$/.test(row.alias) ||
            !/^[\w.-]{1,64}$/.test(row.environment) ||
            result.has(row.alias.toLowerCase()) ||
            row.secretVariables === null ||
            row.requiredVariables === null ||
            !Array.isArray(row.secretVariables ?? []) ||
            (row.secretVariables ?? []).some(
                (v: unknown) => typeof v !== 'string' || !/^KARATE_SECRET_[A-Z0-9_]{1,60}$/.test(v),
            ) ||
            new Set(row.secretVariables ?? []).size !== (row.secretVariables ?? []).length ||
            !Array.isArray(row.requiredVariables ?? []) ||
            (row.requiredVariables ?? []).some((v: unknown) => typeof v !== 'string' || !/^[A-Za-z_]\w*$/.test(v)) ||
            (row.baseUrlVariable !== undefined &&
                (typeof row.baseUrlVariable !== 'string' || !/^[A-Za-z_]\w*$/.test(row.baseUrlVariable))) ||
            (row.mock !== undefined && typeof row.mock !== 'boolean') ||
            (row.isolateMock !== undefined &&
                (typeof row.isolateMock !== 'boolean' || (row.isolateMock && !row.mock))) ||
            (row.mock && row.baseUrlVariable) ||
            (row.production !== undefined && typeof row.production !== 'boolean')
        ) {
            throw Error('Duplicate or invalid environment');
        }
        result.set(row.alias.toLowerCase(), {
            alias: row.alias,
            ...(row.secretVariables?.length ? { secretVariables: [...row.secretVariables] } : {}),
            baseUrlVariable: row.baseUrlVariable,
            mock: row.mock === true,
            ...(row.isolateMock ? { isolateMock: true } : {}),
            environment: row.environment,
            requiredVariables: row.requiredVariables ?? [],
            production: row.production === true || /^(prod|production|live)$/i.test(row.environment),
        });
    }
    return result;
}

export function resolveBase(
    variable: string | undefined,
    mock: boolean,
    local: string | undefined,
    env: NodeJS.ProcessEnv = process.env,
) {
    if (!variable && !mock) return '';
    const raw = mock ? local : env[variable!];
    if (!raw) throw Error('Missing base URL binding');
    const url = new URL(raw);
    if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (mock && (url.hostname !== '127.0.0.1' || url.protocol !== 'http:'))
    ) {
        throw Error('Invalid base URL binding');
    }
    return url.toString();
}
