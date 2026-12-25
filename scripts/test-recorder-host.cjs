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
        res.writeHead(code, { 'content-type': 'application/json', 'set-cookie': req.url === '/login' ? 'session=a' : 'sid=abc123' });
        res.end(JSON.stringify(body));
      };
      if (req.url === '/login') { return json(200, { token: 'eyJhbGciOi.abc.def', user: 'amy', parcel: 'warehouse', note: 'a' }); }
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
      'Scenario: secret in a failed match',
      `  * url '${base}'`,
      "  * path 'users', '1'",
      '  * method get',
      "  * match response.password == 'something-else'",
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
      summary = { passed: 1, failed: 3 };
    } else {
      assert.equal(run.status, 0, run.stderr);
      summary = JSON.parse(run.stdout.trim().split('\n').pop());
    }
    bundle = JSON.parse(fs.readFileSync(out, 'utf8'));
  });
  after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const byName = name => bundle.runtimes.find(r => r.name === name);

  test('maps actual exchanges to OpenAPI paths without including payloads', () => {
    const {runtimeCoverage, serviceBase} = require('../out/services/recorder/RuntimeCoverage');
    const {parseRunBundle} = require('../out/services/recorder/RunBundle');
    const source = JSON.stringify({openapi:'3.0.3', paths:{
      '/users/{id}': {get:{responses:{200:{}}}},
      '/login': {post:{responses:{200:{}}}},
      '/missing': {get:{responses:{200:{}}}}
    }});
    const result = runtimeCoverage(source, parseRunBundle(JSON.stringify(bundle)),
      serviceBase('http://127.0.0.1:' + server.address().port));
    assert.match(result.report, /2 of 3 operations observed/);
    assert.doesNotMatch(result.report, /hunter2|password|127\.0\.0\.1/);
    assert.deepEqual(result.gaps.map(g => g.route), ['/missing']);
  });

  test('reports the run summary and writes a versioned bundle', () => {
    assert.equal(bundle.schema, 'karate-run-bundle/1');
    assert.equal(summary.passed, 1);
    assert.equal(summary.failed, 3);
    assert.equal(bundle.summary.scenariosFailed, 3);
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
    assert.equal(JSON.parse(ex.response.body).parcel, 'warehouse');
    assert.equal(JSON.parse(ex.response.body).note, '••••••');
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

describe('KarateRecorder (outlines, callonce, parallel, large bodies)', { skip }, () => {
  let dir; let server; let bundle; let stderr;
  before(async () => {
    const big = { items: Array.from({ length: 4000 }, (_, i) => ({ id: i, note: 'x'.repeat(40) })) };
    server = await new Promise(resolve => {
      const s = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(req.url.startsWith('/big') ? big : { path: req.url }));
        });
      });
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-stress-'));
    const write = (file, lines) => fs.writeFileSync(path.join(dir, file), lines.join('\n') + '\n');
    write('setup.feature', ['Feature: setup', 'Scenario:', `  * url '${base}'`, "  * path 'setup'", '  * method get']);
    write('outline.feature', [
      'Feature: outline', 'Background:', "  * callonce read('setup.feature')", `  * url '${base}'`,
      'Scenario Outline: row <n>', "  * path 'row', '<n>'", '  * method get', "  * match response.path == '/row/<n>'",
      'Examples:', '| n |', '| 1 |', '| 2 |', '| 3 |', '| 4 |', '| 5 |', '| 6 |'
    ]);
    write('big.feature', ['Feature: big', 'Scenario: large body', `  * url '${base}'`, "  * path 'big'", '  * method get', '  * match response.items == []']);
    const out = path.join(dir, 'bundle.json');
    const run = await new Promise(resolve => {
      const child = childProcess.spawn('java', ['-DkarateRecorder.out=' + out, '-DkarateRecorder.maxBody=2048', '-cp', [hostDir, jar].join(path.delimiter), 'com.intuit.karate.Main',
        '--listener', 'KarateRecorderListener', '--threads', '4', '--workdir', dir, '--output', path.join(dir, 'reports'), path.join(dir, 'outline.feature'), path.join(dir, 'big.feature')], { cwd: dir });
      let err = '';
      child.stdout.on('data', () => {});
      child.stderr.on('data', d => { err += d; });
      child.on('close', status => resolve({ status, err }));
    });
    stderr = run.err;
    bundle = JSON.parse(fs.readFileSync(out, 'utf8'));
  });
  after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  test('records every outline row separately with its own requests under parallel threads', () => {
    const rows = bundle.runtimes.filter(r => !r.called && r.file.endsWith('outline.feature'));
    assert.equal(rows.length, 6, stderr);
    for (const row of rows) {
      const n = /row (\d)/.exec(row.name)[1];
      const urls = row.steps.flatMap(s => s.exchanges.map(e => e.request.url));
      assert.deepEqual(urls.map(u => u.replace(/^https?:\/\/[^/]+/, '')), [`/row/${n}`], row.name);
      assert.equal(row.status, 'passed');
    }
  });

  test('records the callonce feature once, under a calling scenario', () => {
    const setup = bundle.runtimes.filter(r => r.file.endsWith('setup.feature'));
    assert.equal(setup.length, 1);
    assert.ok(setup[0].parent, 'nested under the scenario that triggered it');
  });

  test('truncates large bodies and variables instead of writing them whole', () => {
    const big = bundle.runtimes.find(r => r.name === 'large body');
    const step = big.steps.find(s => s.exchanges.length);
    assert.equal(step.exchanges[0].response.bodyState, 'truncated');
    assert.ok(step.exchanges[0].response.body.length <= 2048);
    assert.ok(step.exchanges[0].response.bodyBytes > 100000);
    const failed = big.steps.find(s => s.status === 'failed');
    assert.ok(JSON.stringify(failed.variables).length < 200000);
    assert.ok(failed.error.length < 20000, `error text is bounded, got ${failed.error.length}`);
    assert.ok(big.failure.message.length < 20000);
  });
});

describe('Mock generated from a recording', { skip }, () => {
  test('is served by Karate\'s own mock server', async () => {
    const { mockFromRun } = require(path.join(__dirname, '..', 'out', 'services', 'recorder', 'MockFromRun.js'));
    const { parseRunBundle } = require(path.join(__dirname, '..', 'out', 'services', 'recorder', 'RunBundle.js'));
    const exchange = (method, url, status, body) => ({ request: { method, url, headers: {} }, response: { status, headers: {}, contentType: 'application/json', bodyState: 'ok', body: JSON.stringify(body) } });
    const bundle = parseRunBundle(JSON.stringify({ schema: 'karate-run-bundle/1', runtimes: [{ id: 'r1', steps: [{ text: 's', status: 'passed', exchanges: [
      exchange('GET', 'http://x/users/1', 200, { id: 1, name: "O'Brien #(oops)" }),
      exchange('GET', 'http://x/search?q=it%27s', 200, { hits: 2 }),
      exchange('POST', 'http://x/users', 201, { created: true })
    ] }] }] }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-mock-'));
    const feature = path.join(dir, 'mock.feature');
    fs.writeFileSync(feature, mockFromRun(bundle).feature);
    const port = await new Promise(resolve => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
    const mock = childProcess.spawn('java', ['-cp', jar, 'com.intuit.karate.Main', 'mock', '-m', feature, '-p', String(port)], { cwd: dir });
    let log = '';
    mock.stdout.on('data', d => { log += d; }); mock.stderr.on('data', d => { log += d; });
    try {
      let first;
      for (let i = 0; i < 200 && !first; i++) {
        try { first = await fetch(`http://127.0.0.1:${port}/users/1`); } catch { await new Promise(r => setTimeout(r, 150)); }
      }
      assert.ok(first, log);
      assert.equal(first.status, 200, log);
      assert.deepEqual(await first.json(), { id: 1, name: "O'Brien #(oops)" });
      assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/search?q=it%27s`)).json(), { hits: 2 });
      assert.equal((await fetch(`http://127.0.0.1:${port}/users`, { method: 'POST' })).status, 201);
      assert.equal((await fetch(`http://127.0.0.1:${port}/nothing`)).status, 404);
    } finally { mock.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('KarateRecorder (secrets outside JSON)', { skip }, () => {
  let dir; let server; let bundle; let text;
  before(async () => {
    server = await new Promise(resolve => {
      const s = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => {
          if (req.url.startsWith('/xml')) { res.writeHead(200, { 'content-type': 'application/xml' }); return res.end('<a><password>xmlSecret99</password></a>'); }
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ sessionState: 'passed', ok: 1 }));
        });
      });
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-leak-'));
    fs.writeFileSync(path.join(dir, 'leak.feature'), [
      'Feature: leaks', '  Scenario: query form xml', `    * url 'http://127.0.0.1:${server.address().port}'`,
      "    * path 'q'", "    * param access_token = 'querySecret77'", '    * method get',
      "    * path 'form'", "    * form field client_secret = 'formSecret88'", "    * form field user = 'amy'", '    * method post',
      "    * path 'xml'", '    * method get', "    * match response.a.password == 'nope'", ''
    ].join('\n'));
    const out = path.join(dir, 'bundle.json');
    await new Promise(resolve => childProcess.spawn('java', ['-DkarateRecorder.out=' + out, '-cp', [hostDir, jar].join(path.delimiter), 'com.intuit.karate.Main',
      '--listener', 'KarateRecorderListener', '--output', path.join(dir, 'reports'), path.join(dir, 'leak.feature')], { cwd: dir, stdio: 'ignore' }).on('close', resolve));
    text = fs.readFileSync(out, 'utf8');
    bundle = JSON.parse(text);
  });
  after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  test('masks secrets in query strings, form bodies and XML, and wherever they are repeated', () => {
    for (const secret of ['querySecret77', 'formSecret88', 'xmlSecret99']) { assert.equal(text.includes(secret), false, secret); }
    const urls = bundle.runtimes[0].steps.flatMap(s => s.exchanges.map(e => e.request));
    assert.match(urls[0].url, /access_token=••••••$/);
    assert.match(urls[1].body, /client_secret=••••••/);
    assert.match(urls[1].body, /user=amy/);
  });

  test('never rewrites the fields that give the recording its shape', () => {
    // A value under a secret-looking name ("sessionState": "passed") must not blank out statuses.
    assert.equal(bundle.runtimes[0].status, 'failed');
    assert.ok(bundle.runtimes[0].steps.some(s => s.status === 'passed'));
  });
});

describe('Recorder exported for CI', { skip }, () => {
  test('runs from only the files "Export Recorder for CI" copies', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-ci-'));
    const exported = path.join(dir, 'host');
    fs.mkdirSync(exported);
    // Keep this pattern in step with RecorderCommands.exportForCi.
    for (const name of fs.readdirSync(hostDir).filter(f => /^(?:KarateRecorder|KarateWorkbenchHost\$Json)/.test(f))) { fs.copyFileSync(path.join(hostDir, name), path.join(exported, name)); }
    fs.writeFileSync(path.join(dir, 'a.feature'), 'Feature: a\n  Scenario: b\n    * def x = 1\n');
    const out = path.join(dir, 'bundle.json');
    await new Promise(resolve => childProcess.spawn('java', ['-DkarateRecorder.out=' + out, '-cp', [jar, exported].join(path.delimiter), 'com.intuit.karate.Main',
      '--listener', 'KarateRecorderListener', '--output', path.join(dir, 'reports'), path.join(dir, 'a.feature')], { cwd: dir, stdio: 'ignore' }).on('close', resolve));
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).summary.scenariosPassed, 1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

test('reviewed gap draft and generated JSON checks run against a local service', {skip}, async () => {
  const {gapDraft} = require('../out/services/recorder/RuntimeCoverage');
  const {assertionChoices} = require('../out/commands/jsonAssertions');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karate-gap-'));
  const sample = JSON.stringify({user: {id: 42, active: true}, orders: [{id: 1}, {id: 2}]});
  const service = http.createServer((req, res) => {
    res.writeHead(req.url === '/orders/1' ? 200 : 404, {'content-type': 'application/json'});
    res.end(sample);
  });
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  try {
    const feature = gapDraft([{method:'GET',route:'/orders/{id}',statuses:['200']}])
      .replace('https://example.invalid','http://127.0.0.1:' + service.address().port)
      .replace('REPLACE_id','1').replace('@ignore','') +
      assertionChoices(sample).map(s => '  ' + s.label).join('\n') + '\n';
    fs.writeFileSync(path.join(dir,'reviewed.feature'),feature);
    const {stdout} = await require('node:util').promisify(childProcess.execFile)(
      'java', ['-jar',path.resolve(jar),'run','reviewed.feature'], {cwd:dir,timeout:30000});
    assert.match(stdout,/passed:\s+1/);
  } finally { service.close(); fs.rmSync(dir,{recursive:true,force:true}); }
});
