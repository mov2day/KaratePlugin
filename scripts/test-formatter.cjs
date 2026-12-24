const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readKarateDocument } = require('../out/services/language/parser/KarateDocument');
const { formatLines } = require('../out/services/language/formatter/KarateFormatter');

const layout = { indent: '  ', alignTables: true, blankLines: 'single' };
function format(input, options = {}) {
    const apply = s => formatLines(readKarateDocument(s), { ...layout, ...options });
    const output = apply(input);
    assert.equal(apply(output), output, 'format twice');
    return output;
}
const fixture = `Feature: prices
Background:
* def price = 3
# preserve this note
@orders
Scenario Outline: order <item>
* def payload = { name: '<item>', amount: '#(price)' }
* match payload.amount == 3
* match payload.name == '<item>'
* match <count> * price == <total>
Examples:
|item|count|total|
|tea|2|6|
|coffee|10|30|
`;
test('golden layout with annotations and examples', () => {
    assert.equal(format(fixture), `Feature: prices

  Background:
    * def price = 3

  # preserve this note
  @orders
  Scenario Outline: order <item>
    * def payload = { name: '<item>', amount: '#(price)' }
    * match payload.amount == 3
    * match payload.name == '<item>'
    * match <count> * price == <total>

    Examples:
      | item   | count | total |
      | tea    | 2     | 6     |
      | coffee | 10    | 30    |
`);
});
const prefix = 'Feature: demo\nScenario: test\n';
const multiline = prefix + `* def twice =
"""
function(x) {
  return 2 * x;
}
"""
* text message =
"""
Scenario: literal
* do not touch
"""
* def body =
"""
{ "price": 42, "note": "a  b" }
"""
* match body == { price: 42, note: 'a  b' }
* def xmlBody =
"""
<order   id = "1" ><name>A  B</name></order>
"""
* def name = karate.xmlPath(xmlBody, '/order/name')
* match name == 'A  B'
* match karate.xmlPath(xmlBody, '/order/@id') == '1'
* match twice(3) == 6
* match message contains 'Scenario: literal'
* table users
|name|age|
|'Ada'|42|
|'Bob'|3|
* match users[0] == { name: 'Ada', age: 42 }
`;
test('protect fenced JavaScript, text and structured data', () => {
    const result = format(multiline);
    assert.ok(result.includes('      | name  | age |'));
    const bodies = s => [...s.matchAll(/^ *"{3}\n([\s\S]*?)\n *"{3}$/gm)].map(m=>m[1]);
    assert.deepEqual(bodies(result), bodies(multiline));
    assert.equal(result.split('\n').filter(l=>/^ {6}"{3}$/.test(l)).length,8);
    for (const body of ['  <a>  space </a>', '{ "a": "#(id)" }', '   # hi\n\n   @tag\n  Examples:']) {
        const block = '"""\n' + body + '\n"""';
        assert.deepEqual(bodies(format(prefix + '* def data =\n' + block)),[body]);
    }
});
test('tabs, CRLF, no final newline, preserved spacing', () => {
    const source = fixture.trimEnd().replaceAll('\n', '\r\n');
    const result = format(source, { indent: '\t', blankLines: 'preserve', alignTables: false });
    assert.ok(result.endsWith('\r\n\t\t\t|coffee|10|30|'));
    assert.equal(result.replaceAll('\t', ''), source);
});
test('rules, table steps, escaped delimiters', () => {
    const result = format('Feature: a\nRule: r\nScenario: s\n* table data\n| key |\n| a\\|b |');
    assert.ok(result.endsWith('    Scenario: s\n      * table data\n        | key |\n        | a\\|b |'));
});
test('selection uses surrounding scope and skips partial tables', () => {
    const doc = readKarateDocument(fixture);
    assert.equal(formatLines(doc, layout, 2, 2), '    * def price = 3');
    assert.equal(formatLines(doc, layout, 12, 12), '|tea|2|6|');
});
test('ambiguous and malformed input stays intact', () => {
    for (const input of ['* def a = 1', 'Feature: a\n* def x = 1', prefix + '* text t =\n"""\nScenario: literal',
        prefix + '* def x = {\nkey: 1\n}', prefix + '* table t\n|a|b|\n|1|', prefix + 'Examples:\n|a|',
        prefix + 'Feature: b', prefix + '* table t\n|broken', prefix + '* print 1\r\n']) {
        assert.equal(format(input), input);
    }
});
test('editor range boundaries, partial lines and no-op edits', () => {
    const { install, uninstall, stub } = require('./generation-tests/support/vscode-stub.cjs');
    stub.Range = class { constructor(start, end) { Object.assign(this, { start, end }); } };
    stub.TextEdit = { replace: (range, newText) => ({ range, newText }) };
    install();
    try {
        const { KarateFormattingProvider } = require('../out/services/language/formatter/KarateFormattingProvider');
        const provider = new KarateFormattingProvider();
        const lines = fixture.split('\n');
        const pos = (line, character) => ({ line, character });
        const doc = {
            get lineCount() { return lines.length; },
            lineAt: n => ({ range: new stub.Range(pos(n, 0), pos(n, lines[n].length)), text: lines[n] }),
            getText: range => range ? lines.slice(range.start.line, range.end.line + 1).join('\n') : lines.join('\n')
        };
        const options = { tabSize: 2, insertSpaces: true };
        const range = new stub.Range(pos(1, 3), pos(3, 0));
        assert.deepEqual(provider.provideDocumentRangeFormattingEdits(doc, range, options), [{
            range: doc.lineAt(2).range, newText: '    * def price = 3'
        }]);
        assert.deepEqual(provider.provideDocumentRangeFormattingEdits(doc, new stub.Range(pos(2, 1), pos(2, 3)), options), []);
        const [edit] = provider.provideDocumentFormattingEdits(doc, options);
        assert.equal(edit.newText, format(fixture));
        lines.splice(0, lines.length, ...edit.newText.split('\n'));
        assert.deepEqual(provider.provideDocumentFormattingEdits(doc, options), []);
    } finally { uninstall(); }
});

test('opt-in strict JSON and XML retain data tokens and text nodes', () => {
    const result = format(multiline, { embedded: true });
    assert.ok(result.includes('        "price": 42,'));
    assert.ok(result.includes('<order id="1"><name>A  B</name></order>'));
    assert.ok(result.includes('Scenario: literal'));
    const large = multiline.replace('42, "note"', '12345678901234567890123, "note"');
    assert.ok(format(large,{embedded:true}).includes('12345678901234567890123'));
});

test('execute both versions with Karate 2', { skip: !process.env.KARATE_TEST_JAR && 'set KARATE_TEST_JAR' }, () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'karate-format-'));
    try {
        for (const [i, source] of [fixture, multiline].entries()) {
            for (const [j, content] of [source, format(source), format(source,{embedded:true})].entries()) {
                fs.writeFileSync(path.join(cwd, 'demo.feature'), content);
                const run = spawnSync('java', ['-jar', path.resolve(process.env.KARATE_TEST_JAR), 'run',
                    '-o', 'reports-' + i + '-' + j, 'demo.feature'], { cwd, encoding: 'utf8', timeout: 30000 });
                assert.equal(run.status, 0, run.stdout + run.stderr);
                assert.match(run.stdout + run.stderr, new RegExp('passed:\\s*' + (i ? 1 : 2) + '\\b'));
            }
        }
    } finally { fs.rmSync(cwd, { force: true, recursive: true }); }
});
