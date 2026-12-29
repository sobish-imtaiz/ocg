import { OllamaClient } from './ollamaClient';
import { ToolRegistry } from './toolRegistry';
import { AgentEvent, AgentMessage } from './types';
import { ExecutionLoop } from './runtime/executionLoop';
import { RuntimeOptions } from './runtime/types';

export class AgentRuntime {
    private messages: AgentMessage[] = [];
    private activeController?: AbortController;

    constructor(
        private readonly ollama: OllamaClient,
        private readonly registry: ToolRegistry,
        private readonly workspaceRoot: string,
        systemPrompt = 'You are an expert autonomous coding agent. Use the provided tools to inspect, search, and modify files in the workspace.'
    ) {
        this.messages.push({ role: 'system', content: systemPrompt });
    }

    cancel(reason = 'Cancelled by user.'): void {
        this.activeController?.abort(new Error(reason));
    }

    reset(systemPrompt?: string): void {
        this.cancel('Conversation reset.');
        this.messages = systemPrompt ? [{ role: 'system', content: systemPrompt }] : [];
    }

    async run(
        userPrompt: string,
        onEvent: (event: AgentEvent | any) => void,
        maxIterations = 12,
        options: RuntimeOptions = {}
    ): Promise<string> {
        if (this.activeController) throw new Error('This agent runtime is already executing.');
        if (!userPrompt.trim()) throw new Error('Prompt cannot be empty.');

        const controller = new AbortController();
        this.activeController = controller;
        const externalSignal = options.signal;
        const relayAbort = () => controller.abort(externalSignal?.reason ?? new Error('Execution cancelled.'));
        if (externalSignal?.aborted) relayAbort();
        else externalSignal?.addEventListener('abort', relayAbort, { once: true });

        this.messages.push({ role: 'user', content: userPrompt });
        try {
            const result = await new ExecutionLoop({
                model: this.ollama,
                tools: this.registry,
                workspaceRoot: this.workspaceRoot,
                messages: this.messages,
                options: { ...options, signal: controller.signal, maxIterations },
                onEvent,
            }).run();
            return result.content;
        } finally {
            externalSignal?.removeEventListener('abort', relayAbort);
            if (this.activeController === controller) this.activeController = undefined;
        }
    }
}
