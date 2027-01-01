import * as fs from 'fs/promises';
import * as path from 'path';

// A package-manager call: runner, optional flags, optional "run", then the script name.
const SCRIPT_CALL = /\b(npm|pnpm|yarn|bun)(?:\s+-{1,2}[\w-]+)*\s+(?:(run|run-script)(?:\s+-{1,2}[\w-]+)*\s+)?([\w:./-]+)/g;
// Without "run", npm only treats these as scripts. The others accept any script name.
const NPM_SHORTCUTS: Record<string, string> = { test: 'test', t: 'test', start: 'start', stop: 'stop', restart: 'restart' };
const CHANGES_PACKAGE = /(^|\s)(cd|pushd)\s|\s(--prefix|--cwd|--dir|--workspaces?|--filter|-w|-C)\b/;

function calledScripts(command: string): string[] {
    return Array.from(command.matchAll(SCRIPT_CALL), ([, runner, run, name]) =>
        !run && runner === 'npm' ? NPM_SHORTCUTS[name] : name
    ).filter((name): name is string => Boolean(name));
}

/**
 * Text for the approval prompt. "npm run test" says nothing about what will execute, so
 * append the package.json scripts it leads to, including nested and pre/post scripts.
 */
export async function describeCommand(command: string, workspaceRoot: string): Promise<string> {
    const queue = calledScripts(command);
    if (queue.length === 0) return command;

    let scripts: Record<string, unknown>;
    try {
        const pkg = JSON.parse(await fs.readFile(path.join(workspaceRoot, 'package.json'), 'utf-8'));
        scripts = pkg?.scripts ?? {};
    } catch {
        return `${command}\n\nWarning: package.json could not be read, so the scripts this runs are unknown.`;
    }

    const lines: string[] = [];
    const seen = new Set<string>();
    // The queue grows as scripts call other scripts; "seen" stops cycles.
    for (let i = 0; i < queue.length; i++) {
        for (const name of [`pre${queue[i]}`, queue[i], `post${queue[i]}`]) {
            const body = Object.prototype.hasOwnProperty.call(scripts, name) ? scripts[name] : undefined;
            if (typeof body !== 'string' || seen.has(name)) continue;
            seen.add(name);
            // Quoted so a script containing newlines cannot fake extra prompt text.
            lines.push(`  ${name}: ${JSON.stringify(body)}`);
            queue.push(...calledScripts(body));
        }
    }

    const parts = [command];
    if (lines.length) parts.push(`Runs these package.json scripts:\n${lines.join('\n')}`);
    if ([command, ...lines].some((text) => CHANGES_PACKAGE.test(text))) {
        parts.push('Warning: this may target another folder or package, whose scripts are not shown here.');
    }
    return parts.join('\n\n');
}
