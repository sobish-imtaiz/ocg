import * as vscode from 'vscode';

export function getSidebarHtml(webview: vscode.Webview): string {
    const nonce = String(Date.now());

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-sideBar-background);
      display: flex;
      flex-direction: column;
      height: 100vh;
    }
    header {
      padding: 8px 10px;
      border-bottom: 1px solid var(--vscode-panel-border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .header-left, .header-right {
      display: flex;
      align-items: center;
      gap: 5px;
    }
    .badge {
      font-size: 11px;
      padding: 2px 6px;
      border-radius: 4px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      font-weight: 600;
    }
    .phase-detail {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      max-width: 180px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    button {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none;
      border-radius: 4px;
      padding: 4px 8px;
      cursor: pointer;
      font-size: 12px;
    }
    button:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
    button:disabled { opacity: 0.45; cursor: default; }
    button.secondary {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    button.danger {
      background: var(--vscode-inputValidation-errorBackground);
      color: var(--vscode-foreground);
      border: 1px solid var(--vscode-inputValidation-errorBorder);
    }
    #subagent-strip {
      display: none;
      padding: 6px 10px;
      border-bottom: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editor-background);
      font-size: 11px;
      gap: 5px;
      flex-direction: column;
    }
    #subagent-strip.visible { display: flex; }
    .role-pills { display: flex; flex-wrap: wrap; gap: 4px; }
    .role-pill {
      padding: 1px 6px;
      border-radius: 999px;
      border: 1px solid var(--vscode-panel-border);
      opacity: 0.65;
    }
    .role-pill.active {
      opacity: 1;
      border-color: var(--vscode-focusBorder);
      background: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
      font-weight: 600;
    }
    .role-pill.done { opacity: 0.95; border-color: var(--vscode-testing-iconPassed); }
    .role-pill.warn { opacity: 0.95; border-color: var(--vscode-testing-iconFailed); }
    #plan-panel {
      display: none;
      padding: 8px 10px;
      border-bottom: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editorWidget-background);
      font-size: 12px;
      max-height: 165px;
      overflow-y: auto;
    }
    #plan-panel.visible { display: block; }
    .step-row { display: flex; gap: 6px; padding: 2px 0; align-items: center; }
    .step-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--vscode-descriptionForeground); flex-shrink: 0; }
    .step-dot.EXECUTING { background: var(--vscode-progressBar-background); }
    .step-dot.COMPLETED { background: var(--vscode-testing-iconPassed); }
    .step-dot.FAILED { background: var(--vscode-testing-iconFailed); }
    .role-tag {
      font-size: 10px;
      padding: 1px 5px;
      border-radius: 3px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      text-transform: uppercase;
    }
    #feed {
      flex: 1;
      overflow-y: auto;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .msg {
      padding: 8px 10px;
      border-radius: 6px;
      line-height: 1.45;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .msg.user {
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border);
      align-self: flex-end;
      max-width: 92%;
    }
    .msg.assistant {
      background: var(--vscode-editor-background);
      border: 1px solid var(--vscode-panel-border);
    }
    .msg.system-note {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      border-left: 2px solid var(--vscode-focusBorder);
      padding: 4px 8px;
      background: transparent;
    }
    details.tool-card {
      border: 1px solid var(--vscode-panel-border);
      border-radius: 5px;
      padding: 5px 8px;
      background: var(--vscode-editorWidget-background);
      font-size: 12px;
    }
    details.tool-card summary {
      cursor: pointer;
      font-family: var(--vscode-editor-font-family);
      color: var(--vscode-textLink-foreground);
    }
    details.tool-card pre {
      margin: 6px 0 0;
      max-height: 180px;
      overflow: auto;
      font-size: 11px;
      white-space: pre-wrap;
    }
    .approval-box {
      border: 1px solid var(--vscode-inputValidation-warningBorder);
      background: var(--vscode-inputValidation-warningBackground);
      padding: 8px;
      border-radius: 5px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .approval-actions { display: flex; gap: 6px; }
    footer {
      border-top: 1px solid var(--vscode-panel-border);
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .toolbar { display: flex; gap: 6px; align-items: center; justify-content: space-between; }
    .footer-actions { display: flex; justify-content: flex-end; gap: 6px; }
    select, textarea {
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border);
      border-radius: 4px;
      font-family: inherit;
      font-size: 12px;
    }
    select#model-select { max-width: 145px; padding: 2px 4px; }
    textarea {
      width: 100%;
      min-height: 58px;
      resize: vertical;
      padding: 6px 8px;
    }
  </style>
</head>
<body>
  <header>
    <div class="header-left">
      <span id="status-badge" class="badge">IDLE</span>
      <span id="phase-detail" class="phase-detail"></span>
    </div>
    <div class="header-right">
      <select id="model-select" title="Ollama model"></select>
      <button id="refresh-models-btn" class="secondary" title="Refresh Ollama models">↻</button>
      <button id="undo-btn" class="secondary" title="Rollback last Git snapshot">Undo</button>
      <button id="new-btn" class="secondary">New</button>
    </div>
  </header>

  <div id="subagent-strip">
    <div class="role-pills" id="role-pills"></div>
    <div id="subagent-detail" class="phase-detail" style="max-width:none;"></div>
  </div>

  <div id="plan-panel">
    <div style="font-weight:600; margin-bottom:4px;">Execution Plan</div>
    <div id="plan-steps"></div>
  </div>

  <div id="feed"></div>

  <footer>
    <div class="toolbar">
      <select id="mode-select">
        <option value="harness">Plan & Execute</option>
        <option value="direct">Quick Chat</option>
        <option value="debug">Fix Build / Tests</option>
        <option value="review">Review Git Diff</option>
      </select>
      <span style="font-size:11px; opacity:0.75;">/plan /debug /review /undo /clear</span>
    </div>
    <textarea id="prompt-input" placeholder="Ask Ollama Agent... (Enter to send, Shift+Enter for newline)"></textarea>
    <div class="footer-actions">
      <button id="stop-btn" class="danger" disabled>Stop</button>
      <button id="send-btn">Send</button>
    </div>
  </footer>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const feed = document.getElementById('feed');
    const promptInput = document.getElementById('prompt-input');
    const modeSelect = document.getElementById('mode-select');
    const modelSelect = document.getElementById('model-select');
    const statusBadge = document.getElementById('status-badge');
    const modelLabel = document.getElementById('model-label');
    const phaseDetail = document.getElementById('phase-detail');
    const subagentStrip = document.getElementById('subagent-strip');
    const rolePillsEl = document.getElementById('role-pills');
    const subagentDetail = document.getElementById('subagent-detail');
    const planPanel = document.getElementById('plan-panel');
    const planSteps = document.getElementById('plan-steps');
    const sendBtn = document.getElementById('send-btn');
    const stopBtn = document.getElementById('stop-btn');

    const ROLES = ['planner', 'explorer', 'coder', 'debugger', 'tester', 'reviewer'];
    const pillMap = new Map();
    for (const r of ROLES) {
      const pill = document.createElement('span');
      pill.className = 'role-pill';
      pill.textContent = r;
      rolePillsEl.appendChild(pill);
      pillMap.set(r, pill);
    }

    let currentAssistantEl = null;
    const toolCards = new Map();
    const stepDots = new Map();

    function escapeHtml(s) {
      return String(s)
        .replace(/&/g, '&')
        .replace(/</g, '<')
        .replace(/>/g, '>')
        .replace(/"/g, '"');
    }

    function setRunning(running) {
      sendBtn.disabled = running;
      stopBtn.disabled = !running;
    }

    function appendMessage(role, text) {
      const div = document.createElement('div');
      div.className = 'msg ' + role;
      div.textContent = text;
      feed.appendChild(div);
      feed.scrollTop = feed.scrollHeight;
      return div;
    }

    function sendPrompt() {
      const raw = promptInput.value.trim();
      if (!raw) return;

      if (raw === '/undo') {
        vscode.postMessage({ type: 'rollback_snapshot' });
        promptInput.value = '';
        return;
      }
      if (raw === '/clear') {
        vscode.postMessage({ type: 'new_session' });
        promptInput.value = '';
        return;
      }

      let mode = modeSelect.value;
      let prompt = raw;
      if (raw.startsWith('/plan ')) { mode = 'harness'; prompt = raw.slice(6); }
      if (raw.startsWith('/debug')) { mode = 'debug'; prompt = raw.slice(6).trim() || 'npx tsc --noEmit'; }
      if (raw.startsWith('/review')) { mode = 'review'; prompt = raw.slice(7).trim() || 'Review uncommitted changes'; }

      appendMessage('user', prompt);
      currentAssistantEl = null;
      promptInput.value = '';
      setRunning(true);
      vscode.postMessage({ type: 'submit_prompt', prompt, mode });
    }

    sendBtn.addEventListener('click', sendPrompt);
    stopBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'abort_run' });
      setRunning(false);
    });
    document.getElementById('refresh-models-btn').addEventListener('click', () => {
      vscode.postMessage({ type: 'request_models' });
    });
    modelSelect.addEventListener('change', () => {
      vscode.postMessage({ type: 'select_model', model: modelSelect.value });
    });
    document.getElementById('new-btn').addEventListener('click', () => vscode.postMessage({ type: 'new_session' }));
    document.getElementById('undo-btn').addEventListener('click', () => vscode.postMessage({ type: 'rollback_snapshot' }));
    document.getElementById('stop-btn').addEventListener('click', () => vscode.postMessage({ type: 'stop_execution' }));

    promptInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendPrompt();
      }
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      switch (msg.type) {
        case 'session_reset':
          feed.innerHTML = '';
          planPanel.classList.remove('visible');
          subagentStrip.classList.remove('visible');
          planSteps.innerHTML = '';
          stepDots.clear();
          currentAssistantEl = null;
          statusBadge.textContent = 'IDLE';
          modelLabel.textContent = msg.model;
          phaseDetail.textContent = '';
          subagentDetail.textContent = '';
          for (const p of pillMap.values()) p.className = 'role-pill';
          if (msg.model) modelSelect.value = msg.model;
          setRunning(false);
          break;

        case 'models_loaded': {
          modelSelect.innerHTML = '';
          for (const m of msg.models) {
            const opt = document.createElement('option');
            opt.value = m;
            opt.textContent = m;
            if (m === msg.currentModel) opt.selected = true;
            modelSelect.appendChild(opt);
          }
          break;
        }

        case 'phase_change':
          statusBadge.textContent = msg.status;
          phaseDetail.textContent = msg.detail || '';
          phaseDetail.title = msg.detail || '';
          break;

        case 'plan_created':
          planSteps.innerHTML = '';
          stepDots.clear();
          for (const s of msg.plan.steps) {
            const row = document.createElement('div');
            row.className = 'step-row';
            const dot = document.createElement('span');
            dot.className = 'step-dot ' + s.status;
            const tag = document.createElement('span');
            tag.className = 'role-tag';
            tag.textContent = s.role || 'coder';
            const label = document.createElement('span');
            label.textContent = s.id + ': ' + s.title;
            row.appendChild(dot);
            row.appendChild(tag);
            row.appendChild(label);
            planSteps.appendChild(row);
            stepDots.set(s.id, dot);
          }
          planPanel.classList.add('visible');
          break;

        case 'step_update': {
          const dot = stepDots.get(msg.stepId);
          if (dot) dot.className = 'step-dot ' + msg.status;
          break;
        }

        case 'subagent_start': {
          subagentStrip.classList.add('visible');
          for (const [r, pill] of pillMap.entries()) {
            if (r === msg.role) pill.className = 'role-pill active';
          }
          subagentDetail.textContent = '[' + msg.role + '] ' + (msg.instructions || '').slice(0, 140);
          appendMessage('system-note', 'Subagent started: ' + msg.role);
          break;
        }

        case 'subagent_end': {
          const pill = pillMap.get(msg.role);
          if (pill) {
            pill.className = 'role-pill ' + (msg.result?.success ? 'done' : 'warn');
          }
          const turns = msg.result?.iterationsUsed ?? 0;
          const files = msg.result?.touchedFiles?.length ? ' (' + msg.result.touchedFiles.join(', ') + ')' : '';
          subagentDetail.textContent = '[' + msg.role + '] finished in ' + turns + ' turns' + files;
          break;
        }

        case 'token':
          if (!currentAssistantEl) {
            currentAssistantEl = appendMessage('assistant', '');
          }
          currentAssistantEl.textContent += msg.text;
          feed.scrollTop = feed.scrollHeight;
          break;

        case 'tool_start': {
          currentAssistantEl = null;
          const details = document.createElement('details');
          details.className = 'tool-card';
          const summary = document.createElement('summary');
          summary.textContent = 'Running: ' + msg.name + '(' + JSON.stringify(msg.args) + ')';
          const pre = document.createElement('pre');
          pre.textContent = 'Executing...';
          details.appendChild(summary);
          details.appendChild(pre);
          feed.appendChild(details);
          toolCards.set(msg.id, { summary, pre });
          feed.scrollTop = feed.scrollHeight;
          break;
        }

        case 'tool_end': {
          const card = toolCards.get(msg.id);
          if (card) {
            card.summary.textContent = card.summary.textContent.replace('Running:', 'Done:');
            card.pre.textContent = msg.result;
          }
          break;
        }

        case 'approval_request': {
          const box = document.createElement('div');
          box.className = 'approval-box';
          box.innerHTML = '<div><strong>Approve command?</strong> <code>' + escapeHtml(msg.command) + '</code></div>';
          const actions = document.createElement('div');
          actions.className = 'approval-actions';
          const yes = document.createElement('button');
          yes.textContent = 'Allow';
          const no = document.createElement('button');
          no.className = 'secondary';
          no.textContent = 'Reject';
          yes.onclick = () => {
            vscode.postMessage({ type: 'approval_response', approvalId: msg.approvalId, approved: true });
            box.remove();
          };
          no.onclick = () => {
            vscode.postMessage({ type: 'approval_response', approvalId: msg.approvalId, approved: false });
            box.remove();
          };
          actions.appendChild(yes);
          actions.appendChild(no);
          box.appendChild(actions);
          feed.appendChild(box);
          feed.scrollTop = feed.scrollHeight;
          break;
        }

        case 'review_report':
          appendMessage(
            'assistant',
            'Code Review (' + (msg.approved ? 'APPROVED' : 'NEEDS ATTENTION') + ', ' + msg.findingsCount + ' findings): ' + msg.summary
          );
          break;

        case 'done':
          statusBadge.textContent = 'COMPLETED';
          currentAssistantEl = null;
          setRunning(false);
          break;

        case 'error':
          statusBadge.textContent = 'ERROR';
          appendMessage('assistant', 'Error: ' + msg.message);
          currentAssistantEl = null;
          setRunning(false);
          break;
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}
