export interface ParsedTestFailure {
    name: string;
    file?: string;
    line?: number;
    message: string;
    signature: string;
}

export interface ParsedTestResult {
    passed: boolean;
    failures: ParsedTestFailure[];
    summary: string;
}

function normalize(value: string): string {
    return value.replace(/\x1b\[[0-9;]*m/g, '').replace(/\\/g, '/').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Parses common Jest/Vitest, Mocha, pytest, Go, Rust and compiler failure output. */
export function parseTestResult(output: string): ParsedTestResult {
    const clean = output.replace(/\x1b\[[0-9;]*m/g, '');
    const failures: ParsedTestFailure[] = [];
    const seen = new Set<string>();
    const add = (name: string, message: string, file?: string, line?: number) => {
        const safeName = name.trim().slice(0, 300) || 'Unnamed failure';
        const safeMessage = message.trim().slice(0, 1200) || safeName;
        const signature = normalize(`${file ?? ''}:${line ?? ''}:${safeName}:${safeMessage}`);
        if (seen.has(signature)) return;
        seen.add(signature);
        failures.push({ name: safeName, message: safeMessage, ...(file ? { file } : {}), ...(line ? { line } : {}), signature });
    };

    // Jest / Vitest / Mocha style: failing test title lines.
    for (const line of clean.split(/\r?\n/)) {
        const match = line.match(/^\s*(?:FAIL|✕|×|✗)\s+(.+)$/i);
        if (match) add(match[1], match[1]);
        const pytest = line.match(/^\s*FAILED\s+(.+?)(?:::\s*(.+?))?(?:\s+-\s+(.+))?$/);
        if (pytest) add([pytest[1], pytest[2]].filter(Boolean).join('::'), pytest[3] || line, pytest[1].split(':')[0], Number(pytest[1].match(/:(\d+)/)?.[1]) || undefined);
        const go = line.match(/^--- FAIL:\s*(.+?)\s+\(/);
        if (go) add(go[1], line);
        const rust = line.match(/^test\s+(.+?)\s+\.\.\.\s+FAILED$/);
        if (rust) add(rust[1], line);
    }

    // Compiler / runtime diagnostics with stable file locations.
    for (const line of clean.split(/\r?\n/)) {
        const ts = line.match(/^(.+?)\((\d+),(\d+)\):\s*error\s+(TS\d+):\s*(.+)$/);
        const py = line.match(/^\s*File "(.+?)", line (\d+).*$/);
        if (ts) add(`${ts[4]} ${ts[1]}`, ts[5], ts[1], Number(ts[2]));
        else if (py) add(`Python error ${py[1]}`, line, py[1], Number(py[2]));
    }

    const failed = /\b(fail(?:ed|ure|ures)?|error|errors)\b/i.test(clean) && !/^\s*(?:0|no)\s+(?:failures|errors)/im.test(clean);
    const passed = !failed && !failures.length && !/^Error:/i.test(clean.trim());
    return {
        passed,
        failures,
        summary: failures.length ? `${failures.length} failure(s) identified.` : passed ? 'No recognizable test failures.' : 'Command reported a failure; detailed test cases could not be parsed.',
    };
}
