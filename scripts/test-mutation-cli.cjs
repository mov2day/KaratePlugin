const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const cli = path.resolve(__dirname, '../out/mutations.cjs');
const skip = process.env.KARATE_TEST_JAR ? false : 'Set KARATE_TEST_JAR to run real CLI tests';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'karate-mutations-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'suite'));
  const write = (file, value) => fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
  const read = file => fs.readFileSync(path.join(root, '.karate-mutations', file), 'utf8');
  const run = async (exit, ...args) => {
    const result = await exec(process.execPath, [cli, '--root', root, ...args], { timeout: 180000 }).catch(e => e);
    assert.equal(result.code || 0, exit, result.stdout + result.stderr);
    return result.stdout;
  };
  return { write, read, run };
}

test('saved workspace, composed contract, gate failures, private reports and history', { skip }, async t => {
  const { write, read, run } = fixture(t);
  const config = { include: ['suite'], spec: 'api.yml', rules: [{ path: 'response.id', add: 2 }],
    gates: { minimum: 1, categories: { Contract: 1 } } };
  write('karate-mutation.json', config);
  write('api.yml', {
    openapi: '3.1.0', paths: { '/users': { get: { responses: { '200': { content: {
      'application/json': { schema: { allOf: [{ type: 'object', required: ['id'] }, { properties: {
        id: { type: 'integer', minimum: 1 }, name: { type: 'string', pattern: '^[A-Za-z]+$' }
      } }] } }
    } } } } } }
  });
  for (const name of ['a', 'b']) {
    write('suite/' + name + '.feature', 'Feature: privacy\nScenario: user\nWhen method get\nThen status 200\nAnd match response.id == 42\n');
    write('suite/' + name + '.feature.captures.json', { 3: {
      body: { id: 42, name: 'PrivateName', token: 'SECRET123' }, headers: {}, status: 200, timeMs: 20
    } });
  }
  await run(0);
  const json = JSON.parse(read('mutations.json'));
  assert.equal(json.entries.length, 2);
  assert.ok(json.entries.every(e => e.report.rows.some(r => r.category === 'Business')));
  assert.ok(json.entries[0].report.rows.some(r => r.operation === 'Violate pattern'));
  for (const file of ['index.html', 'mutations.json', 'mutations.xml', 'history.json']) {
    assert.doesNotMatch(read(file), /PrivateName|SECRET123/);
  }
  write('karate-mutation.json', { ...config, gates: { minimum: 100 } });
  await run(1);
  assert.equal(JSON.parse(read('mutations.json')).delta, 0);
  assert.match(read('mutations.xml'), /failures="1"/);
  assert.equal(JSON.parse(read('history.json')).length, 1);
  write('karate-mutation.json', { include: ['suite/a.feature'] });
  write('suite/a.feature.captures.json', {});
  await run(2);
  assert.match(read('mutations.xml'), /Missing or invalid/);
});

test('explicit live mode sends a baseline exactly once and never repeats it during mutation', { skip }, async t => {
  const { write, run, read } = fixture(t);
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    res.setHeader('content-type', 'application/json');
    res.end('{"id":42}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  write('karate-mutation.json', { include: ['suite'] });
  write('suite/live.feature', "Feature: single request\nScenario: read\nGiven url 'http://127.0.0.1:" + server.address().port +
    "'\nWhen method get\nThen status 200\nAnd assert response.id > 0\n");
  await run(2, '--live');
  assert.equal(requests, 0);
  await run(0, '--live', '--trust');
  assert.equal(requests, 1);
  assert.ok(JSON.parse(read('mutations.json')).summary.killed > 0);
});
