import * as path from 'path';
import * as fsSync from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';
import { SAFE_GIT_ARGS } from './workingTree';

const execFileAsync = promisify(execFile);
async function git(
    root: string,
    args: string[],
    maxBuffer = 2 * 1024 * 1024
): Promise<string> {
    const result = await execFileAsync('git', [...SAFE_GIT_ARGS, ...args], {
        cwd: root,
        maxBuffer,
        windowsHide: true
    });

    return result.stdout.trim();
}


function parsePorcelain(
    output: string
): Array<{
    index: string;
    worktree: string;
    path: string;
    kind: string;
    originalPath?: string;
}> {
    const entries = output.split('\0').filter(Boolean);
    const changes: Array<{
        index: string;
        worktree: string;
        path: string;
        kind: string;
        originalPath?: string;
    }> = [];

    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];

        // Ignore branch metadata if present.
        if (entry.startsWith('## ')) {
            continue;
        }

        const code = entry.slice(0, 2);
        const filePath = entry.slice(3);

        const isRenameOrCopy =
            code.includes('R') || code.includes('C');

        let originalPath: string | undefined;

        // Porcelain v1 -z reports the destination first,
        // followed by the original path.
        if (isRenameOrCopy && i + 1 < entries.length) {
            originalPath = entries[++i];
        }

        changes.push({
            index: code[0],
            worktree: code[1],
            path: filePath,
            kind:
                code === '??'
                    ? 'untracked'
                    : code.includes('R')
                        ? 'renamed'
                        : code.includes('C')
                            ? 'copied'
                            : code.includes('D')
                                ? 'deleted'
                                : code.includes('A')
                                    ? 'added'
                                    : 'modified',
            ...(originalPath ? { originalPath } : {})
        });
    }

    return changes;
}


function validateWorkspaceRelativePath(
    root: string,
    input: string
): string {
    if (
        !input ||
        input.includes('\0') ||
        path.isAbsolute(input) ||
        path.win32.isAbsolute(input)
    ) {
        throw new Error('Invalid workspace-relative file path.');
    }

    const normalized = input.replace(/\\/g, '/');

    if (normalized.split('/').includes('..')) {
        throw new Error('Path traversal is not allowed.');
    }

    const workspaceRoot = fsSync.realpathSync(root);
    const resolvedPath = path.resolve(workspaceRoot, normalized);
    const relativePath = path.relative(workspaceRoot, resolvedPath);

    if (
        relativePath === '..' ||
        relativePath.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativePath)
    ) {
        throw new Error('Path is outside the workspace.');
    }

    // Resolve the nearest existing ancestor. This also detects
    // symlinks in parent directories when the target does not exist.
    let probe = resolvedPath;

    while (!fsSync.existsSync(probe)) {
        const parent = path.dirname(probe);

        if (parent === probe) {
            throw new Error('Unable to validate workspace path.');
        }

        probe = parent;
    }

    const realProbe = fsSync.realpathSync(probe);
    const realRelative = path.relative(workspaceRoot, realProbe);

    if (
        realRelative === '..' ||
        realRelative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(realRelative)
    ) {
        throw new Error('Symlink points outside the workspace.');
    }

    return relativePath.split(path.sep).join('/');
}


export function registerGitIntelligenceTools(
    registry: ToolRegistry
): void {

    // --------------------------------------------------
    // 1. Git Context
    // --------------------------------------------------

    registry.register({
        name: 'git_context',

        description:
            'Read-only overview of the current Git branch, HEAD, upstream and working-tree changes. Does not modify the repository.',

        schema: z.object({}),

        jsonSchema: {
            type: 'object',
            properties: {}
        },

        execute: async (_args, root) => {

            const [
                branch,
                head,
                upstream,
                status
            ] = await Promise.all([
                git(root, ['branch', '--show-current'])
                    .catch(() => '(detached HEAD or unavailable)'),

                git(root, ['rev-parse', '--short', 'HEAD']),

                git(root, [
                    'rev-parse',
                    '--abbrev-ref',
                    '--symbolic-full-name',
                    '@{u}'
                ]).catch(() => '(no upstream configured)'),

                git(root, [
                    'status',
                    '--porcelain=v1',
                    '-z',
                    '--branch'
                ])
            ]);

            const entries = status
                .split('\0')
                .filter(Boolean);

            const changes = parsePorcelain(
                entries.slice(1).join('\0')
            );

            const staged = changes.filter(
                (x) => x.index !== ' ' && x.index !== '?'
            ).length;

            const unstaged = changes.filter(
                (x) => x.worktree !== ' ' && x.worktree !== '?'
            ).length;

            const untracked = changes.filter(
                (x) => x.kind === 'untracked'
            ).length;

            return JSON.stringify({
                branch: branch || '(unnamed)',
                head,
                upstream,
                clean: changes.length === 0,
                counts: {
                    total: changes.length,
                    staged,
                    unstaged,
                    untracked
                },
                changes
            }, null, 2);
        }
    });

    // --------------------------------------------------
    // 2. Changed Files
    // --------------------------------------------------

    registry.register({
        name: 'git_changed_files',

        description:
            'List changed Git paths with staged, unstaged and untracked status. Read-only.',

        schema: z.object({
            includeUntracked: z.boolean().optional()
        }),

        jsonSchema: {
            type: 'object',
            properties: {
                includeUntracked: {
                    type: 'boolean',
                    default: true
                }
            }
        },

        execute: async ({ includeUntracked }, root) => {

            const raw = await git(root, [
                'status',
                '--porcelain=v1',
                '-z'
            ]);

            const changes = parsePorcelain(raw).filter(
                (x) =>
                    includeUntracked !== false ||
                    x.kind !== 'untracked'
            );

            return JSON.stringify(changes, null, 2);
        }
    });

    // --------------------------------------------------
    // 3. Git Diff Summary
    // --------------------------------------------------

    registry.register({
        name: 'git_diff_summary',

        description:
            'Summarize staged, unstaged and untracked Git changes without changing files.',

        schema: z.object({}),

        jsonSchema: {
            type: 'object',
            properties: {}
        },

        execute: async (_args, root) => {

            const [
                unstaged,
                staged,
                status
            ] = await Promise.all([
                git(root, ['diff', '--numstat']),

                git(root, [
                    'diff',
                    '--cached',
                    '--numstat'
                ]),

                git(root, [
                    'status',
                    '--porcelain=v1',
                    '-z'
                ])
            ]);

            const parse = (value: string) =>
                value
                    .split('\n')
                    .filter(Boolean)
                    .map((line) => {
                        const [
                            added,
                            deleted,
                            file
                        ] = line.split('\t');

                        return {
                            file,
                            added:
                                added === '-'
                                    ? null
                                    : Number(added),
                            deleted:
                                deleted === '-'
                                    ? null
                                    : Number(deleted)
                        };
                    });

            const changes = parsePorcelain(status);

            return JSON.stringify({
                staged: parse(staged),
                unstaged: parse(unstaged),

                untracked: changes
                    .filter((x) => x.kind === 'untracked')
                    .map((x) => x.path),

                note:
                    'Untracked file contents are not included in Git numstat.'
            }, null, 2);
        }
    });

    // --------------------------------------------------
    // 4. Git File History
    // --------------------------------------------------

    registry.register({
        name: 'git_file_history',

        description:
            'Show recent commit history for a workspace-relative file path. Read-only.',

        schema: z.object({
            path: z.string().min(1).max(1024),
            limit: z.number().int().min(1).max(20).optional()
        }),

        jsonSchema: {
            type: 'object',
            required: ['path'],
            properties: {
                path: {
                    type: 'string'
                },
                limit: {
                    type: 'integer',
                    minimum: 1,
                    maximum: 20,
                    default: 8
                }
            }
        },

        execute: async ({ path: filePath, limit }, root) => {
            const safePath = validateWorkspaceRelativePath(
                root,
                filePath
            );

            const history = await git(root, [
                'log',
                `-${limit ?? 8}`,
                '--date=short',
                '--format=%h %ad %s',
                '--',
                safePath
            ]);

            return history ||
                'No Git history found for this path.';
        }
    });

    // --------------------------------------------------
    // 5. Git Checkpoint
    // --------------------------------------------------

    registry.register({
        name: 'git_create_checkpoint',

        description:
            'Create a named Git recovery reference for the current tracked working-tree state. Does not change HEAD, index or working files; untracked files are not captured.',

        schema: z.object({
            label: z.string().min(1).max(80)
        }),

        jsonSchema: {
            type: 'object',
            required: ['label'],
            properties: {
                label: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 80
                }
            }
        },

        execute: async ({ label }, root) => {

            const hash = await git(root, [
                'stash',
                'create',
                `agent-checkpoint: ${label}`
            ]);

            if (!hash) {
                return JSON.stringify({
                    created: false,

                    head: await git(
                        root,
                        ['rev-parse', 'HEAD']
                    ),

                    reason:
                        'No tracked working-tree changes; no new snapshot object was needed.',

                    untrackedCaptured: false
                });
            }

            const safeLabel = label
                .toLowerCase()
                .replace(/[^a-z0-9-]+/g, '-')
                .replace(/^-|-$/g, '')
                .slice(0, 32) || 'checkpoint';

            const ref =
                `refs/agent-checkpoints/${Date.now()}-${safeLabel}`;

            await git(root, [
                'update-ref',
                ref,
                hash
            ]);

            return JSON.stringify({
                created: true,
                ref,
                commit: hash,
                label,
                untrackedCaptured: false,

                note:
                    'Checkpoint reference created. It does not modify the working tree. Restore requires explicit review of the target paths; never reset or clean the repository automatically.'
            });
        }
    });
}
