/**
 * Gradle does not hand the command line's -D properties to the JVM that runs the tests, so without help Karate never
 * sees which scenarios were selected or where to write the report. This init script passes them on for runs started by
 * the extension; the project's own files are not touched. No vscode dependency.
 */
export const GRADLE_FORWARDING_FILE = 'karate-results.init.gradle';

export const GRADLE_FORWARDING_SCRIPT = [
    '// Written by the Karate extension: passes Karate\'s settings to the test JVM. It changes nothing in the project.',
    'allprojects {',
    '    tasks.withType(Test).configureEach { task ->',
    // At execution time, so that a value the build sets itself is seen and kept.
    '        task.doFirst {',
    "            ['karate.options', 'karate.output.dir'].each { key ->",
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
