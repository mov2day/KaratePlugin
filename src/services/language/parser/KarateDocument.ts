import { parseFeature, ParsedFeature } from '../../../generation/quality/FeatureParser';

export const sectionHeader = /^\s*(Feature|Rule|Background|Scenario Outline|Scenario Template|Scenario|Example|Examples)\s*:/;

export interface SourceLine {
    offset: number;
    raw: string;
    kind: 'header' | 'step' | 'table' | 'annotation' | 'blank' | 'opaque';
    depth: number;
    header?: string;
}

export interface KarateDocument {
    source: string;
    feature: ParsedFeature;
    lines: SourceLine[];
    eol: string;
    safeToFormat: boolean;
}

/** Preserve raw lines for edits. The quality parser owns scenario and step recognition. */
export function readKarateDocument(source: string): KarateDocument {
    const feature = parseFeature(source);
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    let safe = !!feature.featureLine && !feature.orphanSteps.length && !feature.afterExamplesSteps.length
        && feature.lines.join(eol) === source && !/\r(?!\n)/.test(source);
    const steps = new Set(feature.scenarios.flatMap(s => s.steps.map(step => step.line)));
    for (const step of feature.background?.steps ?? []) { steps.add(step.line); }

    let rule = 0, depth = 0, features = 0;
    let fenced = false, outline = false, needsTable = false, hasStep = false;
    const annotations: SourceLine[] = [];
    let offset = 0;
    const lines: SourceLine[] = feature.lines.map((raw, index) => {
        const text = raw.trim();
        const line: SourceLine = { offset, raw, kind: 'opaque', depth };
        offset += raw.length;
        offset += source[offset] === '\r' ? 2 : 1;
        if (text.startsWith('"""')) {
            if (text !== '"""' || !hasStep) { safe = false; }
            fenced = !fenced;
            return line;
        }
        if (fenced) { return line; }
        if (!text) {
            line.kind = 'blank';
        } else if (/^[@#]/.test(text)) {
            line.kind = 'annotation';
            annotations.push(line);
        } else {
            const header = sectionHeader.exec(text)?.[1];
            if (header) {
                if (needsTable) { safe = false; }
                if (header === 'Feature') { features++; }
                if (features !== 1) { safe = false; }
                if (header === 'Rule') { rule = 1; }
                needsTable = header === 'Examples';
                if (needsTable && !outline) { safe = false; }
                if (!needsTable) { outline = /^Scenario (Outline|Template)$/.test(header); }
                line.kind = 'header';
                line.header = header;
                line.depth = header === 'Feature' ? 0 : header === 'Rule' ? 1 : rule + (needsTable ? 2 : 1);
                for (const annotation of annotations) { annotation.depth = line.depth; }
                depth = line.depth + 1;
                hasStep = false;
            } else if (steps.has(index + 1)) {
                line.kind = 'step';
                hasStep = true;
                // Unfenced continuations may contain text that looks like a step.
                if (/[\\{[(=]$/.test(text) && !/^\s*"""/.test(feature.lines[index + 1] ?? '')) { safe = false; }
            } else if (text.startsWith('|')) {
                if (!text.endsWith('|') || text.length < 2 || (!hasStep && !needsTable && !outline)) { safe = false; }
                line.kind = 'table';
                line.depth = depth + (hasStep ? 1 : 0);
                needsTable = false;
            } else if (hasStep || needsTable || /^(?:Scenario|Background|Examples|Feature|Rule|\*|\x60\x60\x60)/.test(text)) {
                safe = false;
            }
            annotations.length = 0;
        }
        return line;
    });
    return { source, feature, lines, eol, safeToFormat: safe && !fenced && !needsTable };
}
