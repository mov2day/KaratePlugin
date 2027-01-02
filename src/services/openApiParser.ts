import { openApiReader } from './optionalDependencies';
import * as fs from 'fs';
import { OpenAPIEndpoint } from '../types';
import { logger } from '../utils/logger';
import { SmartValueGenerator } from './data/SmartValueGenerator';
import { buildOpenApiModel } from '../generation/adapters/openapi';
import { GenerationModel } from '../generation/model/TestModel';
import * as nodePath from 'path';

export class OpenAPIParser {
    /**
     * Parse OpenAPI specification file
     */
    async parseSpec(filePath: string): Promise<OpenAPIEndpoint[]> {
        try {
            logger.info(`Parsing OpenAPI spec: ${filePath}`);

            // Parse and validate the OpenAPI spec
            const api = await openApiReader().validate(filePath) as any;

            const endpoints: OpenAPIEndpoint[] = [];

            // Extract endpoints from paths
            if (api && api.paths) {
                for (const [path, pathItem] of Object.entries(api.paths)) {
                    const methods = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head'];

                    for (const method of methods) {
                        const operation = (pathItem as any)[method];
                        if (operation) {
                            const parameters = new Map<string, any>();
                            for (const p of [...((pathItem as any).parameters ?? []), ...(operation.parameters ?? [])]) {
                                parameters.set(p.in + ':' + p.name, p);
                            }
                            endpoints.push(this.extractEndpoint(path, method, { ...operation, parameters: [...parameters.values()],
                                security: operation.security ?? api.security ?? [] }));
                        }
                    }
                }
            }

            logger.info(`Extracted ${endpoints.length} endpoints from OpenAPI spec`);
            return endpoints;
        } catch (error) {
            logger.error('Failed to parse OpenAPI spec', error as Error);
            throw error;
        }
    }

    /**
     * Parse an OpenAPI spec into the source-neutral generation model.
     */
    async parseModel(filePath: string): Promise<GenerationModel> {
        const api = await openApiReader().validate(filePath) as any;
        const name = nodePath.basename(filePath, nodePath.extname(filePath));
        return buildOpenApiModel(api, name);
    }

    async parseBaseUrl(filePath: string): Promise<string | undefined> {
        const api = await openApiReader().parse(filePath) as any;
        const server = (api.servers || []).find((item: any) => item?.url);
        const rawUrl = server?.url?.replace(/\{([^}]+)\}/g, (_: string, name: string) => server.variables?.[name]?.default ?? `{${name}}`);
        if (!rawUrl) {
            return undefined;
        }

        try {
            const url = new URL(rawUrl);
            return ['http:', 'https:'].includes(url.protocol) ? url.toString().replace(/\/$/, '') : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * Extract endpoint information from OpenAPI operation
     */
    private extractEndpoint(path: string, method: string, operation: any): OpenAPIEndpoint {
        return {
            path,
            method: method.toUpperCase(),
            operationId: operation.operationId,
            security: operation.security,
            summary: operation.summary,
            description: operation.description,
            parameters: operation.parameters || [],
            requestBody: operation.requestBody,
            responses: operation.responses || {},
            tags: operation.tags || []
        };
    }

    /**
     * Get example value for a schema — delegates to SmartValueGenerator
     * for field-aware realistic values. The fieldName parameter
     * is optional for backward compatibility.
     */
    getExampleValue(schema: any, fieldName?: string): any {
        if (!schema) {
            return null;
        }
        return SmartValueGenerator.generate(fieldName || '', schema);
    }
}
