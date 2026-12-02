import * as fs from 'fs';
import * as path from 'path';

/** Planning for the flight recorder on a Karate CLI run. No vscode dependency. */

/** Class Karate loads through its own `--listener` option (see workbench-host/KarateRecorderListener.java). */
export const RECORDER_LISTENER_CLASS = 'KarateRecorderListener';
export const RUN_BUNDLE_FILE = 'run-bundle.json';

export interface RecorderLaunch {
    /** `-D` JVM arguments that tell the listener where to write. */
    systemProperties: string[];
    /** Extra classpath entries (the compiled recorder classes). */
    classpath: string[];
    /** Karate CLI arguments that attach the listener. */
    karateArgs: string[];
}

export interface RecorderPlan {
    bundlePath: string;
    launch?: RecorderLaunch;
    /** Why recording is off for this run (logged, never an error). */
    skipReason?: string;
}

export interface RecorderPlanInput {
    enabled: boolean;
    extensionPath: string;
    karateVersion: string;
    outputDirectory: string;
    environment?: string;
    userKarateArgs: string[];
    maxBodyChars?: number;
    /** Injectable for tests. */
    exists?: (file: string) => boolean;
}

export function recorderHostDirectory(extensionPath: string): string {
    return path.join(extensionPath, 'resources', 'workbench', 'host');
}

/** The recorder needs Karate 2.1 or newer: it relies on Karate's public run events and `--listener` option. */
export function karateSupportsRecorder(version: string): boolean {
    const match = /^(\d+)\.(\d+)/.exec(version.trim());
    if (!match) { return false; }
    const major = Number(match[1]);
    const minor = Number(match[2]);
    return major > 2 || (major === 2 && minor >= 1);
}

export function planRecorder(input: RecorderPlanInput): RecorderPlan {
    const bundlePath = path.join(input.outputDirectory, RUN_BUNDLE_FILE);
    const exists = input.exists ?? ((file: string) => fs.existsSync(file));
    if (!input.enabled) { return { bundlePath, skipReason: 'run recording is turned off (karateDsl.execution.recordRuns)' }; }
    if (!karateSupportsRecorder(input.karateVersion)) {
        return { bundlePath, skipReason: `run recording needs Karate 2.1 or newer (using ${input.karateVersion || 'unknown'})` };
    }
    if (input.userKarateArgs.some(arg => arg === '--listener' || arg.startsWith('--listener='))) {
        return { bundlePath, skipReason: 'karateDsl.execution.karateArgs already sets --listener' };
    }
    const hostDir = recorderHostDirectory(input.extensionPath);
    if (!exists(path.join(hostDir, `${RECORDER_LISTENER_CLASS}.class`))) {
        return { bundlePath, skipReason: 'the recorder classes are not built (run npm run build:host)' };
    }
    const systemProperties = [`-DkarateRecorder.out=${bundlePath}`];
    if (input.maxBodyChars && input.maxBodyChars > 0) { systemProperties.push(`-DkarateRecorder.maxBody=${Math.floor(input.maxBodyChars)}`); }
    if (input.environment) { systemProperties.push(`-DkarateRecorder.env=${input.environment}`); }
    return {
        bundlePath,
        launch: { systemProperties, classpath: [hostDir], karateArgs: ['--listener', RECORDER_LISTENER_CLASS] }
    };
}
