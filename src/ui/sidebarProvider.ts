import * as vscode from 'vscode';
import { OllamaClient } from '../ollamaClient';
import { ToolRegistry } from '../toolRegistry';
import { registerFileTools } from '../tools/fileTools';
import { AgentRuntime } from '../agentRuntime';
import { AgentMessage } from '../types';
import { AgentHarness } from '../harness/harness';
import { registerPythonTool } from '../harness/toolExecutor';
import { DependencyDetector } from '../coding/dependencyDetector';
import { registerRepoMapTool } from '../coding/repoIndexer';
import { registerCodebaseIntelligenceTools } from '../intelligence/codebaseIntelligence';
import { registerProjectKnowledgeTool } from '../harness/memoryStore';
import { registerMultiFileEditTool } from '../coding/multiFileEditor';
import { registerTerminalTool } from '../coding/terminalTool';
import { registerGitTools } from '../coding/gitTools';
import { registerGitIntelligenceTools } from '../coding/gitIntelligence';
import { registerDiagnosticsTool } from '../coding/diagnosticsTool';
import { DebugLoop } from '../intelligence/debugLoop';
import { CodeReviewer } from '../intelligence/codeReviewer';
import { RecoveryManager, RecoverySnapshot } from '../intelligence/recoveryManager';
import { HostToWebviewMessage, WebviewToHostMessage } from './protocol';
import { getSidebarHtml } from './webviewHtml';

export class OllamaSidebarProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'ollamaAgent.sidebarView';

    private view?: vscode.WebviewView;
    private sessionId = `session-${Date.now()}`;
    private lastSnapshot?: RecoverySnapshot;
    /** Quick Chat memory. Cleared whenever the sidebar feed is cleared. */
    private chatHistory: AgentMessage[] = [];
    private pendingApprovals = new Map<string, (approved: boolean) => void>();
    private activeAbortController?: AbortController;
    private isRunning = false;

    constructor(private readonly context: vscode.ExtensionContext) { }

    resolveWebviewView(webviewView: vscode.WebviewView) {
        this.view = webviewView;
        webviewView.webview.options = { enableScripts: true };
        webviewView.webview.html = getSidebarHtml(webviewView.webview);

        webviewView.webview.onDidReceiveMessage(async (msg: WebviewToHostMessage) => {
            switch (msg.type) {
                case 'ready':
                case 'new_session':
                    this.abortActiveRun();
                    this.sessionId = `session-${Date.now()}`;
                    this.chatHistory = [];
                    this.post({
                        type: 'session_reset',
                        sessionId: this.sessionId,
                        model: this.getConfig().model,
                    });
                    await this.sendModels();
                    break;

                case 'request_models':
                    await this.sendModels();
                    break;

                case 'select_model':
                    await vscode.workspace
                        .getConfiguration('ollamaAgent')
                        .update('model', msg.model, vscode.ConfigurationTarget.Global);
                    this.chatHistory = [];
                    this.post({
                        type: 'session_reset',
                        sessionId: this.sessionId,
                        model: msg.model,
                    });
                    break;

                case 'abort_run':
                    this.abortActiveRun();
                    this.post({ type: 'error', message: 'Run aborted by user.' });
                    break;

                case 'approval_response': {
                    const resolve = this.pendingApprovals.get(msg.approvalId);
                    if (resolve) {
                        this.pendingApprovals.delete(msg.approvalId);
                        resolve(msg.approved);
                    }
                    break;
                }

                case 'rollback_snapshot':
                    await this.handleRollback();
                    break;

                case 'submit_prompt':
                    await this.handlePrompt(msg.prompt, msg.mode);
                    break;
            }
        });
    }

    private abortActiveRun() {
        if (this.activeAbortController) {
            this.activeAbortController.abort();
            this.activeAbortController = undefined;
        }
        for (const [, resolve] of this.pendingApprovals) {
            resolve(false);
        }
        this.pendingApprovals.clear();
    }

    private async sendModels() {
        const { model, host } = this.getConfig();
        try {
            const res = await fetch(`${host.replace(/\/+$/, '')}/api/tags`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = (await res.json()) as { models?: Array<{ name?: string }> };
            const names = (data.models ?? [])
                .map((m) => m.name)
                .filter((n): n is string => Boolean(n));
            const models = names.length > 0 ? names : [model];
            this.post({ type: 'models_loaded', models, currentModel: model });
        } catch {
            this.post({ type: 'models_loaded', models: [model], currentModel: model });
        }
    }

    public injectPrompt(text: string) {
        this.view?.show?.(true);
        void this.handlePrompt(text, 'direct');
    }

    private getWorkspaceRoot(): string {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
            throw new Error('Open a folder or workspace in VS Code before running the agent.');
        }
        return folder.uri.fsPath;
    }

    private getConfig() {
        const cfg = vscode.workspace.getConfiguration('ollamaAgent');
        return {
            model: cfg.get<string>('model', 'qwen3.5:4b'),
            host: cfg.get<string>('host', 'http://127.0.0.1:11434'),
            contextLength: cfg.get<number>('contextLength', 16384),
        };
    }

    private buildEditorContext(root: string): string {
        const editor = vscode.window.activeTextEditor;
        const parts: string[] = [];

        if (editor) {
            const rel = vscode.workspace.asRelativePath(editor.document.uri, false);
            parts.push(`Active file: ${rel}`);
            if (!editor.selection.isEmpty) {
                const selected = editor.document.getText(editor.selection);
                parts.push(`Selected code:\n\`\`\`\n${selected.slice(0, 3000)}\n\`\`\``);
            }
        }

        const diagnostics = vscode.languages
            .getDiagnostics()
            .flatMap(([uri, diags]) =>
                diags
                    .filter((d) => d.severity === vscode.DiagnosticSeverity.Error)
                    .map(
                        (d) =>
                            `${vscode.workspace.asRelativePath(uri, false)}:${d.range.start.line + 1}: ${d.message}`
                    )
            )
            .slice(0, 15);

        if (diagnostics.length > 0) {
            parts.push(`Current VS Code LSP Errors:\n${diagnostics.join('\n')}`);
        }

        return parts.join('\n\n');
    }

    private createRegistry(): ToolRegistry {
        const registry = new ToolRegistry();
        registerFileTools(registry);
        registerRepoMapTool(registry);
        registerCodebaseIntelligenceTools(registry);
        registerProjectKnowledgeTool(registry);
        registerMultiFileEditTool(registry);
        registerGitTools(registry);
        registerGitIntelligenceTools(registry);
        registerDiagnosticsTool(registry);
        registerTerminalTool(registry, (command) => this.requestCommandApproval(command));
        registerPythonTool(registry, (command) => this.requestCommandApproval(command));
        return registry;
    }

    private requestCommandApproval(command: string): Promise<boolean> {
        const approvalId = `appr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        this.post({ type: 'approval_request', approvalId, command });
        return new Promise<boolean>((resolve) => {
            this.pendingApprovals.set(approvalId, resolve);
        });
    }

    private async handleRollback() {
        // Notifications, not feed errors: a feed error would mark a running task as finished.
        if (this.isRunning) {
            vscode.window.showWarningMessage('Wait for the current task to finish before using Undo.');
            return;
        }
        this.isRunning = true;
        try {
            const snapshot = this.lastSnapshot;
            if (!snapshot) {
                vscode.window.showInformationMessage('Nothing to undo. Undo needs a Git repository and a task that changed files.');
                return;
            }
            const recovery = new RecoveryManager(this.getWorkspaceRoot());
            const plan = await recovery.planRollback(snapshot);
            const kept = plan.skipped.length
                ? `\n\nLeft alone because they changed since the task finished:\n${plan.skipped.join('\n')}`
                : '';
            if (plan.restore.length === 0) {
                vscode.window.showInformationMessage(`Nothing to undo.${kept}`);
                return;
            }
            const answer = await vscode.window.showWarningMessage(
                `Undo the last task's changes to ${plan.restore.length} file(s)?`,
                {
                    modal: true,
                    detail: `${plan.restore.map((change) => change.path).join('\n')}\n\nEdits you made to these files while the task was running will be undone too.${kept}`,
                },
                'Undo'
            );
            if (answer !== 'Undo') return;
            const restored = await recovery.rollbackToSnapshot(snapshot, plan.restore.map((change) => change.path));
            this.lastSnapshot = undefined;
            vscode.window.showInformationMessage(`Undid changes to ${restored.length} file(s).`);
        } catch (err: any) {
            this.post({ type: 'error', message: err?.message || String(err) });
        } finally {
            this.isRunning = false;
        }
    }

    private async handlePrompt(
        prompt: string,
        mode: 'harness' | 'direct' | 'debug' | 'review'
    ) {
        if (this.isRunning) {
            this.post({ type: 'error', message: 'An agent task is already running. Stop it or wait for completion.' });
            return;
        }
        this.isRunning = true;
        this.abortActiveRun();
        const abortController = new AbortController();
        this.activeAbortController = abortController;
        let recovery: RecoveryManager | undefined;
        let before: string | undefined;

        try {
            const root = this.getWorkspaceRoot();
            const { model, host, contextLength } = this.getConfig();
            const ollama = new OllamaClient(model, host, contextLength);
            const registry = this.createRegistry();
            recovery = new RecoveryManager(root);
            before = await recovery.snapshot().catch(() => undefined);
            // Without a snapshot, Undo must not silently fall back to an older task.
            if (!before) this.lastSnapshot = undefined;

            const detector = new DependencyDetector(root);
            const env = await detector.detect();
            const envSummary = detector.formatForPrompt(env);
            const editorCtx = this.buildEditorContext(root);
            const enrichedPrompt = [prompt, editorCtx].filter(Boolean).join('\n\n');

            let toolCounter = 0;
            const activeToolIds = new Map<string, string>();

            const forwardAgentEvent = (ev: any) => {
                if (abortController.signal.aborted) return;
                if (ev.type === 'token') this.post({ type: 'token', text: ev.text });
                if (ev.type === 'tool_start') {
                    const id = `tool-${++toolCounter}`;
                    activeToolIds.set(ev.name, id);
                    this.post({ type: 'tool_start', id, name: ev.name, args: ev.args });
                }
                if (ev.type === 'tool_end') {
                    const id = activeToolIds.get(ev.name) || `tool-${toolCounter}`;
                    this.post({ type: 'tool_end', id, name: ev.name, result: ev.result });
                }
                if (ev.type === 'phase_change') {
                    this.post({ type: 'phase_change', status: ev.status, detail: ev.detail });
                }
                if (ev.type === 'plan_created') {
                    this.post({ type: 'plan_created', plan: ev.plan });
                }
                if (ev.type === 'step_start') {
                    this.post({
                        type: 'step_update',
                        stepId: ev.step.id,
                        status: 'EXECUTING',
                        title: ev.step.title,
                        role: ev.step.role,
                    });
                }
                if (ev.type === 'step_done') {
                    this.post({
                        type: 'step_update',
                        stepId: ev.step.id,
                        status: 'COMPLETED',
                        title: ev.step.title,
                        role: ev.step.role,
                    });
                }
                if (ev.type === 'subagent_start') {
                    this.post({
                        type: 'phase_change',
                        status: 'EXECUTING',
                        detail: `Subagent: ${ev.role}`,
                    });
                }
                if (ev.type === 'subagent_end') {
                    this.post({
                        type: 'phase_change',
                        status: ev.result?.success ? 'VERIFYING' : 'RECOVERING',
                        detail: `Finished ${ev.role} (${ev.result?.iterationsUsed ?? 0} turns)`,
                    });
                }
            };

            if (mode === 'review') {
                const reviewer = new CodeReviewer(ollama, registry, root);
                const report = await reviewer.reviewDiff(prompt, abortController.signal);
                this.post({
                    type: 'review_report',
                    approved: report.approved,
                    summary: report.summary,
                    findingsCount: report.findings.length,
                });
                this.post({ type: 'done', finalResponse: report.summary });
                return;
            }

            if (mode === 'debug') {
                const loop = new DebugLoop(ollama, registry, root);
                const cmd = prompt.trim() || env.scripts['test'] || 'npx tsc --noEmit';
                const res = await loop.runUntilGreen(cmd, forwardAgentEvent, 2, abortController.signal);
                this.post({
                    type: 'done',
                    finalResponse: res.passed ? 'Diagnostics cleared.' : 'Max debug cycles reached.',
                });
                return;
            }

            if (mode === 'direct') {
                // Clearing the chat replaces this array, which tells a late run not to restore it.
                const history = this.chatHistory;
                const runtime = new AgentRuntime(
                    ollama,
                    registry,
                    root,
                    `You are an autonomous VS Code coding agent.\n${envSummary}`,
                    history
                );
                this.post({ type: 'phase_change', status: 'EXECUTING', detail: 'Quick Chat running.' });
                let final: string;
                try {
                    final = await runtime.run(enrichedPrompt, forwardAgentEvent, vscode.workspace.getConfiguration('ollamaAgent').get<number>('maxIterations', 12), {
                        maxToolCalls: vscode.workspace.getConfiguration('ollamaAgent').get<number>('maxToolCalls', 50),
                        requestTimeoutMs: vscode.workspace.getConfiguration('ollamaAgent').get<number>('requestTimeout', 180000),
                        timeoutMs: vscode.workspace.getConfiguration('ollamaAgent').get<number>('executionTimeout', 900000),
                        maxRetries: vscode.workspace.getConfiguration('ollamaAgent').get<number>('maxRetries', 2),
                        signal: abortController.signal,
                    });
                } finally {
                    // Stopped or failed turns are kept too, so the user can ask to continue.
                    if (this.chatHistory === history) {
                        this.chatHistory = runtime.history;
                    }
                }
                this.post({ type: 'done', finalResponse: final });
                return;
            }

            const harness = new AgentHarness(ollama, registry, root, {
                systemPrompt: `You are an autonomous VS Code coding agent.\n${envSummary}`,
                signal: abortController.signal
            });
            const checkpoint = await harness.run(this.sessionId, enrichedPrompt, forwardAgentEvent, false);
            this.post({ type: 'done', finalResponse: `Task finished with status: ${checkpoint.status}` });
        } catch (err: any) {
            if (!abortController.signal.aborted) {
                const message = err?.message || String(err);
                this.post({ type: 'error', message });
            }
        } finally {
            if (this.activeAbortController === abortController) {
                this.activeAbortController = undefined;
            }
            if (recovery && before) {
                const snapshot = await recovery.finish(this.sessionId, before).catch(() => undefined);
                // A task that changed nothing keeps the previous task undoable.
                if (snapshot) this.lastSnapshot = snapshot;
            }
            this.isRunning = false;
        }
    }

    private post(message: HostToWebviewMessage) {
        this.view?.webview.postMessage(message);
    }
}
