const assert = require('node:assert/strict'),
    fs = require('fs'),
    p = require('path'),
    cp = require('child_process'),
    os = require('os');
const { Index } = require('../out/services/language/Index');
const { snapshot } = require('../out/services/ProjectSnapshot');
const { impacted } = require('../out/core/Planner');
const root = fs.mkdtempSync(p.join(os.tmpdir(), 'kw acceptance '));
const git = (...args) => cp.execFileSync('git', args, { cwd: root, encoding: 'utf8' });
try {
    const index = new Index();
    const facts = { index, active: () => undefined };
    const write = (file, text) => {
        fs.writeFileSync(p.join(root, file), text);
        index.update(p.join(root, file), root, text);
    };
    git('init', '-q');
    write('input.json', '{}');
    write('login.feature', "@ignore\nFeature: helper\nScenario: setup\n* def data = read('input.json')\n");
    write('user.feature', "Feature: caller\nScenario: test\n* def result = call read('login.feature')\n");
    write('other.feature', 'Feature: other\nScenario: untouched\n* print 1\n');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Baseline');
    const before = snapshot(facts, root).features;
    write('input.json', '{"x":1}');
    const changes = () =>
        git('diff', '--no-renames', '--name-only', '-z', 'HEAD', '--', '.').split('\0').filter(Boolean);
    const pick = () => impacted(snapshot(facts, root).features, before, changes());
    assert.deepEqual(
        pick().map((x) => x.file),
        ['user.feature'],
    );
    git('mv', 'login.feature', 'session.feature');
    index.remove(p.join(root, 'login.feature'));
    index.update(p.join(root, 'session.feature'), root, fs.readFileSync(p.join(root, 'session.feature'), 'utf8'));
    write('user.feature', "Feature: caller\nScenario: test\n* def result = call read('session.feature')\n");
    assert.deepEqual(
        pick().map((x) => x.file),
        ['user.feature'],
    );
    write('other.feature', "Feature: other\nScenario: dynamic\n* def file = 'input.json'\n* def data = read(file)\n");
    assert.equal(pick().length, 2);
    console.log('Git fixture passed: changed input, renamed helper, unresolved reference');
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}
