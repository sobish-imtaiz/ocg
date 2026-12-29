import { AgentMessage, ToolCall } from '../types';
import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';
import { RuntimeOptions, RuntimeResult, RuntimeStats, RuntimeEvent, throwIfAborted, asErrorMessage, isAbortError } from './types';

export interface ExecutionLoopConfig {
    model: OllamaClient;
    tools: ToolRegistry;
    workspaceRoot: string;
    messages: AgentMessage[];
    options?: RuntimeOptions;
    onEvent: (event: RuntimeEvent) => void;
    toolDefinitions?: any[];
    executeTool?: (name: string, args: Record<string, any>) => Promise<string>;
    prepareMessages?: (messages: AgentMessage[]) => AgentMessage[];
    onToolExecuted?: (name: string, args: Record<string, any>) => void;
}

/** Shared deterministic model/tool loop used by direct execution and specialist agents. */
export class ExecutionLoop {
    constructor(private readonly config: ExecutionLoopConfig) {}

    async run(): Promise<RuntimeResult> {
        const { model, tools, workspaceRoot, messages, onEvent } = this.config;
        const toolDefinitions = this.config.toolDefinitions ?? tools.getOllamaTools();
        const executeTool = this.config.executeTool ?? ((name: string, args: Record<string, any>) => tools.execute(name, args, workspaceRoot));
        const options = this.config.options ?? {};
        const maxIterations = clampInt(options.maxIterations, 12, 1, 200);
        const maxToolCalls = clampInt(options.maxToolCalls, 50, 1, 500);
        const timeoutMs = clampInt(options.timeoutMs, 15 * 60_000, 1_000, 60 * 60_000);
        const maxRetries = clampInt(options.maxRetries, 2, 0, 5);
        const requestTimeoutMs = clampInt(options.requestTimeoutMs, 180_000, 1_000, 900_000);
        const retryBaseDelayMs = clampInt(options.retryBaseDelayMs, 750, 100, 10_000);
        const startedAt = Date.now();
        const deadline = startedAt + timeoutMs;
        let iterations = 0;
        let toolCalls = 0;
        let modelRequests = 0;
        let finalContent = '';

        onEvent({ type: 'runtime_start', startedAt });

        try {
            for (let iteration = 1; iteration <= maxIterations; iteration++) {
                throwIfAborted(options.signal);
                if (Date.now() >= deadline) {
                    onEvent({ type: 'runtime_budget', budget: 'timeout' });
                    throw new Error(`Execution timed out after ${timeoutMs}ms.`);
                }
                iterations = iteration;
                onEvent({ type: 'runtime_iteration', iteration, maxIterations });

                const requestMessages = this.config.prepareMessages?.(messages) ?? messages;
                const response = await this.requestWithRetry(requestMessages, toolDefinitions, {
                    signal: options.signal,
                    timeoutMs: Math.max(1, Math.min(requestTimeoutMs, deadline - Date.now())),
                    temperature: options.temperature,
                    deadline,
                    maxRetries,
                    retryBaseDelayMs,
                    onRequest: () => { modelRequests++; },
                    onRetry: (attempt, error) => onEvent({
                        type: 'runtime_retry', attempt, maxRetries, error,
                    }),
                    onToken: (text) => onEvent({ type: 'token', text }),
                });

                finalContent = response.content;
                messages.push({
                    role: 'assistant',
                    content: response.content,
                    tool_calls: response.toolCalls.length ? response.toolCalls : undefined,
                });

                if (response.toolCalls.length === 0) {
                    if (!finalContent.trim()) throw new Error('Ollama returned an empty final response.');
                    onEvent({ type: 'done', finalResponse: finalContent });
                    return { content: finalContent, stats: this.stats(iterations, toolCalls, modelRequests, startedAt) };
                }

                // Check the whole batch before executing any member. Never partially run a batch
                // that exceeds the configured tool-call budget.
                if (toolCalls + response.toolCalls.length > maxToolCalls) {
                    const reason = `Not executed: tool-call budget (${maxToolCalls}) would be exceeded.`;
                    for (const call of response.toolCalls) {
                        messages.push({ role: 'tool', content: reason, tool_name: call.function.name });
                    }
                    onEvent({ type: 'runtime_budget', budget: 'tool_calls' });
                    throw new Error(`Maximum tool-call budget exceeded (${maxToolCalls}). No calls from the oversized batch were executed.`);
                }

                for (let callIndex = 0; callIndex < response.toolCalls.length; callIndex++) {
                    const call = response.toolCalls[callIndex];
                    try {
                        throwIfAborted(options.signal);
                        if (Date.now() >= deadline) {
                            onEvent({ type: 'runtime_budget', budget: 'timeout' });
                            throw new Error(`Execution timed out after ${timeoutMs}ms.`);
                        }
                        toolCalls++;
                        const name = call.function.name;
                        const args = call.function.arguments;
                        onEvent({ type: 'tool_start', name, args });
                        const result = await executeTool(name, args);
                        this.config.onToolExecuted?.(name, args);
                        onEvent({ type: 'tool_end', name, result });
                        messages.push({ role: 'tool', content: result, tool_name: name });
                    } catch (error) {
                        // Ollama expects a result message for every tool call in an assistant batch.
                        // Record skipped calls so a resumed conversation remains protocol-valid.
                        for (const pending of response.toolCalls.slice(callIndex)) {
                            messages.push({
                                role: 'tool',
                                content: `Not executed: ${asErrorMessage(error)}`,
                                tool_name: pending.function.name,
                            });
                        }
                        throw error;
                    }
                }
            }

            onEvent({ type: 'runtime_budget', budget: 'iterations' });
            throw new Error(`Stopped after reaching the iteration budget (${maxIterations}).`);
        } catch (error) {
            if (isAbortError(error, options.signal)) {
                const reason = asErrorMessage(error);
                onEvent({ type: 'runtime_cancelled', reason });
                onEvent({ type: 'error', message: reason });
                throw error;
            }
            onEvent({ type: 'error', message: asErrorMessage(error) });
            throw error;
        }
    }

    private async requestWithRetry(
        messages: AgentMessage[],
        tools: any[],
        config: {
            signal?: AbortSignal; timeoutMs: number; deadline: number; maxRetries: number; retryBaseDelayMs: number; temperature?: number;
            onRequest: () => void; onRetry: (attempt: number, error: string) => void;
            onToken: (token: string) => void;
        }
    ): Promise<{ content: string; toolCalls: ToolCall[] }> {
        let lastError: unknown;
        for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
            throwIfAborted(config.signal);
            config.onRequest();
            try {
                const remainingMs = config.deadline - Date.now();
                if (remainingMs <= 0) throw new Error('Execution deadline reached before model request.');
                return await this.config.model.chatStream(messages, tools, config.onToken, {
                    signal: config.signal,
                    timeoutMs: Math.max(1, Math.min(config.timeoutMs, remainingMs)),
                    temperature: config.temperature,
                });
            } catch (error) {
                lastError = error;
                if (isAbortError(error, config.signal) || (error as Error & { retryable?: boolean })?.retryable === false || attempt >= config.maxRetries) throw error;
                const message = asErrorMessage(error);
                config.onRetry(attempt + 1, message);
                await delay(Math.min(config.retryBaseDelayMs * (2 ** attempt), 8_000), config.signal);
            }
        }
        throw lastError instanceof Error ? lastError : new Error(asErrorMessage(lastError));
    }

    private stats(iterations: number, toolCalls: number, modelRequests: number, startedAt: number): RuntimeStats {
        return { iterations, toolCalls, modelRequests, startedAt, finishedAt: Date.now() };
    }
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
    const n = Number.isFinite(value) ? Math.floor(value!) : fallback;
    return Math.max(min, Math.min(max, n));
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason ?? new Error('Execution cancelled.'));
        const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
        const onAbort = () => { clearTimeout(timer); cleanup(); reject(signal?.reason ?? new Error('Execution cancelled.')); };
        const cleanup = () => signal?.removeEventListener('abort', onAbort);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}
