const assert = require('node:assert/strict');
const { stub } = require('./support/vscode-stub.cjs');
const { InputSanitizer } = require('../../out/services/InputSanitizer');
const { ConfluenceClient } = require('../../out/services/confluenceClient');
const { ConfluenceParser } = require('../../out/services/confluenceParser');
const { CopilotService } = require('../../out/services/copilotService');
const { ProcessRunner } = require('../../out/services/execution/ProcessRunner');
const { convertJsonAssertion } = require('../../out/generation/adapters/postmanScript');

module.exports = [
    {
        name: 'security: strip active markup without rewriting spec examples',
        run() {
            const source = '<ScRiPt data-x=">">discard</script ><!--discard--><style>discard</style>';
            const spec = '{"example":"<item>ok</item>"}';
            assert.equal(InputSanitizer.sanitizeSpec(source + spec), spec);
            assert.equal(InputSanitizer.sanitizeGraphQL('type Query ' + source), 'type Query');
            assert.equal(InputSanitizer.sanitizeConfluence(source + '<p title="discard">keep</p>'), 'keep');
            assert.equal(new ConfluenceParser().stripHtml('&amp;lt; &lt;'), '&lt; <');
        }
    },
    {
        name: 'security: cloud routing uses only the parsed hostname',
        run() {
            const client = url => new ConfluenceClient(url, '', '');
            assert.equal(client('TEAM.ATLASSIAN.NET/').baseUrl, 'https://team.atlassian.net/wiki');
            assert.equal(client('https://example.org/a.atlassian.net').isCloud, false);
            assert.equal(client('https://team.atlassian.net.example.org').isCloud, false);
            assert.throws(() => client('https://user@example.org'), /Invalid/);
        }
    },
    {
        name: 'security: reject untrusted execution and arbitrary program paths before spawn',
        async run() {
            const trust = stub.workspace.isTrusted;
            try {
                stub.workspace.isTrusted = false;
                await assert.rejects(ProcessRunner.run('java', [], process.cwd()), /Trust this workspace/);
                stub.workspace.isTrusted = true;
                await assert.rejects(ProcessRunner.run('other/gradlew', [], process.cwd()), /Unsupported/);
            } finally { stub.workspace.isTrusted = trust; }
        }
    },
    {
        name: 'security: keep quotes and backslashes paired in generated literals',
        run() {
            const value = "C:\\work\\'s";
            const result = convertJsonAssertion('pm.expect(jsonData.name).to.eql(' + JSON.stringify(value) + ')');
            assert.equal(result, "And match response.name == 'C:\\\\work\\\\\\'s'");
        }
    },
    {
        name: 'security: scenario extraction preserves consecutive tags and CRLF boundaries',
        run() {
            const input = 'Feature: x\r\n@one @two\r\n  @three\r\nScenario: a\r\n* print 1\r\nScenario Outline: b';
            assert.deepEqual(CopilotService.extractScenarios(input), ['@one @two\r\n  @three\r\nScenario: a\r\n* print 1', 'Scenario Outline: b']);
        }
    }
];
