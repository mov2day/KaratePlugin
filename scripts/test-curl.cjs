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

test('Postman location and pretty-printed JSON preserve shape only', () => {
    const draft = curlDraft([
        "curl --location 'https://example.org/orders?limit=5'",
        "--header 'Content-Type: application/json; charset=utf-8'",
        "--data '{\n  \"first name\": \"private\",\n  \"items\": [123]\n}'"
    ].join(' \\' + '\r\n'));
    assert.match(draft, /header content-type = 'application\/json'/);
    assert.ok(draft.includes('And request {"first name":"REPLACE_ME","items":[0]}'));
    assert.ok(draft.includes("And param limit = 'REPLACE_ME'"));
    assert.doesNotMatch(draft, /private|123|limit=5/);
    assert.match(draft, /When method post/);
});

test('Chrome Bash quoted JSON handles apostrophes, UTF-8 and literal shell text', () => {
    const draft = curlDraft(String.raw`curl 'https://example.org' --data-raw $'{"name":"O\'Brien","text":"Grüße \303\251 \xc3\xa9 $(private)","active":true}'`);
    assert.ok(draft.includes('And request {"name":"REPLACE_ME","text":"REPLACE_ME","active":false}'));
    assert.doesNotMatch(draft, /Brien|Grüße|private|é/);
});

test('browser and axios headers are omitted while custom credentials stay masked', () => {
    const draft = curlDraft("curl https://example.org -H 'accept: application/json, text/plain, */*' " +
        "-H 'Origin: https://private' -H 'Referer: private' -H 'Accept-Language: de' " +
        "-H 'Priority: u=1' -H 'X-Key: private'");
    assert.deepEqual(draft.split('\n').filter(line => line.includes('header')), ["  And header x-key = 'REPLACE_ME'"]);
});

test('compact method, user, URL and JSON options produce a masked draft', () => {
    const draft = curlDraft("curl -k -L -v -sS -XPUT --url https://example.org -u alice:private --json '[1]'");
    assert.match(draft, /header authorization = 'REPLACE_ME'/);
    assert.match(draft, /header accept = 'application\/json'/);
    assert.match(draft, /header content-type = 'application\/json'/);
    assert.match(draft, /request \[0\]\n  When method put/);
    assert.doesNotMatch(draft, /alice|private|insecure/);
});

for (const suffix of [
    "-H 'X-Key:\nprivate'", "-b 'id=1\nprivate'", "--user 'alice:private' -H 'Authorization: private'",
    "--json @private", "--json '{\"__proto__\":1}'", "--json '{\"#(private)\":1}'",
    "--data-raw $'{\"name\":\"private\"}", "--data-raw $'{\"name\":\"\\qprivate\"}'",
    "--data-raw $'{}'$(private)", "--data-raw $'{}'\nprivate", "--url https://private"
]) {
    test('rejects unsafe or invalid copied arguments ' + JSON.stringify(suffix), () => {
        assert.throws(() => curlDraft('curl https://example.org ' + suffix), err => !err.message.includes('private'));
    });
}

test('Chrome Unicode escapes decode before parsing and masking JSON', () => {
    const draft = curlDraft(String.raw`curl https://example.org --data-raw $'{\u000a\u0009"password":"café\u0021",\u000a"first\u0020name":"private"\u000a}'`);
    assert.ok(draft.includes('And request {"password":"REPLACE_ME","first name":"REPLACE_ME"}'));
    assert.doesNotMatch(draft, /café|private|0021/);
});

test('rejects malformed Chrome escapes without echoing the body', () => {
    const command = String.raw`curl https://example.org --data-raw $'{"password":"private\u00zz"}'`;
    assert.throws(() => curlDraft(command), err => !err.message.includes('private'));
});

test('only bundles of supported switches without arguments are ignored', () => {
    const expected = curlDraft('curl https://example.org');
    for (const flags of ['-sL', '-fsSL', '-f', '--fail', '-kviL']) {
        assert.equal(curlDraft('curl ' + flags + ' https://example.org'), expected);
    }
    for (const flags of ['-sF', '-sZ', '-su', '-sX']) {
        assert.throws(() => curlDraft('curl ' + flags + ' https://example.org'));
    }
});

test('explicit vendor media types override --json in either order', () => {
    const draft = curlDraft("curl https://example.org -H 'Accept: application/vnd.github+json' " +
        "--json '{}' -H 'Content-Type: application/merge-patch+json'");
    assert.deepEqual(draft.split('\n').filter(line => line.includes('header')), [
        "  And header accept = 'application/vnd.github+json'",
        "  And header content-type = 'application/merge-patch+json'"
    ]);
});

test('explicit non-JSON media types override --json and private parameters remain masked', () => {
    const draft = curlDraft("curl https://example.org --json '{}' -H 'Accept: text/plain' " +
        "-H 'Content-Type: application/json; profile=private'");
    assert.ok(draft.includes("header accept = 'text/plain'"));
    assert.ok(draft.includes("header content-type = 'REPLACE_ME'"));
    assert.doesNotMatch(draft, /private|application\/json/);
});

test('omitted axios Accept does not trigger a replacement --json Accept', () => {
    const draft = curlDraft("curl https://example.org --json '{}' -H 'Accept: application/json, text/plain, */*'");
    assert.doesNotMatch(draft, /header accept/);
    assert.ok(draft.includes("header content-type = 'application/json'"));
});

test('Chrome ANSI-C quoting in headers and cookies is decoded and masked', () => {
    const draft = curlDraft(String.raw`curl https://example.org -H $'X-Name: O\'private!' -b $'sid=private!'`);
    assert.ok(draft.includes("header x-name = 'REPLACE_ME'"));
    assert.ok(draft.includes("header cookie = 'REPLACE_ME'"));
    assert.doesNotMatch(draft, /private|0021/);
    for (const command of [
        String.raw`curl https://example.org -H $'X-Key: a\u000aprivate'`,
        String.raw`curl https://example.org -b $'sid=a\u0001private'`,
        String.raw`curl https://example.org -u $'alice:private'`,
        String.raw`curl $'https://example.org/private'`
    ]) {
        assert.throws(() => curlDraft(command), err => !err.message.includes('private'));
    }
});

test('Accept negotiation lists are omitted like wildcards', () => {
    const draft = curlDraft("curl https://example.org --json '{}' -H 'Accept: application/json, text/plain'");
    assert.doesNotMatch(draft, /header accept/);
});

test('-X closes a bundle of ignored switches', () => {
    for (const flags of ['-sXPOST', '-sX POST', '-XPOST', '-X POST', '-sSLXPOST']) {
        assert.ok(curlDraft('curl ' + flags + ' https://example.org').endsWith('When method post\n'), flags);
    }
    assert.throws(() => curlDraft('curl -sXBOGUS https://example.org'));
});

test('documentation placeholders in the path are rejected, braces in query values are masked', () => {
    for (const url of ['https://example.org/users/{id}', 'https://example.org/{private}/x']) {
        assert.throws(() => curlDraft("curl '" + url + "'"), err => !err.message.includes('private'));
    }
    const draft = curlDraft("curl 'https://example.org/search?q={private}'");
    assert.ok(draft.includes("param q = 'REPLACE_ME'"));
    assert.doesNotMatch(draft, /private/);
});
