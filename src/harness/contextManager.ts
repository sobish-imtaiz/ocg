import { AgentMessage } from '../types';
import { ExecutionPlan } from './types';

export class ContextManager {
    constructor(private readonly maxEstimatedTokens = 12000) { }

    estimateTokens(messages: AgentMessage[]): number {
        const chars = messages.reduce((sum, m) => {
            const toolChars = m.tool_calls ? JSON.stringify(m.tool_calls).length : 0;
            return sum + (m.content?.length ?? 0) + toolChars;
        }, 0);
        return Math.ceil(chars / 4);
    }

    buildWindow(
        baseSystemPrompt: string,
        plan: ExecutionPlan,
        activeStepId: string,
        history: AgentMessage[]
    ): AgentMessage[] {
        const planSummary = plan.steps
            .map((s) => {
                const marker = s.id === activeStepId ? '>>>' : '   ';
                return `${marker} [${s.status}] ${s.id}: ${s.title}`;
            })
            .join('\n');

        const systemMessage: AgentMessage = {
            role: 'system',
            content: `${baseSystemPrompt}\n\nActive Plan:\n${planSummary}`,
        };

        // Keep the newest messages first, then reverse back to chronological order.
        const selected: AgentMessage[] = [];
        let budget = this.maxEstimatedTokens - this.estimateTokens([systemMessage]);

        for (let i = history.length - 1; i >= 0; i--) {
            const msg = history[i];
            const cost = this.estimateTokens([msg]);
            if (cost > budget && selected.length > 0) break;
            selected.push(msg);
            budget -= cost;
        }

        selected.reverse();

        // Drop a leading orphaned `tool` message if pruning cut right after its `assistant` call.
        while (selected.length > 0 && selected[0].role === 'tool') {
            selected.shift();
        }

        return [systemMessage, ...selected];
    }
}