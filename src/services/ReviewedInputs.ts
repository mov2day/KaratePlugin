import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { digest } from './language/Contracts';

// A directory timestamp alone does not detect edits inside an existing file.
export function reviewedInputs(base: string, paths: string[], saved: boolean) {
    const dirty = new Set(vscode.workspace.textDocuments.filter((d) => d.isDirty).map((d) => d.fileName));
    const entries = new Map<string, string>();
    let bytes = 0,
        count = 0;
    function inspect(file: string, descend: boolean) {
        if (++count > 30000) throw Error('Select a smaller project folder');
        const rel = path.relative(base, file);
        if (entries.has(rel)) return;
        const stat = fs.lstatSync(file);
        if (stat.isSymbolicLink()) throw Error('Redirected run input');
        if (stat.isDirectory()) {
            entries.set(rel, 'folder');
            if (!descend) return;
            for (const name of fs.readdirSync(file).sort()) {
                if (
                    /^(?:\.git|\.gradle|\.karate-mutations|\.karate-test-management|node_modules|target|build|karate-reports)$/.test(
                        name,
                    )
                )
                    {continue;}
                const child = path.join(file, name);
                if (
                    /\.(?:feature|js|json|xml|csv|tsv|yaml|yml|txt|properties|java|gradle|kts|groovy|graphql|gql|sql)$/i.test(
                        name,
                    ) ||
                    /^(?:mvnw|gradlew)(?:\.cmd|\.bat)?$/.test(name) ||
                    fs.lstatSync(child).isDirectory()
                )
                    {inspect(child, true);}
            }
            return;
        }
        bytes += stat.size;
        if (!stat.isFile() || dirty.has(file) || bytes > 64000000) throw Error('Save inputs or reduce the selection');
        entries.set(rel, digest(fs.readFileSync(file, 'utf8')));
    }
    for (const file of paths) {
        if (!path.isAbsolute(file)) throw Error('Select an absolute workspace target');
        const real = fs.realpathSync(file);
        const relative = path.relative(base, real);
        if (
            real !== path.resolve(file) ||
            path.isAbsolute(relative) ||
            relative === '..' ||
            relative.startsWith('..' + path.sep)
        )
            {throw Error('Select an in-project target');}
        inspect(real, saved);
    }
    return [...entries];
}
