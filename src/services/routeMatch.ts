export const routeParameter = /^\{[a-zA-Z0-9_.-]+\}$/;

// RFC 3986 unreserved octets are equivalent. Never turn encoded separators into path boundaries.
export const normalizeSegment = (part: string): string => part.replace(/%[\da-f]{2}/gi, encoded => {
    const char = String.fromCharCode(parseInt(encoded.slice(1), 16));
    return /^[A-Za-z0-9._~-]$/.test(char) ? char : encoded.toUpperCase();
});

/** Resolve the path first. A literal route reserves its path even for unsupported methods. */
export function matchingRoutes<T>(routes: readonly T[], segments: string[], partsOf: (route: T) => string[]): T[] {
    const literals: T[] = [];
    const templates: T[] = [];
    for (const route of routes) {
        const parts = partsOf(route);
        if (parts.length !== segments.length) { continue; }
        let parameterized = false;
        const matches = parts.every((part, i) => {
            if (!routeParameter.test(part)) { return normalizeSegment(part) === normalizeSegment(segments[i]); }
            parameterized = true;
            return segments[i].length > 0;
        });
        if (matches) { (parameterized ? templates : literals).push(route); }
    }
    return literals.length ? literals : templates;
}
