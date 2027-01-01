import { Ollama } from 'ollama';
import { AgentMessage, ToolCall } from './types';

const myCurrentModel = 'qwen3.5:4b';
export interface ChatRequestOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
    temperature?: number;
}

export class OllamaClient {
    private readonly host: string;
    private readonly model: string;
    private readonly contextLength: number;
    private callSequence = 0;

    constructor(
        model = myCurrentModel,
        host = 'http://127.0.0.1:11434',
        contextLength = 16384
    ) {
        this.host = normalizeHost(host);
        this.model = model.trim() || 'qwen3.5:4b';
        this.contextLength = clampInt(contextLength, 16384, 2048, 262144);
    }

    async generateFim(
        prefix: string,
        suffix: string,
        model = this.model,
        signal?: AbortSignal
    ): Promise<string | undefined> {
        const response = await fetch(`${this.host}/api/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                model,
                prompt: `<|fim_prefix|>${prefix}<|fim_suffix|>${suffix}<|fim_middle|>`,
                stream: false,
                options: { temperature: 0, num_predict: 160 },
            }),
            signal,
        });
        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(`Ollama FIM request failed (${response.status}): ${detail.slice(0, 300)}`);
        }
        const payload = await response.json() as { response?: unknown };
        return typeof payload.response === 'string' ? payload.response : undefined;
    }

    async chatStream(
        messages: AgentMessage[],
        tools: any[],
        onToken: (token: string) => void,
        requestOptions: ChatRequestOptions = {}
    ): Promise<{ content: string; toolCalls: ToolCall[] }> {
        const controller = new AbortController();
        // const timeoutMs = clampInt(
        //     requestOptions.timeoutMs ?? 180_000,
        //     180_000,
        //     1_000,
        //     3_600_000
        // );
        // const timer = setTimeout(() => controller.abort(new Error(`Ollama request timed out after ${timeoutMs}ms.`)), timeoutMs);
        const forwardAbort = () => controller.abort(requestOptions.signal?.reason ?? new Error('Execution cancelled.'));
        if (requestOptions.signal?.aborted) forwardAbort();
        else requestOptions.signal?.addEventListener('abort', forwardAbort, { once: true });

        let receivedOutput = false;
        // Ollama 0.6.x owns an internal stream AbortController. Wrap its fetch so our
        // per-request signal is combined with the SDK signal, including during connection setup.
        const requestClient = new Ollama({
            host: this.host,
            fetch: (input, init) => {
                const combined = new AbortController();
                forwardSignal(controller.signal, combined);
                if (init?.signal) forwardSignal(init.signal, combined);
                return fetch(input, { ...init, signal: combined.signal });
            },
        });
        try {
            const stream = await requestClient.chat({
                model: this.model,
                messages: messages as any,
                tools,
                stream: true,
                options: { temperature: requestOptions.temperature ?? 0, num_ctx: this.contextLength },
            }) as AsyncIterable<any>;
            if (controller.signal.aborted) throw controller.signal.reason ?? new Error('Ollama request aborted.');

            let fullContent = '';
            const toolCalls: ToolCall[] = [];

            for await (const chunk of stream) {
                if (controller.signal.aborted) {
                    throw controller.signal.reason ?? new Error('Ollama request aborted.');
                }
                if (chunk.message?.content) {
                    receivedOutput = true;
                    fullContent += chunk.message.content;
                    onToken(chunk.message.content);
                }
                if (chunk.message?.tool_calls) {
                    receivedOutput = true;
                    for (const tc of chunk.message.tool_calls) {
                        const name = tc.function?.name;
                        if (typeof name !== 'string' || !name.trim()) {
                            throw new Error('Ollama returned a tool call without a valid function name.');
                        }
                        const rawArgs = tc.function.arguments;
                        if (rawArgs !== undefined && (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
                            throw new Error(`Ollama returned invalid arguments for tool "${name}".`);
                        }
                        toolCalls.push({
                            id: `ollama_${Date.now()}_${++this.callSequence}`,
                            function: { name, arguments: (rawArgs ?? {}) as Record<string, any> },
                        });
                    }
                }
            }
            return { content: fullContent, toolCalls };
        } catch (error) {
            const wrapped = error instanceof Error ? error : new Error(String(error));
            (wrapped as Error & { retryable?: boolean }).retryable = !receivedOutput && !controller.signal.aborted;
            throw wrapped;
        } finally {
            // clearTimeout(timer);
            requestOptions.signal?.removeEventListener('abort', forwardAbort);
        }
    }
}

function normalizeHost(host: string): string {
    const value = host.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(value)) throw new Error('Ollama host must be an HTTP or HTTPS URL.');
    return value;
}

function clampInt(value: number, fallback: number, min: number, max: number): number {
    const n = Number.isFinite(value) ? Math.floor(value) : fallback;
    return Math.max(min, Math.min(max, n));
}

function forwardSignal(source: AbortSignal, target: AbortController): void {
    if (source.aborted) {
        target.abort(source.reason);
        return;
    }
    source.addEventListener('abort', () => target.abort(source.reason), { once: true });
}
