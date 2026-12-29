import * as fs from 'fs/promises';
import * as path from 'path';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';
import { resolveWorkspacePath } from '../security/workspacePaths';

interface EditOperation {
    path: string;
    search?: string;
    replace: string;
}

export function registerMultiFileEditTool(registry: ToolRegistry) {
    registry.register({
        name: 'apply_multi_file_edit',
        description:
            'Atomically apply edits across multiple files. Validates syntax and rolls back all files if any single edit fails.',
        schema: z.object({
            edits: z.array(
                z.object({
                    path: z.string(),
                    search: z.string().optional(),
                    replace: z.string(),
                })
            ),
        }),
        jsonSchema: {
            type: 'object',
            properties: {
                edits: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            path: { type: 'string', description: 'Workspace-relative file path' },
                            search: {
                                type: 'string',
                                description: 'Exact text to replace. Omit when creating a brand-new file.',
                            },
                            replace: { type: 'string', description: 'Replacement text or full new file content' },
                        },
                        required: ['path', 'replace'],
                    },
                },
            },
            required: ['edits'],
        },
        execute: async ({ edits }: { edits: EditOperation[] }, root: string) => {
            const resolvedRoot = await fs.realpath(path.resolve(root));
            const snapshots = new Map<string, string | null>(); // null = file did not exist
            const staged = new Map<string, string>();

            // Phase A: Stage & validate all edits in memory
            for (const op of edits) {
                let fullPath: string;
                try {
                    fullPath = await resolveWorkspacePath(resolvedRoot, op.path);
                } catch (error) {
                    return `Error: ${error instanceof Error ? error.message : String(error)}`;
                }

                if (!snapshots.has(fullPath)) {
                    try {
                        const existing = await fs.readFile(fullPath, 'utf-8');
                        snapshots.set(fullPath, existing);
                        staged.set(fullPath, existing);
                    } catch {
                        snapshots.set(fullPath, null);
                        staged.set(fullPath, '');
                    }
                }

                const current = staged.get(fullPath)!;
                if (op.search !== undefined) {
                    if (!current.includes(op.search)) {
                        return `Error: Search block not found in "${op.path}". Transaction aborted; zero files modified.`;
                    }
                    staged.set(fullPath, current.replace(op.search, op.replace));
                } else {
                    staged.set(fullPath, op.replace);
                }
            }

            // Phase B: Syntax check staged TS/JS files before touching disk
            for (const [fullPath, content] of staged.entries()) {
                if (/\.(ts|tsx|js|jsx)$/.test(fullPath)) {
                    const balanceError = checkBracketBalance(content);
                    if (balanceError) {
                        return `Error: Syntax check failed for "${path.relative(resolvedRoot, fullPath)}": ${balanceError}. Transaction aborted.`;
                    }
                }
            }

            // Phase C: Commit to disk with rollback guard
            try {
                for (const [fullPath, content] of staged.entries()) {
                    await fs.mkdir(path.dirname(fullPath), { recursive: true });
                    const relative = path.relative(resolvedRoot, fullPath);
                    const verified = await resolveWorkspacePath(resolvedRoot, relative);
                    if (verified !== fullPath) throw new Error(`Path changed during commit: ${relative}`);
                    await fs.writeFile(verified, content, 'utf-8');
                }
            } catch (writeErr: any) {
                for (const [fullPath, original] of snapshots.entries()) {
                    if (original === null) {
                        await fs.rm(fullPath, { force: true }).catch(() => { });
                    } else {
                        await fs.writeFile(fullPath, original, 'utf-8').catch(() => { });
                    }
                }
                return `Execution Error during commit (rolled back): ${writeErr?.message || String(writeErr)}`;
            }

            return `Successfully applied atomic edit across ${staged.size} file(s).`;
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
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\') {
            escaped = true;
            continue;
        }
        if (!inDouble && !inTemplate && ch === "'") inSingle = !inSingle;
        else if (!inSingle && !inTemplate && ch === '"') inDouble = !inDouble;
        else if (!inSingle && !inDouble && ch === '`') inTemplate = !inTemplate;
        if (inSingle || inDouble || inTemplate) continue;

        if (ch === '(' || ch === '[' || ch === '{') stack.push(ch);
        else if (ch === ')' || ch === ']' || ch === '}') {
            if (stack.pop() !== pairs[ch]) {
                return `Unmatched "${ch}" near character ${i}`;
            }
        }
    }

    return stack.length ? `Unclosed "${stack[stack.length - 1]}"` : null;
}
