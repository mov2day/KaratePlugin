export interface Profile {
    name: string;
    environment: string;
    runner: 'auto' | 'cli' | 'gradle' | 'maven';
    parallel: number;
    timeoutSeconds: number;
    priority?: number;
    resources?: string[];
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
            !Number.isInteger(profile.parallel) ||
            profile.parallel < 1 ||
            profile.parallel > 32 ||
            !Number.isInteger(profile.timeoutSeconds) ||
            profile.timeoutSeconds < 1 ||
            profile.timeoutSeconds > 86400 ||
            !Number.isInteger(profile.priority ?? 0) ||
            Math.abs(profile.priority ?? 0) > 100 ||
            !Array.isArray(profile.resources ?? []) ||
            profile.resources?.some((k) => !alias(k)) ||
            !Array.isArray(profile.requiredVariables) ||
            profile.requiredVariables.some((k) => !alias(k))
        ) {
            throw Error('Invalid or conflicting profile');
        }
        names.add(profile.name.toLowerCase());
        return Object.freeze(profile);
    });
}
