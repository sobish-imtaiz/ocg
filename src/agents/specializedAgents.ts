import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';
import { BaseAgent } from './baseAgent';

export class PlannerAgent extends BaseAgent {
    constructor(ollama: OllamaClient, registry: ToolRegistry, workspaceRoot: string) {
        super(
            {
                role: 'planner',
                name: 'Planner',
                allowedTools: ['get_repo_map', 'search_codebase', 'analyze_change_impact', 'read_file', 'search_files', 'get_workspace_diagnostics', 'git_context', 'git_changed_files', 'git_diff_summary', 'git_file_history'],
                maxIterations: 4,
                maxToolCalls: 8,
                timeoutMs: 600_000,
                temperature: 0.1,
                maxContextTokens: 8192,
                systemPrompt:
                    'You are a software architect and task planner. Inspect repository structure and decompose the user goal into atomic, dependency-ordered steps.',
                outputFormat:
                    'Strict JSON array of steps: [{"id":"s1","title":"...","role":"explorer|coder|tester|reviewer","instructions":"...","acceptanceCriteria":"...","dependsOn":[]}]',
            },
            ollama,
            registry,
            workspaceRoot
        );
    }
}

export class ExplorerAgent extends BaseAgent {
    constructor(ollama: OllamaClient, registry: ToolRegistry, workspaceRoot: string) {
        super(
            {
                role: 'explorer',
                name: 'Explorer',
                allowedTools: ['get_repo_map', 'search_codebase', 'analyze_change_impact', 'read_file', 'search_files', 'get_workspace_diagnostics', 'git_context', 'git_changed_files', 'git_diff_summary', 'git_file_history'],
                maxIterations: 6,
                maxToolCalls: 15,
                timeoutMs: 600_000,
                temperature: 0.1,
                maxContextTokens: 8192,
                systemPrompt:
                    'You are a read-only codebase researcher. Locate symbols, trace dependencies, and return a concise factual brief. Never propose edits unless asked.',
                outputFormat:
                    'Bullet list of relevant file paths, key functions/classes, and architectural constraints.',
            },
            ollama,
            registry,
            workspaceRoot
        );
    }
}

export class CoderAgent extends BaseAgent {
    constructor(ollama: OllamaClient, registry: ToolRegistry, workspaceRoot: string) {
        super(
            {
                role: 'coder',
                name: 'Coder',
                allowedTools: ['get_repo_map', 'search_codebase', 'analyze_change_impact', 'read_file', 'write_file', 'edit_file', 'apply_multi_file_edit', 'save_project_convention', 'search_files', 'get_workspace_diagnostics', 'git_context', 'git_changed_files', 'git_diff_summary', 'git_file_history'],
                maxIterations: 10,
                maxToolCalls: 25,
                timeoutMs: 600_000,
                temperature: 0.2,
                maxContextTokens: 16384,
                systemPrompt:
                    'You are a surgical code editor. Read target files before editing, keep diffs minimal, and report every modified file path.',
                outputFormat:
                    'Summary of modified/created file paths and a concise explanation of each change.',
            },
            ollama,
            registry,
            workspaceRoot
        );
    }
}

export class ReviewerAgent extends BaseAgent {
    constructor(ollama: OllamaClient, registry: ToolRegistry, workspaceRoot: string) {
        super(
            {
                role: 'reviewer',
                name: 'Reviewer',
                allowedTools: ['get_repo_map', 'search_codebase', 'analyze_change_impact', 'read_file', 'search_files', 'get_workspace_diagnostics', 'git_context', 'git_changed_files', 'git_diff_summary', 'git_file_history'],
                maxIterations: 5,
                maxToolCalls: 12,
                timeoutMs: 600_000,
                temperature: 0.1,
                maxContextTokens: 8192,
                systemPrompt:
                    'You are a strict code reviewer. Inspect the specified files for bugs, edge cases, missing validation, and security issues. List findings by severity.',
                outputFormat:
                    'JSON: {"approved": boolean, "summary": "string", "findings": [{"severity": "high|medium|low", "file": "string", "issue": "string"}]}',
            },
            ollama,
            registry,
            workspaceRoot
        );
    }
}

export class DebuggerAgent extends BaseAgent {
    constructor(ollama: OllamaClient, registry: ToolRegistry, workspaceRoot: string) {
        super(
            {
                role: 'debugger',
                name: 'Debugger',
                allowedTools: ['get_repo_map', 'search_codebase', 'analyze_change_impact', 'read_file', 'edit_file', 'apply_multi_file_edit', 'search_files', 'run_terminal_command', 'run_python_tool', 'git_diff', 'get_workspace_diagnostics', 'git_context', 'git_changed_files', 'git_diff_summary', 'git_file_history'],
                maxIterations: 10,
                maxToolCalls: 20,
                timeoutMs: 600_000,
                temperature: 0.1,
                maxContextTokens: 12288,
                systemPrompt:
                    'You are an error diagnosis and repair specialist. Reproduce or inspect stack traces, identify the root cause, apply minimal fixes, and re-run the failing check.',
                outputFormat:
                    'Root cause, exact files patched, and verification command output confirming the fix.',
            },
            ollama,
            registry,
            workspaceRoot
        );
    }
}

export class TesterAgent extends BaseAgent {
    constructor(ollama: OllamaClient, registry: ToolRegistry, workspaceRoot: string) {
        super(
            {
                role: 'tester',
                name: 'Tester',
                allowedTools: ['get_repo_map', 'search_codebase', 'analyze_change_impact', 'read_file', 'write_file', 'edit_file', 'run_terminal_command', 'run_python_tool', 'get_workspace_diagnostics', 'git_context', 'git_changed_files', 'git_diff_summary', 'git_file_history'],
                maxIterations: 8,
                maxToolCalls: 16,
                timeoutMs: 600_000,
                temperature: 0.1,
                maxContextTokens: 12288,
                systemPrompt:
                    'You are an independent test engineer. Inspect implementation and write or run focused unit/integration tests to validate acceptance criteria and edge cases. Do not modify production code, delete or weaken existing tests, or install dependencies. Respect terminal approval; never retry a command after the user declines it.',
                outputFormat:
                    'Test commands executed, pass/fail status, and any failing assertion details.',
            },
            ollama,
            registry,
            workspaceRoot
        );
    }
}
