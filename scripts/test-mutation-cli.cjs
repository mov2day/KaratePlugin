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

test('maxDrop compares the last passing run of the same suite, even after switching suites', { skip }, async t => {
  const { write, read, run } = fixture(t);
  const strong = 'Feature: parcel\nScenario: check\nWhen method get\nThen status 200\nAnd match response.id == 42\n';
  const weak = strong.replace('== 42', "== '#number'");
  for (const [file, text] of [['shipment', strong], ['order', weak]]) {
    write('suite/' + file + '.feature', text);
    write('suite/' + file + '.feature.captures.json', { 3: { body: { id: 42 }, headers: {}, status: 200, timeMs: 1 } });
  }
  const use = file => write('karate-mutation.json', { include: ['suite/' + file + '.feature'], gates: { maxDrop: 0 } });
  use('shipment');
  const first = JSON.parse(await run(0));
  use('order');
  const second = JSON.parse(await run(0));
  assert.ok(second.score < first.score);
  assert.equal(second.delta, null);
  assert.match(read('index.html'), /No comparable baseline/);
  assert.notEqual(first.scopeId, second.scopeId);
  use('shipment');
  write('suite/shipment.feature', weak);
  const regression = JSON.parse(await run(1));
  assert.equal(regression.scopeId, first.scopeId);
  assert.equal(regression.delta, second.score - first.score);
  assert.deepEqual(regression.failures, ['Score regression']);
  assert.equal(JSON.parse(read('history.json')).length, 2);
});

test('failOnPartial distinguishes downstream request setup from skipped checks', { skip }, async t => {
  const { write, read, run } = fixture(t);
  write('karate-mutation.json', { include: ['suite'], dependencies: true, gates: { failOnPartial: true } });
  const scenario = [
    'Feature: dependency', 'Scenario: order tracking', "Given url 'http://127.0.0.1:1/orders'", 'When method get',
    'Then status 200', '* def orderId = response.id', "Given url 'http://127.0.0.1:1/tracking'", 'When method get',
    'Then status 200', 'And match response.parent == orderId', "And match response.state == 'OK'"
  ];
  const capture = body => ({ body, headers: {}, status: 200, timeMs: 1 });
  write('suite/orders.feature', scenario.join('\n'));
  write('suite/orders.feature.captures.json', {
    4: capture({ id: 42 }), 8: { ...capture({ parent: 42, state: 'OK' }), variables: { orderId: 42 } }
  });
  await run(0, '--trust');
  const report = JSON.parse(read('mutations.json')).entries[0].report;
  assert.equal(report.checks, 4);
  assert.deepEqual(report.setup, [7]);
  assert.deepEqual(report.skipped, []);
  assert.ok(report.rows.some(r => r.category === 'Dependency' && r.lines.includes(10)));
  assert.match(read('index.html'), /Request setup.*7/);
  write('suite/orders.feature', [...scenario, '* eval validateResponse()'].join('\n'));
  const failed = JSON.parse(await run(1, '--trust'));
  assert.deepEqual(failed.failures, ['Partial analysis']);
  assert.deepEqual(JSON.parse(read('mutations.json')).entries[0].report.skipped, [12]);
});

test('legacy history, scope settings and a capped sample preserve independent gates', { skip }, async t => {
  const { write, read, run } = fixture(t);
  write('suite/a.feature', 'Feature: legacy\nScenario: check\nWhen method get\nThen status 200\n');
  write('suite/a.feature.captures.json', { 3: { body: Array(50).fill(1), status: 200, headers: {}, timeMs: 1 } });
  const gates = { maxDrop: 0 };
  write('karate-mutation.json', { gates });
  await run(0);
  write('.karate-mutations/history.json', [{ score: 100 }]);
  const legacy = JSON.parse(await run(0));
  assert.equal(legacy.delta, null);
  const config = { include: ['suite/a.feature'], rules: [{ path: 'response[0]', set: 9 }] };
  write('karate-mutation.json', { ...config, gates: { ...gates, failOnPartial: true } });
  const changed = JSON.parse(await run(1));
  assert.notEqual(changed.scopeId, legacy.scopeId);
  assert.equal(changed.delta, null);
  assert.deepEqual(changed.failures, ['Partial analysis']);
  write('karate-mutation.json', { include: ['suite/a.feature'], gates: { ...gates, minimum: 0 } });
  const equivalent = JSON.parse(await run(0));
  assert.equal(equivalent.scopeId, legacy.scopeId);
  assert.equal(equivalent.delta, 0);
  assert.equal(JSON.parse(read('mutations.json')).entries[0].report.limited, true);
});

test('maxDrop tracks sampled mutation identities across saved fixture revisions', { skip }, async t => {
  const { write, run } = fixture(t);
  write('karate-mutation.json', { include: ['suite'], gates: { maxDrop: 0 } });
  write('suite/order.feature', 'Feature: orders\nScenario: order\nWhen method get\nThen status 200\nAnd match response.id == 42\n');
  const capture = async body => {
    write('suite/order.feature.captures.json', { 3: { body, headers: {}, status: 200, timeMs: 1 } });
    return JSON.parse(await run(0));
  };
  const empty = await capture({ id: 42, lines: [] });
  const full = await capture({ id: 42, lines: [{ qty: 23 }, { qty: 34 }] });
  assert.equal(full.killed, empty.killed);
  assert.ok(full.total > empty.total);
  assert.notEqual(full.scopeId, empty.scopeId);
  assert.equal(full.delta, null);
  const updated = await capture({ lines: [{ qty: 45 }, { qty: 56 }], id: 42 });
  assert.equal(updated.scopeId, full.scopeId);
  assert.equal(updated.delta, 0);
  const renamed = await capture({ id: 42, lines: [{ count: 23 }, { count: 34 }] });
  assert.equal(renamed.total, full.total);
  assert.notEqual(renamed.scopeId, full.scopeId);
  assert.equal(renamed.delta, null);
  assert.equal((await capture({ id: 42, lines: [] })).delta, 0);
});

test('endpoint defined in a variable changes workload scope (E97)', { skip }, async t => {
  const { write, run } = fixture(t);
  write('suite/a.feature.captures.json', { 5: { body: { id: 1 }, status: 200, headers: {}, timeMs: 1 } });
  const result = async endpoint => {
    write('suite/a.feature', ["Feature: route", "Scenario: read", "* def endpoint = '" + endpoint + "'",
      "Given path endpoint", "When method get", "Then status 200"].join('\n'));
    return JSON.parse(await run(0));
  };
  const first = await result('orders');
  const next = await result('shipments');
  assert.notEqual(first.scopeId, next.scopeId);
  assert.equal(next.delta, null);
});

test('D13 resolved endpoint from a file scopes live comparisons A→B→A', { skip }, async t => {
  const { write, run } = fixture(t);
  const hits=[];
  const server=http.createServer((req,res)=>{
    hits.push(req.url);
    res.setHeader('content-type','application/json');
    res.end('{"id":42}');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  write('karate-mutation.json',{include:['suite'],gates:{maxDrop:0}});
  const trial=async path=>{
    write('suite/route.json',{path});
    write('suite/route.txt',path);
    write('route.txt',path);
    return JSON.parse(await run(0,'--live','--trust'));
  };
  for (const expression of ["endpoint","read('route.json').path","read('classpath:route.txt')","read('this:route.txt')","read(filename)", "read(files.route)", "read('route.' + ext)", "read(getFile())"]) {
  write('suite/live.feature',["Feature: variable route","Scenario: request","* def filename = 'route.txt'", "* def files = { route: 'route.txt' }", "* def ext = 'txt'", "* def getFile = function(){ return 'route.txt' }","* def endpoint = read('route.json').path",
    "Given url 'http://127.0.0.1:"+server.address().port+"' + "+expression,"When method get","Then status 200","And match response.id == 42"].join('\n'));
  hits.length=0;
  const a=await trial('/orders'), b=await trial('/shipments'), again=await trial('/orders');
  assert.deepEqual(hits,['/orders','/shipments','/orders']);
  assert.notEqual(a.scopeId,b.scopeId);
  assert.equal(b.delta,null);
  assert.equal(again.scopeId,a.scopeId);
  assert.equal(again.delta,0);
  }
});

test('U02 saved variables and D13 live routing inputs scope comparisons', {skip}, async t => {
  const {write,run}=fixture(t);
  const hits=[];
  const server=http.createServer((req,res)=>{
    let body='';
    req.on('data',chunk=>body+=chunk);
    req.on('end',()=>{
      hits.push([body,req.headers['x-tenant'],req.headers.cookie].join(' '));
      res.setHeader('content-type','application/json');
      res.end('{"id":42}');
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  write('karate-mutation.json',{include:['suite'],gates:{maxDrop:0}});
  for(const setup of ['path route','param key = route',"request read('payload.json')","header X-Tenant = read('route.txt')","cookie tenant = read('route.txt')"]){
    const live=setup.includes('read(');
    const verb=setup.startsWith('request')?'post':'get';
    write('suite/run.feature',['Feature: identity','Scenario: route',"Given url 'http://127.0.0.1:"+server.address().port+"/orders'",'And '+setup,'When method '+verb,'Then status 200','And match response.id == 42'].join('\n'));
    const trial=async route=>{
      write('suite/route.txt',route);
      write('suite/payload.json',{operation:route});
      write('suite/run.feature.captures.json',{5:{status:200,body:{id:42},headers:{},timeMs:1,variables:{route}}});
      return JSON.parse(await run(0,...(live?['--live','--trust']:[])));
    };
    hits.length=0;
    const a=await trial('alpha'),b=await trial('beta'),again=await trial('alpha');
    assert.deepEqual(hits.map(hit=>hit.includes('alpha')),live?[true,false,true]:[],setup);
    assert.notEqual(a.scopeId,b.scopeId,setup);
    assert.equal(b.delta,null,setup);
    assert.equal(a.scopeId,again.scopeId,setup);
    assert.equal(again.delta,0,setup);
  }
});

test('U02 missing saved route never establishes a comparable baseline',{skip},async t=>{
  const {write,run}=fixture(t);
  write('suite/missing.feature',"Feature: saved\nScenario: route\nGiven path endpoint\nWhen method get\nThen status 200\nAnd match response.id == 42");
  write('suite/missing.feature.captures.json',{4:{status:200,body:{id:42},headers:{},timeMs:1}});
  for(let i=0;i<2;i++) assert.equal(JSON.parse(await run(0)).delta,null);
});
