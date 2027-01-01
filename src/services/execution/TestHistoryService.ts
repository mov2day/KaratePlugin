import { exchangeFor } from '../../core/HttpEvidence';
import { InputSanitizer } from '../InputSanitizer';
import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { TestExecutionResult } from '../../types';
import { logger } from '../../utils/logger';
import { WorkspaceEntityStore } from '../workspace/WorkspaceEntityStore';
import { toWorkspaceAbsolutePath, toWorkspaceRelativePath } from '../workspace/workspacePaths';
import { normalizeHistoryLimit } from './historyRetention';

/**
 * Manages test execution history and persistence
 */
export class TestHistoryService {
    private readonly store: WorkspaceEntityStore;

    constructor(private workspaceRoot: string) {
        this.store = new WorkspaceEntityStore(workspaceRoot);
    }

    /**
     * Ensure history directory exists
     */
    private ensureHistoryDir(): void {
        this.store.initialize();
    }

    /**
     * Save test execution result to history
     */
    async saveResult(result: TestExecutionResult): Promise<void> {
        try {
            this.ensureHistoryDir();
            this.store.save('runs', this.forWorkspaceStorage(result), result.id);
            logger.info(`Saved test result to history: ${result.id}.json`);

            // Clean up old history
            await this.cleanupOldHistory();
        } catch (error) {
            logger.error('Failed to save test result to history', error as Error);
        }
    }

    /**
     * Get all test execution history
     */
    async getHistory(limit?: number): Promise<TestExecutionResult[]> {
        try {
            this.ensureHistoryDir();

            const results = this.store.list<TestExecutionResult & { createdAt: number; updatedAt: number }>('runs')
                .sort((a, b) => b.timestamp - a.timestamp)
                .map(result => this.forExecution(result));
            return limit ? results.slice(0, limit) : results;
        } catch (error) {
            logger.error('Failed to get test history', error as Error);
            return [];
        }
    }

    /**
     * Get specific test execution result by ID
     */
    async getResultById(id: string): Promise<TestExecutionResult | null> {
        try {
            const result = this.store.get<TestExecutionResult>('runs', id);
            return result ? this.forExecution(result) : null;
        } catch (error) {
            logger.error(`Failed to get test result: ${id}`, error as Error);
            return null;
        }
    }

    /**
     * Get latest test execution result
     */
    async getLatestResult(): Promise<TestExecutionResult | null> {
        const history = await this.getHistory(1);
        return history.length > 0 ? history[0] : null;
    }

    /**
     * Clean up old history files
     */
    private async cleanupOldHistory(): Promise<void> {
        try {
            const configuredLimit = vscode.workspace.getConfiguration('karateDsl').get<number>('execution.historyLimit', 50);
            const historyLimit = normalizeHistoryLimit(configuredLimit);
            const runs = this.store.list<TestExecutionResult & { id: string }>('runs')
                .sort((a, b) => b.timestamp - a.timestamp);
            for (const staleRun of runs.slice(historyLimit)) {
                this.store.remove('runs', staleRun.id);
                logger.info(`Removed old history file: ${staleRun.id}.json`);
            }
        } catch (error) {
            logger.warn('Failed to cleanup old history', error as Error);
        }
    }

    /**
     * Workspace state is Git-tracked and therefore must not bind a teammate's
     * history to this machine. Persist only paths relative to the workspace.
     */
    private forWorkspaceStorage(result: TestExecutionResult): TestExecutionResult {
        const options = result.options;
        return {
            id: result.id, timestamp: result.timestamp, duration: result.duration, status: result.status, summary: result.summary,
            features: result.features?.map(feature => ({
                name: InputSanitizer.maskEvidence(feature.name || ''), absolutePath: '', relativePath: this.featureRelativePath(feature),
                duration: feature.duration, status: feature.status, passed: feature.passed, failed: feature.failed, skipped: feature.skipped,
                scenarios: (feature.scenarios ?? []).map(s => ({
                    name: InputSanitizer.maskEvidence(s.name || ''), line: s.line, status: s.status, duration: s.duration,
                    steps: (s.steps ?? []).map(step => {
                        const http = exchangeFor(step) ?? step.httpResponse;
                        const duration = http?.duration;
                        const status = http?.status;
                        return {
                            keyword: step.keyword, text: '[omitted]', line: step.line, status: step.status, duration: step.duration,
                            httpResponse: http ? {
                                status: typeof status==='number' && Number.isInteger(status) && status>=100 && status<=599 ? status : undefined,
                                duration: typeof duration==='number' && Number.isFinite(duration) && duration>=0 ? duration : undefined
                            } : undefined
                        };
                    })
                }))
            })),
            options: {
                ...options,
                target: Array.isArray(options.target)
                    ? options.target.map(target => this.toRelativePath(target))
                    : this.toRelativePath(options.target),
                workingDirectory: options.workingDirectory ? this.toRelativePath(options.workingDirectory) : undefined,
                configDir: options.configDir ? this.toRelativePath(options.configDir) : undefined
            }
        };
    }

    /**
     * Parsers report feature paths relative to where Karate ran, which in a nested project is not the workspace.
     * History is matched and opened by workspace-relative path, so store that whenever the real file is known.
     */
    private featureRelativePath(feature: { relativePath: string; absolutePath: string }): string {
        const file = feature.absolutePath;
        if (!file || !path.isAbsolute(file) || !fs.existsSync(file)) return feature.relativePath;
        const relative = path.relative(this.workspaceRoot, file);
        if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return feature.relativePath;
        return relative.replace(/\\/g, '/');
    }

    /** Rehydrate persisted run targets only at the execution-service boundary. */
    private forExecution(result: TestExecutionResult): TestExecutionResult {
        const options = result.options ?? { type:'feature' as const, target:'', workingDirectory:this.workspaceRoot };
        return {
            ...result,
            features: (Array.isArray(result.features)?result.features:[]).filter(f=>typeof f?.relativePath==='string').map(feature => ({ ...feature, absolutePath: this.toAbsolutePath(feature.relativePath) })),
            options: {
                ...options,
                target: Array.isArray(options.target)
                    ? options.target.map(target => this.toAbsolutePath(target))
                    : options.target ? this.toAbsolutePath(options.target) : '',
                workingDirectory: options.workingDirectory ? this.toAbsolutePath(options.workingDirectory) : undefined,
                configDir: options.configDir ? this.toAbsolutePath(options.configDir) : undefined
            }
        };
    }

    private toRelativePath(value: string): string {
        return toWorkspaceRelativePath(this.workspaceRoot, value);
    }

    private toAbsolutePath(value: string): string {
        return toWorkspaceAbsolutePath(this.workspaceRoot, value);
    }

    /**
     * Clear all history
     */
    async clearHistory(): Promise<void> {
        try {
            for (const run of this.store.list<TestExecutionResult & { id: string }>('runs')) this.store.remove('runs', run.id);
            logger.info('Cleared test execution history');
        } catch (error) {
            logger.error('Failed to clear history', error as Error);
        }
    }

    /**
     * Get test execution statistics over time
     */
    async getStatistics(): Promise<{
        totalExecutions: number;
        averagePassRate: number;
        trend: 'improving' | 'declining' | 'stable';
    }> {
        const history = await this.getHistory(10); // Last 10 runs

        if (history.length === 0) {
            return {
                totalExecutions: 0,
                averagePassRate: 0,
                trend: 'stable'
            };
        }

        const totalExecutions = history.length;
        const averagePassRate = history.reduce((sum, r) => sum + r.summary.passPercentage, 0) / totalExecutions;

        // Determine trend (compare first half vs second half)
        const midPoint = Math.floor(history.length / 2);
        const firstHalfAvg = history.slice(0, midPoint)
            .reduce((sum, r) => sum + r.summary.passPercentage, 0) / midPoint;
        const secondHalfAvg = history.slice(midPoint)
            .reduce((sum, r) => sum + r.summary.passPercentage, 0) / (history.length - midPoint);

        let trend: 'improving' | 'declining' | 'stable' = 'stable';
        if (firstHalfAvg > secondHalfAvg + 5) {
            trend = 'improving';
        } else if (firstHalfAvg < secondHalfAvg - 5) {
            trend = 'declining';
        }

        return {
            totalExecutions,
            averagePassRate: Math.round(averagePassRate * 100) / 100,
            trend
        };
    }
}
