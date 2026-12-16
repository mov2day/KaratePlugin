import * as path from 'path';
import * as fs from 'fs';
import { parseArgs } from 'util';
import { runWorkspace } from './MutationWorkspace';

async function main() {
    const { values } = parseArgs({ options: {
        root: { type: 'string' }, jar: { type: 'string' }, env: { type: 'string' },
        live: { type: 'boolean' }, trust: { type: 'boolean' }, help: { type: 'boolean' },
        classpath: { type: 'string' }, 'config-dir': { type: 'string' }
    } });
    if (values.help) {
        console.log('node out/mutations.cjs --root <folder> --jar <karate.jar> [--trust] [--live] [--env <env>] [--config-dir <folder>] [--classpath <paths>]');
        return;
    }
    const root = path.resolve(values.root ?? '.');
    const jar = values.jar ?? process.env.KARATE_TEST_JAR;
    if (!jar || !fs.existsSync(jar)) { throw new Error('Supply --jar or KARATE_TEST_JAR.'); }
    const result = await runWorkspace(root, {
        live: !!values.live, trust: !!values.trust,
        launch: async feature => ({
            feature, workDir: root, hostDir: path.resolve(__dirname, '../resources/workbench/host'),
            configDir: path.resolve(root, values['config-dir'] ?? '.'), env: values.env,
            classpath: [path.resolve(jar), root, path.dirname(feature), ...(values.classpath ?? '').split(path.delimiter).filter(Boolean).map(p => path.resolve(root, p))]
        })
    });
    console.log(JSON.stringify({ passed: result.passed, ...result.summary, delta: result.delta, comparison: result.comparison, failures: result.failures,
        errors: result.entries.filter(e => e.error), report: path.join(root, '.karate-mutations/index.html') }));
    process.exitCode = result.entries.some(e => e.error) || !result.summary.total ? 2 : result.passed ? 0 : 1;
}
main().catch(error => {
    console.error(error instanceof SyntaxError ? 'Invalid JSON configuration or history.' : error.message);
    process.exitCode = 2;
});
