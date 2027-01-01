import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';
import { AgentEvent, AgentMessage } from '../types';
import { parseTestResult, isApprovalRefused } from './testResultParser';

export interface DebugLoopResult {
    passed: boolean;
    cycles: number;
    lastOutput: string;
    blocked?: boolean;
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
        maxCycles = 2,
        signal?: AbortSignal
    ): Promise<DebugLoopResult> {
        const tools = this.registry.getOllamaTools();
        const cycleLimit = Math.max(0, Math.min(2, Math.floor(maxCycles)));
        let lastOutput = '';

        // One more verification than repairs, so the last repair is checked too.
        for (let cycle = 1; cycle <= cycleLimit + 1; cycle++) {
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

            const rejected = isApprovalRefused(output);
            if (rejected) return { passed: false, cycles: Math.min(cycle, cycleLimit), lastOutput, blocked: true };
            const parsed = parseTestResult(output);

            if (parsed.passed) {
                return { passed: true, cycles: Math.min(cycle, cycleLimit), lastOutput: output };
            }
            if (cycle > cycleLimit) {
                break;
            }

            const messages: AgentMessage[] = [
                {
                    role: 'system',
                    content:
                        'You are an autonomous debugger. Inspect only the files needed, apply minimal edits, and fix the diagnostics below.',
                },
                {
                    role: 'user',
                    content: `Verification command "${verifyCommand}" failed (cycle ${cycle}/${cycleLimit}). Parsed failures: ${JSON.stringify(parsed.failures.slice(0, 20))}\n\n${output}`, 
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
                    if (isApprovalRefused(result)) {
                        return { passed: false, cycles: cycle, lastOutput: result, blocked: true };
                    }
                    messages.push({ role: 'tool', content: result, tool_name: name });
                }
            }
        }

        return { passed: false, cycles: cycleLimit, lastOutput };
    }
}
