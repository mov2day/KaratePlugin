import * as fs from 'fs';
import * as path from 'path';
import { RunBundle } from '../recorder/RunBundle';
import { TestExecutionResult } from '../../types';

/**
 * Cucumber JSON is one file per feature, so a lost file only makes the totals smaller. They are checked against what
 * else the run left behind: the counts Karate embeds in karate-summary.html, and the run recording. No vscode
 * dependency.
 */
export const KARATE_HTML_SUMMARY = 'karate-summary.html';

interface Expected {
    source: string;
    scenarios: number;
    failed: number;
    /** Features the source names whose report file does not exist. */
    absent: string[];
}

const count = (value: unknown): number => typeof value === 'number' && value > 0 ? value : 0;

/** Karate's own counts, from the HTML summary beside the `cucumber-json` folder, when this run wrote one. */
function htmlSummary(cucumberDirectory: string, minimumModifiedTime: number): Expected | undefined {
    try {
        const file = path.join(path.dirname(cucumberDirectory), KARATE_HTML_SUMMARY);
        if (fs.statSync(file).mtimeMs + 1000 < minimumModifiedTime) { return undefined; }
        const data = /<script id="karate-data" type="application\/json">([\s\S]*?)<\/script>/.exec(fs.readFileSync(file, 'utf8'));
        if (!data) { return undefined; }
        const { summary, features } = JSON.parse(data[1]);
        const absent = (Array.isArray(features) ? features : [])
            .filter(feature => count(feature?.scenarioCount) && typeof feature.fileName === 'string'
                && !fs.existsSync(path.join(cucumberDirectory, `${feature.fileName}.json`)))
            .map(feature => String(feature.relativePath || feature.name));
        return { source: 'Karate\'s HTML summary', scenarios: count(summary?.scenario_count), failed: count(summary?.scenario_failed), absent };
    } catch {
        return undefined;
    }
}

/**
 * Why the report holds less than the run did, or undefined when nothing shows that. A report with more than a source
 * lists is accepted: a second runner or test JVM may have overwritten that source.
 */
export function missingFromReport(report: TestExecutionResult, cucumberDirectory: string, minimumModifiedTime: number, recording?: RunBundle, requireTotals = false): string | undefined {
    const sources: Expected[] = [];
    const html = htmlSummary(cucumberDirectory, minimumModifiedTime);
    if (html) { sources.push(html); }
    if (recording) {
        const { scenariosPassed, scenariosFailed } = recording.summary;
        sources.push({ source: 'the run recording', scenarios: scenariosPassed + scenariosFailed, failed: scenariosFailed, absent: [] });
    }
    const { totalScenarios, failed } = report.summary;
    if (requireTotals && report.status === 'success' && !sources.some(source => source.scenarios > 0)) {
        return 'Cannot verify the complete scenario count for this run. No fresh Karate summary or recording is available.';
    }
    const short = sources.find(expected => expected.scenarios > totalScenarios || expected.failed > failed);
    if (!short) { return undefined; }
    const lines = [`The report is incomplete: ${short.source} lists ${short.scenarios} scenarios (${short.failed} failed), `
        + `but the Cucumber JSON holds ${totalScenarios} (${failed} failed).`];
    lines.push(...short.absent.slice(0, 10).map(feature => `No report file for: ${feature}`));
    if (short.absent.length > 10) { lines.push(`...and ${short.absent.length - 10} more.`); }
    return lines.join('\n');
}
