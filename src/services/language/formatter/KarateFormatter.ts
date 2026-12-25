import { embedded } from './Embedded';
import { KarateDocument, SourceLine } from '../parser/KarateDocument';

export interface Layout {
    indent: string;
    alignTables: boolean;
    embedded?: boolean;
    blankLines: 'preserve' | 'single';
}

/** Only pad simple rectangular tables. Never split escaped delimiters or rewrite cell expressions. */
function tableRows(rows: SourceLine[], align: boolean): string[] | undefined {
    const raw = rows.map(row => row.raw.trimStart());
    if (!align || raw.some(row => row.includes('\\'))) { return raw; }
    const cells = raw.map(row => row.trim().slice(1, -1).split('|').map(cell => cell.trim()));
    const widths = cells[0].map(() => 0);
    for (const row of cells) {
        if (row.length !== widths.length) { return undefined; }
        row.forEach((value, i) => { widths[i] = Math.max(widths[i], value.length); });
    }
    // Bound padding even for pathological sparse tables.
    if (widths.reduce((sum, width) => sum + width + 3, 0) * cells.length > 1_000_000) { return raw; }
    return cells.map(row => '| ' + row.map((cell, i) => cell.padEnd(widths[i])).join(' | ') + ' |');
}

/** Range boundaries are inclusive, zero-based full lines. Use the entire document for context. */
export function formatLines(doc: KarateDocument, layout: Layout, first = 0, last = doc.lines.length - 1): string {
    const { lines, eol } = doc;
    const original = () => doc.source.slice(lines[first].offset, lines[last].offset + lines[last].raw.length);
    if (!doc.safeToFormat) { return original(); }
    const output: string[] = [];
    for (let i = first; i <= last; i++) {
        const line = lines[i];
        if (line.raw.trim() === '"""' && i > first && lines[i-1].kind === 'step') {
            let close = i+1;
            while (close <= last && lines[close].raw.trim() !== '"""') { close++; }
            if (close <= last) {
                const body = lines.slice(i+1,close).map(l=>l.raw).join('\n');
                const fence = layout.indent.repeat(lines[i-1].depth+1) + line.raw.trimStart();
                const formatted = layout.embedded && embedded(lines[i-1].raw,body,layout.indent,lines[i-1].depth);
                output.push(fence);
                for (const row of formatted || body.split('\n').slice(0,close-i-1)) { output.push(row); }
                output.push(layout.indent.repeat(lines[i-1].depth+1) + lines[close].raw.trimStart());
                i = close;
                continue;
            }
        }
        if (line.kind === 'opaque' || line.kind === 'blank') {
            output.push(line.raw);
            continue;
        }
        const prefix = layout.indent.repeat(line.depth);
        if (line.kind === 'table') {
            let end = i;
            while (end < last && lines[end + 1].kind === 'table') { end++; }
            const group = lines.slice(i, end + 1);
            if (lines[i - 1]?.kind === 'table' || lines[end + 1]?.kind === 'table') {
                for (const row of group) { output.push(row.raw); }
            } else {
                const rows = tableRows(group, layout.alignTables);
                if (!rows) { return original(); }
                for (const row of rows) { output.push(prefix + row); }
            }
            i = end;
            continue;
        }
        if (layout.blankLines === 'single' && i > first && lines[i - 1]?.kind !== 'annotation') {
            let next = i;
            while (lines[next]?.kind === 'annotation') { next++; }
            if (lines[next]?.kind === 'header' && lines[next].header !== 'Feature') {
                while (output.length && !output[output.length - 1].trim()) { output.pop(); }
                if (output.length) { output.push(''); }
                else { for (let j = first; j < i; j++) { output.push(lines[j].raw); } }
            }
        }
        output.push(prefix + line.raw.trimStart());
    }
    return output.join(eol);
}
