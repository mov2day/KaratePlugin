import { RunBundle } from '../recorder/RunBundle';

/**
 * What to say when a run's results cannot be read. It is neither a pass nor a test failure: the exit code of a build
 * says nothing about individual scenarios. No vscode dependency.
 */

/** Forwards the two properties the extension sets on the Gradle command line to the JVM that runs the tests. */
export const GRADLE_FORWARDING = [
    'tasks.withType(Test).configureEach {',
    "    ['karate.options', 'karate.output.dir'].each { key ->",
    '        def value = System.getProperty(key)',
    '        if (value != null) systemProperty key, value',
    '    }',
    '}'
].join('\n');

export interface UnreadableResults {
    /** One or two sentences, short enough for a notification. */
    summary: string;
    /** The whole explanation, in short paragraphs. */
    details: string;
    /** A snippet the user can paste into the build file to fix this. */
    fix?: string;
}

function recordingNote(recording?: RunBundle): string[] {
    if (!recording) { return []; }
    return [`Run recording: ${recording.complete ? 'complete' : 'partial'}. Open it with "Inspect run".`];
}

function exitNote(strategy: string, exitCode: number | null): string {
    return exitCode === null ? '' : ` (${strategy} exit ${exitCode})`;
}

/** The run left no machine-readable report at all. */
export function missingReport(strategy: string, exitCode: number | null, recording?: RunBundle): UnreadableResults {
    const gradle = strategy === 'gradle';
    const paragraphs = [
        'Test results could not be read.',
        `Karate wrote no machine-readable report (Cucumber JSON) for this run${exitNote(strategy, exitCode)}.\n`
            + 'This does not mean a test failed.\n'
            + 'The exit code alone does not show that any test passed.',
        ...recordingNote(recording),
        ...(gradle ? [`How to fix: Gradle does not pass Karate's settings to the test JVM by itself.\nAdd this to build.gradle (Groovy DSL):\n\n${GRADLE_FORWARDING}`] : [])
    ];
    return {
        summary: `Test results could not be read: no Cucumber JSON${exitNote(strategy, exitCode)}. This is neither a pass nor a test failure.`,
        details: paragraphs.join('\n\n'),
        fix: gradle ? GRADLE_FORWARDING : undefined
    };
}

/** A report exists but cannot be trusted as a whole. */
export function invalidReport(reason: string, recording?: RunBundle): UnreadableResults {
    return {
        summary: 'Test results could not be read: the report is damaged or incomplete, so no pass or fail total is shown.',
        details: ['Test results could not be read.', reason, ...recordingNote(recording)].join('\n\n')
    };
}
