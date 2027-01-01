import { execFile } from 'child_process';
import { promisify } from 'util';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';
import { SubagentRole } from '../agents/types';
import { resolveWorkspacePath } from '../security/workspacePaths';

const execFileAsync = promisify(execFile);

export function registerPythonTool(
    registry: ToolRegistry,
    requestApproval?: (command: string) => Promise<boolean>
) {
    registry.register({
        name: 'run_python_tool',
        description: 'Execute an inline Python 3 script or a workspace-relative .py file. Every execution requires explicit user approval.',
        schema: z.object({
            code: z.string().max(100_000).optional(),
            script_path: z.string().min(1).optional(),
            args: z.array(z.string().max(4000)).max(100).optional(),
        }).refine((value) => Number(Boolean(value.code)) + Number(Boolean(value.script_path)) === 1,
            'Provide exactly one of code or script_path.'),
        jsonSchema: {
            type: 'object',
            properties: {
                code: { type: 'string', description: 'Inline Python code executed via python3 -c' },
                script_path: { type: 'string', description: 'Workspace-relative path to a .py script' },
                args: { type: 'array', items: { type: 'string' }, description: 'Optional CLI arguments' },
            },
        },
        execute: async ({ code, script_path, args = [] }, workspaceRoot) => {
            if (!requestApproval) return 'Error: Python execution is disabled because no approval handler is configured.';
            let resolvedScript: string | undefined;
            if (script_path) {
                resolvedScript = await resolveWorkspacePath(workspaceRoot, script_path);
                if (!resolvedScript.toLowerCase().endsWith('.py')) return 'Error: Only .py script files are allowed.';
            }
            // Show everything that will run: approving a truncated script is not informed consent.
            const argList = args.map((arg) => JSON.stringify(arg)).join(' ');
            const preview = code !== undefined
                ? `python3 -c (inline script${argList ? `, args: ${argList}` : ''}):\n${code}`
                : `python3 ${JSON.stringify(script_path)} ${argList}`;
            let approved = false;
            try { approved = await requestApproval(preview); }
            catch (error) { return `Error: Approval request failed: ${error instanceof Error ? error.message : String(error)}`; }
            if (!approved) return 'Error: User denied Python execution.';

            const cmdArgs = code !== undefined ? ['-c', code, ...args] : [resolvedScript!, ...args];
            try {
                const { stdout, stderr } = await execFileAsync('python3', cmdArgs, {
                    cwd: workspaceRoot,
                    timeout: 30_000,
                    maxBuffer: 1024 * 1024,
                    windowsHide: true,
                });
                return [stdout, stderr].filter(Boolean).join('\n').trim() || 'Python script exited 0 with no output.';
            } catch (error) {
                const err = error as NodeJS.ErrnoException & { stderr?: string };
                return `Error: Python execution failed: ${err.stderr || err.message || String(error)}`;
            }
        },
    });
}

export class ToolExecutor {
    constructor(private readonly registry: ToolRegistry) { }

    async executeForRole(
        role: SubagentRole,
        allowedTools: ReadonlySet<string>,
        name: string,
        args: Record<string, any>,
        workspaceRoot: string,
        timeoutMs = 45_000
    ): Promise<string> {
        if (!allowedTools.has(name)) return `Error: Tool "${name}" is not allowed for subagent role "${role}".`;
        let timeout: NodeJS.Timeout | undefined;
        try {
            return await Promise.race([
                this.registry.execute(name, args, workspaceRoot),
                new Promise<string>((_, reject) => {
                    timeout = setTimeout(() => reject(new Error(`Tool "${name}" timed out after ${timeoutMs}ms`)), timeoutMs);
                }),
            ]);
        } finally {
            if (timeout) clearTimeout(timeout);
        }
    }
}
