import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { Index } from '../language/Index';
import { ProjectHealthStats, FileStats } from './types';

export class ProjectAnalyzer {

    public async analyzeWorkspace(workspaceFolder?: vscode.WorkspaceFolder): Promise<ProjectHealthStats> {
        const stats: ProjectHealthStats = {
            totalFiles: 0,
            totalScenarios: 0,
            dryScore: 0,
            orphanedFiles: [],
            files: new Map(),
            dependencies: []
        };

        const files = workspaceFolder
            ? await vscode.workspace.findFiles(
                new vscode.RelativePattern(workspaceFolder, '**/*.feature'),
                '**/{node_modules,.git,.karate-test-management}/**'
            )
            : await vscode.workspace.findFiles('**/*.feature', '**/{node_modules,.git,.karate-test-management}/**');
        stats.totalFiles = files.length;

        const index = new Index();
        for (const file of files) {
            const content = await fs.promises.readFile(file.fsPath, 'utf-8');
            const root = workspaceFolder ?? vscode.workspace.getWorkspaceFolder(file);
            index.update(file.fsPath, root?.uri.fsPath ?? path.dirname(file.fsPath), content);
            const unit = index.units.get(file.fsPath)!;
            const fileStats: FileStats = {
                path: file.fsPath, name: path.basename(file.fsPath), importedBy: [],
                scenarioCount: unit.symbols.filter(sym => sym.kind === 'scenario' || sym.kind === 'outline').length,
                readCalls: unit.links.filter(link => !link.dynamic).map(link => link.name)
            };
            stats.files.set(file.fsPath, fileStats);
            stats.totalScenarios += fileStats.scenarioCount;
        }

        // Pass 2: Resolve Dependencies
        for (const [filePath, fileStats] of stats.files) {
            for (const link of index.units.get(filePath)?.links ?? []) {
                const matches = index.resolve(link);
                const resolvedPath = matches[0];
                if (matches.length === 1 && stats.files.has(resolvedPath)) {
                    // It's a valid link in our workspace
                    stats.files.get(resolvedPath)!.importedBy.push(filePath);
                    stats.dependencies.push({ source: filePath, target: resolvedPath });
                }
            }
        }

        // Pass 3: Calc Metrics
        let scenariosWithCalls = 0;
        for (const [filePath, fileStats] of stats.files) {
            if (fileStats.importedBy.length === 0) {
                // Logic for orphans: If it's in a 'common' or 'util' folder AND not used?
                // For now, let's just list everything with 0 imports as "Potential Entry Points or Orphans"
                // Or maybe adhere to strict "Orphan" definition: 
                // If the file DOES NOT have any scenarios (it's a pure reusable file) AND it is not imported -> Orphan.
                if (fileStats.scenarioCount === 0) {
                    stats.orphanedFiles.push(path.basename(filePath));
                }
            }

            if (fileStats.readCalls.length > 0) {
                // This is a naive heuristic for DRY
                scenariosWithCalls += 1; // Count files that reuse code, not scenarios strictly
            }
        }

        // Better DRY Score: Percentage of files that use 'read()' or 'call'
        stats.dryScore = stats.totalFiles > 0 ? Math.round((scenariosWithCalls / stats.totalFiles) * 100) : 100;

        return stats;
    }

}
