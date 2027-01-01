import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';
import { CodeReviewer, CodeReviewReport, ReviewFinding } from '../intelligence/codeReviewer';
import { DependencyDetector } from '../coding/dependencyDetector';
import { TestBaseline } from '../intelligence/testBaseline';
import { parseTestResult, isApprovalRefused } from '../intelligence/testResultParser';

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

    async verifyGoal(goal: string, signal?: AbortSignal, baseline?: TestBaseline): Promise<VerificationResult> {
        const commands: VerificationCommandResult[] = [];
        let blocked = false;
        const baselineSummaries: string[] = [];

        if (this.registry.has('run_terminal_command')) {
            const plannedCommands = await this.dependencyDetector.getVerificationCommands();
            for (const item of plannedCommands) {
                if (signal?.aborted) throw signal.reason ?? new Error('Execution cancelled.');
                const output = await this.registry.execute('run_terminal_command', {
                    command: item.command,
                    timeout_ms: 120_000,
                }, this.workspaceRoot);
                const rejected = isApprovalRefused(output);
                const parsed = parseTestResult(output);
                const status = rejected ? 'rejected' : parsed.passed ? 'passed' : 'failed';
                if (rejected) blocked = true;
                const comparison = baseline && /test|pytest|cargo test|go test/i.test(`${item.label} ${item.command}`)
                    ? baseline.compare(item.command, output)
                    : undefined;
                const baselineNote = comparison
                    ? ` Baseline comparison: ${comparison.preExisting.length} pre-existing failure(s), ${comparison.newFailures.length} new failure(s)${comparison.unresolved ? ' (baseline unavailable)' : ''}.`
                    : '';
                if (comparison) baselineSummaries.push(`${item.label}: ${comparison.preExisting.length} pre-existing, ${comparison.newFailures.length} new failure(s)${comparison.unresolved ? ', attribution unresolved' : ''}`);
                commands.push({ label: item.label, command: item.command, status, output: `${output.slice(0, 5600)}${baselineNote}` });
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

        // Without Git there is no diff, so project commands are then the only evidence.
        const reviewOk = report.approved || (report.unavailable === true && commands.length > 0);
        const merged: CodeReviewReport = {
            approved: reviewOk && commandFindings.length === 0,
            summary: [
                report.summary,
                commands.length ? `Verification commands: ${commands.map((c) => `${c.label}=${c.status}`).join(', ')}.` : 'No supported project verification command was detected.',
                baseline?.entries.length ? `Initial test baseline captured ${baseline.entries.length} test command(s). ${baselineSummaries.join('; ') || 'No matching final test command was available for comparison.'}` : 'No usable initial test baseline was captured; regression attribution is limited.',
            ].join(' '),
            findings: [...report.findings, ...commandFindings],
        };

        // A repair cannot fix a review that did not happen, so do not start one.
        const cannotReview = report.incomplete || (report.unavailable && commands.length === 0);
        if (cannotReview && merged.findings.length === 0) blocked = true;

        const hasHighSeverity = merged.findings.some((f) => f.severity === 'high');
        return { passed: merged.approved && !hasHighSeverity && !blocked, blocked, report: merged, commands };
    }
}
