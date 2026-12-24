export const routeParameter = /^\{[a-zA-Z0-9_.-]+\}$/;

/** Resolve the path first. A literal route reserves its path even for unsupported methods. */
export function matchingRoutes<T>(routes: readonly T[], segments: string[], partsOf: (route: T) => string[]): T[] {
    const literals: T[] = [];
    const templates: T[] = [];
    for (const route of routes) {
        const parts = partsOf(route);
        if (parts.length !== segments.length) { continue; }
        let parameterized = false;
        const matches = parts.every((part, i) => {
            if (!routeParameter.test(part)) { return part === segments[i]; }
            parameterized = true;
            return segments[i].length > 0;
        });
        if (matches) { (parameterized ? templates : literals).push(route); }
    }
    return literals.length ? literals : templates;
}
