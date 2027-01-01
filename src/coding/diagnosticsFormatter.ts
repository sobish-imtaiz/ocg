export type DiagnosticSeverity = 'error' | 'warning' | 'information' | 'hint';

export interface WorkspaceDiagnostic {
    file: string;
    line: number;
    column: number;
    severity: DiagnosticSeverity;
    message: string;
    source?: string;
    code?: string | number;
}

export interface DiagnosticsResult {
    total: number;
    returned: number;
    truncated: boolean;
    diagnostics: WorkspaceDiagnostic[];
}

const SEVERITY_ORDER: Record<DiagnosticSeverity, number> = {
    error: 0,
    warning: 1,
    information: 2,
    hint: 3,
};

/** Stable, bounded diagnostic output suitable for an agent tool response. */
export function formatWorkspaceDiagnostics(
    items: WorkspaceDiagnostic[],
    options: { includeWarnings?: boolean; limit?: number } = {}
): DiagnosticsResult {
    const includeWarnings = options.includeWarnings === true;
    const requestedLimit = Number.isFinite(options.limit) ? Math.floor(options.limit as number) : 100;
    const limit = Math.max(1, Math.min(100, requestedLimit));
    const filtered = items
        .filter((item) => item.severity === 'error' || (includeWarnings && item.severity === 'warning'))
        .slice()
        .sort((a, b) =>
            SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
            a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column ||
            a.message.localeCompare(b.message)
        );
    const diagnostics = filtered.slice(0, limit);
    return {
        total: filtered.length,
        returned: diagnostics.length,
        truncated: filtered.length > diagnostics.length,
        diagnostics,
    };
}
