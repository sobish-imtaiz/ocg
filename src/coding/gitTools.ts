import { execFile } from 'child_process';
import { promisify } from 'util';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';

const execFileAsync = promisify(execFile);

async function runGit(root: string, args: string[]): Promise<string> {
    const { stdout, stderr } = await execFileAsync('git', args, { cwd: root });
    return [stdout, stderr].filter(Boolean).join('\n').trim();
}

export class GitCheckpointManager {
    constructor(private readonly workspaceRoot: string) { }

    async createCheckpoint(label: string): Promise<string> {
        // Creates a dangling commit object representing the working tree without altering HEAD or index
        const hash = await runGit(this.workspaceRoot, ['stash', 'create', `agent-checkpoint: ${label}`]);
        if (!hash) {
            return await runGit(this.workspaceRoot, ['rev-parse', 'HEAD']);
        }
        const safeTag = `refs/agent-checkpoints/${Date.now()}`;
        await runGit(this.workspaceRoot, ['update-ref', safeTag, hash]);
        return hash;
    }

    async restoreCheckpoint(commitOrStashHash: string): Promise<void> {
        await runGit(this.workspaceRoot, ['checkout', commitOrStashHash, '--', '.']);
    }
}

export function registerGitTools(registry: ToolRegistry) {
    registry.register({
        name: 'git_status',
        description: 'Show short git status and current branch.',
        schema: z.object({}),
        jsonSchema: { type: 'object', properties: {} },
        execute: async (_args, root) => {
            try {
                return await runGit(root, ['status', '--short', '--branch']);
            } catch (err: any) {
                return `Error: ${err?.message || String(err)}`;
            }
        },
    });

    registry.register({
        name: 'git_diff',
        description: 'Inspect unstaged or staged git diff for a specific file or the whole repository.',
        schema: z.object({
            path: z.string().optional(),
            staged: z.boolean().optional(),
        }),
        jsonSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Optional relative file path' },
                staged: { type: 'boolean', description: 'Inspect staged changes instead of unstaged' },
            },
        },
        execute: async ({ path: filePath, staged }, root) => {
            try {
                const args = ['diff'];
                if (staged) args.push('--staged');
                if (filePath) args.push('--', filePath);
                const diff = await runGit(root, args);
                return diff || 'No diff.';
            } catch (err: any) {
                return `Error: ${err?.message || String(err)}`;
            }
        },
    });
}