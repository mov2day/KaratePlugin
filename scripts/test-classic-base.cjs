const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const manifest = require('../package.json');
const fixture = path.join(__dirname, 'fixtures/classic');
const snapshot = path.join(fixture, 'public-2.5.json');

function source(file) {
    return ts.createSourceFile(file, fs.readFileSync(path.join(__dirname, '../src', file), 'utf8'), ts.ScriptTarget.Latest, true);
}

function reportShapes() {
    const types = source('types/index.ts');
    const names = ['TestExecutionOptions', 'TestExecutionResult', 'TestSummary', 'FeatureResult',
        'ScenarioResult', 'StepResult', 'HTTPRequestDetails', 'HTTPResponseDetails'];
    return Object.fromEntries(names.map(name => {
        const node = types.statements.find(s => ts.isInterfaceDeclaration(s) && s.name.text === name);
        assert.ok(node, 'Missing public type ' + name);
        return [name, Object.fromEntries(node.members.map(m =>
            [m.name.getText(types) + (m.questionToken ? '?' : ''), m.type.getText(types).replace(/\s+/g, ' ')]))];
    }));
}

function profiles() {
    const file = source('services/execution/KarateTestController.ts');
    const result = [];
    function visit(node) {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
            && node.expression.name.text === 'createRunProfile') {
            const [label, kind, , active] = node.arguments;
            result.push([label.getText(file), kind.getText(file), active?.getText(file) ?? 'false']);
        }
        ts.forEachChild(node, visit);
    }
    visit(file);
    assert.ok(result.length);
    return result;
}

function tools() {
    // Read the same definitions served by tools/list without starting a server.
    const Module = require('node:module');
    const load = Module._load;
    try {
        Module._load = function (id, ...args) {
            if (id === 'vscode') return {};
            if (id === './KarateMcpToolService' || id === '../../utils/logger') return {};
            return load.call(this, id, ...args);
        };
        const { KarateMcpHostService } = require('../out/services/mcp/KarateMcpHostService');
        return KarateMcpHostService.prototype.getToolDefinitions().map(({ name, inputSchema }) => ({ name, inputSchema }));
    } finally {
        Module._load = load;
    }
}

const actual = {
    extension: manifest.publisher + '.' + manifest.name,
    activation: manifest.activationEvents,
    commands: manifest.contributes.commands.map(c => c.command).sort(),
    settings: Object.fromEntries(Object.entries(manifest.contributes.configuration.properties)
        .map(([key, { description, markdownDescription, ...schema }]) => [key, schema])),
    profiles: profiles(),
    reports: reportShapes(),
    tools: tools()
};
if (process.argv.includes('--capture')) {
    assert.equal(manifest.version, '2.5.0');
    fs.writeFileSync(snapshot, JSON.stringify(actual, null, 2) + '\n', { flag: 'wx' });
}
const expected = JSON.parse(fs.readFileSync(snapshot, 'utf8'));
assert.equal(actual.extension, expected.extension);
for (const key of ['commands', 'activation', 'profiles', 'tools']) {
    for (const entry of expected[key]) {
        assert.ok(actual[key].some(item => require('node:util').isDeepStrictEqual(item, entry)),
            'Missing or changed ' + key + ' entry ' + JSON.stringify(entry));
    }
}
for (const key of ['settings', 'reports']) {
    for (const [name, schema] of Object.entries(expected[key])) {
        assert.deepEqual(actual[key][name], schema, name);
    }
}
console.log('Classic compatibility passed', actual.commands.length, 'commands,', actual.tools.length, 'MCP tools');
