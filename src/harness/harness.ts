import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';
import { SubagentOrchestrator } from '../agents/orchestrator';
import { ContextCompactor } from '../intelligence/contextCompactor';
import { TaskPlanner } from './planner';
import { CheckpointStore } from './store';
import { EventLogger } from './eventLogger';
import { MemoryStore } from './memoryStore';
import { HarnessVerifier, VerificationResult } from './verifier';
import { DependencyDetector } from '../coding/dependencyDetector';
import { RepoIndexer } from '../coding/repoIndexer';
import { CodebaseIntelligence } from '../intelligence/codebaseIntelligence';
import { TestBaseline } from '../intelligence/testBaseline';
import {
    ExecutionPlan,
    HarnessEvent,
    PlanStep,
    SessionCheckpoint,
    TaskStatus,
} from './types';

export interface HarnessOptions {
    maxRetriesPerStep?: number;
    baseBackoffMs?: number;
    systemPrompt?: string;
    signal?: AbortSignal;
}

export class AgentHarness {
    private readonly planner: TaskPlanner;
    private readonly store: CheckpointStore;
    private readonly memory: MemoryStore;
    private readonly verifier: HarnessVerifier;
    private readonly compactor: ContextCompactor;
    private readonly maxRetries: number;
    private readonly baseBackoffMs: number;
    private readonly systemPrompt: string;
    private readonly signal?: AbortSignal;
    private environmentSummary = 'Project environment not detected.';
    private testBaseline = new TestBaseline();

    constructor(
        private readonly ollama: OllamaClient,
        private readonly registry: ToolRegistry,
        private readonly workspaceRoot: string,
        options: HarnessOptions = {}
    ) {
        this.planner = new TaskPlanner(ollama);
        this.store = new CheckpointStore(workspaceRoot);
        this.memory = new MemoryStore(workspaceRoot);
        this.verifier = new HarnessVerifier(ollama, registry, workspaceRoot);
        this.compactor = new ContextCompactor(ollama);
        this.maxRetries = options.maxRetriesPerStep ?? 2;
        this.baseBackoffMs = options.baseBackoffMs ?? 400;
        this.signal = options.signal;
        this.systemPrompt =
            options.systemPrompt ??
            'You are an autonomous coding agent coordinating specialized subagents.';
    }

    async run(
        sessionId: string,
        goal: string,
        onEvent: (event: HarnessEvent) => void,
        resume = true
    ): Promise<SessionCheckpoint> {
        const logger = new EventLogger(this.workspaceRoot, sessionId, onEvent);
        const orchestrator = new SubagentOrchestrator(
            this.ollama,
            this.registry,
            this.workspaceRoot,
            (ev) => {
                void logger.emit(ev as HarnessEvent);
            },
            this.signal
        );

        const memoryContext = await this.memory.formatForPrompt();
        let checkpoint = resume ? await this.store.load(sessionId) : null;

        if (!checkpoint) {
            await logger.emit({ type: 'phase_change', status: 'PLANNING', detail: goal });
            await logger.emit({ type: 'phase_change', status: 'PLANNING', detail: 'Analyzing repository structure and project tooling.' });
            const detector = new DependencyDetector(this.workspaceRoot);
            const environment = await detector.detect();
            if (this.registry.has('run_terminal_command')) {
                const verificationCommands = await detector.getVerificationCommands();
                await logger.emit({ type: 'phase_change', status: 'PLANNING', detail: 'Capturing the existing test baseline before making changes. Test commands still require your approval.' });
                this.testBaseline = await TestBaseline.capture(verificationCommands, this.registry, this.workspaceRoot, this.signal);
                const baselineSummary = this.testBaseline.entries.length
                    ? this.testBaseline.entries.map(entry => `${entry.command}: ${entry.status}${entry.failures.length ? ` (${entry.failures.length} known failure(s))` : ''}`).join('; ')
                    : 'No approved baseline test command was available.';
                await logger.emit({ type: 'phase_change', status: 'PLANNING', detail: `Initial test baseline: ${baselineSummary}` });
            }
            const environmentSummary = detector.formatForPrompt(environment);
            this.environmentSummary = environmentSummary;
            const repoIndexer = new RepoIndexer(this.workspaceRoot);
            const repoMap = await repoIndexer.buildRepoMap(80);
            const repoSummary = repoIndexer.formatRepoMap(repoMap).slice(0, 9000);
            const codeSearch = new CodebaseIntelligence(this.workspaceRoot);
            const goalTerms = goal.split(/[^a-zA-Z0-9_$]+/).filter(x => x.length > 2).slice(0, 8).join(' ');
            const initialMatches = goalTerms ? await codeSearch.search(goalTerms, 12) : [];
            const searchSummary = initialMatches.length
                ? initialMatches.map(m => `${m.file}:${m.line}: ${m.excerpt}`).join('\n')
                : 'No high-confidence lexical matches found for the task terms.';
            const workspaceSummary = [`Workspace: ${this.workspaceRoot}`, environmentSummary, `Repository symbols:\n${repoSummary}`, `Relevant code search results:\n${searchSummary}`, memoryContext]
                .filter(Boolean)
                .join('\n\n');
            const plan = await this.planner.createPlan(goal, workspaceSummary, this.signal);

            checkpoint = {
                sessionId,
                workspaceRoot: this.workspaceRoot,
                status: 'PLANNING',
                plan,
                messages: [{ role: 'user', content: goal }],
                updatedAt: new Date().toISOString(),
            };
            await logger.emit({ type: 'plan_created', plan });
            await this.persist(checkpoint, logger);
        }

        if (this.signal?.aborted) {
            checkpoint.status = 'FAILED';
            await logger.emit({ type: 'phase_change', status: 'FAILED', detail: 'Aborted by user' });
            await this.persist(checkpoint, logger);
            return checkpoint;
        }

        checkpoint.status = 'EXECUTING';
        await logger.emit({ type: 'phase_change', status: 'EXECUTING' });

        while (true) {
            if (this.signal?.aborted) {
                checkpoint.status = 'FAILED';
                await logger.emit({ type: 'phase_change', status: 'FAILED', detail: 'Cancelled by user.' });
                await this.persist(checkpoint, logger);
                return checkpoint;
            }
            const nextStep = this.findNextReadyStep(checkpoint.plan);
            if (!nextStep) break;

            nextStep.status = 'EXECUTING';
            await logger.emit({ type: 'step_start', step: nextStep });
            await this.persist(checkpoint, logger);

            const ok = await this.executeStepWithSubagent(
                checkpoint,
                nextStep,
                orchestrator,
                memoryContext,
                logger
            );

            if (!ok) {
                nextStep.status = 'FAILED';
                checkpoint.status = 'FAILED';
                await logger.emit({ type: 'phase_change', status: 'FAILED', detail: nextStep.lastError });
                await this.persist(checkpoint, logger);
                return checkpoint;
            }

            nextStep.status = 'COMPLETED';
            await logger.emit({ type: 'step_done', step: nextStep });
            await this.persist(checkpoint, logger);
        }

        if (this.signal?.aborted) {
            checkpoint.status = 'FAILED';
            await logger.emit({ type: 'phase_change', status: 'FAILED', detail: 'Cancelled before final verification.' });
            await this.persist(checkpoint, logger);
            return checkpoint;
        }

        // Phase 6: independent test-design pass, read-only review, and bounded recovery.
        const completedFiles = checkpoint.plan.steps
            .flatMap((step) => [step.instructions, step.outputSummary || ''])
            .join('\n');
        checkpoint.status = 'VERIFYING';
        await logger.emit({ type: 'phase_change', status: 'VERIFYING', detail: 'Independent tester is checking acceptance criteria and regression coverage.' });
        try {
            const tester = await orchestrator.delegate(
                'tester',
                `Independently validate this completed task: "${goal}".\n` +
                `Implementation context:\n${completedFiles.slice(0, 7000)}\n\n` +
                'Inspect the changed behavior and existing test conventions. Add or update focused automated tests only when meaningful coverage is missing; do not modify production files, do not install dependencies, and do not weaken or delete existing tests. Run the narrowest relevant test command and report the exact command and output. If terminal approval is declined, report that verification was blocked and do not attempt another command.',
                [],
                { signal: this.signal }
            );
            checkpoint.messages.push({ role: 'assistant', content: `[independent tester] ${tester.summary}` });
            await logger.emit({ type: 'phase_change', status: 'VERIFYING', detail: `Independent tester: ${tester.success ? 'completed' : 'incomplete'} — ${tester.summary.slice(0, 700)}` });
        } catch (error) {
            if (this.signal?.aborted) {
                checkpoint.status = 'FAILED';
                await logger.emit({ type: 'phase_change', status: 'FAILED', detail: 'Cancelled during independent test pass.' });
                await this.persist(checkpoint, logger);
                return checkpoint;
            }
            throw error;
        }

        let reviewerSummary = 'Independent review was not completed.';
        try {
            const reviewer = await orchestrator.delegate(
                'reviewer',
                `Perform an independent, read-only review of the implementation for goal: "${goal}".\n` +
                'Inspect relevant implementation and test files. Do not edit files or run commands. Look for regressions, incorrect edge cases, missing tests, unsafe behavior, and mismatches with acceptance criteria. Return findings with severity and exact file paths. This review is advisory; the deterministic verification gate below remains authoritative.',
                [],
                { signal: this.signal }
            );
            reviewerSummary = reviewer.summary;
        } catch (error) {
            if (this.signal?.aborted) {
                checkpoint.status = 'FAILED';
                await logger.emit({ type: 'phase_change', status: 'FAILED', detail: 'Cancelled during independent review.' });
                await this.persist(checkpoint, logger);
                return checkpoint;
            }
            reviewerSummary = `Reviewer could not complete: ${error instanceof Error ? error.message : String(error)}`;
        }
        checkpoint.messages.push({ role: 'assistant', content: `[independent reviewer] ${reviewerSummary}` });
        await logger.emit({ type: 'phase_change', status: 'VERIFYING', detail: `Independent reviewer: ${reviewerSummary.slice(0, 900)}` });

        let verification!: VerificationResult;
        const maxRecoveryCycles = 2;
        for (let cycle = 0; cycle <= maxRecoveryCycles; cycle++) {
            try {
                verification = await this.verifier.verifyGoal(goal, this.signal, this.testBaseline);
            } catch (error) {
                if (!this.signal?.aborted) throw error;
                checkpoint.status = 'FAILED';
                await logger.emit({ type: 'phase_change', status: 'FAILED', detail: 'Cancelled during final verification.' });
                await this.persist(checkpoint, logger);
                return checkpoint;
            }
            if (verification.passed || verification.blocked || cycle === maxRecoveryCycles) break;

            await logger.emit({
                type: 'phase_change',
                status: 'RECOVERING',
                detail: `Recovery cycle ${cycle + 1}/${maxRecoveryCycles}: ${verification.report.summary || 'Verification found unresolved issues.'}`,
            });
            const issues = verification.report.findings
                .map((f) => `[${f.severity}] ${f.file ?? ''}: ${f.issue}`)
                .join('\n');
            const repair = await orchestrator.delegate(
                'debugger',
                `Recovery cycle ${cycle + 1}/${maxRecoveryCycles}. Resolve these final verification findings for goal "${goal}".\n` +
                `${verification.report.summary}\n${issues}\n` +
                'Make the smallest safe repair. Do not bypass, delete, or weaken tests or validation. Run the relevant verification command and report exact results. If a command requires approval, wait for the existing approval flow.',
                [],
                { signal: this.signal }
            );
            checkpoint.messages.push({ role: 'assistant', content: `[recovery ${cycle + 1}] ${repair.summary}` });
            if (!repair.success) break;
            await logger.emit({ type: 'phase_change', status: 'VERIFYING', detail: 'Re-running complete verification after recovery.' });
        }

        const allDone = checkpoint.plan.steps.every((s) => s.status === 'COMPLETED');
        checkpoint.status = allDone && verification.passed ? 'COMPLETED' : 'FAILED';
        if (checkpoint.status === 'COMPLETED') {
            await this.memory.recordCompletion(goal, checkpoint.plan.steps);
        } else if (!verification.passed) {
            await logger.emit({
                type: 'phase_change',
                status: 'FAILED',
                detail: `Final verification did not pass: ${verification.report.summary}`,
            });
        }
        await logger.emit({ type: 'phase_change', status: checkpoint.status, detail: verification.report.summary });
        await this.persist(checkpoint, logger);
        return checkpoint;
    }

    private findNextReadyStep(plan: ExecutionPlan): PlanStep | undefined {
        const completedIds = new Set(
            plan.steps.filter((s) => s.status === 'COMPLETED').map((s) => s.id)
        );
        return plan.steps.find(
            (s) =>
                (s.status === 'PENDING' || s.status === 'EXECUTING') &&
                s.dependsOn.every((dep) => completedIds.has(dep))
        );
    }

    private async executeStepWithSubagent(
        checkpoint: SessionCheckpoint,
        step: PlanStep,
        orchestrator: SubagentOrchestrator,
        memoryContext: string,
        logger: EventLogger
    ): Promise<boolean> {
        if (this.signal?.aborted) {
            checkpoint.status = 'FAILED';
            await logger.emit({ type: 'phase_change', status: 'FAILED', detail: 'Aborted by user' });
            await this.persist(checkpoint, logger);
            return false;
        }
        for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
            step.attempts = attempt + 1;

            if (this.compactor.shouldCompact(checkpoint.messages)) {
                try {
                    checkpoint.messages = await this.compactor.compact(checkpoint.messages, [], 6, this.signal);
                } catch (error) {
                    if (this.signal?.aborted) {
                        step.lastError = 'Cancelled while compacting context.';
                        return false;
                    }
                    throw error;
                }
            }

            const depSummaries = checkpoint.plan.steps
                .filter((s) => step.dependsOn.includes(s.id) && s.outputSummary)
                .map((s) => `- ${s.id} (${s.title}): ${s.outputSummary}`)
                .join('\n');

            const instructions = [
                `Step ${step.id}: ${step.title}`,
                `Instructions: ${step.instructions}`,
                `Acceptance Criteria: ${step.acceptanceCriteria}`,
                depSummaries ? `Completed prerequisite steps:\n${depSummaries}` : '',
                memoryContext,
                `Repository context is available through get_repo_map and search_codebase. Before editing an existing module, use analyze_change_impact to identify likely dependents. Detected project environment:\n${this.environmentSummary}`,
                'Before modifying shared APIs, inspect callers and tests. Preserve existing behavior unless the task explicitly changes it. Record stable, user-confirmed coding conventions with save_project_convention; do not save guesses.',
                step.lastError ? `Previous attempt failed with:\n${step.lastError}` : '',
            ]
                .filter(Boolean)
                .join('\n\n');

            const result = await orchestrator.delegate(step.role, instructions, [], { signal: this.signal });
            checkpoint.messages.push({
                role: 'assistant',
                content: `[${step.role}] ${step.title}:\n${result.summary}`,
            });

            if (result.success) {
                step.outputSummary = result.summary.slice(0, 800);
                step.lastError = undefined;
                return true;
            }

            step.lastError = result.summary;
            if (this.signal?.aborted) return false;
            if (attempt < this.maxRetries) {
                await logger.emit({
                    type: 'step_retry',
                    step,
                    attempt: attempt + 1,
                    error: step.lastError,
                });
                // Invoke Debugger before retrying a failed step
                if (step.role !== 'debugger') {
                    const fix = await orchestrator.delegate(
                        'debugger',
                        `Diagnose and repair failure in step "${step.title}":\n${step.lastError}`,
                        [],
                        { signal: this.signal }
                    );
                    step.lastError += `\nDebugger notes:\n${fix.summary}`;
                }
                const delay = this.baseBackoffMs * Math.pow(2, attempt);
                try { await abortableDelay(delay, this.signal); }
                catch { if (this.signal?.aborted) return false; throw new Error('Retry delay failed.'); }
            }
        }

        return false;
    }

    private async persist(checkpoint: SessionCheckpoint, logger: EventLogger): Promise<void> {
        await this.store.save(checkpoint);
        await logger.emit({
            type: 'checkpoint_saved',
            sessionId: checkpoint.sessionId,
            status: checkpoint.status as TaskStatus,
        });
    }
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Execution cancelled.'));
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
        const onAbort = () => { clearTimeout(timer); cleanup(); reject(signal?.reason ?? new Error('Execution cancelled.')); };
        const cleanup = () => signal?.removeEventListener('abort', onAbort);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}
