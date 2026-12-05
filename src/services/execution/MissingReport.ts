import { RunBundle } from '../recorder/RunBundle';

/**
 * What to say when a run's results cannot be read. It is neither a pass nor a test failure: the exit code of a build
 * says nothing about individual scenarios. No vscode dependency.
 */

export interface UnreadableResults {
    /** One or two sentences, short enough for a notification. */
    summary: string;
    /** The whole explanation, in short paragraphs. */
    details: string;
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
    const paragraphs = [
        'Test results could not be read.',
        `Karate wrote no machine-readable report (Cucumber JSON) for this run${exitNote(strategy, exitCode)}.\n`
            + 'This does not mean a test failed.\n'
            + 'The exit code alone does not show that any test passed.',
        ...recordingNote(recording),
        ...(strategy === 'gradle' ? ['What to check: the extension passes karate.options and karate.output.dir to Gradle test tasks.\n'
            + 'Make sure build.gradle does not set its own values for them, and that Karate runs in a task of type Test.'] : [])
    ];
    return {
        summary: `Test results could not be read: no Cucumber JSON${exitNote(strategy, exitCode)}. This is neither a pass nor a test failure.`,
        details: paragraphs.join('\n\n')
    };
}

/** A report exists but cannot be trusted as a whole. */
export function invalidReport(reason: string, recording?: RunBundle): UnreadableResults {
    return {
        summary: 'Test results could not be read: the report is damaged or incomplete, so no pass or fail total is shown.',
        details: ['Test results could not be read.', reason, ...recordingNote(recording)].join('\n\n')
    };
}
