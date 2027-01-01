import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';
import { AgentEvent, AgentMessage } from '../types';
import { ContextManager } from '../harness/contextManager';
import { ExecutionPlan } from '../harness/types';
import { SubagentConfig, DelegationResult } from './types';
import { ExecutionLoop } from '../runtime/executionLoop';
import { RuntimeOptions, isAbortError, asErrorMessage } from '../runtime/types';

export abstract class BaseAgent {
    protected readonly context: ContextManager;

    constructor(
        protected readonly config: SubagentConfig,
        protected readonly ollama: OllamaClient,
        protected readonly registry: ToolRegistry,
        protected readonly workspaceRoot: string
    ) {
        this.context = new ContextManager(config.maxContextTokens);
    }

    get role() { return this.config.role; }

    protected getScopedTools() {
        const allowed = new Set(this.config.allowedTools);
        return this.registry.getOllamaTools().filter((tool) => allowed.has(tool.function.name));
    }

    async execute(
        instructions: string,
        contextFiles: string[],
        onEvent: (event: AgentEvent) => void,
        options: RuntimeOptions = {}
    ): Promise<DelegationResult> {
        const systemPrompt = `${this.config.systemPrompt}\n\nRequired Output Format:\n${this.config.outputFormat}`;
        const messages: AgentMessage[] = [
            {
                role: 'user',
                content: [instructions, contextFiles.length
                    ? `Focus files:\n${contextFiles.map((file) => `- ${file}`).join('\n')}` : '']
                    .filter(Boolean).join('\n\n'),
            },
        ];
        const dummyPlan: ExecutionPlan = {
            goal: instructions,
            steps: [{
                id: 'sub', title: this.config.name, role: this.config.role, instructions,
                acceptanceCriteria: 'Return concise findings and modified file paths.',
                dependsOn: [], status: 'EXECUTING', attempts: 1,
            }],
        };
        const allowed = new Set(this.config.allowedTools);
        const touchedFiles = new Set<string>();
        const scopedTools = this.getScopedTools();
        let iterationsUsed = 0;

        try {
            const result = await new ExecutionLoop({
                model: this.ollama,
                tools: this.registry,
                workspaceRoot: this.workspaceRoot,
                messages,
                toolDefinitions: scopedTools,
                executeTool: async (name, args) => {
                    if (!allowed.has(name)) return `Error: Tool "${name}" is not permitted for ${this.config.role} agent.`;
                    return this.registry.execute(name, args, this.workspaceRoot);
                },
                prepareMessages: (current) => this.context.buildWindow(systemPrompt, dummyPlan, 'sub', current),
                onToolExecuted: (name, args) => {
                    if ((name === 'write_file' || name === 'edit_file') && typeof args.path === 'string') {
                        touchedFiles.add(args.path);
                    }
                    if (name === 'apply_multi_file_edit' && Array.isArray(args.edits)) {
                        for (const edit of args.edits) if (typeof edit?.path === 'string') touchedFiles.add(edit.path);
                    }
                },
                options: {
                    signal: options.signal,
                    maxIterations: this.config.maxIterations,
                    maxToolCalls: this.config.maxToolCalls,
                    timeoutMs: Math.min(options.timeoutMs ?? this.config.timeoutMs, this.config.timeoutMs),
                    requestTimeoutMs: options.requestTimeoutMs ?? Math.min(this.config.timeoutMs, 180_000),
                    maxRetries: options.maxRetries ?? 1,
                    temperature: this.config.temperature,
                },
                onEvent: (event) => {
                    if (event.type === 'runtime_iteration') iterationsUsed = event.iteration;
                    if (event.type === 'token' || event.type === 'tool_start' || event.type === 'tool_end' || event.type === 'done' || event.type === 'error') {
                        onEvent(event);
                    }
                },
            }).run();
            return {
                role: this.config.role,
                summary: result.content.trim(),
                touchedFiles: Array.from(touchedFiles),
                iterationsUsed: result.stats.iterations,
                success: true,
            };
        } catch (error) {
            const cancelled = isAbortError(error, options.signal);
            return {
                role: this.config.role,
                summary: cancelled ? `Subagent cancelled: ${asErrorMessage(error)}` : asErrorMessage(error),
                touchedFiles: Array.from(touchedFiles),
                iterationsUsed,
                success: false,
            };
        }
    }
}
