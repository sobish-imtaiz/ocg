import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';
import { AgentEvent, AgentMessage } from '../types';
import { DebugLoop, DebugLoopResult } from './debugLoop';
import { parseTestResult } from './testResultParser';

export interface TddResult {
    redConfirmed: boolean;
    debugResult: DebugLoopResult;
    blocked?: boolean;
}

export class TddRunner {
    private readonly debugLoop: DebugLoop;

    constructor(
        private readonly ollama: OllamaClient,
        private readonly registry: ToolRegistry,
        private readonly workspaceRoot: string
    ) {
        this.debugLoop = new DebugLoop(ollama, registry, workspaceRoot);
    }

    async runFeature(
        spec: string,
        testCommand: string,
        onEvent: (event: AgentEvent) => void
    ): Promise<TddResult> {
        const tools = this.registry.getOllamaTools();

        // 1. RED: Write or update tests before implementation
        const testMessages: AgentMessage[] = [
            {
                role: 'system',
                content:
                    'Write thorough unit tests for the specification first. Do not implement production code yet unless required for imports.',
            },
            { role: 'user', content: `Specification:\n${spec}` },
        ];

        await this.runAgentPass(testMessages, tools, onEvent, 5);

        const redOutput = await this.registry.execute(
            'run_terminal_command',
            { command: testCommand },
            this.workspaceRoot
        );
        const rejected = /user rejected terminal command|approval request failed|disabled because no approval handler/i.test(redOutput);
        if (rejected) return { redConfirmed: false, blocked: true, debugResult: { passed: false, cycles: 0, lastOutput: redOutput, blocked: true } };
        const redConfirmed = !parseTestResult(redOutput).passed;
        if (!redConfirmed) {
            return { redConfirmed: false, debugResult: { passed: false, cycles: 1, lastOutput: 'RED phase was not confirmed: the new tests did not fail before implementation.' } };
        }

        // 2. GREEN: Implement the feature to satisfy the new tests
        const implMessages: AgentMessage[] = [
            {
                role: 'system',
                content:
                    'Implement the minimal production code needed to make the failing tests pass.',
            },
            {
                role: 'user',
                content: `Specification:\n${spec}\n\nInitial test failure output:\n${redOutput.slice(0, 2000)}`,
            },
        ];

        await this.runAgentPass(implMessages, tools, onEvent, 8);

        // 3. LOOP UNTIL GREEN
        const debugResult = await this.debugLoop.runUntilGreen(testCommand, onEvent, 2);
        return { redConfirmed, debugResult };
    }

    private async runAgentPass(
        messages: AgentMessage[],
        tools: any[],
        onEvent: (event: AgentEvent) => void,
        maxIterations: number
    ) {
        for (let i = 0; i < maxIterations; i++) {
            const { content, toolCalls } = await this.ollama.chatStream(
                messages,
                tools,
                (token) => onEvent({ type: 'token', text: token })
            );

            messages.push({
                role: 'assistant',
                content,
                tool_calls: toolCalls.length ? toolCalls : undefined,
            });

            if (toolCalls.length === 0) break;

            for (const call of toolCalls) {
                const { name, arguments: args } = call.function;
                onEvent({ type: 'tool_start', name, args });
                const result = await this.registry.execute(name, args, this.workspaceRoot);
                onEvent({ type: 'tool_end', name, result });
                messages.push({ role: 'tool', content: result, tool_name: name });
            }
        }
    }
}
