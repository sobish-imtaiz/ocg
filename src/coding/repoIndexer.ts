import * as fs from 'fs/promises';
import * as path from 'path';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';

export interface FileSymbols {
    file: string;
    symbols: string[];
}

export class RepoIndexer {
    private readonly ignoredDirs = new Set(['node_modules', '.git', 'dist', 'build', '.ollama-agent']);

    constructor(private readonly workspaceRoot: string) { }

    async buildRepoMap(maxFiles = 80): Promise<FileSymbols[]> {
        const files: string[] = [];
        await this.collectFiles(this.workspaceRoot, files, maxFiles);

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

    private async collectFiles(dir: string, out: string[], limit: number): Promise<void> {
        if (out.length >= limit) return;
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (out.length >= limit) break;
            if (this.ignoredDirs.has(entry.name)) continue;
            const full = path.join(dir, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                await this.collectFiles(full, out, limit);
            } else if (entry.isFile() && /\.(ts|tsx|js|jsx|py|go|rs)$/.test(entry.name)) {
                out.push(full);
            }
        }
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
        description: 'Return an AST-extracted symbol map of classes, interfaces, and functions across the repository.',
        schema: z.object({}),
        jsonSchema: { type: 'object', properties: {} },
        execute: async (_args, root) => {
            const indexer = new RepoIndexer(root);
            const map = await indexer.buildRepoMap();
            return indexer.formatRepoMap(map);
        },
    });
}
