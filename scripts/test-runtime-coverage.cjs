const test = require('node:test');
const assert = require('node:assert/strict');
const { runtimeCoverage, serviceBase, gapDraft } = require('../out/services/recorder/RuntimeCoverage');
const { assertionChoices } = require('../out/commands/jsonAssertions');
const source = `openapi: 3.0.3
paths:
  /users/{id}:
    get:
      responses: {200: {}, 404: {}}
    delete:
      responses: {204: {}}
  /users/me:
    get:
      responses: {200: {}}
  /items:
    post:
      responses: {201: {}, 202: {}}`;
const base = serviceBase('https://api.example.org/v1/');
function exchange(path, method = 'GET') {
    return { request: { url: base.href + path, method }, response: { status: 404, body: 'private' } };
}
function bundle(...exchanges) {
    return { complete: true, summary: {scenariosPassed: 0, scenariosFailed: 1},
        runtimes: [{ file: '/private/users.feature', status: 'failed', steps: [{line: 12, exchanges}] }] };
}
const coverage = data => runtimeCoverage(source, data, base);
test('matches literal routes before parameters across methods', () => {
    const result = coverage(bundle(exchange('users/me'),exchange('users/me','DELETE')));
    assert.match(result.report, /1 of 4/);
    assert.match(result.report, /GET \/users\/me` \| 404 · failed · users.feature:12/);
    assert.match(result.report, /Unmatched: 1/);
});
test('omits sensitive data and shows the spec hash', () => {
    const result = coverage(bundle(exchange('users/private?secret=private')));
    assert.doesNotMatch(result.report, /private|secret|api\.example/);
    assert.match(result.report, /SHA-256: [a-f0-9]{64}/);
    assert.equal(result.gaps.length, 3);
});
test('wrong host and sibling prefixes cannot generate gaps', () => {
    const result = coverage(bundle(...['https://other.org/v1/users/me','https://api.example.org/v11/users/me']
        .map(url => ({ request: { url, method: 'GET' } }))));
    assert.match(result.report, /Outside service: 2/);
    assert.deepEqual(result.gaps, []);
});
test('includes nested calls and distinguishes missing responses', () => {
    const b = bundle();
    b.runtimes.push({called:true,status:'passed',file:'child.feature',steps:[{exchanges:[{request:exchange('users/1').request}]}]});
    assert.match(coverage(b).report, /no response · passed · child.feature/);
});
for (const [label, change] of Object.entries({
    incomplete: b => b.complete = false,
    truncated: b => b.runtimes[0].stepsTruncated = true,
    dropped: b => b.runtimes[0].steps[0].exchangesTruncated = true,
    inconsistent: b => b.summary.scenariosFailed = 2,
    broken: b => b.runError = 'interrupted'
})) {
    test('suppresses drafts when evidence is ' + label, () => {
        const b = bundle(exchange('users/me')); change(b);
        assert.equal(coverage(b).gaps.length, 0);
        assert.match(coverage(b).report, /Unknown/);
    });
}
test('ambiguous path templates stay unknown', () => {
    const result = runtimeCoverage(source.replace('/users/me','/users/{name}'),bundle(exchange('users/77')),base);
    assert.match(result.report, /Ambiguous: 1/);
    assert.equal(result.gaps.length, 0);
});
test('an ambiguous call marks only the colliding operations unknown', () => {
    const result = runtimeCoverage(source.replace('/users/me','/users/{name}'),
        bundle(exchange('users/77'), exchange('items','POST')), base);
    assert.match(result.report, /Ambiguous: 1/);
    assert.match(result.report, /GET \/users\/\{id\}` \| Unknown: ambiguous call/);
    assert.match(result.report, /GET \/users\/\{name\}` \| Unknown: ambiguous call/);
    assert.match(result.report, /DELETE \/users\/\{id\}` \| Not observed/);
    assert.deepEqual(result.gaps.map(g => g.method + ' ' + g.route), ['DELETE /users/{id}']);
});
test('a collision without the called method counts as unmatched', () => {
    const result = runtimeCoverage(source.replace('/users/me','/users/{name}'),
        bundle(exchange('users/77','PUT'), exchange('items','POST')), base);
    assert.match(result.report, /Unmatched: 1 · Ambiguous: 0/);
});
test('drafts stay ignored, parameterized and use only unique success statuses', () => {
    const text = gapDraft(coverage(bundle(exchange('users/me'))).gaps);
    assert.equal(text.match(/@ignore/g).length,3);
    assert.match(text,/REPLACE_id/);
    assert.match(text,/Then status 204/);
    assert.doesNotMatch(text,/Then status 201|api\.example\.org/);
});
test('rejects unsupported paths and service credentials', () => {
    assert.throws(() => runtimeCoverage(source.replace('/items','/items/{id}.json'),bundle(),base));
    assert.throws(() => serviceBase('https://user:pass@example.org'));
});
test('selectable nested checks contain field names and types only', () => {
    const steps = assertionChoices('{"user":{"id":12,"name":"private"},"active":true}');
    assert.match(steps[0].label,/response.user.id == '#number'/);
    assert.doesNotMatch(JSON.stringify(steps),/private|12/);
});
test('offers optional match each for uniform objects only', () => {
    const steps = assertionChoices('[{"id":1},{"id":2}]');
    assert.match(steps[1].label,/match each response ==/);
    assert.equal(steps[1].picked,false);
    assert.equal(assertionChoices('[{"id":1},{"id":"abc"}]').length,1);
    assert.equal(assertionChoices('[]').length,1);
});
test('rejects malformed, oversized or potentially executable samples', () => {
    for (const sample of ['{','1','{"x\\nGiven":1}','{"__proto__":1}',' '.repeat(262145)]) {
        assert.throws(() => assertionChoices(sample));
    }
});
test('flags undocumented responses even when the scenario passed', () => {
    const b = bundle(exchange('users/me'));
    b.runtimes[0].status = 'passed';
    b.summary = {scenariosPassed:1, scenariosFailed:0};
    assert.match(coverage(b).report, /GET \/users\/me` returned 404 \(declared: 200\)/);
    for (const key of ['4XX','default','404']) {
        assert.doesNotMatch(runtimeCoverage(source.replace('200: {}}\n  /items',key + ': {}}\n  /items'),b,base).report,/returned 404/);
    }
});
test('a range cannot become an exact Karate status assertion', () => {
    const result = runtimeCoverage(source.replace('204: {}','2XX: {}'),bundle(exchange('users/me')),base);
    assert.doesNotMatch(gapDraft(result.gaps),/Then status 2XX/);
});
test('Contract Impact and completed recordings agree on literal and parameter routes', () => {
    const { contract } = require('../out/services/language/Contracts');
    const { indexUnit, matchOperation } = require('../out/services/language/Index');
    const spec = contract(source);
    for (const [method, id, key] of [
        ['DELETE', 'me', undefined],
        ['GET', 'me', 'GET /users/me'],
        ['DELETE', '42', 'DELETE /users/{id}']
    ]) {
        const feature = "Feature: users\nScenario: route\nGiven path 'users', '" + id + "'\nWhen method " + method.toLowerCase();
        const request = indexUnit('users.feature',feature).requests[0];
        const staticKeys = matchOperation(request,spec).map(op=>op.key);
        const run = bundle(exchange('users/'+id,method),exchange('items','POST'));
        run.startedAt = 123;
        const result = coverage(run);
        const recorded = Object.entries(result.evidence)
            .filter(([k,e])=>k.includes('/users') && e.evidenceStatus==='current').map(([k])=>k);
        assert.deepEqual(staticKeys,key ? [key] : []);
        assert.deepEqual(recorded,staticKeys);
        if (!key) { assert.match(result.report,/Unmatched: 1/); }
    }
});
