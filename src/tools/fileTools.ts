import * as fs from 'fs/promises';
import * as path from 'path';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';
import { resolveWorkspacePath } from '../security/workspacePaths';

const MAX_SEARCH_FILE_BYTES = 1_000_000;

export function registerFileTools(registry: ToolRegistry) {
    registry.register({
        name: 'read_file',
        description: 'Read lines from a file inside the workspace. Symlinks resolving outside the workspace are denied.',
        schema: z.object({
            path: z.string().min(1),
            start_line: z.number().int().min(1).optional(),
            end_line: z.number().int().min(1).optional(),
        }),
        jsonSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Workspace-relative path' },
                start_line: { type: 'number', description: '1-indexed start line (optional)' },
                end_line: { type: 'number', description: '1-indexed end line (optional)' },
            },
            required: ['path'],
        },
        execute: async ({ path: filePath, start_line, end_line }, root) => {
            const fullPath = await resolveWorkspacePath(root, filePath);
            const content = await fs.readFile(fullPath, 'utf-8');
            const lines = content.split('\n');
            const start = (start_line ?? 1) - 1;
            const end = end_line ?? lines.length;
            if (end < start + 1) throw new Error('end_line must be greater than or equal to start_line.');
            return lines.slice(start, end).map((line, idx) => `${start + idx + 1}: ${line}`).join('\n');
        },
    });

    registry.register({
        name: 'write_file',
        description: 'Create or overwrite a workspace file. Absolute paths and symlink escapes are denied.',
        schema: z.object({ path: z.string().min(1), content: z.string() }),
        jsonSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Workspace-relative path' },
                content: { type: 'string', description: 'Full file content' },
            },
            required: ['path', 'content'],
        },
        execute: async ({ path: filePath, content }, root) => {
            const fullPath = await resolveWorkspacePath(root, filePath);
            await fs.mkdir(path.dirname(fullPath), { recursive: true });
            // Revalidate after mkdir because a parent may have changed while creating it.
            const verifiedPath = await resolveWorkspacePath(root, filePath);
            await fs.writeFile(verifiedPath, content, 'utf-8');
            return `Successfully wrote ${filePath}`;
        },
    });

    registry.register({
        name: 'edit_file',
        description: 'Replace an exact block of text in an existing workspace file.',
        schema: z.object({ path: z.string().min(1), search: z.string().min(1), replace: z.string() }),
        jsonSchema: {
            type: 'object',
            properties: {
                path: { type: 'string' },
                search: { type: 'string' },
                replace: { type: 'string' },
            },
            required: ['path', 'search', 'replace'],
        },
        execute: async ({ path: filePath, search, replace }, root) => {
            const fullPath = await resolveWorkspacePath(root, filePath);
            const content = await fs.readFile(fullPath, 'utf-8');
            const first = content.indexOf(search);
            if (first < 0) return `Error: Could not find the exact search block in ${filePath}. Read the file first.`;
            if (content.indexOf(search, first + search.length) >= 0) {
                return `Error: Search block occurs more than once in ${filePath}; provide a unique block.`;
            }
            const updated = content.slice(0, first) + replace + content.slice(first + search.length);
            const verifiedPath = await resolveWorkspacePath(root, filePath);
            await fs.writeFile(verifiedPath, updated, 'utf-8');
            return `Successfully updated ${filePath}`;
        },
    });

    registry.register({
        name: 'search_files',
        description: 'Search text in regular files under the workspace; ignores symlinks and venv/node_modules/dist/generated/vendor directories.',
        schema: z.object({ query: z.string().min(1).max(2000) }),
        jsonSchema: {
            type: 'object',
            properties: { query: { type: 'string', description: 'Text to search for' } },
            required: ['query'],
        },
        execute: async ({ query }, root) => {
            const canonicalRoot = await fs.realpath(root);
            const matches: string[] = [];
            let visited = 0;
            async function walk(dir: string): Promise<void> {
                if (matches.length >= 50 || visited >= 10_000) return;
                const entries = await fs.readdir(dir, { withFileTypes: true });
                for (const entry of entries) {
                    if (matches.length >= 50 || visited >= 10_000) break;
                    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist' || entry.name === '.venv') continue;
                    const full = path.join(dir, entry.name);
                    if (entry.isSymbolicLink()) continue;
                    if (entry.isDirectory()) {
                        await walk(full);
                    } else if (entry.isFile()) {
                        visited++;
                        const stat = await fs.stat(full).catch(() => undefined);
                        if (!stat || stat.size > MAX_SEARCH_FILE_BYTES) continue;
                        const content = await fs.readFile(full, 'utf-8').catch(() => '');
                        content.split('\n').forEach((line, i) => {
                            if (line.includes(query) && matches.length < 50) {
                                matches.push(`${path.relative(canonicalRoot, full)}:${i + 1}: ${line.trim().slice(0, 500)}`);
                            }
                        });
                    }
                }
            }
            await walk(canonicalRoot);
            return matches.length ? matches.join('\n') : `No matches found for "${query}".`;
        },
    });
}
