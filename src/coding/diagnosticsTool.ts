import * as path from 'path';
import * as vscode from 'vscode';
import { z } from 'zod';
import { ToolRegistry } from '../toolRegistry';
import { formatWorkspaceDiagnostics, WorkspaceDiagnostic } from './diagnosticsFormatter';

const schema = z.object({
    include_warnings: z.boolean().optional().default(false),
    limit: z.number().int().min(1).max(100).optional().default(100),
});

/** Registers a read-only view of diagnostics already published by VS Code language services. */
export function registerDiagnosticsTool(registry: ToolRegistry): void {
    registry.register({
        name: 'get_workspace_diagnostics',
        description: 'Read current VS Code language-server diagnostics for the open workspace. Returns errors by default; optionally include warnings. This tool does not run commands or modify files.',
        schema,
        jsonSchema: {
            type: 'object',
            properties: {
                include_warnings: { type: 'boolean', description: 'Include warnings as well as errors. Defaults to false.' },
                limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum diagnostics to return. Defaults to 100.' },
            },
            additionalProperties: false,
        },
        execute: async (args, workspaceRoot) => {
            const root = path.resolve(workspaceRoot);
            const collected: WorkspaceDiagnostic[] = [];
            for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
                if (uri.scheme !== 'file') continue;
                const absolutePath = path.resolve(uri.fsPath);
                const relative = path.relative(root, absolutePath);
                if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
                for (const diagnostic of diagnostics) {
                    let severity: WorkspaceDiagnostic['severity'];
                    switch (diagnostic.severity) {
                        case vscode.DiagnosticSeverity.Error: severity = 'error'; break;
                        case vscode.DiagnosticSeverity.Warning: severity = 'warning'; break;
                        case vscode.DiagnosticSeverity.Information: severity = 'information'; break;
                        default: severity = 'hint';
                    }
                    const code = typeof diagnostic.code === 'string' || typeof diagnostic.code === 'number'
                        ? diagnostic.code
                        : diagnostic.code?.value;
                    collected.push({
                        file: relative.split(path.sep).join('/'),
                        line: diagnostic.range.start.line + 1,
                        column: diagnostic.range.start.character + 1,
                        severity,
                        message: diagnostic.message,
                        ...(diagnostic.source ? { source: diagnostic.source } : {}),
                        ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}),
                    });
                }
            }
            const result = formatWorkspaceDiagnostics(collected, {
                includeWarnings: args.include_warnings,
                limit: args.limit,
            });
            return JSON.stringify(result, null, 2);
        },
    });
}
