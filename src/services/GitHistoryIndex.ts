import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as path from 'node:path';
import { Index } from './language/Index';
import { digest } from './language/Contracts';
import type { NodeFacts } from '../core/Planner';
import { scenarioManifest } from '../core/ScenarioManifest';

const exec = promisify(execFile);

// Read immutable objects, never check out the base or evaluate project code.
export async function gitHistoryIndex(root: string, base: string): Promise<NodeFacts[]> {
    if (!/^(?:HEAD|[a-f0-9]{40,64})$/.test(base)) throw Error('Expected resolved Git revision');
    const git = async (...args: string[]) =>
        (await exec('git', args, { cwd: root, timeout: 15000, maxBuffer: 16000000 })).stdout;
    const prefix = (await git('rev-parse', '--show-prefix')).replace(/\r?\n$/, '');
    const rows = (await git('ls-tree', '-rlz', base, '--', '.')).split('\0').filter(Boolean);
    const index = new Index();
    const features: { file: string; oid: string; size: number }[] = [];
    for (const row of rows) {
        const m = /^100(?:644|755) blob ([a-f0-9]+)\s+(\d+)\t([\s\S]+)$/.exec(row);
        if (!m) continue;
        const name = m[3].startsWith(prefix) ? m[3].slice(prefix.length) : m[3];
        if (!/\.(?:feature|xml|json|yaml|yml|csv|js|graphql|txt)$/i.test(name)) continue;
        const file = path.resolve(root, name);
        if (path.relative(root, file).startsWith('..') || path.isAbsolute(path.relative(root, file)))
            {throw Error('Unknown source');}
        index.update(file, root);
        if (name.endsWith('.feature')) features.push({ file, oid: m[1], size: Number(m[2]) });
    }
    if (
        features.length > 5000 ||
        features.some((f) => f.size > 5000000) ||
        features.reduce((n, f) => n + f.size, 0) > 32000000
    )
        {throw Error('Base exceeds preview limit');}
    let cursor = 0;
    await Promise.all(
        Array.from({ length: 6 }, async () => {
            while (cursor < features.length) {
                const entry = features[cursor++];
                const source = await git('cat-file', 'blob', entry.oid);
                if (Buffer.byteLength(source) !== entry.size) throw Error('Unsupported source encoding');
                index.update(entry.file, root, source);
            }
        }),
    );
    const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');
    return features.map(({ file }) => {
        const unit = index.units.get(file)!;
        const links = unit.links.map((link) => index.resolve(link));
        const manifest = scenarioManifest([{ rootId: 'git', relativePath: relative(file), text: unit.source }]);
        return {
            file: relative(file),
            digest: digest(unit.source),
            calls: links.flatMap((paths) => paths.map(relative)),
            runnable: !!(manifest.ids.length + manifest.unresolved.length),
            unknown: links.some((paths) => paths.length !== 1),
        };
    });
}
