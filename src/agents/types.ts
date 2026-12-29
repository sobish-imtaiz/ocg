import { AgentEvent, AgentMessage } from '../types';

export type SubagentRole = 'planner' | 'explorer' | 'coder' | 'debugger' | 'tester' | 'reviewer';

export interface SubagentConfig {
    role: SubagentRole;
    name: string;
    systemPrompt: string;
    allowedTools: string[];
    maxIterations: number;
    maxContextTokens: number;
    maxToolCalls: number;
    timeoutMs: number;
    temperature: number;
    outputFormat: string;
}

export interface DelegationRequest {
    role: SubagentRole;
    instructions: string;
    contextFiles?: string[];
}

export interface DelegationResult {
    role: SubagentRole;
    summary: string;
    touchedFiles: string[];
    iterationsUsed: number;
    success: boolean;
}

export type SubagentEvent =
    | AgentEvent
    | { type: 'subagent_start'; role: SubagentRole; instructions: string }
    | { type: 'subagent_end'; role: SubagentRole; result: DelegationResult };