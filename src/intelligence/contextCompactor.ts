import { OllamaClient } from '../ollamaClient';
import { AgentMessage } from '../types';
import { ContextManager } from '../harness/contextManager';

export class ContextCompactor {
    private readonly context: ContextManager;

    constructor(
        private readonly ollama: OllamaClient,
        private readonly numCtx = 16384,
        private readonly triggerRatio = 0.75
    ) {
        this.context = new ContextManager(numCtx);
    }

    shouldCompact(messages: AgentMessage[]): boolean {
        const est = this.context.estimateTokens(messages);
        return est >= Math.floor(this.numCtx * this.triggerRatio);
    }

    async compact(
        messages: AgentMessage[],
        activeFiles: string[] = [],
        keepRecentCount = 6,
        signal?: AbortSignal
    ): Promise<AgentMessage[]> {
        if (messages.length <= keepRecentCount + 1) {
            return messages;
        }

        const systemMsg = messages[0]?.role === 'system' ? messages[0] : null;
        const body = systemMsg ? messages.slice(1) : messages;

        let splitIdx = Math.max(0, body.length - keepRecentCount);
        // Avoid splitting inside an assistant tool_calls -> tool turn
        while (splitIdx > 0 && body[splitIdx]?.role === 'tool') {
            splitIdx--;
        }

        const older = body.slice(0, splitIdx);
        const recent = body.slice(splitIdx);
        if (older.length === 0) return messages;

        const transcript = older
            .map((m) => `[${m.role}${m.tool_name ? `:${m.tool_name}` : ''}] ${m.content.slice(0, 1200)}`)
            .join('\n');

        let summary = '';
        await this.ollama.chatStream(
            [
                {
                    role: 'system',
                    content:
                        'Compress the coding agent transcript into concise bullet points: completed actions, decisions, errors resolved, and open blockers. Omit raw logs.',
                },
                {
                    role: 'user',
                    content: `Active files: ${activeFiles.join(', ') || 'none'}\n\nTranscript:\n${transcript}`,
                },
            ],
            [],
            (token) => {
                summary += token;
            },
            { signal, timeoutMs: 180_000 }
        );

        const compactedBlock: AgentMessage = {
            role: 'assistant',
            content: `<compacted_history>\n${summary.trim()}\n</compacted_history>`,
        };

        return systemMsg ? [systemMsg, compactedBlock, ...recent] : [compactedBlock, ...recent];
    }
}
