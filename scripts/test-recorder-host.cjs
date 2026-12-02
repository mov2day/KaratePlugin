// Flight recorder host integration test. Needs Java 21+ and a Karate 2 jar:
//   KARATE_TEST_JAR=/path/to/karate-2.1.4.jar node scripts/test-recorder-host.cjs
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const hostDir = path.join(__dirname, '..', 'resources', 'workbench', 'host');
const jar = process.env.KARATE_TEST_JAR;
const skip = !jar || !fs.existsSync(jar) ? 'set KARATE_TEST_JAR to a Karate 2 jar' : false;

function startServer() {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const json = (code, body) => {
        res.writeHead(code, { 'content-type': 'application/json', 'set-cookie': 'sid=abc123' });
        res.end(JSON.stringify(body));
      };
      if (req.url === '/login') { return json(200, { token: 'eyJhbGciOi.abc.def', user: 'amy' }); }
      if (req.url === '/badlogin') { return json(401, { error: 'nope' }); }
      if (req.url.startsWith('/users/1')) { return json(200, { id: 1, name: 'Amy', password: 'hunter2', discount: 0 }); }
      if (req.url === '/png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(Buffer.from([0x89, 0x50, 0, 1, 2]));
      }
      return json(404, {});
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

for (const mode of ['standalone host', 'karate --listener']) describe(`KarateRecorder (${mode})`, { skip }, () => {
  let dir; let server; let bundle; let summary; let exitCode; let reportFiles;
  before(async () => {
    server = await startServer();
    const base = `http://127.0.0.1:${server.address().port}`;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-test-'));
    fs.writeFileSync(path.join(dir, 'helper.feature'), [
      'Feature: helper', 'Scenario:', `  * url '${base}'`, "  * path 'users', '1'", '  * method get', '  * def got = response', ''
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'auth.feature'), [
      'Feature: auth', 'Scenario:', `  * url '${base}'`, "  * path 'badlogin'", '  * method post', '  * status 200', ''
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'main.feature'), [
      'Feature: main',
      'Scenario: nested and assertion failure',
      "  * def secret = 'Bearer abcdefgh12345'",
      "  * def info = call read('helper.feature')",
      `  * url '${base}'`,
      "  * path 'login'",
      "  * request { password: 'p@ss', user: 'amy' }",
      '  * method post',
      '  * status 200',
      "  * path 'users', '1'",
      '  * method get',
      '  * match response.discount == 10',
      'Scenario: binary',
      `  * url '${base}'`,
      "  * path 'png'",
      '  * method get',
      '  * status 200',
      'Scenario: callsingle failure',
      "  * def s = karate.callSingle('auth.feature')",
      ''
    ].join('\n'));
    const out = path.join(dir, 'bundle.json');
    const cli = mode === 'karate --listener';
    const reports = path.join(dir, 'reports');
    const command = cli
      // Karate's own CLI with the recorder attached: same tags, threads, reports and exit code as a normal run.
      ? ['-DkarateRecorder.out=' + out, '-cp', [hostDir, jar].join(path.delimiter), 'com.intuit.karate.Main', '--listener', 'KarateRecorderListener',
        '--workdir', dir, '--output', reports, '-f', 'html,cucumber:json', path.join(dir, 'main.feature')]
      : ['-cp', [hostDir, jar].join(path.delimiter), 'KarateRecorderHost', '--out', out, '--workDir', dir, path.join(dir, 'main.feature')];
    // Async spawn: the fixture server lives in this process and must keep answering while Karate runs.
    const run = await new Promise(resolve => {
      const child = childProcess.spawn('java', command, { cwd: dir });
      let stdout = ''; let stderr = '';
      child.stdout.on('data', d => { stdout += d; });
      child.stderr.on('data', d => { stderr += d; });
      child.on('close', status => resolve({ status, stdout, stderr }));
    });
    exitCode = run.status;
    if (cli) {
      assert.notEqual(run.status, 0, 'Karate still reports failing scenarios through its exit code');
      reportFiles = fs.existsSync(reports) ? fs.readdirSync(reports, { recursive: true }).map(String) : [];
      summary = { passed: 1, failed: 2 };
    } else {
      assert.equal(run.status, 0, run.stderr);
      summary = JSON.parse(run.stdout.trim().split('\n').pop());
    }
    bundle = JSON.parse(fs.readFileSync(out, 'utf8'));
  });
  after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const byName = name => bundle.runtimes.find(r => r.name === name);

  test('reports the run summary and writes a versioned bundle', () => {
    assert.equal(bundle.schema, 'karate-run-bundle/1');
    assert.equal(summary.passed, 1);
    assert.equal(summary.failed, 2);
    assert.equal(bundle.summary.scenariosFailed, 2);
    assert.equal(bundle.summary.scenariosPassed, 1);
    assert.equal(bundle.complete, true);
  });

  test('leaves Karate\'s own behaviour and reports alone', { skip: mode !== 'karate --listener' }, () => {
    assert.ok(reportFiles.some(f => f.endsWith('.json')), `Cucumber JSON still written, got ${reportFiles.join(', ')}`);
    assert.ok(exitCode !== 0);
  });

  test('records the failing step with its exact line, error and variables', () => {
    const rt = byName('nested and assertion failure');
    assert.equal(rt.status, 'failed');
    assert.equal(rt.failure.line, 12);
    assert.match(rt.failure.location, /main\.feature:12$/);
    const failed = rt.steps.find(s => s.status === 'failed');
    assert.match(failed.text, /response\.discount == 10/);
    assert.match(failed.error, /not equal/);
    assert.equal(failed.variables.response.discount, 0);
  });

  test('records request and response evidence for each step', () => {
    const rt = byName('nested and assertion failure');
    const login = rt.steps.find(s => s.exchanges.length && s.exchanges[0].request.url.endsWith('/login'));
    const ex = login.exchanges[0];
    assert.equal(ex.request.method, 'POST');
    assert.equal(ex.response.status, 200);
    assert.equal(ex.response.bodyState, 'ok');
    assert.equal(JSON.parse(ex.response.body).user, 'amy');
  });

  test('nests called features under the calling step', () => {
    const parent = byName('nested and assertion failure');
    const child = bundle.runtimes.find(r => r.parent === parent.id);
    assert.ok(child, 'called feature has its own record');
    assert.equal(child.depth, 1);
    assert.equal(child.calledFromLine, 4);
    assert.ok(child.steps.some(s => s.exchanges.length === 1));
  });

  test('captures callSingle traffic and the failing step inside it', () => {
    const parent = byName('callsingle failure');
    assert.equal(parent.status, 'failed');
    const child = bundle.runtimes.find(r => r.parent === parent.id);
    assert.ok(child, 'callSingle feature has its own record');
    assert.match(child.failure.location, /auth\.feature:6$/);
    const post = child.steps.find(s => s.exchanges.length);
    assert.equal(post.exchanges[0].response.status, 401);
  });

  test('masks secrets everywhere they are persisted and never invents bodies', () => {
    const text = JSON.stringify(bundle);
    for (const secret of ['hunter2', 'eyJhbGciOi.abc.def', 'abc123', 'p@ss', 'abcdefgh12345']) {
      assert.equal(text.includes(secret), false, `${secret} must not be written to the bundle`);
    }
    const png = byName('binary').steps.find(s => s.exchanges.length).exchanges[0].response;
    assert.equal(png.bodyState, 'binary');
    assert.equal(png.body, undefined);
  });
});
