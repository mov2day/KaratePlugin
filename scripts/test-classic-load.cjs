// Fixed synthetic input only. Never load a workspace feature in this CI harness.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { loadScripts } = require('../out/core/Maintenance');

const source = [
    'Feature: Load export',
    'Scenario: correlated shipment',
    "Given path 'shipments'",
    'And request {"count":2,"code":"007","express":true,"note":null}',
    'When method post',
    'Then status 201',
    '* def shipmentId = response.id',
    "Given path 'shipments', shipmentId",
    'When method get',
    'Then status 200',
    'Scenario: unsupported',
    "* def custom = Java.type('example.Custom')",
].join('\n');

async function main() {
    const scripts = loadScripts(source);
    assert.deepEqual(scripts.omitted, [11]);
    assert.equal(scripts.requests.length, 2);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'classic-load-'));
    const calls = [];
    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString('utf8');
        calls.push([req.method, req.url, body]);
        res.setHeader('content-type', 'application/json');
        res.statusCode = req.method === 'POST' ? 201 : 200;
        res.end('{"id":"kw-43"}');
    });
    try {
        await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
        const port = String(server.address().port);
        const java = path.join(dir, 'src', 'test', 'java');
        fs.mkdirSync(java, { recursive: true });
        fs.writeFileSync(path.join(java, 'KarateSmoke.java'), scripts.gatling);
        fs.writeFileSync(path.join(dir, 'smoke.js'), scripts.k6, { mode: 0o644 });
        fs.copyFileSync(path.join(__dirname, 'fixtures', 'classic-load-pom.xml'), path.join(dir, 'pom.xml'));
        const options = { cwd: dir, timeout: 240000, env: { ...process.env, PORT: port }, maxBuffer: 4000000 };
        const commands = [
            [
                'docker',
                [
                    'run',
                    '--rm',
                    '--network=host',
                    '-e',
                    'PORT',
                    '-e',
                    'K6_NO_USAGE_REPORT=true',
                    '-v',
                    path.join(dir, 'smoke.js') + ':/smoke.js:ro',
                    'grafana/k6:0.57.0',
                    'run',
                    '/smoke.js',
                ],
            ],
            [
                'mvn',
                [
                    '-B',
                    '-ntp',
                    'test-compile',
                    'gatling:test',
                    '-Dgatling.simulationClass=KarateSmoke',
                    '-Dgatling.noReports=true',
                ],
            ],
        ];
        for (const [command, args] of commands) {
            calls.length = 0;
            await exec(command, args, options);
            assert.deepEqual(
                calls.map(([method, url]) => [method, url]),
                [
                    ['POST', '/shipments'],
                    ['GET', '/shipments/kw-43'],
                ],
            );
            assert.deepEqual(JSON.parse(calls[0][2]), { count: 2, code: '007', express: true, note: null });
            assert.equal(calls[1][2], '');
            console.log(command + ' verified one create and correlated lookup');
        }
    } finally {
        server.close();
        server.closeAllConnections();
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
main().catch((error) => {
    console.error(error.message, error.stdout?.slice(-4000), error.stderr?.slice(-1500));
    process.exitCode = 1;
});
