import * as path from 'path';
import { randomUUID } from 'crypto';
import type { TestExecutionResult, TestExecutionOptions } from '../../types';
import type { ExecutionStrategy } from './ProjectExecutionResolver';

export interface ModuleStep {
    folder: string;
    strategy: ExecutionStrategy;
    targets: string[];
}

// Serialize module launches so build tools cannot race on shared workspace state.
export async function executeModules(
    root: string,
    steps: ModuleStep[],
    common: TestExecutionOptions,
    valid: () => boolean,
    run: (options: TestExecutionOptions) => Promise<TestExecutionResult>,
): Promise<TestExecutionResult> {
    const targets = steps.flatMap((step) => step.targets);
    const approved = Array.isArray(common.target) ? common.target : [common.target];
    if (
        !steps.length ||
        steps.some((step) => !step.targets.length) ||
        targets.length !== approved.length ||
        new Set(targets).size !== targets.length ||
        approved.some((file) => !targets.includes(file)) ||
        (common.type === 'scenario' && targets.length !== 1)
    )
        {throw Error('Invalid execution scope');}
    const start = Date.now();
    const results: TestExecutionResult[] = [];
    let stopped = false;
    for (const step of steps) {
        try {
            if (!valid()) throw Error('Plan changed');
            const result = await run({
                ...common,
                target: common.type === 'scenario' ? step.targets[0] : [...step.targets],
                buildTool: step.strategy,
                workingDirectory: root,
            });
            if (steps.length === 1) return result;
            results.push(result);
            if (result.status === 'error') {
                stopped = true;
                break;
            }
        } catch (error) {
            if (!results.length) throw error;
            stopped = true;
            break;
        }
    }
    const features = results.flatMap((result, i) =>
        result.features.map((feature) => {
            const absolutePath = path.resolve(steps[i].folder, feature.absolutePath || feature.relativePath);
            if (!steps[i].targets.includes(absolutePath)) stopped = true;
            return { ...feature, absolutePath, relativePath: path.relative(root, absolutePath) };
        }),
    );
    const sum = (field: 'passed' | 'failed' | 'skipped' | 'totalScenarios') =>
        results.reduce((n, r) => n + (r.summary[field] ?? 0), 0);
    const duration = Date.now() - start;
    const totalScenarios = sum('totalScenarios');
    return {
        id: randomUUID(),
        timestamp: start,
        duration,
        options: common,
        features,
        status:
            stopped || !totalScenarios
                ? 'error'
                : results.some((r) => r.status === 'failed') || sum('failed')
                  ? 'failed'
                  : 'success',
        summary: {
            totalFeatures: features.length,
            totalScenarios,
            passed: sum('passed'),
            failed: sum('failed'),
            skipped: sum('skipped'),
            passPercentage: totalScenarios ? (100 * sum('passed')) / totalScenarios : 0,
            executionTime: duration + 'ms',
        },
    };
}
