const assert = require('node:assert/strict');
const test = require('node:test');
const { curlDraft } = require('../out/commands/curlDraft');

test('GET has no invented status, preserves encoded path and masks query', () => {
    const draft = curlDraft("curl 'https://example.org/a%20b?key=private&limit=2'");
    assert.match(draft, /@ignore\nScenario:/);
    assert.ok(draft.includes('Given url "https://example.org/a%20b"'));
    assert.ok(draft.includes("param key = 'REPLACE_ME'"));
    assert.doesNotMatch(draft, /private|limit=2|Then status/);
    assert.ok(draft.endsWith('When method get\n'));
});

test('multiline browser request with cookies and nested data', () => {
    const draft = curlDraft([
        "curl 'https://example.org/orders'",
        "-H 'Content-Type: application/json' -H 'Authorization: Bearer abcsecret'",
        "-b 'session=abcsecret' --compressed",
        '--data-raw \'{"customer":"abcsecret","items":[{"count":123,"paid":true}]}\''
    ].join(' \\' + '\r\n'));
    assert.doesNotMatch(draft, /abcsecret|123|true/);
    assert.ok(draft.includes("header content-type = 'application/json'"));
    assert.ok(draft.includes("header cookie = 'REPLACE_ME'"));
    assert.ok(draft.includes('request {"customer":"REPLACE_ME","items":[{"count":0,"paid":false}]}'));
    assert.ok(draft.endsWith('When method post\n'));
});

test('explicit method wins and expression-looking JSON stays inert', () => {
    const draft = curlDraft('curl -X PATCH https://example.org -d \'{"x":"#(foo())"}\'');
    assert.doesNotMatch(draft, /foo/);
    assert.ok(draft.endsWith('When method patch\n'));
});

for (const [label, command] of Object.entries({
    protocol: 'curl file:///tmp/data',
    credentials: 'curl https://user:private@example.org',
    unmatched: "curl 'https://example.org",
    multiple: 'curl https://example.org https://example.net',
    pipeline: 'curl https://example.org | cat',
    substitution: 'curl "https://example.org/$USER"',
    file: 'curl https://example.org -d @private',
    malformed: "curl https://example.org -d '{private}'",
    duplicate: "curl 'https://example.org?a=1&a=2'",
    injection: "curl 'https://example.org?a%0AThen=1'",
    unsupported: 'curl -F name=private https://example.org',
    oversized: 'curl https://example.org/' + 'x'.repeat(65536)
})) {
    test('rejects ' + label, () => assert.throws(() => curlDraft(command),
        err => !err.message.includes('private')));
}

test('editor command opens only a reviewed untitled draft and respects cancellation', async () => {
    const Module = require('node:module');
    const original = Module._load;
    let status = '201', source = 'curl https://example.org', warnings = [];
    const docs = [];
    const editor = {
        env: { clipboard: { readText: async () => source } },
        window: {
            showInputBox: async options => {
                assert.ok(options.validateInput('999'));
                assert.equal(options.validateInput('201'), undefined);
                return status;
            },
            showTextDocument: doc => docs.push(doc),
            showWarningMessage: msg => warnings.push(msg)
        },
        workspace: { openTextDocument: async doc => doc }
    };
    let importCurl;
    try {
        Module._load = (id, ...args) => id === 'vscode' ? editor : original(id, ...args);
        ({ importCurl } = require('../out/commands/importCurl'));
    } finally { Module._load = original; }
    await importCurl();
    assert.equal(docs[0].language, 'karate-dsl');
    assert.ok(docs[0].content.endsWith('Then status 201\n'));
    status = '';
    await importCurl();
    assert.match(docs[1].content, /TODO/);
    status = undefined;
    await importCurl();
    source = 'private';
    await importCurl();
    assert.equal(docs.length, 2);
    assert.equal(warnings.length, 1);
    assert.doesNotMatch(warnings[0], /private/);
});

test('accepts Bug Hunter reproducer format', () => {
    const draft = curlDraft("curl -i -X DELETE -H 'X-Key: private' 'https://example.org/orders/1'");
    assert.ok(draft.endsWith('When method delete\n'));
    assert.doesNotMatch(draft, /private/);
});
