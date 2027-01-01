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
    /** The changes could not be read at all. */
    unavailable?: boolean;
    /** Some of the changes were too large to review. */
    incomplete?: boolean;
}

const CHUNK_CHARS = 12_000;
const MAX_CHUNKS = 10;

/** Group a diff into reviewable parts, file by file, without dropping any of it. */
export function splitDiff(diff: string, limit = CHUNK_CHARS): string[] {
    const chunks: string[] = [];
    let current = '';
    const flush = () => { if (current) chunks.push(current); current = ''; };
    for (const section of diff.split(/(?=^diff --git )/m)) {
        if (current.length + section.length <= limit) { current += section; continue; }
        flush();
        if (section.length <= limit) { current = section; continue; }
        // One very large file: cut it up and repeat its header so each part names the file.
        const header = `${section.slice(0, section.indexOf('\n')).slice(0, 300)} (continued)\n`;
        const size = limit - header.length;
        for (let at = 0; at < section.length; at += size) {
            chunks.push((at ? header : '') + section.slice(at, at + size));
        }
    }
    flush();
    return chunks;
}

export class CodeReviewer {
    constructor(
        private readonly ollama: OllamaClient,
        private readonly registry: ToolRegistry,
        private readonly workspaceRoot: string
    ) { }

    async reviewDiff(goal: string, signal?: AbortSignal): Promise<CodeReviewReport> {
        const diff = await this.registry.execute('git_diff', { all: true }, this.workspaceRoot);
        if (/^(Error:|Error in )/.test(diff)) {
            return { approved: false, unavailable: true, summary: `Changes could not be reviewed. ${diff.slice(0, 500)}`, findings: [] };
        }
        if (!diff || diff === 'No diff.') {
            return { approved: true, summary: 'No uncommitted diff to review.', findings: [] };
        }

        const chunks = splitDiff(diff);
        const reports: CodeReviewReport[] = [];
        for (const [index, chunk] of chunks.slice(0, MAX_CHUNKS).entries()) {
            const part = chunks.length > 1
                ? `This is part ${index + 1} of ${chunks.length}. Do not report work as missing just because it is not in this part.\n`
                : '';
            reports.push(await this.reviewChunk(goal, part, chunk, signal));
        }
        const incomplete = chunks.length > MAX_CHUNKS;
        const summaries = reports.map((report) => report.summary);
        if (incomplete) summaries.unshift(`Only ${MAX_CHUNKS} of ${chunks.length} parts of the diff were reviewed.`);
        return {
            approved: !incomplete && reports.every((report) => report.approved),
            summary: summaries.join(' ').slice(0, 3000),
            findings: reports.flatMap((report) => report.findings),
            ...(incomplete ? { incomplete } : {}),
        };
    }

    private async reviewChunk(goal: string, part: string, diff: string, signal?: AbortSignal): Promise<CodeReviewReport> {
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
                    content: `Goal: ${goal}\n\n${part}Diff:\n${diff}`,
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
