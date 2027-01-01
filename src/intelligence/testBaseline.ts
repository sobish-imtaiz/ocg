import type { ToolRegistry } from '../toolRegistry';
import type { VerificationCommand } from '../coding/dependencyDetector';
import { parseTestResult, ParsedTestFailure } from './testResultParser';
import { planTestCommands } from './testPlanner';

export interface TestBaselineEntry {
    command: string;
    status: 'passed' | 'failed' | 'rejected';
    failures: ParsedTestFailure[];
    output: string;
}

export interface TestBaselineComparison {
    preExisting: ParsedTestFailure[];
    newFailures: ParsedTestFailure[];
    unresolved: boolean;
}

export class TestBaseline {
    constructor(readonly entries: TestBaselineEntry[] = []) { }

    static async capture(
        commands: VerificationCommand[],
        registry: ToolRegistry,
        workspaceRoot: string,
        signal?: AbortSignal
    ): Promise<TestBaseline> {
        const entries: TestBaselineEntry[] = [];
        for (const item of planTestCommands(commands, 2)) {
            if (signal?.aborted) throw signal.reason ?? new Error('Execution cancelled.');
            const output = await registry.execute('run_terminal_command', { command: item.command, timeout_ms: 120_000 }, workspaceRoot);
            const rejected = /user rejected terminal|approval request failed|disabled because no approval handler/i.test(output);
            const parsed = parseTestResult(output);
            entries.push({ command: item.command, status: rejected ? 'rejected' : parsed.passed ? 'passed' : 'failed', failures: parsed.failures, output: output.slice(0, 6000) });
            if (rejected) break;
        }
        return new TestBaseline(entries);
    }

    compare(command: string, currentOutput: string): TestBaselineComparison {
        const baseline = this.entries.find(entry => entry.command === command);
        const current = parseTestResult(currentOutput).failures;
        if (!baseline || baseline.status === 'rejected' || (baseline.status === 'failed' && baseline.failures.length === 0)) {
            return { preExisting: [], newFailures: current, unresolved: true };
        }
        const known = new Set(baseline.failures.map(f => f.signature));
        const preExisting = current.filter(f => known.has(f.signature));
        const newFailures = current.filter(f => !known.has(f.signature));
        return { preExisting, newFailures, unresolved: false };
    }
}

