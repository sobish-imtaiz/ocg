import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';
import { CodeReviewer, CodeReviewReport, ReviewFinding } from '../intelligence/codeReviewer';
import { DependencyDetector, VerificationCommand } from '../coding/dependencyDetector';

export interface VerificationCommandResult {
    label: string;
    command: string;
    status: 'passed' | 'failed' | 'rejected' | 'unavailable';
    output: string;
}

export interface VerificationResult {
    passed: boolean;
    blocked: boolean;
    report: CodeReviewReport;
    commands: VerificationCommandResult[];
}

export class HarnessVerifier {
    private readonly reviewer: CodeReviewer;
    private readonly dependencyDetector: DependencyDetector;

    constructor(
        ollama: OllamaClient,
        private readonly registry: ToolRegistry,
        workspaceRoot: string
    ) {
        this.reviewer = new CodeReviewer(ollama, registry, workspaceRoot);
        this.dependencyDetector = new DependencyDetector(workspaceRoot);
        this.workspaceRoot = workspaceRoot;
    }

    private readonly workspaceRoot: string;

    async verifyGoal(goal: string, signal?: AbortSignal): Promise<VerificationResult> {
        const commands: VerificationCommandResult[] = [];
        let blocked = false;

        if (this.registry.has('run_terminal_command')) {
            const plannedCommands = await this.dependencyDetector.getVerificationCommands();
            for (const item of plannedCommands) {
                if (signal?.aborted) throw signal.reason ?? new Error('Execution cancelled.');
                const output = await this.registry.execute('run_terminal_command', {
                    command: item.command,
                    timeout_ms: 120_000,
                }, this.workspaceRoot);
                const rejected = /rejected terminal command|approval request failed|disabled because no approval handler/i.test(output);
                const failed = /Error: Command failed|^Error:/i.test(output);
                const status = rejected ? 'rejected' : failed ? 'failed' : 'passed';
                if (rejected) blocked = true;
                commands.push({ label: item.label, command: item.command, status, output: output.slice(0, 6000) });
                // A declined command must not cause an automatic repair attempt.
                if (rejected) break;
            }
        }

        const report = await this.reviewer.reviewDiff(goal, signal);
        const commandFindings: ReviewFinding[] = commands
            .filter((item) => item.status === 'failed' || item.status === 'rejected')
            .map((item) => ({
                severity: (item.status === 'failed' ? 'high' : 'medium') as ReviewFinding['severity'],
                issue: item.status === 'failed'
                    ? `Verification failed (${item.command}): ${item.output.slice(0, 1200)}`
                    : `Verification was not approved by the user (${item.command}).`,
            }));

        const merged: CodeReviewReport = {
            approved: report.approved && commandFindings.length === 0,
            summary: [
                report.summary,
                commands.length ? `Verification commands: ${commands.map((c) => `${c.label}=${c.status}`).join(', ')}.` : 'No supported project verification command was detected.',
            ].join(' '),
            findings: [...report.findings, ...commandFindings],
        };

        const hasHighSeverity = merged.findings.some((f) => f.severity === 'high');
        return { passed: merged.approved && !hasHighSeverity && !blocked, blocked, report: merged, commands };
    }
}
