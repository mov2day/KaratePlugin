// Offline review of an evidence directory. Never invokes a publisher.
const fs = require('node:fs'),
    path = require('node:path'),
    crypto = require('node:crypto');
const limits = Object.freeze({ activationOverhead: 10, updateP95: 500, initialSummary: 5000 });
const tickets = [
    'FN01',
    'FN02',
    'FN03',
    'FN04',
    'FN05',
    'FN07',
    'FN08',
    'FN09',
    'FN12',
    ...Object.entries({ TM: 4, MA: 5, TD: 4, SV: 4, PF: 4, QI: 5, FI: 3 }).flatMap(([prefix, count]) =>
        Array.from({ length: count }, (_, i) => prefix + '0' + (i + 1)),
    ),
];
const journeys = Array.from({ length: 7 }, (_, i) => 'C0' + (i + 1));
const jobs = [
    'verify',
    'classic-worker',
    'classic-load-smoke',
    ...['ubuntu', 'windows', 'macos'].flatMap((os) =>
        ['1.108.2', 'stable'].map((v) => 'installed-editor/' + os + '/' + v),
    ),
];
const checks = [...tickets, ...journeys, ...jobs, 'migration', 'rollback', 'fixtures-v1', 'agents-off', 'performance'];
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const named = (x) => typeof x === 'string' && !!x.trim();
function check(ledger, candidate, root) {
    const missing = [],
        failed = [];
    const digest = hash(candidate);
    if (
        ledger.version !== 1 ||
        ledger.release !== '2.6.0' ||
        ledger.digest !== digest ||
        !Array.isArray(ledger.blockers) ||
        !Array.isArray(ledger.records)
    )
        throw Error('Missing ledger fields or wrong package');
    const seen = new Set();
    function proof(ref) {
        if (!named(ref?.file) || !ref.sha256 || path.isAbsolute(ref.file)) return false;
        try {
            const file = fs.realpathSync(path.resolve(root, ref.file));
            const rel = path.relative(root, file);
            return (
                !rel.startsWith('..') &&
                !path.isAbsolute(rel) &&
                fs.statSync(file).isFile() &&
                fs.statSync(file).size > 0 &&
                hash(file) === ref.sha256
            );
        } catch {
            return false;
        }
    }
    for (const row of ledger.records) {
        const id = row.id;
        if (!checks.includes(id) || seen.has(id)) throw Error('Duplicate or unknown evidence');
        seen.add(id);
        if (row.digest !== digest || !named(row.reviewer) || !proof(row.proof) || typeof row.passed !== 'boolean')
            missing.push(id);
        if (row.passed === false) failed.push(id);
        if (
            tickets.includes(id) &&
            (![row.implementation, row.positive, row.negative, row.help].every(proof) ||
                row.negative?.sha256 === row.positive?.sha256)
        )
            missing.push(id);
        if (journeys.includes(id)) {
            const validIds = (a) => Array.isArray(a) && a.length > 0 && a.every(named) && new Set(a).size === a.length;
            if (
                !named(row.fixtureRevision) ||
                !validIds(row.expected) ||
                !validIds(row.executed) ||
                !Number.isInteger(row.exit) ||
                !Number.isInteger(row.expectedExit) ||
                !named(row.result) ||
                !Array.isArray(row.diagnostics)
            )
                missing.push(id);
            else if (
                row.exit !== row.expectedExit ||
                row.expected.length !== row.executed.length ||
                row.expected.some((x) => !row.executed.includes(x))
            )
                failed.push(id);
        }
        if (id === 'performance') {
            if (row.warmRuns !== 5 || row.features !== 1000 || row.scenarios !== 10000 || !named(row.runner))
                missing.push(id);
            for (const [key, limit] of Object.entries(limits)) {
                const value = row.observations?.[key];
                if (
                    row.limits?.[key] !== limit ||
                    !Number.isFinite(value) ||
                    value < (key === 'activationOverhead' ? -100 : 0)
                )
                    missing.push(id);
                else if (value > limit) failed.push(id);
            }
        }
    }
    for (const id of checks) if (!seen.has(id)) missing.push(id);
    return {
        digest,
        missing: [...new Set(missing)],
        failed: [...new Set(failed)],
        blockers: ledger.blockers.length,
        exit: missing.length ? 2 : failed.length || ledger.blockers.length ? 1 : 0,
    };
}
module.exports = { limits, checks, jobs, tickets, journeys, check };
if (require.main === module) {
    try {
        const [candidate, manifest] = process.argv.slice(2);
        if (candidate === '--template') {
            console.log(
                JSON.stringify(
                    {
                        version: 1,
                        release: '2.6.0',
                        digest: null,
                        blockers: [],
                        records: checks.map((id) => ({
                            id,
                            passed: null,
                            reviewer: null,
                            digest: null,
                            proof: null,
                            ...(tickets.includes(id)
                                ? { implementation: null, positive: null, negative: null, help: null }
                                : {}),
                            ...(journeys.includes(id)
                                ? {
                                      fixtureRevision: null,
                                      expected: [],
                                      executed: [],
                                      exit: null,
                                      expectedExit: null,
                                      result: null,
                                      diagnostics: [],
                                  }
                                : {}),
                            ...(id === 'performance'
                                ? {
                                      limits,
                                      observations: {},
                                      runner: null,
                                      features: null,
                                      scenarios: null,
                                      warmRuns: null,
                                  }
                                : {}),
                        })),
                    },
                    null,
                    2,
                ),
            );
        } else {
            const result = check(
                JSON.parse(fs.readFileSync(manifest, 'utf8')),
                candidate,
                path.dirname(fs.realpathSync(manifest)),
            );
            console.log(JSON.stringify(result));
            process.exitCode = result.exit;
        }
    } catch {
        console.error('Qualification unavailable. Check the package, ledger schema and evidence directory.');
        process.exitCode = 3;
    }
}
