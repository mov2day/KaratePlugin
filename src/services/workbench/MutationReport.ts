import * as fs from 'fs';
import * as path from 'path';
import { Category } from './MutationOperators';
import { MutationReport } from './MutationTesting';

export interface Gates {
    minimum?: number;
    categories?: Partial<Record<Category, number>>;
    maxInconclusive?: number;
    maxDrop?: number;
    failOnPartial?: boolean;
}
export interface RunEntry { file: string; line: number; scenarioLine?: number; verb?: string; report?: MutationReport; error?: string }
interface Summary { scopeId: string; at: string; score: number | null; total: number; killed: number; inconclusive: number }

const escape = (text: string) => [...text].filter(c => c >= ' ' || '\t\n\r'.includes(c)).join('')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function writeReports(dir: string, entries: RunEntry[], scopeId: string, gates: Gates = {}, comparable = true) {
    const rows = entries.flatMap(e => e.report?.rows ?? []);
    const killed = rows.filter(r => r.outcome === 'Killed').length;
    const inconclusive = rows.filter(r => r.outcome === 'Inconclusive').length;
    const total = rows.length - inconclusive;
    const score = total ? 100 * killed / total : null;
    const summary: Summary = { scopeId, at: new Date().toISOString(), score, total, killed, inconclusive };
    const historyFile = path.join(dir, 'history.json');
    const history: Summary[] = fs.existsSync(historyFile) ? JSON.parse(fs.readFileSync(historyFile, 'utf8')) : [];
    // A passing A → B → A sequence must compare the two A runs. Ignore legacy
    // entries that predate scope IDs and never use an incomplete execution as a score.
    const previous = [...history].reverse().find(item => item.scopeId === scopeId)?.score;
    const delta = comparable && typeof previous === 'number' && score !== null && !entries.some(e => e.error) ? score - previous : null;
    const comparison = !comparable ? 'No comparable baseline (unverified saved request inputs)' : delta === null ? 'No comparable baseline' : delta.toFixed(1) + ' pp vs last comparable pass';
    const failures: string[] = [];
    if (!total) { failures.push('No conclusive mutations'); }
    if (score !== null && score < (gates.minimum ?? 0)) { failures.push('Below minimum score'); }
    if (inconclusive > (gates.maxInconclusive ?? Infinity)) { failures.push('Too many inconclusive results'); }
    if (delta !== null && -delta > (gates.maxDrop ?? Infinity)) { failures.push('Score regression'); }
    if (gates.failOnPartial && entries.some(e => e.report?.limited || e.report?.skipped.length)) { failures.push('Partial analysis'); }
    for (const [category, minimum] of Object.entries(gates.categories ?? {})) {
        const group = rows.filter(r => r.category === category && r.outcome !== 'Inconclusive');
        if (!group.length || group.filter(r => r.outcome === 'Killed').length * 100 < group.length * minimum) {
            failures.push(category + ' threshold unmet or no evidence');
        }
    }
    const errors = entries.filter(e => e.error).length;
    const passed = !errors && !failures.length;
    const payload = { summary, delta, comparison, passed, failures, entries };
    const cases = entries.map(e => '<testcase classname="Karate.Mutations" name="' + escape(e.file + ':' + e.line) + '">' +
        (e.error ? '<failure message="' + escape(e.error) + '"/>' : '') + '</testcase>');
    cases.push('<testcase name="Quality gates">' + (failures.length ? '<failure message="' + escape(failures.join(', ')) + '"/>' : '') + '</testcase>');
    const xml = '<testsuite name="Mutation testing" tests="' + cases.length + '" failures="' +
        (errors + Number(!!failures.length)) + '">' + cases.join('\n') + '</testsuite>';
    const html = '<!doctype html><meta charset="utf-8"><title>Karate mutation report</title>' +
        '<style>body{font:16px system-ui;max-width:1100px;margin:3rem auto;padding:1rem}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:.5rem;border-bottom:1px solid #ccc}summary{cursor:pointer;font-weight:600}details{margin:1rem 0}code{overflow-wrap:anywhere}</style>' +
        '<h1>Mutation testing · ' + (passed ? 'Passed' : 'Failed') + '</h1><p>' + (score === null ? 'No score' : score.toFixed(1) + '% killed') +
        ' · ' + killed + '/' + total + ' · ' + inconclusive + ' inconclusive · ' + comparison +
        '</p><p>' + escape(failures.join(', ')) + '</p>' + entries.map(e => {
            const report = e.report;
            const label = escape(e.file + ':' + e.line);
            if (!report) { return '<p>' + label + ' — ' + escape(e.error ?? 'No report') + '</p>'; }
            return '<details><summary>' + label + ' · ' + report.checks + ' checks · ' + report.rows.filter(r => r.outcome === 'Survived').length +
                ' survived</summary><p>' + report.scores.map(s => escape(s.category) + ' ' + s.killed + '/' + s.total).join(' · ') +
                '</p><p>' + (report.limited ? 'Sample capped. ' : '') + (report.setup.length ? 'Request setup omitted on lines ' + report.setup.join(', ') + '. ' : '') +
                (report.skipped.length ? 'Skipped lines ' + report.skipped.join(', ') : '') +
                '</p><table><tr><th>Path</th><th>Change</th><th>Outcome</th><th>Caught at</th><th>Errors</th></tr>' +
                report.rows.map(r => '<tr><td><code>' + escape(r.path) + '</code></td><td>' + escape(r.operation) + '</td><td>' + r.outcome +
                    '</td><td>' + r.lines.join(', ') + '</td><td>' + r.errors.join(', ') + '</td></tr>').join('') + '</table></details>';
        }).join('');
    fs.mkdirSync(dir, { recursive: true });
    const write = (file: string, data: string) => {
        const dest = path.join(dir, file);
        if (fs.lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) { throw new Error('Refusing report symlink'); }
        fs.writeFileSync(dest, data, { mode: 0o600 });
    };
    write('mutations.json', JSON.stringify(payload, null, 2));
    write('mutations.xml', xml);
    write('index.html', html);
    if (passed && comparable) { write('history.json', JSON.stringify([...history, summary].slice(-50), null, 2)); }
    return payload;
}
