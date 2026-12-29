import { OllamaClient } from '../ollamaClient';
import { SubagentRole } from './types';

export interface RouteDecision {
    mode: 'direct' | 'delegate';
    recommendedRole?: SubagentRole;
    reason: string;
}

const VALID_ROLES = new Set<SubagentRole>([
    'planner',
    'explorer',
    'coder',
    'reviewer',
    'tester',
    'debugger',
]);

export class AgentRouter {
    constructor(private readonly ollama?: OllamaClient) { }

    routeHeuristic(prompt: string): RouteDecision {
        const lower = prompt.toLowerCase();

        // 1. Planning / decomposition
        if (/\b(plan|roadmap|break down|decompose|architecture plan|steps to|design spec)\b/.test(lower)) {
            return { mode: 'delegate', recommendedRole: 'planner', reason: 'Task decomposition request' };
        }

        // 2. Review / audit / security
        if (/\b(review|audit|security|vulnerability|code quality|inspect diff)\b/.test(lower)) {
            return { mode: 'delegate', recommendedRole: 'reviewer', reason: 'Review/audit request' };
        }

        // 3. Debugging / stack traces / build & runtime errors
        if (/\b(debug|stack trace|traceback|error ts\d+|exception|segfault|failing test|fix crash|root cause)\b/.test(lower)) {
            return { mode: 'delegate', recommendedRole: 'debugger', reason: 'Error diagnosis/repair request' };
        }

        // 4. Testing / validation / coverage
        if (/\b(test|unit test|integration test|vitest|jest|pytest|coverage|verify behavior|assertion)\b/.test(lower)) {
            return { mode: 'delegate', recommendedRole: 'tester', reason: 'Test/validation request' };
        }

        // 5. Code implementation / edits
        if (/\b(implement|refactor|add feature|fix|edit|write|patch|migrate|update)\b/.test(lower)) {
            return { mode: 'delegate', recommendedRole: 'coder', reason: 'Code modification request' };
        }

        // 6. Discovery / repo analysis
        if (/\b(where is|map|trace|find all|architecture|how does|symbol|dependencies)\b/.test(lower)) {
            return { mode: 'delegate', recommendedRole: 'explorer', reason: 'Codebase discovery request' };
        }

        return { mode: 'direct', reason: 'Simple or conversational query' };
    }

    async routeWithModel(prompt: string, signal?: AbortSignal): Promise<RouteDecision> {
        const heuristic = this.routeHeuristic(prompt);
        if (!this.ollama || heuristic.mode === 'delegate') {
            return heuristic;
        }

        let raw = '';
        await this.ollama.chatStream(
            [
                {
                    role: 'system',
                    content: 'Classify routing as one word: direct, planner, explorer, coder, debugger, tester, or reviewer.',
                },
                { role: 'user', content: prompt },
            ],
            [],
            (t) => {
                raw += t;
            },
            { signal, timeoutMs: 60_000 }
        );

        const token = raw.trim().toLowerCase() as SubagentRole | 'direct';
        // if (token === 'explorer' || token === 'coder' || token === 'reviewer') {
        //     return { mode: 'delegate', recommendedRole: token, reason: 'LLM classifier' };
        // }

        if (token !== 'direct' && VALID_ROLES.has(token)) {
            return { mode: 'delegate', recommendedRole: token, reason: 'LLM classifier' };
        }

        return heuristic;
    }
}
