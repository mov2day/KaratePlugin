const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { containerFeature } = require('../out/services/ContainerWorker');
const jar = process.env.KARATE_TEST_JAR;
async function main() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-grants-'));
    const controller = new AbortController();
    try {
        const marker = path.join(dir, 'private.txt');
        fs.writeFileSync(marker, 'fixture');
        process.env.KW_PRIVATE_MARKER = 'private';
        const source = [
            'Feature: Verify isolation',
            'Scenario: Scoped snapshot',
            '* match 4 == 4',
            "* def System = Java.type('java.lang.System')",
            "* def File = Java.type('java.io.File')",
            "* match System.getenv('KW_PRIVATE_MARKER') == null",
            "* def visible = new File('" + marker + "').exists()",
            '* match visible == false',
        ].join('\n');
        const link = path.join(dir, 'link.jar');
        fs.symlinkSync(jar, link);
        await assert.rejects(containerFeature(link, source, controller.signal), /Invalid runtime/);
        const result = await containerFeature(jar, source, controller.signal);
        assert.equal(result.scenarios, 1);
        console.log('Isolated Karate fixture passed', result.image);
        assert.equal(fs.readFileSync(marker, 'utf8'), 'fixture');
        await assert.rejects(
            containerFeature(jar, 'Feature: failure\nScenario: reject\n* match 1 == 2', controller.signal),
            /unconfirmed/,
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
});
