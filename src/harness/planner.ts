import { OllamaClient } from '../ollamaClient';
import { AgentRouter } from '../agents/router';
import { SubagentRole } from '../agents/types';
import { ExecutionPlan, PlanStep } from './types';

const ASSIGNABLE_ROLES = new Set<SubagentRole>([
    'explorer',
    'coder',
    'debugger',
    'tester',
    'reviewer',
]);

export class TaskPlanner {
    private readonly router = new AgentRouter();

    constructor(private ollama: OllamaClient) { }

    async createPlan(goal: string, workspaceSummary: string, signal?: AbortSignal): Promise<ExecutionPlan> {
        const prompt = [
            'Create a concise execution plan as JSON only (no markdown fences).',
            'Schema: {"goal":"string","steps":[{"id":"s1","title":"string","role":"explorer|coder|debugger|tester|reviewer","instructions":"string","acceptanceCriteria":"string","dependsOn":[]}]}',
            'Rules: 2 to 6 steps, acyclic dependencies, concrete file/verification actions.',
            `Goal: ${goal}`,
            `Workspace context:\n${workspaceSummary}`,
        ].join('\n');

        let raw = '';
        await this.ollama.chatStream(
            [
                { role: 'system', content: 'You are a software engineering planner. Output valid JSON only.' },
                { role: 'user', content: prompt },
            ],
            [],
            (token) => {
                raw += token;
            },
            { signal, timeoutMs: 180_000 }
        );

        const parsed = this.tryParsePlan(raw, goal);
        return this.validateDag(parsed);
    }

    private resolveRole(rawRole: unknown, title: string, instructions: string): SubagentRole {
        const candidate = String(rawRole || '').trim().toLowerCase() as SubagentRole;
        if (ASSIGNABLE_ROLES.has(candidate)) {
            return candidate;
        }
        const routed = this.router.routeHeuristic(`${title} ${instructions}`);
        return routed.recommendedRole && routed.recommendedRole !== 'planner'
            ? routed.recommendedRole
            : 'coder';
    }

    private tryParsePlan(raw: string, goal: string): ExecutionPlan {
        const cleaned = raw.replace(/```json|```/g, '').trim();
        const start = cleaned.indexOf('{');
        const end = cleaned.lastIndexOf('}');
        if (start === -1 || end === -1) {
            return this.fallbackPlan(goal);
        }

        try {
            const obj = JSON.parse(cleaned.slice(start, end + 1));
            if (!Array.isArray(obj.steps) || obj.steps.length === 0) {
                return this.fallbackPlan(goal);
            }
            const steps: PlanStep[] = obj.steps.map((s: any, idx: number) => {
                const title = String(s.title || `Step ${idx + 1}`);
                const instructions = String(s.instructions || goal);
                return {
                    id: String(s.id || `s${idx + 1}`),
                    title,
                    role: this.resolveRole(s.role, title, instructions),
                    instructions,
                    acceptanceCriteria: String(s.acceptanceCriteria || 'Changes complete without errors.'),
                    dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn.map(String) : [],
                    status: 'PENDING',
                    attempts: 0,
                };
            });
            return { goal: String(obj.goal || goal), steps };
        } catch {
            return this.fallbackPlan(goal);
        }
    }

    private validateDag(plan: ExecutionPlan): ExecutionPlan {
        if (plan.steps.length === 0 || plan.steps.length > 6) return this.fallbackPlan(plan.goal);
        const ids = new Set(plan.steps.map((s) => s.id));
        if (ids.size !== plan.steps.length || plan.steps.some((s) => !s.id.trim() || !s.title.trim() || !s.instructions.trim())) {
            return this.fallbackPlan(plan.goal);
        }
        if (plan.steps.some((s) => s.dependsOn.some((dep) => !ids.has(dep) || dep === s.id))) {
            return this.fallbackPlan(plan.goal);
        }
        const visiting = new Set<string>();
        const visited = new Set<string>();
        const byId = new Map(plan.steps.map((s) => [s.id, s]));

        const visit = (id: string) => {
            if (visited.has(id)) return;
            if (visiting.has(id)) throw new Error(`Cycle detected in plan DAG at step "${id}".`);
            visiting.add(id);
            const step = byId.get(id);
            if (step) {
                step.dependsOn = [...new Set(step.dependsOn)];
                for (const dep of step.dependsOn) visit(dep);
            }
            visiting.delete(id);
            visited.add(id);
        };

        try {
            for (const step of plan.steps) visit(step.id);
            return plan;
        } catch {
            return this.fallbackPlan(plan.goal);
        }
    }

    private fallbackPlan(goal: string): ExecutionPlan {
        return {
            goal,
            steps: [
                {
                    id: 's1',
                    title: 'Inspect and execute goal',
                    role: this.resolveRole('', goal, goal),
                    instructions: goal,
                    acceptanceCriteria: 'Requested changes are verified against workspace files.',
                    dependsOn: [],
                    status: 'PENDING',
                    attempts: 0,
                },
            ],
        };
    }
}
