import * as fs from 'fs/promises';
import * as path from 'path';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';
import { collectWorkspaceSourceFiles } from './workspaceScanner';

export interface FileSymbols {
    file: string;
    symbols: string[];
}

export class RepoIndexer {
    constructor(private readonly workspaceRoot: string) { }

    async buildRepoMap(maxFiles = 80): Promise<FileSymbols[]> {
        const files = await collectWorkspaceSourceFiles(this.workspaceRoot, {
            extensions: /\.(ts|tsx|js|jsx|py|go|rs)$/i,
            maxFiles: Math.max(1, Math.min(maxFiles, 5000)),
            includeHidden: false,
        });

        const results: FileSymbols[] = [];
        for (const fullPath of files) {
            const rel = path.relative(this.workspaceRoot, fullPath);
            const ext = path.extname(fullPath);
            const stat = await fs.stat(fullPath).catch(() => null);
            if (!stat || stat.size > 128 * 1024) continue;
            const content = await fs.readFile(fullPath, 'utf-8').catch(() => '');
            if (!content) continue;

            const symbols =
                ext === '.ts' || ext === '.tsx' || ext === '.js' || ext === '.jsx'
                    ? this.extractTsSymbols(rel, content)
                    : this.extractGenericSymbols(content);

            if (symbols.length > 0) {
                results.push({ file: rel, symbols });
            }
        }
        return results;
    }

    formatRepoMap(entries: FileSymbols[]): string {
        if (entries.length === 0) return 'No indexed symbols found.';
        return entries.map((e) => `${e.file}:\n  ${e.symbols.join('\n  ')}`).join('\n');
    }

    private extractTsSymbols(_fileName: string, sourceText: string): string[] {
        const symbols: string[] = [];
        const patterns = [
            /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z0-9_]+)/gm,
            /^\s*(?:export\s+)?interface\s+([A-Za-z0-9_]+)/gm,
            /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)/gm,
            /^\s*(?:export\s+)?type\s+([A-Za-z0-9_]+)\s*=/gm,
        ];

        for (const regex of patterns) {
            let match: RegExpExecArray | null;
            while ((match = regex.exec(sourceText)) !== null) {
                symbols.push(match[0].trim());
            }
        }
        return symbols;
    }

    private extractGenericSymbols(content: string): string[] {
        const symbols: string[] = [];
        const regex = /^(?:async\s+def|def|class|func|pub\s+fn|fn|struct)\s+([A-Za-z0-9_]+)/gm;
        let match: RegExpExecArray | null;
        while ((match = regex.exec(content)) !== null) {
            symbols.push(match[0]);
        }
        return symbols;
    }
}

export function registerRepoMapTool(registry: ToolRegistry) {
    registry.register({
        name: 'get_repo_map',
        description: 'Return a lightweight symbol map of classes, interfaces, and functions across source files, respecting .gitignore rules.',
        schema: z.object({}),
        jsonSchema: { type: 'object', properties: {} },
        execute: async (_args, root) => {
            const indexer = new RepoIndexer(root);
            const map = await indexer.buildRepoMap();
            return indexer.formatRepoMap(map);
        },
    });
}
