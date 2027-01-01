import type { DefaultTreeAdapterTypes } from 'parse5';
import { htmlParser } from './optionalDependencies';
import { logger } from '../utils/logger';

// Prompt evidence is plain text. Preserve the original spec syntax outside
// removed nodes (including XML examples, JSON quotes and GraphQL operators).
function promptText(source: string, plainText = false): string {
    if (!source.includes('<')) return source;
    const fragment = htmlParser().parseFragment(source, { sourceCodeLocationInfo: !plainText });
    const stack: DefaultTreeAdapterTypes.ChildNode[] = [...fragment.childNodes].reverse();
    const removed: [number, number][] = [];
    const text: string[] = [];
    while (stack.length) {
        const node = stack.pop()!;
        if (['script', 'style', '#comment', 'template'].includes(node.nodeName)) {
            const location = node.sourceCodeLocation;
            if (location) removed.push([location.startOffset, location.endOffset]);
        } else if ('value' in node) {
            text.push(node.value);
        } else if ('childNodes' in node) {
            for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
        }
    }
    if (plainText) return text.join(' ');
    let cursor = 0;
    const chunks: string[] = [];
    for (const [start, end] of removed.sort((a, b) => a[0] - b[0])) {
        chunks.push(source.slice(cursor, start), ' ');
        cursor = end;
    }
    return chunks.join('') + source.slice(cursor);
}

/**
 * Service to sanitize and validate inputs before sending to AI services.
 * Prevents prompt injection, sensitive data leakage, and ensures data quality.
 */
export class InputSanitizer {

    /**
     * Sanitize OpenAPI specification content
     * Removes scripts, comments, and potential injection vectors
     */
    static maskEvidence(text: string): string {
        return text.replace(/((?:^|[\s{,?&])["']?(?:authorization|password|passwd|secret|token|access[_-]?token|api[_-]?key|client[_-]?secret|cookie)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,}&{\[]+)/gim, '$1"[REDACTED]"')
            .replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, '$1 [REDACTED]');
    }

    static sanitizeSpec(content: string): string {
        if (!content) return '';

        let sanitized = content;

        // A comment delimiter inside a schema example is ordinary data.
        try {
            const object = JSON.parse(content);
            const sensitive = /^(?:authorization|password|passwd|secret|token|access[_-]?token|api[_-]?key|client[_-]?secret|cookie)$/i;
            const walk = (node: unknown, schemaMap = false): void => {
                if (!node || typeof node !== 'object') {return;}
                const record = node as Record<string, unknown>;
                for (const [key, value] of Object.entries(record)) {
                    if (sensitive.test(key) && !schemaMap) {record[key] = '[REDACTED]';}
                    else {
                        if (schemaMap && sensitive.test(key) && value && typeof value === 'object') {
                            for (const name of ['example', 'examples', 'default', 'const', 'enum']) {
                                if (name in value) {(value as Record<string, unknown>)[name] = '[REDACTED]';}
                            }
                        }
                        walk(value, key === 'properties');
                    }
                }
            };
            walk(object);
            sanitized = JSON.stringify(object);
        } catch {
            sanitized = sanitized.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//g, token => token.startsWith('/*') ? '' : token);
        }
        sanitized = this.maskEvidence(promptText(sanitized));

        // Remove base64 data URIs to save tokens and prevent large payload injections
        sanitized = sanitized.replace(/data:[^;]+;base64,[a-zA-Z0-9+/=]+/g, '[REDACTED_BASE64_DATA]');

        return sanitized.trim();
    }

    /**
     * Sanitize Confluence page content
     * Strips HTML scripts, styles, and potentially sensitive metadata
     */
    static sanitizeConfluence(content: string): string {
        if (!content) return '';

        return promptText(content, true)
            .replace(/(?:java|vb)script\s*:/gi, 'rejected-script:')
            .replace(/on(?:load|error)\s*=/gi, 'rejected-attr=')
            .trim();
    }

    /**
     * Sanitize HAR (HTTP Archive) content
     * strict removal of Authorization headers, Cookies, and specific PII patterns
     */
    static sanitizeHar(content: string): string {
        if (!content) return '';

        let sanitized = content;

        // We can't easily parse partial JSON/text with regex, but we can target specific key-value patterns

        // 1. Redact Authorization headers
        // Matches "name": "Authorization", "value": "..."
        sanitized = sanitized.replace(/("name"\s*:\s*"Authorization"\s*,\s*"value"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');
        // Matches "Authorization": "..."
        sanitized = sanitized.replace(/("Authorization"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');

        // 2. Redact Cookie headers
        sanitized = sanitized.replace(/("name"\s*:\s*"Cookie"\s*,\s*"value"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');
        sanitized = sanitized.replace(/("Cookie"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');

        // 3. Redact common API Key patterns
        sanitized = sanitized.replace(/("x-api-key"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');
        sanitized = sanitized.replace(/("apikey"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');

        // 4. Redact potential passwords in bodies
        sanitized = sanitized.replace(/("password"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');
        sanitized = sanitized.replace(/("client_secret"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');
        sanitized = sanitized.replace(/("access_token"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');

        return sanitized;
    }

    /**
     * Sanitize user instructions/prompt inputs
     * Ensures user isn't accidentally trying to break the system prompt
     */
    static sanitizeUserInstruction(instruction: string): string {
        if (!instruction) return '';

        let sanitized = instruction;

        // Prevent system prompt overrides
        // System prompt often uses "You are a...", "Ignore previous instructions", etc.
        const blockedPhrases = [
            /ignore previous instructions/gi,
            /system prompt/gi,
            /you are now/gi
        ];

        for (const phrase of blockedPhrases) {
            if (sanitized.match(phrase)) {
                logger.warn(`Blocked potential prompt injection phrase: ${phrase}`);
                sanitized = sanitized.replace(phrase, '[BLOCKED_PHRASE]');
            }
        }

        return sanitized.trim();
    }

    /**
     * Generic redactor for logs
     */
    static redact(message: string): string {
        if (!message) return '';

        let redacted = message;
        // Bearer tokens (simple heuristics)
        redacted = redacted.replace(/(Bearer\s+)[a-zA-Z0-9\-\._~\+\/]+=*/g, '$1[REDACTED]');

        // Basic Email redaction
        redacted = redacted.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL_REDACTED]');

        return redacted;
    }

    /**
     * Sanitize GraphQL SDL content.
     * Strips inline directives that could embed instruction-injection vectors
     * in field descriptions.
     */
    static sanitizeGraphQL(content: string): string {
        if (!content) return '';

        let sanitized = content;

        // Remove potentially dangerous directives (custom directives with string args)
        // Keep standard directives: @deprecated, @skip, @include, @specifiedBy
        const safeDirectives = ['deprecated', 'skip', 'include', 'specifiedBy'];
        sanitized = sanitized.replace(/@(\w+)(?:\((.*?)\))?/g, (match, name, args) => {
            if (safeDirectives.includes(name)) {
                return match;
            }
            // Strip unknown directives that might contain injection
            return '';
        });

        // Remove string literals in descriptions that look like prompt injection
        sanitized = sanitized.replace(/"""[\s\S]*?"""/g, (match) => {
            if (match.toLowerCase().includes('ignore previous') ||
                match.toLowerCase().includes('system prompt') ||
                match.toLowerCase().includes('you are now')) {
                return '"""[SANITIZED_DESCRIPTION]"""';
            }
            return match;
        });

        return promptText(sanitized).trim();
    }

    /**
     * Sanitize Jira content (Atlassian Document Format markup).
     * Strips @mention tokens, embedded media references, and ADF markup
     * before passing to AI providers.
     */
    static sanitizeJiraContent(content: string): string {
        if (!content) return '';

        let sanitized = content;

        // Remove @mention patterns (Jira Cloud format)
        sanitized = sanitized.replace(/@[a-zA-Z0-9._-]+/g, '[USER]');

        // Remove Jira user account IDs
        sanitized = sanitized.replace(/\b[0-9a-f]{24}\b/g, '[ACCOUNT_ID]');

        // Remove embedded media/attachment references
        sanitized = sanitized.replace(/![\w.-]+\.(png|jpg|jpeg|gif|svg|pdf)\|?[^!]*!/g, '[MEDIA]');

        // Remove Jira wiki markup image syntax
        sanitized = sanitized.replace(/\[.*?\|.*?\.(png|jpg|jpeg|gif|svg)\]/g, '[MEDIA]');

        // Remove JIRA-specific markup elements
        sanitized = sanitized.replace(/\{color[:#][\w]+\}/g, '');
        sanitized = sanitized.replace(/\{panel[^}]*\}/g, '');
        sanitized = sanitized.replace(/\{code[^}]*\}/g, '');
        sanitized = sanitized.replace(/\{noformat\}/g, '');

        // Remove smart links / inline cards
        sanitized = sanitized.replace(/\[([^\]]*)\|([^\]]*)\]/g, '$1');

        // Strip excessive whitespace
        sanitized = sanitized.replace(/\n{3,}/g, '\n\n');

        return sanitized.trim();
    }
}

