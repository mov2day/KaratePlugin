import { distributions } from './Performance';
import { evaluate } from './Quality';
import type { RunRecord } from './RunEvidence';

interface Point {
    at: number;
    value: number | null;
}
const label = (v: string) => (/^(?:sha256:)?[a-f0-9]{64}$/.test(v) ? v.slice(-12) : 'unverified');
function chart(title: string, points: Point[], unit = '%', color = 'var(--vscode-charts-blue)') {
    const recent = points.slice(-30);
    const max = unit === '%' ? 100 : Math.max(1, ...recent.map((p) => p.value ?? 0));
    const format = (n: number | null) => (n === null ? 'Unknown' : n.toFixed(1) + unit);
    const bars = recent.map(({ at, value }, i) => {
        const h = value === null ? 0 : Math.min(96, (96 * value) / max);
        const date = new Date(at).toISOString();
        return (
            '<rect x="' +
            (i * 20 + 1) +
            '" width="16" y="' +
            (98 - h) +
            '" height="' +
            Math.max(h, 2) +
            '" fill="' +
            (value === null ? 'var(--vscode-descriptionForeground)' : color) +
            '"><title>' +
            date +
            ' · ' +
            format(value) +
            '</title></rect>'
        );
    });
    return (
        '<article><h3>' +
        title +
        '</h3><strong>' +
        format(recent[recent.length - 1]?.value ?? null) +
        '</strong><svg role="img" aria-label="' +
        title +
        '" viewBox="0 0 600 100" preserveAspectRatio="none">' +
        bars.join('') +
        '</svg><details><summary>Measurements · ' +
        recent.length +
        '</summary><table>' +
        recent
            .map((p) => '<tr><td>' + new Date(p.at).toISOString() + '</td><td>' + format(p.value) + '</td></tr>')
            .reverse()
            .join('') +
        '</table></details></article>'
    );
}

function sampleTable(record: RunRecord) {
    const samples = record.samples ?? [];
    if (!samples.length) return '';
    const choice = (v: string | undefined, options: string[]) => (v && options.includes(v) ? v : 'unknown');
    const rows = samples.slice(-500).map((s) => {
        const phase = s.order === 'unknown' ? 'unknown warm-up order' : s.setup ? 'setup or helper' : s.warmup ? 'warm-up' : 'scenario';
        const cells = [
            label(s.operation),
            choice(s.source, ['loopback', 'remote']),
            phase,
            choice(s.provenance, ['karate-http', 'report', 'recorder']),
            Number.isInteger(s.status) ? s.status : 'unknown',
            choice(s.transport, ['response', 'timeout']),
            choice(s.verdict, ['passed', 'failed', 'skipped']),
            Number.isFinite(s.duration) ? s.duration : 'unknown',
            s.setup || s.warmup || s.order === 'unknown' || s.source === 'unknown' || s.outcome !== 'success' || !Number.isFinite(s.duration)
                ? 'excluded'
                : 'included',
        ];
        return '<tr>' + cells.map((c) => '<td>' + c + '</td>').join('') + '</tr>';
    });
    return (
        '<details><summary>Latest run · HTTP samples · last ' +
        rows.length +
        ' of ' +
        samples.length +
        '</summary>' +
        '<table><thead><tr><th>Operation</th><th>Target</th><th>Phase</th><th>Timing source</th><th>HTTP</th><th>Transport</th><th>Scenario</th><th>ms</th><th>Budget</th></tr></thead><tbody>' +
        rows.join('') +
        '</tbody></table></details>'
    );
}

export function qualityView(records: RunRecord[], history: unknown) {
    const groups = new Map<string, RunRecord[]>();
    const mutations = new Map<string, Point[]>();
    let excluded = 0;
    for (const record of records) {
        if (
            !record.cohort ||
            record.incomplete ||
            record.evidence.infrastructure ||
            record.cohort !== record.evidence.cohort ||
            evaluate(record.evidence).exit >= 2
        ) {
            excluded++;
            continue;
        }
        const items = groups.get(record.cohort) ?? [];
        items.push(record);
        groups.set(record.cohort, items);
    }
    for (const row of Array.isArray(history) ? history : []) {
        if (
            !row ||
            typeof row.scopeId !== 'string' ||
            label(row.scopeId) === 'unverified' ||
            !Number.isFinite(Date.parse(row.at)) ||
            !Number.isSafeInteger(row.total) ||
            !Number.isSafeInteger(row.killed) ||
            row.killed < 0 ||
            row.total <= 0 ||
            row.killed > row.total ||
            !Number.isSafeInteger(row.inconclusive) ||
            row.inconclusive < 0
        ) {
            excluded++;
            continue;
        }
        const series = mutations.get(row.scopeId) ?? [];
        series.push({ at: Date.parse(row.at), value: (100 * row.killed) / row.total });
        mutations.set(row.scopeId, series);
    }
    const sections = [];
    for (const [key, items] of groups) {
        const runs = items.sort((a, b) => a.timestamp - b.timestamp);
        const points = (metric: (r: RunRecord) => number | null) =>
            runs.map((r) => ({ at: r.timestamp, value: metric(r) }));
        const timings = runs.map((r) => distributions(r.samples ?? []));
        const operations = new Map<string, string>();
        for (const row of timings.flat()) {
            if (row.source !== 'unknown') {
                operations.set(
                    JSON.stringify([row.operation, row.source]),
                    label(row.operation) + ' · ' + (row.source === 'loopback' ? 'local' : 'remote'),
                );
            }
        }
        const charts = [
            chart(
                'Scenarios passed',
                points(
                    (r) =>
                        (100 * r.evidence.actual.filter((a) => a.outcome === 'passed').length) /
                        r.evidence.expected.length,
                ),
            ),
            chart(
                'Current contract coverage at run time',
                points((r) => {
                    const c = r.evidence.coverage;
                    return c?.current === true && c.total ? (100 * c.covered) / c.total : null;
                }),
            ),
        ];
        for (const [op, title] of operations) {
            charts.push(
                chart(
                    'p95 · ' + title,
                    runs.map((r, i) => {
                        const sample = timings[i].find((t) => JSON.stringify([t.operation, t.source]) === op);
                        return { at: r.timestamp, value: sample && sample.count >= 20 ? sample.p95 : null };
                    }),
                    ' ms',
                    'var(--vscode-charts-orange)',
                ),
            );
        }
        sections.push(
            '<details ' +
                (sections.length ? '' : 'open') +
                '><summary>Run group ' +
                label(key) +
                ' · ' +
                runs.length +
                ' runs</summary><section>' +
                charts.join('') +
                '</section>' +
                sampleTable(runs[runs.length - 1]) +
                '</details>',
        );
    }
    if (mutations.size) {
        sections.push(
            '<h2>Passing mutation baselines</h2><p>Each scope is independent. Inconclusive mutations are excluded from the denominator.</p><section>' +
                [...mutations]
                    .map(([scope, points]) =>
                        chart(
                            'Killed · ' + label(scope),
                            points.sort((a, b) => a.at - b.at),
                            '%',
                            'var(--vscode-charts-green)',
                        ),
                    )
                    .join('') +
                '</section>',
        );
    }
    return `<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>body{max-width:1080px;margin:2rem auto;padding:0 2rem}h1{font-weight:500}p,td{color:var(--vscode-descriptionForeground)}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:16px;margin:1rem 0}article{border:1px solid var(--vscode-panel-border);padding:18px;border-radius:6px}strong{font-size:26px;font-weight:500}svg{display:block;width:100%;height:100px;margin:12px 0}summary{cursor:pointer;padding:9px 0}h3{margin:0 0 12px}table{width:100%;font-variant-numeric:tabular-nums}td:last-child{text-align:right}</style></head>
    <body><h1>Quality trends</h1><p>Latest 30 observations per series, oldest first. Gray marks indicate missing evidence. Excluded records · ${excluded}</p>${sections.join('') || '<p>Run a selective regression or save a comparable mutation baseline to begin.</p>'}</body></html>`;
}
