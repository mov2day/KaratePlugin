const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runTests } = require('@vscode/test-electron');
const limits = Object.freeze({ activationOverhead: 10, updateP95: 500, initialSummary: 5000 });
const sorted = (values) => values.slice().sort((a, b) => a - b);

exports.benchmark = async function (dir, probe, vscodeExecutablePath, installations, digest) {
    const output = path.join(dir, 'measurements.jsonl');
    const base = path.join(dir, 'benchmark');
    fs.mkdirSync(base);
    const source =
        'Feature: benchmark\n' +
        Array.from({ length: 10 }, (_, i) => 'Scenario: sample ' + i + '\n* match 1 == 1').join('\n');
    for (let i = 0; i < 1000; i++) fs.writeFileSync(path.join(base, i + '.feature'), source);
    for (let i = 0; i < 6; i++) {
        for (const [version, profile] of i % 2 ? [...installations].reverse() : installations) {
            const ws = fs.mkdtempSync(path.join(dir, 'bench-workspace-'));
            const data = ws + '-data';
            fs.cpSync(base, data, { recursive: true });
            await runTests({
                vscodeExecutablePath,
                extensionDevelopmentPath: probe,
                extensionTestsPath: path.resolve(__dirname, 'vscode-tests/classic-perf.cjs'),
                extensionTestsEnv: {
                    KW_CLASSIC_FIXTURE: '1',
                    EXPECTED_VERSION: version,
                    KW_BENCH_DATA: data,
                    KW_PERF_RESULTS: output,
                },
                launchArgs: [ws, ...profile, '--disable-gpu'],
            });
            fs.rmSync(ws, { recursive: true, force: true });
        }
    }
    const rows = fs
        .readFileSync(output, 'utf8')
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s));
    const warm = (version) => rows.filter((r) => r.version === version).slice(1);
    const old = warm('2.5.0'),
        current = warm('2.6.0');
    assert.equal(old.length, 5);
    assert.equal(current.length, 5);
    const median = (r) => sorted(r.map((x) => x.activation))[2];
    const updates = sorted(current.flatMap((x) => x.updates));
    assert.equal(updates.length, 20);
    const observations = {
        activationOverhead: 100 * (median(current) / median(old) - 1),
        updateP95: updates[18],
        initialSummary: Math.max(...current.map((x) => x.summary)),
    };
    const exceeded = Object.keys(limits).filter(
        (k) => !Number.isFinite(observations[k]) || observations[k] > limits[k],
    );
    console.log(
        'Classic performance',
        JSON.stringify({ digest, limits, observations, exceeded, oldMedian: median(old), newMedian: median(current) }),
    );
    assert.deepEqual(exceeded, [], 'Classic performance limits exceeded');
};
