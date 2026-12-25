import * as path from 'path';

export interface KarateV2MigrationResult {
    content: string;
    changes: string[];
    warnings: string[];
}

export class KarateV2Migrator {
    static migrate(content: string, filePath = 'feature.feature'): KarateV2MigrationResult {
        const changes: string[] = [];
        const warnings: string[] = [];
        const lockName = this.lockName(content, filePath);
        let fence = '';
        const migrated = content.split(/(\r?\n)/).map(line => {
            const trimmed = line.trim();
            if (fence) {
                if (trimmed === fence) {fence = '';}
                return line;
            }
            if (trimmed === '"""' || trimmed === "'".repeat(3)) {fence = trimmed; return line;}
            if (trimmed.startsWith('@')) {
                return line.replace(/(^|\s)@parallel\s*=\s*false(?=\s|$)/g, (original, space, index) => {
                    if (line.slice(0, index).includes('#')) {return original;}
                    if (!changes.includes('@parallel=false -> @lock')) {changes.push('@parallel=false -> @lock');}
                    return space + '@lock=' + lockName;
                });
            }
            if (!/^(?:\*|Given|And|When|Then|But)\s+configure\s+driver\s*=\s*\{[^{}]*\}$/.test(trimmed)) {return line;}
            const updated = line.replace(/,\s*scope\s*:\s*['"]caller['"](?=\s*[,}])/, '')
                .replace(/(\{\s*)scope\s*:\s*['"]caller['"]\s*,?\s*/, '$1');
            if (updated !== line) {changes.push("removed driver scope: 'caller'");}
            return updated;
        }).join('');

        if (/\bdelay\s*\(/.test(migrated)) {
            warnings.push('delay() before driver init may need karate.pause() in Karate v2');
        }

        return { content: migrated, changes, warnings };
    }

    private static lockName(content: string, filePath: string): string {
        const feature = content.match(/^\s*Feature:\s*(.+)$/m)?.[1] || path.basename(filePath, path.extname(filePath));
        const slug = feature.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        return slug || 'feature';
    }
}
