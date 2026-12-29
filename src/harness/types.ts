import { AgentEvent, AgentMessage } from '../types';
import { DelegationResult, SubagentRole } from '../agents/types';

export type TaskStatus =
    | 'PENDING'
    | 'PLANNING'
    | 'EXECUTING'
    | 'VERIFYING'
    | 'RECOVERING'
    | 'COMPLETED'
    | 'FAILED';

export interface PlanStep {
    id: string;
    title: string;
    role: SubagentRole;
    instructions: string;
    acceptanceCriteria: string;
    dependsOn: string[];
    status: TaskStatus;
    attempts: number;
    lastError?: string;
    outputSummary?: string;
}

export interface ExecutionPlan {
    goal: string;
    steps: PlanStep[];
}

export interface SessionCheckpoint {
    sessionId: string;
    workspaceRoot: string;
    status: TaskStatus;
    plan: ExecutionPlan;
    messages: AgentMessage[];
    updatedAt: string;
}

export type HarnessEvent =
    | AgentEvent
    | { type: 'phase_change'; status: TaskStatus; detail?: string }
    | { type: 'plan_created'; plan: ExecutionPlan }
    | { type: 'step_start'; step: PlanStep }
    | { type: 'step_retry'; step: PlanStep; attempt: number; error: string }
    | { type: 'step_done'; step: PlanStep }
    | { type: 'subagent_start'; role: SubagentRole; instructions: string }
    | { type: 'subagent_end'; role: SubagentRole; result: DelegationResult }
    | { type: 'checkpoint_saved'; sessionId: string; status: TaskStatus };