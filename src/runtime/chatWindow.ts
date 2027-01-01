import { AgentMessage } from '../types';

const OLD_RESULT_CHARS = 1000;

const size = (message: AgentMessage) =>
    message.content.length + (message.tool_calls ? JSON.stringify(message.tool_calls).length : 0);
const total = (messages: AgentMessage[]) => messages.reduce((sum, message) => sum + size(message), 0);

function shorten(message: AgentMessage, limit: number): AgentMessage {
    if (message.role !== 'tool' || message.content.length <= limit) return message;
    return { ...message, content: `${message.content.slice(0, Math.max(0, limit))}\n[output trimmed to save context]` };
}

/**
 * Fit a conversation into the model's context. The system prompt and the current request
 * are always kept; older exchanges are shortened, then dropped whole, oldest first.
 * The input is not modified, so the stored history stays complete.
 */
export function fitToContext(messages: AgentMessage[], maxTokens: number): AgentMessage[] {
    const system = messages[0]?.role === 'system' ? [messages[0]] : [];
    const turns: AgentMessage[][] = [];
    for (const message of messages.slice(system.length)) {
        if (message.role === 'user' || turns.length === 0) turns.push([]);
        turns[turns.length - 1].push(message);
    }

    // Roughly four characters per token.
    let budget = maxTokens * 4 - total(system);
    const current = [...(turns.pop() ?? [])];
    for (let i = 0; i < current.length && total(current) > budget; i++) {
        // The newest result is what the model is about to read, so it goes last.
        const newest = i === current.length - 1;
        const room = newest ? budget - total(current.slice(0, i)) : OLD_RESULT_CHARS;
        current[i] = shorten(current[i], room);
    }
    budget -= total(current);

    const kept: AgentMessage[] = [];
    for (let i = turns.length - 1; i >= 0; i--) {
        const turn = turns[i].map((message) => shorten(message, OLD_RESULT_CHARS));
        budget -= total(turn);
        if (budget < 0) break;
        kept.unshift(...turn);
    }
    return [...system, ...kept, ...current];
}
