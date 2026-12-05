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
    /** Read from the jar itself; 'custom' or empty when it could not be determined. */
    karateVersion: string;
    /** Named in the reason when this jar cannot be recorded. */
    jarPath?: string;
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

/** Why a standalone jar cannot be recorded. */
export function unsupportedKarateReason(version: string, jarPath?: string): string {
    const jar = jarPath ? ` ${jarPath}` : '';
    return /^\d+\.\d+/.test(version.trim())
        ? `run recording needs Karate 2.1 or newer, but the jar${jar} is Karate ${version.trim()}`
        : `run recording needs Karate 2.1 or newer, but the Karate version of the jar${jar} could not be determined (the file is missing, unreadable or holds no Karate version information)`;
}

export function planRecorder(input: RecorderPlanInput): RecorderPlan {
    const bundlePath = path.join(input.outputDirectory, RUN_BUNDLE_FILE);
    const exists = input.exists ?? ((file: string) => fs.existsSync(file));
    if (!input.enabled) { return { bundlePath, skipReason: 'run recording is turned off (karateDsl.execution.recordRuns)' }; }
    if (!karateSupportsRecorder(input.karateVersion)) {
        return { bundlePath, skipReason: unsupportedKarateReason(input.karateVersion, input.jarPath) };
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

export function recorderBootDirectory(extensionPath: string): string {
    return path.join(extensionPath, 'resources', 'workbench', 'boot');
}

export interface BuildToolRecorderInput {
    enabled: boolean;
    tool: 'maven' | 'gradle';
    extensionPath: string;
    projectRoot: string;
    outputDirectory: string;
    exists?: (file: string) => boolean;
}

export interface BuildToolRecorderPlan {
    bundlePath: string;
    /** Extra command line arguments for Maven or Gradle. */
    args: string[];
    /** A Gradle init script to write before running. */
    initScript?: { path: string; content: string };
    skipReason?: string;
}

const BOOT_FILE_LOCATIONS = ['', 'src/test/java', 'src/test/resources', 'src/main/resources'];

/** Groovy single-quoted string literal. */
function groovy(value: string): string {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/**
 * Records a Maven or Gradle run by adding the recorder to the test classpath, where Karate 2 picks it up through
 * `karate-boot.js`. The project's own files are not touched. Karate 1.x ignores the boot file, so nothing happens there.
 */
export function planBuildToolRecorder(input: BuildToolRecorderInput): BuildToolRecorderPlan {
    const bundlePath = path.join(input.outputDirectory, RUN_BUNDLE_FILE);
    const exists = input.exists ?? ((file: string) => fs.existsSync(file));
    const skip = (skipReason: string): BuildToolRecorderPlan => ({ bundlePath, args: [], skipReason });
    if (!input.enabled) { return skip('run recording is turned off (karateDsl.execution.recordRuns)'); }
    const own = BOOT_FILE_LOCATIONS.map(dir => path.join(input.projectRoot, dir, 'karate-boot.js')).find(exists);
    if (own) { return skip(`the project has its own karate-boot.js (${own}); add boot.ext('flightrecorder') to it to record runs`); }
    const bootDir = recorderBootDirectory(input.extensionPath);
    const hostDir = recorderHostDirectory(input.extensionPath);
    if (!exists(path.join(bootDir, 'karate-boot.js')) || !exists(path.join(hostDir, `${RECORDER_LISTENER_CLASS}.class`))) {
        return skip('the recorder classes are not built (run npm run build:host)');
    }
    if (input.tool === 'maven') {
        return {
            bundlePath,
            args: [`-Dmaven.test.additionalClasspath=${bootDir},${hostDir}`, `-DkarateRecorder.out=${bundlePath}`]
        };
    }
    const script = path.join(input.outputDirectory, 'karate-recorder.init.gradle');
    const content = [
        '// Written by the Karate extension: records this run. It changes nothing in the project.',
        'allprojects {',
        '    tasks.withType(Test).configureEach { task ->',
        // Appended when the task starts: at configuration time the Java plugin may not have set the classpath yet.
        '        task.doFirst {',
        `            task.classpath = task.classpath + files(${groovy(bootDir)}, ${groovy(hostDir)})`,
        '        }',
        `        task.systemProperty 'karateRecorder.out', ${groovy(bundlePath)}`,
        '        task.outputs.upToDateWhen { false }',
        '    }',
        '}',
        ''
    ].join('\n');
    return { bundlePath, args: ['--init-script', script], initScript: { path: script, content } };
}
