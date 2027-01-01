# Ollama Code Agent

A VS Code sidebar coding agent that runs locally through Ollama. The project is a **TypeScript VS Code extension** (not a Python CLI application). It includes a direct tool loop, a planning harness, sequential specialist subagents, repository tools, Git helpers, and review/debug workflows.

## Phase 0 baseline

Phase 0 focuses on making the existing extension installable, buildable, configurable, and safer to maintain without replacing its architecture.

Included in this baseline:

- One canonical `package.json` with the runtime and development dependencies declared.
- A lockfile whose root metadata and dependency groups match `package.json`.
- `qwen3.5:4b` as the default local model in this project configuration.
- A configurable Ollama host and context length.
- A cumulative subagent tool-call budget enforced **before** tool execution.
- A single timeout budget for the lifetime of each subagent execution (the current Ollama SDK request itself is not forcibly aborted; cancellation is scheduled for the runtime phase).
- A final review gate that is rerun after debugger repairs; a task is not marked complete unless the final review passes.
- Node's built-in test runner for deterministic regression tests.

## Requirements

- Node.js 20 or newer (Node.js 22 LTS recommended).
- npm 10 or newer.
- VS Code 1.90 or newer.
- Ollama installed and running locally.
- The configured model pulled into Ollama.

The extension does not require an external AI API. Ollama is the model provider. The VS Code extension still uses the local VS Code API and local workspace tools.

## Install

From the project root:

```bash
npm ci
```

If you do not have the model yet:

```bash
ollama pull qwen3.5:4b
```

Start Ollama if its service is not already running:

```bash
ollama serve
```

Verify the model is available:

```bash
ollama list
curl http://127.0.0.1:11434/api/tags
```

## Build and test

```bash
npm run compile
npm test
npm run bundle
```

Or run the compile and bundle checks together:

```bash
npm run check
```

`npm test` compiles the TypeScript project first and then runs the Node.js regression tests from `tests/`.

## Run in VS Code

1. Open this repository in VS Code.
2. Run `npm ci` and `npm run compile`.
3. Press `F5` to launch the Extension Development Host using the included `.vscode/launch.json` configuration.
4. Open a project folder in the Extension Development Host.
5. Open **Ollama Code Agent** from the Activity Bar.
6. Submit a task in the Agent sidebar.

For a bundled build, run `npm run bundle`; the extension entry point is `dist/extension.js`.

## Configuration

Open VS Code Settings and search for `Ollama Agent`.

| Setting | Default | Purpose |
|---|---|---|
| `ollamaAgent.model` | `qwen3.5:4b` | Ollama model tag |
| `ollamaAgent.host` | `http://127.0.0.1:11434` | Local Ollama server URL |
| `ollamaAgent.contextLength` | `16384` | Context length requested from Ollama |

The context setting is a starting profile, not a promise that every machine can run the model at that context efficiently. Increase it only after checking RAM usage and inference latency.

## Existing architecture

```text
src/
├── agents/          # Specialist agents, router, orchestrator
├── coding/          # Repository index, multi-file edit, terminal, Git
├── harness/         # Planner, DAG execution, checkpoint, memory, verifier
├── intelligence/    # Review, debug loop, TDD, context compaction, recovery
├── tools/           # Workspace file tools
├── ui/              # VS Code webview and message protocol
├── ollamaClient.ts  # Local Ollama streaming client
├── agentRuntime.ts  # Direct agent loop
├── toolRegistry.ts  # Zod-validated tool registry
└── extension.ts     # VS Code extension activation
```

## Verification notes and current limitations

- Terminal and Python execution require explicit approval. These controls are defense in depth, not an OS sandbox; approved processes still inherit the permissions of the VS Code process.
- Shared runtime cancellation is integrated for model requests and orchestration. Cancelling does not necessarily terminate an external process that has already started.
- The final verifier combines model-based Git diff review with detected project checks (Phase 4). It remains evidence-based and does not guarantee complete correctness.
- Subagents remain sequential. Parallel delegation is intentionally deferred until conflict isolation and recovery are implemented.

## Phase 0 regression tests

The tests cover:

- The subagent tool-call budget is cumulative across model turns.
- A tool call beyond the configured limit is not executed.
- A final model response without tool calls completes successfully.

## License

MIT. See (./LICENSE).


## Phase 1 runtime additions

The direct/Quick Chat path now uses a shared execution loop with explicit iteration, tool-call, request and total-execution budgets. Ollama requests accept an `AbortSignal`, have per-request timeouts, and retry only when a stream fails before producing output. Tool-call batches are budget-checked before any call in the batch is run, and skipped calls receive protocol result messages so the conversation remains well-formed. `ToolRegistry.executeDetailed()` exposes structured execution metadata while the existing string-returning `execute()` API remains backward compatible.

Quick Chat can be stopped with the **Stop** button. Cancellation aborts an in-flight Ollama request and prevents the next tool from starting. A tool that has already started may finish before cancellation is observed; forcibly terminating arbitrary tools is part of the later execution-sandbox phase. The current Stop button intentionally applies to Quick Chat only; full harness/subagent cancellation is not yet wired.

Additional settings: `ollamaAgent.maxRetries`, `ollamaAgent.maxIterations`, and `ollamaAgent.executionTimeout`.

### Phase 1 verification

Run these commands from the extension project root after installing dependencies:

```bash
npm ci
npm test
npm run check
```

`npm test` compiles the extension and runs the Phase 0 agent-limit regression tests plus the Phase 1 execution-loop and cancellation tests. `npm run check` performs the TypeScript build and creates the VS Code extension bundle.

Phase 1 is deliberately scoped to the direct/Quick Chat runtime. The existing harness and specialist subagents still use their existing orchestration loops; their unified cancellation and shared execution budgets will be migrated in a subsequent integration pass rather than changing their behavior implicitly.

## Phase 2 — workspace and execution security

Phase 2 hardens the existing tool boundary without replacing the extension architecture:

- Workspace file paths are checked against a canonical workspace root. Absolute paths, traversal, and symlinks that resolve outside the workspace are rejected.
- File search and repository indexing skip symlinks and common generated/vendor directories. Search is bounded by file size, visited-file count, and result count.
- Terminal commands are never auto-approved by string prefix. Every shell command requires the configured VS Code approval prompt; without an approval handler, terminal execution is disabled.
- Python execution requires explicit approval, accepts exactly one of inline code or a `.py` workspace-relative script, and validates script paths against the workspace.
- Multi-file edits use the same workspace path validation before staging and again before committing.

**Security limitation:** these checks are defense in depth, not a true sandbox. A process explicitly approved by the user can still access files and resources available to the VS Code process. Filesystem validation also cannot completely eliminate time-of-check/time-of-use races. For stronger isolation, run untrusted build/test commands inside a separately configured OS container or sandbox with restricted mounts, network, and credentials.

### Phase 2 verification

Run `npm test` and `npm run check`. The Phase 2 regression tests cover traversal, sibling-prefix paths, symlink escapes, file writes, and mandatory command approval.


## Phase 3 — unified execution and cancellation

Phase 3 moves specialist subagents onto the same `ExecutionLoop` used by Quick Chat. Each specialist now receives the shared iteration, tool-call, request-timeout, retry, and total-execution budgets, while its advertised tool list is restricted to that agent's `allowedTools`. The shared loop retains atomic tool-batch budget checks and sequential tool execution.

Cancellation is propagated from the sidebar into direct runs, harness planning/review requests, specialist subagents, orchestrator delegation, and debug-loop model requests. Harness retry delays are interruptible. The Stop action now cancels direct and harness model requests through the same `AbortSignal` path.

**Remaining process limitation:** a tool or terminal process that has already started may continue until that tool returns. Approval prompts are dismissed on cancellation, and the agent will not start subsequent model/tool steps. This phase does not claim OS-level process termination or sandbox isolation.

### Phase 3 verification

Run `npm ci`, `npm test`, and `npm run check`. The regression suite includes shared-runtime subagent budget checks and pre-cancelled subagent execution.


## Phase 4 — autonomous engineering workflow

Phase 4 makes harness planning and completion checks more project-aware:

- Before planning a new task, the harness detects the project ecosystem and builds a bounded repository symbol map. This context is supplied to the planner and summarized for each specialist step.
- Plan validation rejects duplicate IDs, missing/self dependencies, cycles, and plans larger than six steps. Invalid plans fall back to one safe, sequential task rather than silently dropping dependencies.
- Final verification now combines the model-based diff review with project-declared checks. It detects supported package scripts (`typecheck`, `lint`, `test`, `build`, `check`), pytest configuration, Cargo tests, or Go tests.
- Verification commands are always executed through the existing terminal tool and therefore require explicit user approval. A declined command blocks completion and does not trigger an automatic repair attempt. Failed approved checks become high-severity findings and enter the existing debugger/re-review recovery path.
- The reviewer validates the JSON response shape; malformed or incomplete review output fails closed. Repository indexing skips source files larger than 128 KiB.

The verifier does not install dependencies, invent scripts, or run arbitrary commands from model output. It only proposes detected project checks, but package scripts themselves can run arbitrary project-defined code; inspect and approve each prompt accordingly. A successful command is evidence only for that command, not proof of full correctness.

### Phase 4 verification

```bash
npm ci
npm test
npm run check
```

New tests cover project command detection, verification success/failure/decline, and invalid planner DAGs.

## Phase 5 — Advanced Coding Intelligence

Phase 5 adds deterministic, local codebase intelligence tools:

- `search_codebase` ranks source lines against multiple query terms. This is lexical retrieval, not vector-embedding semantic search.
- `analyze_change_impact` scans imports and references to declarations in a target file and lists likely dependent files. Treat it as an estimate, not a compiler-backed dependency graph.
- `save_project_convention` stores explicit conventions in `.ollama-agent/memory.json`; saved conventions are included in future harness prompts. The agent is instructed to save only confirmed conventions.
- Harness planning adds a small set of code-search results relevant to the goal, and implementation instructions encourage impact analysis before changing shared modules.

The scanner skips symlinks, generated/vendor directories and source files larger than 1 MiB. Search and impact results are advisory; review the affected files and run the project's verification checks before accepting a change.

### Phase 5 verification

```bash
npm ci
npm test
npm run check
```

Try these agent prompts:

1. `Find where user authentication is implemented and explain the request flow.`
2. `Before changing the UserService API, analyze which files may be affected.`
3. `Save this project convention: all API handlers must validate input with the shared schema layer.`

## Phase 6 — Independent Quality Gate and Recovery

Phase 6 strengthens the harness after planned implementation steps:

- An independent tester subagent reviews acceptance criteria and existing test conventions. It may add focused tests, but is instructed not to modify production code, remove/weaken tests, or install dependencies. Test execution continues through the existing terminal approval flow.
- A separate read-only reviewer subagent inspects implementation and tests for regressions, edge cases, and security issues. Its findings are recorded in the session checkpoint and event log; the deterministic verifier remains the authoritative pass/fail gate.
- Final verification now has up to two bounded debugger-repair cycles. Each successful repair is followed by a complete verification rerun. A declined terminal command blocks recovery, and user cancellation is respected.
- Tester/reviewer summaries and recovery notes are stored in the session checkpoint for traceability.

The tester and reviewer are model-driven agents, so their summaries are advisory and can be imperfect. A successful session still requires the existing verification gate to pass. The agent does not automatically roll back user changes or claim that a repair is safe merely because a subagent reports success.

### Phase 6 verification

```bash
npm ci
npm test
npm run check
```

Try a task that changes a shared service or API and ask the agent to add regression coverage. Confirm that the tester uses the existing approval prompt for terminal commands, the reviewer does not edit files, and a failed verification is repaired and re-verified at most twice.

## Phase 7 — Safer multi-file edits

- Multi-file edit requests are limited to 50 operations and 2 MiB per existing file.
- Existing files cannot be replaced wholesale unless `overwrite: true` is explicit; new files can still be created normally.
- Exact search blocks must occur exactly once, preventing accidental first-match edits.
- Optional `expected_hash` (SHA-256 of the previously read UTF-8 file content) rejects stale model edits.
- Changes are staged to temporary files, checked for concurrent modifications, then committed by rename. If a commit step fails, the tool attempts to restore files already committed.
- This is best-effort multi-file rollback, not a filesystem-wide atomic transaction. The bracket check is a lightweight guard, not a TypeScript/JavaScript parser; run the project's actual verifier after edits.

### Phase 7 verification

```bash
npm ci
npm test
npm run check
```

The `apply_multi_file_edit` tool accepts `expected_hash` and `overwrite` per edit. For SHA-256, hash the exact UTF-8 file content returned by `read_file` (including line endings).


## Phase 8 — Gitignore-aware repository intelligence

Phase 8 centralizes workspace file discovery in `src/coding/workspaceScanner.ts` and applies it consistently to repository maps, code search, impact analysis, and `search_files`:

- Honors root and nested `.gitignore` files, including comments, `!` negation, anchored patterns, `*`, `?`, and `**`.
- Always skips symlinks and common generated/vendor directories (`.git`, `node_modules`, `dist`, `build`, `.venv`, `vendor`, and others).
- Keeps explicit file-count and file-size limits in the calling tools so large repositories remain bounded.
- Reuses one scanner to reduce disagreement between what the agent searches and what it indexes.
- Retains the existing workspace-path validation for direct file reads and edits.

The ignore parser implements the common `.gitignore` pattern subset; it is not a complete replacement for Git's matcher (for example, unusual escaped trailing-space and character-class patterns may differ). A negated rule cannot re-include a file beneath a directory that was itself pruned as ignored, matching Git's documented limitation.

Phase 8 also includes small type-safety compatibility fixes in the Phase 7 source (`original == null` for nullable snapshots, definite assignment for final verification, and the existing Stop message in the webview protocol). The inline completion client exposes the FIM request method expected by the existing provider.

### Phase 8 verification

```bash
npm ci
npm test
npm run check
```

The focused scanner tests cover nested ignore files, negated rules, and symlink skipping. Review `.gitignore` rules before asking the agent to search a repository; ignored files are intentionally excluded from its index and search results.

## Phase 9 — Live VS Code diagnostics tool

Phase 9 adds the read-only `get_workspace_diagnostics` tool, which reads diagnostics already published by VS Code language services (TypeScript, ESLint, Python, and other installed providers):

- Returns errors by default; pass `include_warnings: true` to include warnings.
- Reports workspace-relative file paths and 1-based line and column positions, plus message and available source/code metadata.
- Sorts errors before warnings, then by file, line, and column for stable results.
- Limits responses to 100 diagnostics and reports `total`, `returned`, and `truncated` metadata.
- Excludes diagnostics outside the active workspace and ignores non-file URIs.
- Is read-only: it does not run commands, change files, or install dependencies.
- Makes the tool available to the planner, explorer, coder, reviewer, debugger, and tester agents.

Language-server diagnostics can be temporarily incomplete while a project is loading or indexing. Treat them as useful live context, not as a replacement for the project's build and test commands.

Example request:

```text
Inspect current VS Code diagnostics. Group errors by file, explain likely root causes, and fix only errors relevant to my requested task. Re-check diagnostics after editing and run the project's normal verification commands.
```

### Phase 9 verification

```bash
npm ci
npm test
npm run check
```

The new formatter tests verify error-first ordering, optional warning inclusion, and the 100-result cap with truncation metadata.


## Phase 10 — baseline-aware test-driven repair

Phase 10 strengthens the existing debugging and verification path without replacing the harness:

- Before a new harness task is planned, the agent offers to run up to two project-declared test commands and records their initial status and recognizable failures. These commands still use the normal terminal approval prompt. Resumed sessions without an in-memory baseline explicitly report that baseline comparison is unavailable.
- `src/intelligence/testPlanner.ts` selects only project-declared test commands; it never invents shell commands.
- `src/intelligence/testResultParser.ts` extracts recognizable failures from common Jest/Vitest, pytest, Go, Rust, TypeScript and Python output. Parsing is best-effort; opaque command failures remain failures and are not treated as passing.
- `src/intelligence/testBaseline.ts` compares final test output with the initial run and reports pre-existing versus newly observed failures. A known pre-existing failure is still shown as a failing check; the agent must not claim the test suite passed.
- The existing TDD runner now refuses to implement production code unless the RED phase actually fails. Debug recovery is capped at two cycles, and rejected/disabled terminal commands stop the repair loop instead of being mistaken for success.
- Final verification remains authoritative. A model explanation is not evidence that tests passed.

**Limitations:** failure parsing is heuristic and framework-output dependent. Baseline signatures may not match when test names or messages are nondeterministic. Baseline capture runs tests before implementation and therefore requires a separate terminal approval; it can take additional time. It does not provide OS-level isolation for approved project scripts.

### Phase 10 verification

```bash
npm ci
npm test
npm run check
```

New tests cover common failure formats, baseline comparisons, and test-command selection.
