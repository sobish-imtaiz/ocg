export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
    id: string;
    function: {
        name: string;
        arguments: Record<string, any>;
    };
}

export interface AgentMessage {
    role: Role;
    content: string;
    tool_calls?: ToolCall[];
    tool_name?: string;
}

export interface RegisteredTool {
    name: string;
    description: string;
    parameters: Record<string, any>; // JSON Schema
    execute: (args: any, workspaceRoot: string) => Promise<string>;
}

export type AgentEvent =
    | { type: 'token'; text: string }
    | { type: 'tool_start'; name: string; args: Record<string, any> }
    | { type: 'tool_end'; name: string; result: string }
    | { type: 'done'; finalResponse: string }
    | { type: 'error'; message: string };