const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { scenarioManifest } = require('../out/core/ScenarioManifest');
const { reports } = require('../out/core/Quality');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'classic qualification '));
try {
    const cli = path.join(directory, 'quality.cjs');
    fs.copyFileSync(process.argv[2] || 'out/quality.cjs', cli);
    const input = path.join(directory, 'evidence.json');
    const base = { version: 1, expected: ['a'], actual: [{ id: 'a', outcome: 'passed' }] };
    for (const [code, evidence] of [
        [0, base],
        [
            1,
            {
                ...base,
                operations: [{ service: 'a'.repeat(64), operation: 'b'.repeat(64), values: Array(20).fill(201) }],
                budgets: [{ service: 'a'.repeat(64), metric: 'p95', ceiling: 200 }],
            },
        ],
        [1, { ...base, actual: [{ id: 'a', outcome: 'failed' }] }],
        [2, { ...base, limits: { p95: 100 } }],
        [3, { ...base, infrastructure: true, limits: { p95: 100 } }],
    ]) {
        fs.writeFileSync(input, JSON.stringify(evidence));
        for (const format of ['json', 'html', 'junit']) {
            const result = spawnSync(process.execPath, [cli, input, format], {
                cwd: directory,
                encoding: 'utf8',
                timeout: 10000,
            });
            assert.equal(result.status, code, result.stderr);
            assert.equal(result.stdout.trim(), reports(evidence)[format]);
        }
    }
    const text =
        'Feature: benchmark\n' +
        Array.from({ length: 10 }, (_, i) => 'Scenario: sample ' + i + '\n* match 1 == 1').join('\n');
    const sources = Array.from({ length: 1000 }, (_, i) => ({
        rootId: 'shipping',
        relativePath: i + '.feature',
        text,
    }));
    const run = () => {
        const start = performance.now();
        const manifest = scenarioManifest(sources);
        assert.equal(manifest.ids.length, 10000);
        assert.equal(manifest.unresolved.length, 0);
        return performance.now() - start;
    };
    run();
    const times = Array.from({ length: 5 }, run).sort((a, b) => a - b);
    console.log(
        JSON.stringify({
            cliCases: 15,
            features: 1000,
            scenarios: 10000,
            manifestMedianMs: times[2],
            node: process.version,
        }),
    );
} finally {
    fs.rmSync(directory, { recursive: true, force: true });
}
