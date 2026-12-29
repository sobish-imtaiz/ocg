import { z } from 'zod';
import { RegisteredTool } from './types';

export interface ToolExecutionResult {
    ok: boolean;
    tool: string;
    output: string;
    durationMs: number;
    error?: { code: 'NOT_FOUND' | 'INVALID_ARGUMENTS' | 'EXECUTION_FAILED'; message: string };
}

export class ToolRegistry {
    private readonly tools = new Map<string, RegisteredTool>();

    register<T extends z.ZodTypeAny>(config: {
        name: string;
        description: string;
        schema: T;
        jsonSchema: Record<string, any>;
        execute: (args: z.infer<T>, workspaceRoot: string) => Promise<string>;
    }): void {
        if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(config.name)) {
            throw new Error(`Invalid tool name: ${config.name}`);
        }
        if (this.tools.has(config.name)) throw new Error(`Tool already registered: ${config.name}`);
        this.tools.set(config.name, {
            name: config.name,
            description: config.description,
            parameters: config.jsonSchema,
            execute: async (rawArgs: any, workspaceRoot: string) => {
                const parsed = config.schema.safeParse(rawArgs);
                if (!parsed.success) throw new ToolInputError(parsed.error.message);
                const output = await config.execute(parsed.data, workspaceRoot);
                return typeof output === 'string' ? output : JSON.stringify(output);
            },
        });
    }

    getOllamaTools() {
        return Array.from(this.tools.values()).map((tool) => ({
            type: 'function' as const,
            function: { name: tool.name, description: tool.description, parameters: tool.parameters },
        }));
    }

    has(name: string): boolean { return this.tools.has(name); }

    async executeDetailed(
        name: string,
        args: Record<string, any>,
        workspaceRoot: string
    ): Promise<ToolExecutionResult> {
        const started = Date.now();
        const tool = this.tools.get(name);
        if (!tool) {
            return {
                ok: false, tool: name, output: `Error: Tool "${name}" is not registered.`, durationMs: 0,
                error: { code: 'NOT_FOUND', message: `Tool "${name}" is not registered.` },
            };
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
            const message = 'Tool arguments must be a JSON object.';
            return { ok: false, tool: name, output: `Validation Error for ${name}: ${message}`, durationMs: 0,
                error: { code: 'INVALID_ARGUMENTS', message } };
        }
        try {
            const output = await tool.execute(args, workspaceRoot);
            return { ok: true, tool: name, output, durationMs: Date.now() - started };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const code = error instanceof ToolInputError ? 'INVALID_ARGUMENTS' : 'EXECUTION_FAILED';
            return { ok: false, tool: name, output: `Error in ${name}: ${message}`, durationMs: Date.now() - started,
                error: { code, message } };
        }
    }

    async execute(name: string, args: Record<string, any>, workspaceRoot: string): Promise<string> {
        return (await this.executeDetailed(name, args, workspaceRoot)).output;
    }
}

class ToolInputError extends Error {}
