import { RunBundle } from '../recorder/RunBundle';

/** Forwards the two properties the extension sets on the Gradle command line to the JVM that runs the tests. */
export const GRADLE_FORWARDING = "tasks.withType(Test).configureEach { ['karate.options', 'karate.output.dir'].each { key -> "
    + 'def value = System.getProperty(key); if (value != null) systemProperty key, value } }';

/**
 * What to say when a run left no machine-readable report. It is neither a pass nor a test failure: the exit code of a
 * build says nothing about individual scenarios. No vscode dependency.
 */
export function missingReportMessage(strategy: string, exitCode: number | null, recording?: RunBundle): string {
    const parts = [
        `Test results could not be read: the run${exitCode === null ? '' : ` (${strategy} exit ${exitCode})`} wrote no machine-readable Karate report (Cucumber JSON).`,
        'This does not mean a test failed, and the exit code alone does not show that any passed.'
    ];
    if (recording) {
        parts.push(recording.complete
            ? 'The run recording is complete; open it with "Inspect run".'
            : 'A partial run recording is available; open it with "Inspect run".');
    }
    if (strategy === 'gradle') {
        parts.push(`Gradle does not pass Karate's settings to the test JVM by itself. Add to build.gradle: ${GRADLE_FORWARDING}`);
    }
    return parts.join(' ');
}
