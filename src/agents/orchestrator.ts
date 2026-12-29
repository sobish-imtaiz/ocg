import { z } from 'zod';
import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';
import { AgentEvent, AgentMessage } from '../types';
import { AgentRouter } from './router';
import { PlannerAgent, CoderAgent, ExplorerAgent, ReviewerAgent, DebuggerAgent, TesterAgent } from './specializedAgents';
import { DelegationResult, SubagentEvent, SubagentRole } from './types';
import { BaseAgent } from './baseAgent';
import { ExecutionLoop } from '../runtime/executionLoop';
import { RuntimeOptions } from '../runtime/types';

export class SubagentOrchestrator {
    private readonly agents: Record<SubagentRole, BaseAgent>;
    private readonly router: AgentRouter;
    private activeSignal?: AbortSignal;

    constructor(
        private readonly ollama: OllamaClient,
        private readonly registry: ToolRegistry,
        private readonly workspaceRoot: string,
        private readonly onEvent: (event: SubagentEvent) => void,
        private readonly signal?: AbortSignal
    ) {
        this.agents = {
            planner: new PlannerAgent(ollama, registry, workspaceRoot),
            coder: new CoderAgent(ollama, registry, workspaceRoot),
            explorer: new ExplorerAgent(ollama, registry, workspaceRoot),
            reviewer: new ReviewerAgent(ollama, registry, workspaceRoot),
            debugger: new DebuggerAgent(ollama, registry, workspaceRoot),
            tester: new TesterAgent(ollama, registry, workspaceRoot),
        };
        this.router = new AgentRouter(ollama);
        this.registerDelegationTool();
    }

    private registerDelegationTool() {
        this.registry.register({
            name: 'delegate_task',
            description:
                'Delegate a focused subtask to an isolated subagent (explorer, coder, or reviewer) and receive a compact summary.',
            schema: z.object({
                role: z.enum(['explorer', 'coder', 'reviewer']),
                instructions: z.string(),
                context_files: z.array(z.string()).optional(),
            }),
            jsonSchema: {
                type: 'object',
                properties: {
                    role: { type: 'string', enum: ['explorer', 'coder', 'reviewer'] },
                    instructions: { type: 'string', description: 'Clear scoped task for the subagent' },
                    context_files: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'Optional workspace-relative paths to inspect first',
                    },
                },
                required: ['role', 'instructions'],
            },
            execute: async ({ role, instructions, context_files }, _root) => {
                const result = await this.delegate(role, instructions, context_files ?? [], { signal: this.activeSignal ?? this.signal });
                return this.aggregateResult(result);
            },
        });
    }

    async delegate(
        role: SubagentRole,
        instructions: string,
        contextFiles: string[] = [],
        options: RuntimeOptions = {}
    ): Promise<DelegationResult> {
        this.onEvent({ type: 'subagent_start', role, instructions });

        const subEventForwarder = (event: AgentEvent) => {
            if (event.type === 'tool_start' || event.type === 'tool_end') {
                this.onEvent({
                    ...event,
                    name: `[${role}] ${event.name}`,
                });
            }
        };

        const result = await this.agents[role].execute(
            instructions,
            contextFiles,
            subEventForwarder,
            { ...options, signal: options.signal ?? this.signal }
        );

        this.onEvent({ type: 'subagent_end', role, result });
        return result;
    }

    private aggregateResult(result: DelegationResult): string {
        const filesLine = result.touchedFiles.length
            ? `Modified files: ${result.touchedFiles.join(', ')}`
            : 'Modified files: none';
        return [
            `Subagent (${result.role}) status: ${result.success ? 'SUCCESS' : 'PARTIAL'}`,
            filesLine,
            `Summary:\n${result.summary}`,
        ].join('\n');
    }

    async runOrchestrator(goal: string, maxIterations = 10, options: RuntimeOptions = {}): Promise<string> {
        const signal = options.signal ?? this.signal;
        const route = await this.router.routeWithModel(goal, signal);
        const messages: AgentMessage[] = [
            {
                role: 'system',
                content: 'You are the lead engineering orchestrator. Use delegate_task for codebase exploration, edits, and reviews so your context stays clean. Synthesize subagent outputs into a final answer.',
            },
            { role: 'user', content: `${goal}\n\nRouting hint: ${route.mode} (${route.recommendedRole ?? 'n/a'} — ${route.reason})` },
        ];
        this.activeSignal = signal;
        try {
        const result = await new ExecutionLoop({
            model: this.ollama,
            tools: this.registry,
            workspaceRoot: this.workspaceRoot,
            messages,
            options: { ...options, signal, maxIterations },
            onEvent: (event) => this.onEvent(event as SubagentEvent),
        }).run();
        return result.content;
        } finally {
            this.activeSignal = undefined;
        }
    }
}
