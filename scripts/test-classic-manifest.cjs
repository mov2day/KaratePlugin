const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { scenarioManifest } = require('../out/core/ScenarioManifest');
const dir = path.join(__dirname, 'fixtures/classic');
const workspace = JSON.parse(fs.readFileSync(path.join(dir, 'shipments.code-workspace'), 'utf8'));
const sources = workspace.folders.flatMap(({ name, path: folder }) => {
    const root = path.join(dir, folder);
    return fs.readdirSync(root, { recursive: true }).filter(file => file.endsWith('.feature'))
        .map(relativePath => ({ rootId: name, relativePath, text: fs.readFileSync(path.join(root, relativePath), 'utf8') }));
});
const expected = { ids: require('./fixtures/classic/expected.json'), unresolved: [] };
assert.deepEqual(scenarioManifest(sources), expected);
assert.deepEqual(scenarioManifest(sources.reverse().map(s => ({
    ...s, text: s.text.replace(/\r?\n/g, '\r\n'), relativePath: s.relativePath.replaceAll('/', '\\')
}))), expected);

const sample = { rootId: 'demo', relativePath: 'tests\\a.feature', text: 'Feature: A\nScenario Outline: B\n* print 1\nExamples:\n' };
for (const table of ['', '| read("data.json") |', '| a | b |\n| 1 |', '| a |\n| b |\nExamples:']) {
    assert.deepEqual(scenarioManifest([{ ...sample, text: sample.text + table }]),
        { ids: [], unresolved: [['demo', 'tests/a.feature', 2, null]] });
}
assert.throws(() => scenarioManifest([sample, { ...sample, relativePath: 'tests/a.feature' }]), /Duplicate/);
for (const relativePath of ['/a.feature', '../a.feature', 'C:\\a.feature', 'a/../a.feature']) {
    assert.throws(() => scenarioManifest([{ ...sample, relativePath }]), /relative/);
}
console.log('Classic manifest passed across two roots and four runnable examples/scenarios');

const { tableCells, staticExamples } = require('../out/core/ScenarioManifest');
const { parseFeature } = require('../out/generation/quality/FeatureParser');
assert.deepEqual(tableCells(String.raw`|a\|b||c\\|`), ['a|b', '', 'c\\']);
assert.equal(tableCells(String.raw`|a\|`), undefined);
const tagged = parseFeature(['@suite','Feature: A','@shipping','Scenario Outline: B','* print 1',
    '@region=EU','Examples:','|id|','|1|','@ignore','Examples:','|id|','|2|',
    '@region=US','Examples:','|id|','|3|'].join('\r\n'));
assert.deepEqual(staticExamples(tagged, tagged.scenarios[0]).map(r=>[r.line,r.tags]), [
    [9,['@suite','@shipping','@region=EU']], [17,['@suite','@shipping','@region=US']]
]);
