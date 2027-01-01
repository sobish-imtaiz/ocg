import { exec } from 'child_process';
import { promisify } from 'util';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';
import { describeCommand } from './commandPreview';

const execAsync = promisify(exec);
export type CommandApprover = (command: string) => Promise<boolean>;

function truncateOutput(text: string, maxChars = 8000): string {
    if (text.length <= maxChars) return text;
    const half = Math.floor(maxChars / 2);
    return `${text.slice(0, half)}\n\n... [truncated ${text.length - maxChars} chars] ...\n\n${text.slice(-half)}`;
}

export function registerTerminalTool(registry: ToolRegistry, requestApproval?: CommandApprover) {
    registry.register({
        name: 'run_terminal_command',
        description: 'Run a shell command in the workspace. Every command requires explicit user approval; this is not an OS sandbox.',
        schema: z.object({
            command: z.string().min(1).max(8000),
            timeout_ms: z.number().int().min(1000).max(120000).optional(),
        }),
        jsonSchema: {
            type: 'object',
            properties: {
                command: { type: 'string', description: 'Shell command to execute; requires explicit approval' },
                timeout_ms: { type: 'number', description: 'Timeout in milliseconds (default 30000)' },
            },
            required: ['command'],
        },
        execute: async ({ command, timeout_ms }, root) => {
            const trimmed = command.trim();
            if (!trimmed || trimmed.includes('\0')) return 'Error: Empty or invalid shell command.';
            // Prefix allowlists are unsafe for shell strings (e.g. "ls; rm -rf ...").
            // No command is auto-approved: even read-only commands can invoke scripts/hooks.
            if (!requestApproval) return 'Error: Terminal execution is disabled because no approval handler is configured.';
            let approved = false;
            try {
                approved = await requestApproval(await describeCommand(trimmed, root));
            } catch (error) {
                return `Error: Approval request failed: ${error instanceof Error ? error.message : String(error)}`;
            }
            if (!approved) return 'Error: User rejected terminal command execution.';

            try {
                const { stdout, stderr } = await execAsync(trimmed, {
                    cwd: root,
                    timeout: timeout_ms ?? 30000,
                    maxBuffer: 4 * 1024 * 1024,
                    killSignal: 'SIGTERM',
                    windowsHide: true,
                });
                const combined = [stdout, stderr].filter(Boolean).join('\n--- STDERR ---\n');
                return truncateOutput(combined || '(Command succeeded with no output)');
            } catch (error) {
                const err = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string; code?: number | string; killed?: boolean };
                const output = [err.stdout, err.stderr, err.message].filter(Boolean).join('\n');
                const reason = err.killed ? ' (process was terminated, usually due to timeout)' : '';
                return `Error: Command failed${reason} (exit ${err.code ?? 'unknown'}):\n${truncateOutput(output)}`;
            }
        },
    });
}
