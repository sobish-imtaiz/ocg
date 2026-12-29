import * as fs from 'fs/promises';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';
import { resolveWorkspacePath } from '../security/workspacePaths';

interface EditOperation {
    path: string;
    search?: string;
    replace: string;
    expected_hash?: string;
    overwrite?: boolean;
}

const MAX_EDIT_OPERATIONS = 50;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const hashContent = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex');

export function registerMultiFileEditTool(registry: ToolRegistry) {
    registry.register({
        name: 'apply_multi_file_edit',
        description:
            'Safely apply edits across multiple workspace files. Exact search blocks must be unique. Existing files cannot be replaced wholesale unless overwrite is explicitly true. Optional SHA-256 hashes detect stale edits.',
        schema: z.object({
            edits: z.array(z.object({
                path: z.string().min(1),
                search: z.string().optional(),
                replace: z.string(),
                expected_hash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
                overwrite: z.boolean().optional(),
            })).min(1).max(MAX_EDIT_OPERATIONS),
        }),
        jsonSchema: {
            type: 'object',
            properties: {
                edits: {
                    type: 'array',
                    minItems: 1,
                    maxItems: MAX_EDIT_OPERATIONS,
                    items: {
                        type: 'object',
                        properties: {
                            path: { type: 'string', description: 'Workspace-relative file path' },
                            search: { type: 'string', description: 'Exact unique text to replace. Omit only to create a new file or when overwrite is true.' },
                            replace: { type: 'string', description: 'Replacement text or full new file content' },
                            expected_hash: { type: 'string', description: 'Optional SHA-256 of the file content previously read; aborts if stale.' },
                            overwrite: { type: 'boolean', description: 'Must be true to replace an existing file without a search block.' },
                        },
                        required: ['path', 'replace'],
                    },
                },
            },
            required: ['edits'],
        },
        execute: async ({ edits }: { edits: EditOperation[] }, root: string) => {
            const resolvedRoot = await fs.realpath(path.resolve(root));
            const snapshots = new Map<string, string | null>();
            const staged = new Map<string, string>();
            const displayPaths = new Map<string, string>();

            // Stage every edit in memory. No workspace file is touched in this phase.
            for (const op of edits) {
                let fullPath: string;
                try {
                    fullPath = await resolveWorkspacePath(resolvedRoot, op.path);
                } catch (error) {
                    return `Error: ${error instanceof Error ? error.message : String(error)}`;
                }

                if (!snapshots.has(fullPath)) {
                    try {
                        const stat = await fs.stat(fullPath);
                        if (!stat.isFile()) return `Error: "${op.path}" is not a regular file. Transaction aborted.`;
                        if (stat.size > MAX_FILE_BYTES) return `Error: "${op.path}" exceeds the ${MAX_FILE_BYTES}-byte edit limit.`;
                        const existing = await fs.readFile(fullPath, 'utf-8');
                        snapshots.set(fullPath, existing);
                        staged.set(fullPath, existing);
                        displayPaths.set(fullPath, op.path);
                    } catch (error) {
                        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                            return `Error reading "${op.path}": ${error instanceof Error ? error.message : String(error)}`;
                        }
                        snapshots.set(fullPath, null);
                        staged.set(fullPath, '');
                        displayPaths.set(fullPath, op.path);
                    }
                }

                const original = snapshots.get(fullPath);
                if (op.expected_hash) {
                    if (original === null || hashContent(original) !== op.expected_hash.toLowerCase()) {
                        return `Error: Stale file content detected for "${op.path}" (SHA-256 mismatch). Re-read the file and regenerate the edit. No files modified.`;
                    }
                }

                const current = staged.get(fullPath)!;
                if (op.search !== undefined) {
                    if (op.search.length === 0) return `Error: Empty search blocks are not allowed for "${op.path}".`;
                    const first = current.indexOf(op.search);
                    if (first < 0) return `Error: Search block not found in "${op.path}". Transaction aborted; zero files modified.`;
                    if (current.indexOf(op.search, first + op.search.length) >= 0) {
                        return `Error: Search block occurs more than once in "${op.path}". Provide a unique block; zero files modified.`;
                    }
                    staged.set(fullPath, current.slice(0, first) + op.replace + current.slice(first + op.search.length));
                } else {
                    if (original !== null && op.overwrite !== true) {
                        return `Error: "${op.path}" already exists. Supply a unique search block or set overwrite=true to replace it intentionally. No files modified.`;
                    }
                    staged.set(fullPath, op.replace);
                }
            }

            // Reject obviously malformed bracket structure before writing anything.
            for (const [fullPath, content] of staged.entries()) {
                if (/\.(ts|tsx|js|jsx)$/.test(fullPath)) {
                    const balanceError = checkBracketBalance(content);
                    if (balanceError) return `Error: Syntax check failed for "${displayPaths.get(fullPath)}": ${balanceError}. Transaction aborted.`;
                }
            }

            const tempFiles = new Map<string, string>();
            const committed: string[] = [];
            try {
                // Prepare complete temp files in their destination directories.
                for (const [fullPath, content] of staged.entries()) {
                    await fs.mkdir(path.dirname(fullPath), { recursive: true });
                    const relative = path.relative(resolvedRoot, fullPath);
                    const verified = await resolveWorkspacePath(resolvedRoot, relative);
                    if (verified !== fullPath) throw new Error(`Path changed during staging: ${relative}`);
                    const tempPath = path.join(path.dirname(fullPath), `.ollama-agent-${randomUUID()}.tmp`);
                    await fs.writeFile(tempPath, content, { encoding: 'utf-8', flag: 'wx' });
                    tempFiles.set(fullPath, tempPath);
                }

                // Optimistic concurrency check immediately before commit.
                for (const [fullPath, original] of snapshots.entries()) {
                    const current = await fs.readFile(fullPath, 'utf-8').catch((error: NodeJS.ErrnoException) => {
                        if (error.code === 'ENOENT') return null;
                        throw error;
                    });
                    if (current !== original) throw new Error(`Concurrent modification detected for ${displayPaths.get(fullPath)}; re-read and retry.`);
                }

                for (const [fullPath, tempPath] of tempFiles.entries()) {
                    const relative = path.relative(resolvedRoot, fullPath);
                    const verified = await resolveWorkspacePath(resolvedRoot, relative);
                    if (verified !== fullPath) throw new Error(`Path changed during commit: ${relative}`);
                    await fs.rename(tempPath, fullPath);
                    committed.push(fullPath);
                }
            } catch (writeErr) {
                // Best-effort rollback of files already committed in this transaction.
                for (const fullPath of committed.reverse()) {
                    const original = snapshots.get(fullPath);
                    if (original === null) await fs.rm(fullPath, { force: true }).catch(() => undefined);
                    else if (original !== undefined) await fs.writeFile(fullPath, original, 'utf-8').catch(() => undefined);
                }
                for (const tempPath of tempFiles.values()) await fs.rm(tempPath, { force: true }).catch(() => undefined);
                return `Execution Error (rollback attempted): ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`;
            }

            return `Successfully applied ${edits.length} edit operation(s) across ${staged.size} file(s). Files were staged and checked for concurrent changes before commit.`;
        },
    });
}

function checkBracketBalance(source: string): string | null {
    const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
    const stack: string[] = [];
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    let escaped = false;

    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (escaped) { escaped = false; continue; }
        if (ch === '\\') { escaped = true; continue; }
        if (!inDouble && !inTemplate && ch === "'") inSingle = !inSingle;
        else if (!inSingle && !inTemplate && ch === '"') inDouble = !inDouble;
        else if (!inSingle && !inDouble && ch === '`') inTemplate = !inTemplate;
        if (inSingle || inDouble || inTemplate) continue;
        if (ch === '(' || ch === '[' || ch === '{') stack.push(ch);
        else if (ch === ')' || ch === ']' || ch === '}') {
            if (stack.pop() !== pairs[ch]) return `Unmatched "${ch}" near character ${i}`;
        }
    }
    return stack.length ? `Unclosed "${stack[stack.length - 1]}"` : null;
}
