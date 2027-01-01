import { execFile } from 'child_process';
import { promisify } from 'util';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';
import { SAFE_GIT_ARGS, workingDiff } from './workingTree';

const execFileAsync = promisify(execFile);
async function runGit(root: string, args: string[]): Promise<string> {
    const { stdout, stderr } = await execFileAsync('git', [...SAFE_GIT_ARGS, ...args], { cwd: root });
    return [stdout, stderr].filter(Boolean).join('\n').trim();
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
        description: 'Inspect unstaged or staged git diff for a specific file or the whole repository. Set all=true for every change since HEAD, including new files.',
        schema: z.object({
            path: z.string().optional(),
            staged: z.boolean().optional(),
            all: z.boolean().optional(),
        }),
        jsonSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Optional relative file path' },
                staged: { type: 'boolean', description: 'Inspect staged changes instead of unstaged' },
                all: { type: 'boolean', description: 'All changes since HEAD, including staged and untracked files' },
            },
        },
        execute: async ({ path: filePath, staged, all }, root) => {
            try {
                if (all) return (await workingDiff(root)) || 'No diff.';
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