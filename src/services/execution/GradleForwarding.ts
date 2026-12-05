/**
 * Gradle does not hand the command line's -D properties to the JVM that runs the tests, so without help Karate never
 * sees which scenarios were selected, where to write the report, the environment or the configured system properties.
 * This init script passes them on for runs started by the extension; the project's own files are not touched.
 * No vscode dependency.
 */
export const GRADLE_FORWARDING_FILE = 'karate-results.init.gradle';

/** Groovy single-quoted string literal. */
function groovy(value: string): string {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n')}'`;
}

/** The script for the properties named by the command line's `-D` arguments. It holds their names, never their values. */
export function gradleForwardingScript(commandLine: string[]): string {
    const keys = [...new Set(commandLine.filter(arg => arg.startsWith('-D')).map(arg => arg.slice(2).split('=')[0]).filter(Boolean))];
    return [
        '// Written by the Karate extension: passes Karate\'s settings to the test JVM. It changes nothing in the project.',
        'allprojects {',
        '    tasks.withType(Test).configureEach { task ->',
        // At execution time, so that a value the build sets itself is seen and kept.
        '        task.doFirst {',
        `            [${keys.map(groovy).join(', ')}].each { key ->`,
        '                def value = System.getProperty(key)',
        '                if (value != null && task.systemProperties[key] == null) { task.systemProperty key, value }',
        '            }',
        '        }',
        // A skipped or cached test task would write no report for this run.
        '        task.outputs.upToDateWhen { false }',
        "        task.outputs.doNotCacheIf('run from the Karate extension') { true }",
        '    }',
        '}',
        ''
    ].join('\n');
}
