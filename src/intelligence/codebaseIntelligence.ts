import * as fs from 'fs/promises';
import * as path from 'path';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';
import { resolveWorkspacePath } from '../security/workspacePaths';

const IGNORED = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.venv', '__pycache__', '.ollama-agent']);
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|cs|php|rb|vue|svelte)$/i;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES = 5000;

export interface CodeSearchMatch { file: string; line: number; score: number; excerpt: string; }

export class CodebaseIntelligence {
    constructor(private readonly workspaceRoot: string) { }

    async search(query: string, limit = 20): Promise<CodeSearchMatch[]> {
        const terms = Array.from(new Set(query.toLowerCase().split(/[^a-z0-9_$]+/).filter(x => x.length > 1)));
        if (!terms.length) return [];
        const files = await this.collectFiles();
        const results: CodeSearchMatch[] = [];
        for (const file of files) {
            const content = await this.readSmallFile(file);
            if (content === null) continue;
            const lines = content.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                const lower = line.toLowerCase();
                const hits = terms.filter(term => lower.includes(term));
                if (!hits.length) continue;
                const score = hits.length * 10 + (hits.length === terms.length ? 8 : 0)
                    + (lower.includes('export ') ? 2 : 0) + (lower.includes('function ') || lower.includes('class ') ? 2 : 0);
                results.push({ file: path.relative(this.workspaceRoot, file), line: i + 1, score, excerpt: line.trim().slice(0, 240) });
            }
        }
        return results.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line)
            .slice(0, Math.max(1, Math.min(limit, 50)));
    }

    async analyzeImpact(targetPath: string): Promise<string> {
        const target = await resolveWorkspacePath(this.workspaceRoot, targetPath);
        const targetContent = await this.readSmallFile(target);
        if (targetContent === null) throw new Error(`Target file is missing, unreadable, or larger than ${MAX_FILE_BYTES} bytes.`);
        const targetRel = path.relative(this.workspaceRoot, target).replace(/\\/g, '/');
        const base = path.basename(target, path.extname(target));
        const symbols = this.extractSymbols(targetContent).slice(0, 40);
        const files = await this.collectFiles();
        const dependents: Array<{ file: string; reason: string }> = [];
        for (const file of files) {
            if (path.resolve(file) === path.resolve(target)) continue;
            const content = await this.readSmallFile(file);
            if (content === null) continue;
            const rel = path.relative(this.workspaceRoot, file).replace(/\\/g, '/');
            const importHit = this.hasImportReference(content, rel, targetRel, base);
            const symbolHits = symbols.filter(symbol => new RegExp(`\\b${escapeRegExp(symbol)}\\b`).test(content)).slice(0, 8);
            if (importHit || symbolHits.length) {
                const reason = [importHit ? 'imports or references target module' : '', symbolHits.length ? `references symbols: ${symbolHits.join(', ')}` : '']
                    .filter(Boolean).join('; ');
                dependents.push({ file: rel, reason });
            }
        }
        const lines = [
            `Impact analysis for ${targetRel}`,
            `Export-like declarations found: ${symbols.length ? symbols.join(', ') : 'none detected by lightweight scanner'}`,
            `Potential dependent files (${dependents.length}):`,
            ...dependents.slice(0, 80).map(d => `- ${d.file}: ${d.reason}`),
            '',
            'This is a lexical/import-reference estimate, not a compiler- or AST-backed dependency graph. Review results before making broad edits.'
        ];
        return lines.join('\n');
    }

    private extractSymbols(source: string): string[] {
        const out = new Set<string>();
        const patterns = [/(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
            /(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g,
            /(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/g,
            /(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/g,
            /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=/g];
        for (const regex of patterns) { let match: RegExpExecArray | null; while ((match = regex.exec(source))) out.add(match[1]); }
        return [...out];
    }

    private hasImportReference(content: string, dependentRel: string, targetRel: string, base: string): boolean {
        const dependentDir = path.posix.dirname(dependentRel);
        const relativeTarget = path.posix.relative(dependentDir, targetRel).replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/i, '');
        const candidates = new Set([relativeTarget, relativeTarget.startsWith('.') ? relativeTarget : `./${relativeTarget}`, base]);
        const importLines = content.split(/\r?\n/).filter(line => /\b(import|require|from)\b/.test(line));
        return importLines.some(line => [...candidates].some(candidate => candidate && line.includes(candidate)));
    }

    private async collectFiles(): Promise<string[]> {
        const root = await fs.realpath(this.workspaceRoot);
        const out: string[] = [];
        const walk = async (dir: string): Promise<void> => {
            if (out.length >= MAX_FILES) return;
            let entries: import('fs').Dirent[];
            try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
            for (const entry of entries) {
                if (out.length >= MAX_FILES) break;
                if (entry.name.startsWith('.') && entry.name !== '.github') continue;
                if (IGNORED.has(entry.name) || entry.isSymbolicLink()) continue;
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) await walk(full);
                else if (entry.isFile() && SOURCE.test(entry.name)) out.push(full);
            }
        };
        await walk(root);
        return out;
    }

    private async readSmallFile(file: string): Promise<string | null> {
        try { const stat = await fs.stat(file); if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null; return await fs.readFile(file, 'utf8'); }
        catch { return null; }
    }
}

export function registerCodebaseIntelligenceTools(registry: ToolRegistry): void {
    registry.register({
        name: 'search_codebase',
        description: 'Search source code by multiple keywords and rank matching lines. Use for semantic-style lexical discovery when locating implementations.',
        schema: z.object({ query: z.string().min(1).max(500), limit: z.number().int().min(1).max(50).optional() }),
        jsonSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 } }, required: ['query'] },
        execute: async ({ query, limit }, root) => {
            const matches = await new CodebaseIntelligence(root).search(query, limit);
            return matches.length ? matches.map(m => `[score ${m.score}] ${m.file}:${m.line}: ${m.excerpt}`).join('\n') : `No source matches found for: ${query}`;
        }
    });
    registry.register({
        name: 'analyze_change_impact',
        description: 'Find likely files affected by changing a workspace-relative source file, using imports and symbol references.',
        schema: z.object({ path: z.string().min(1).max(1000) }),
        jsonSchema: { type: 'object', properties: { path: { type: 'string', description: 'Workspace-relative target source file' } }, required: ['path'] },
        execute: async ({ path: target }, root) => new CodebaseIntelligence(root).analyzeImpact(target)
    });
}

function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
