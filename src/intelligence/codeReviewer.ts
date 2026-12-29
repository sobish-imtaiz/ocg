import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';

export interface ReviewFinding {
    severity: 'high' | 'medium' | 'low';
    file?: string;
    issue: string;
}

export interface CodeReviewReport {
    approved: boolean;
    summary: string;
    findings: ReviewFinding[];
}

export class CodeReviewer {
    constructor(
        private readonly ollama: OllamaClient,
        private readonly registry: ToolRegistry,
        private readonly workspaceRoot: string
    ) { }

    async reviewDiff(goal: string, signal?: AbortSignal): Promise<CodeReviewReport> {
        const diff = await this.registry.execute('git_diff', {}, this.workspaceRoot);
        if (!diff || diff === 'No diff.') {
            return { approved: true, summary: 'No uncommitted diff to review.', findings: [] };
        }

        let raw = '';
        await this.ollama.chatStream(
            [
                {
                    role: 'system',
                    content:
                        'You are a strict code reviewer. Respond with JSON only: {"approved":boolean,"summary":"string","findings":[{"severity":"high|medium|low","file":"string","issue":"string"}]}. Flag leftover debug logs, broken error handling, security issues, and unmet requirements.',
                },
                {
                    role: 'user',
                    content: `Goal: ${goal}\n\nDiff:\n${diff.slice(0, 12000)}`,
                },
            ],
            [],
            (token) => {
                raw += token;
            },
            { signal, timeoutMs: 180_000 }
        );

        try {
            const cleaned = raw.replace(/```json|```/g, '').trim();
            const start = cleaned.indexOf('{');
            const end = cleaned.lastIndexOf('}');
            if (start !== -1 && end !== -1) {
                const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Partial<CodeReviewReport>;
                if (typeof parsed.approved !== 'boolean' || typeof parsed.summary !== 'string' || !Array.isArray(parsed.findings)) {
                    throw new Error('Review response did not match the required schema.');
                }
                const findings: ReviewFinding[] = parsed.findings.map((finding: any) => {
                    if (!finding || !['high', 'medium', 'low'].includes(finding.severity) || typeof finding.issue !== 'string') {
                        throw new Error('Review response contained an invalid finding.');
                    }
                    return {
                        severity: finding.severity,
                        issue: finding.issue.slice(0, 2000),
                        ...(typeof finding.file === 'string' ? { file: finding.file.slice(0, 500) } : {}),
                    };
                });
                return { approved: parsed.approved, summary: parsed.summary.slice(0, 3000), findings };
            }
        } catch { }

        return {
            approved: false,
            summary: raw.trim() || 'Could not parse structured review output.',
            findings: [],
        };
    }
}
