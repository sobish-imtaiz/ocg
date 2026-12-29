import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';
import { AgentEvent, AgentMessage } from '../types';

export interface DebugLoopResult {
    passed: boolean;
    cycles: number;
    lastOutput: string;
}

export class DebugLoop {
    constructor(
        private readonly ollama: OllamaClient,
        private readonly registry: ToolRegistry,
        private readonly workspaceRoot: string
    ) { }

    async runUntilGreen(
        verifyCommand: string,
        onEvent: (event: AgentEvent) => void,
        maxCycles = 4,
        signal?: AbortSignal
    ): Promise<DebugLoopResult> {
        const tools = this.registry.getOllamaTools();
        let lastOutput = '';

        for (let cycle = 1; cycle <= maxCycles; cycle++) {
            if (signal?.aborted) throw signal.reason ?? new Error('Execution cancelled.');
            onEvent({
                type: 'tool_start',
                name: 'run_terminal_command',
                args: { command: verifyCommand, cycle },
            });

            const output = await this.registry.execute(
                'run_terminal_command',
                { command: verifyCommand },
                this.workspaceRoot
            );
            lastOutput = output;
            onEvent({ type: 'tool_end', name: 'run_terminal_command', result: output });

            const failed =
                output.startsWith('Error: Command failed') ||
                /\berror TS\d+\b/i.test(output) ||
                /\bFAIL\b/.test(output);

            if (!failed) {
                return { passed: true, cycles: cycle, lastOutput: output };
            }

            const messages: AgentMessage[] = [
                {
                    role: 'system',
                    content:
                        'You are an autonomous debugger. Inspect only the files needed, apply minimal edits, and fix the diagnostics below.',
                },
                {
                    role: 'user',
                    content: `Verification command "${verifyCommand}" failed (cycle ${cycle}/${maxCycles}):\n\n${output}`,
                },
            ];

            for (let iter = 0; iter < 6; iter++) {
                if (signal?.aborted) throw signal.reason ?? new Error('Execution cancelled.');
                const { content, toolCalls } = await this.ollama.chatStream(
                    messages,
                    tools,
                    (token) => onEvent({ type: 'token', text: token }),
                    { signal, timeoutMs: 180_000 }
                );

                messages.push({
                    role: 'assistant',
                    content,
                    tool_calls: toolCalls.length ? toolCalls : undefined,
                });

                if (toolCalls.length === 0) break;

                for (const call of toolCalls) {
                    if (signal?.aborted) throw signal.reason ?? new Error('Execution cancelled.');
                    const { name, arguments: args } = call.function;
                    onEvent({ type: 'tool_start', name, args });
                    const result = await this.registry.execute(name, args, this.workspaceRoot);
                    onEvent({ type: 'tool_end', name, result });
                    messages.push({ role: 'tool', content: result, tool_name: name });
                }
            }
        }

        return { passed: false, cycles: maxCycles, lastOutput };
    }
}
