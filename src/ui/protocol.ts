import { DelegationResult, SubagentRole } from '../agents/types';
import { ExecutionPlan, TaskStatus } from '../harness/types';

export type HostToWebviewMessage =
    | { type: 'session_reset'; sessionId: string; model: string }
    | { type: 'models_loaded'; models: string[]; currentModel: string }
    | { type: 'phase_change'; status: TaskStatus; detail?: string }
    | { type: 'plan_created'; plan: ExecutionPlan }
    | { type: 'step_update'; stepId: string; status: TaskStatus; title: string; role?: SubagentRole }
    | { type: 'subagent_start'; role: SubagentRole; instructions: string }
    | { type: 'subagent_end'; role: SubagentRole; result: DelegationResult }
    | { type: 'token'; text: string }
    | { type: 'tool_start'; id: string; name: string; args: Record<string, any> }
    | { type: 'tool_end'; id: string; name: string; result: string }
    | { type: 'approval_request'; approvalId: string; command: string }
    | { type: 'review_report'; approved: boolean; summary: string; findingsCount: number }
    | { type: 'done'; finalResponse: string }
    | { type: 'error'; message: string };

export type WebviewToHostMessage =
    | { type: 'ready' }
    | { type: 'request_models' }
    | { type: 'select_model'; model: string }
    | { type: 'submit_prompt'; prompt: string; mode: 'harness' | 'direct' | 'debug' | 'review' }
    | { type: 'abort_run' }
    | { type: 'stop_execution' }
    | { type: 'approval_response'; approvalId: string; approved: boolean }
    | { type: 'new_session' }
    | { type: 'rollback_snapshot' };
