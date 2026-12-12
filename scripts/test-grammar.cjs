// The CLI expects a legacy glob default export. Use the same grammar runner
// directly and enumerate our fixture directory with Node instead.
const fs = require('node:fs');
const path = require('node:path');
const { loadConfiguration, createRegistry } = require('vscode-tmgrammar-test/dist/common');
const { parseGrammarTestCase, runGrammarTestCase } = require('vscode-tmgrammar-test/dist/unit/index');
const { ConsoleFullReporter } = require('vscode-tmgrammar-test/dist/unit/reporter');

async function main() {
    const directory = 'src/test/fixtures/language';
    const files = fs.readdirSync(directory).filter(name => name.endsWith('.feature'));
    if (!files.length) throw new Error('No grammar fixtures found');
    const { grammars } = loadConfiguration(undefined, undefined, ['syntaxes/karate.tmLanguage.json']);
    const registry = createRegistry(grammars);
    const reporter = new ConsoleFullReporter();
    for (const name of files) {
        const file = path.join(directory, name);
        const test = parseGrammarTestCase(fs.readFileSync(file, 'utf8'));
        const failures = await runGrammarTestCase(registry, test);
        reporter.reportTestResult(file, test, failures);
        if (failures.length) process.exitCode = 1;
    }
    reporter.reportSuiteResult();
}

main().catch(error => { console.error(error); process.exitCode = 1; });
