import type { StepResult } from '../types';

// This association lives only as long as the parser's step. URLs, headers, log
// segments and bodies from Cucumber embeddings never enter persisted test history.
export interface Exchange {
    method: string;
    url: string;
    status?: number;
    duration?: number;
    startedAt?: number;
    provenance: 'karate-http' | 'recorder' | 'report';
}
export const setupHttp = new WeakSet<StepResult>();
export const runtimeHttp = new WeakMap<StepResult, Exchange>();
export function exchangeFor(step: StepResult): Exchange | undefined {
    return (
        runtimeHttp.get(step) ??
        (step.httpRequest
            ? {
                  method: step.httpRequest.method,
                  url: step.httpRequest.url,
                  status: step.httpResponse?.status,
                  duration: step.httpResponse?.duration,
                  provenance: 'report',
              }
            : undefined)
    );
}

export function readKarateTiming(step: StepResult, embeddings: unknown) {
    if (!/^method\s+/i.test(step.text) || !Array.isArray(embeddings)) return;
    const matches: Exchange[] = [];
    for (const entry of embeddings) {
        if (
            entry?.mime_type !== 'text/plain' ||
            typeof entry.data !== 'string' ||
            entry.data.length > 8 * 1024 * 1024
        ) {
            continue;
        }
        const text = Buffer.from(entry.data, 'base64').toString('utf8').replace(/\r\n/g, '\n');
        const request = /(?:^|\n)request:\n(\d+) > ([A-Z]+) (https?:\/\/\S+)\n/.exec(text);
        const timing = [
            ...text.matchAll(
                /(?:^|\n)response time in milliseconds: (\d+)\n(\d+) < (\d{3}) ([A-Z]+) (https?:\/\/\S+)\n/g,
            ),
        ];
        if (!request || text.split('request:\n').length !== 2) continue;
        if (!timing.length && step.status === 'failed' && /timeout|timed out/i.test(step.errorMessage ?? '')) {
            try {
                const url = new URL(request[3]);
                matches.push({ method: request[2], url: url.origin + url.pathname, provenance: 'karate-http' });
            } catch {
                /* Missing route evidence */
            }
            continue;
        }
        if (timing.length !== 1) continue;
        const [, duration, id, code, method, raw] = timing[0];
        if (
            id !== request[1] ||
            method !== request[2] ||
            raw !== request[3] ||
            !Number.isSafeInteger(Number(duration)) ||
            !text.trimEnd().endsWith('\n' + method + ' ' + raw + '\n' + code + ' (' + duration + ' ms)')
        ) {
            continue;
        }
        try {
            const url = new URL(raw);
            matches.push({
                method,
                url: url.origin + url.pathname,
                status: Number(code),
                duration: Number(duration),
                provenance: 'karate-http',
            });
        } catch {
            continue;
        }
    }
    if (matches.length === 1) {
        runtimeHttp.set(step, matches[0]);
        if (matches[0].status !== undefined) {
            step.httpResponse = { status: matches[0].status, duration: matches[0].duration };
        }
    }
}

export function routeIdentity(url: URL, method: string, keys: string[]) {
    const parts = url.pathname.split('/');
    const candidates = keys.filter((key) => {
        const [verb, pattern] = key.split(' ');
        if (verb !== method || !pattern) return false;
        const segments = pattern.split('/');
        return (
            segments.length === parts.length &&
            segments.every((part, i) => part === parts[i] || (/^\{[^{}]+\}$/.test(part) && !!parts[i]))
        );
    });
    const exact = candidates.find((key) => key === method + ' ' + url.pathname);
    if (exact) return exact;
    if (candidates.length === 1) return candidates[0];
    return undefined;
}
