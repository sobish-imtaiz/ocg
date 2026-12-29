import { AgentMessage, AgentEvent } from '../types';

export interface RuntimeOptions {
    signal?: AbortSignal;
    maxIterations?: number;
    maxToolCalls?: number;
    timeoutMs?: number;
    requestTimeoutMs?: number;
    maxRetries?: number;
    retryBaseDelayMs?: number;
    temperature?: number;
}

export interface RuntimeStats {
    iterations: number;
    toolCalls: number;
    modelRequests: number;
    startedAt: number;
    finishedAt: number;
}

export interface RuntimeResult {
    content: string;
    stats: RuntimeStats;
}

export type RuntimeEvent = AgentEvent |
    { type: 'runtime_start'; startedAt: number } |
    { type: 'runtime_iteration'; iteration: number; maxIterations: number } |
    { type: 'runtime_retry'; attempt: number; maxRetries: number; error: string } |
    { type: 'runtime_cancelled'; reason: string } |
    { type: 'runtime_budget'; budget: 'iterations' | 'tool_calls' | 'timeout' };

export function throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error('Execution cancelled.');
    }
}

export function asErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
    return signal?.aborted === true ||
        (error instanceof Error && (error.name === 'AbortError' || /aborted|cancelled/i.test(error.message)));
}
