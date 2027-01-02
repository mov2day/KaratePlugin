import type { WorkspaceFactsService } from './language/smart/WorkspaceFacts';
import { matchOperation } from './language/Index';
import { digest } from './language/Contracts';
import { projectIndex, IndexedInput } from '../core/ProjectIndex';
import * as path from 'path';

export function snapshot(facts: WorkspaceFactsService, root: string) {
    const inputs: IndexedInput[] = [];
    const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');
    let contract: string | null = null;
    for (const unit of facts.index.units.values()) {
        if (facts.index.roots.get(unit.file) !== root || !unit.file.endsWith('.feature')) {
            continue;
        }
        const active = facts.active(unit.file);
        if (active) {
            contract = active.data.hash;
        }
        inputs.push({
            file: relative(unit.file),
            source: unit.source,
            dependencies: unit.links.map((link) => {
                const paths = facts.index.resolve(link);
                return { line: link.line + 1, target: paths.length === 1 ? relative(paths[0]) : undefined };
            }),
            assertions: [...unit.steps]
                .filter(([, text]) => /^(?:match|assert|status)\s/.test(text))
                .map(([line]) => ({ line: line + 1, scope: unit.scopes[line] + 1 })),
            operations: unit.requests.map((request) => {
                const matches = active ? matchOperation(request, active.data) : [];
                return {
                    line: request.line + 1,
                    scope: request.scope + 1,
                    key: matches.length === 1 ? matches[0].key : undefined,
                };
            }),
        });
    }
    return projectIndex(digest(root), inputs, contract, digest);
}

import { freshness, Evidence } from './language/Contracts';
import type { ExtensionContext } from 'vscode';

export function coverageView(context: ExtensionContext, facts: WorkspaceFactsService, root: string) {
    const first = [...facts.index.units.keys()].find(
        (file) => facts.index.roots.get(file) === root && file.endsWith('.feature'),
    );
    const active = first && facts.active(first);
    if (!active) {
        return;
    }
    const stored = context.workspaceState.get<Record<string, Evidence>>('karate.evidence:' + active.spec, {});
    const rows = active.data.operations.map((op) => {
        const evidence = stored[op.key];
        const state = freshness(evidence, op);
        const reason = !evidence
            ? 'No evaluated recording'
            : state === 'unknown'
              ? 'Missing fingerprint or evaluation'
              : state === 'stale'
                ? 'Operation or evidence changed'
                : state === 'uncovered'
                  ? 'No covered request'
                  : 'Matches operation fingerprint';
        return { key: op.key, state, reason, line: op.line };
    });
    const covered = rows.filter((r) => r.state === 'current').length;
    return { rows, covered, total: rows.length, contract: active.data.hash };
}
