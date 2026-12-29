import * as fs from 'fs/promises';
import * as path from 'path';

const ALWAYS_IGNORED = new Set([
    '.git', 'node_modules', 'dist', 'build', 'coverage', '.venv', 'venv',
    '__pycache__', '.ollama-agent', '.next', '.nuxt', 'vendor', 'target',
]);

interface IgnoreRule {
    base: string;
    pattern: string;
    regex: RegExp;
    negated: boolean;
    directoryOnly: boolean;
    hasSlash: boolean;
}

function globRegex(pattern: string): RegExp {
    let out = '^';
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === '*') {
            if (pattern[i + 1] === '*') {
                i++;
                if (pattern[i + 1] === '/') { i++; out += '(?:.*/)?'; }
                else out += '.*';
            } else out += '[^/]*';
        } else if (ch === '?') out += '[^/]';
        else out += ch.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
    }
    return new RegExp(`${out}(?:/.*)?$`);
}

function parseIgnoreFile(content: string, base: string): IgnoreRule[] {
    const rules: IgnoreRule[] = [];
    for (let raw of content.split(/\r?\n/)) {
        if (!raw || raw === '#') continue;
        if (raw.startsWith('\\#') || raw.startsWith('\\!')) raw = raw.slice(1);
        else if (raw.startsWith('#')) continue;
        let negated = false;
        if (raw.startsWith('!')) { negated = true; raw = raw.slice(1); }
        if (!raw) continue;
        raw = raw.replace(/\\([ #!])/g, '$1');
        const anchored = raw.startsWith('/');
        if (anchored) raw = raw.slice(1);
        const directoryOnly = raw.endsWith('/');
        if (directoryOnly) raw = raw.slice(0, -1);
        if (!raw) continue;
        const hasSlash = raw.includes('/') || anchored;
        rules.push({ base, pattern: raw, regex: globRegex(raw), negated, directoryOnly, hasSlash });
    }
    return rules;
}

function isIgnored(relativePath: string, isDirectory: boolean, rules: IgnoreRule[]): boolean {
    let ignored = false;
    const normalized = relativePath.split(path.sep).join('/');
    for (const rule of rules) {
        const local = rule.base ? path.posix.relative(rule.base, normalized) : normalized;
        if (local.startsWith('../') || local === '..' || local.startsWith('/')) continue;
        let matches = false;
        if (rule.directoryOnly) {
            const segments = local.split('/');
            const directorySegments = isDirectory ? segments : segments.slice(0, -1);
            if (rule.hasSlash) {
                const directoryPath = directorySegments.join('/');
                matches = directoryPath.length > 0 && rule.regex.test(directoryPath);
            } else {
                matches = directorySegments.some((segment) => rule.regex.test(segment));
            }
        } else if (rule.hasSlash) matches = rule.regex.test(local);
        else matches = local.split('/').some((segment) => rule.regex.test(segment));
        if (matches) ignored = !rule.negated;
    }
    return ignored;
}

/**
 * Enumerate regular source files while honoring nested .gitignore rules.
 * Symlinks and common generated/vendor directories are always skipped.
 */
export async function collectWorkspaceSourceFiles(
    workspaceRoot: string,
    options: { extensions: RegExp; maxFiles: number; includeHidden?: boolean }
): Promise<string[]> {
    const root = await fs.realpath(workspaceRoot);
    const files: string[] = [];

    const walk = async (directory: string, inheritedRules: IgnoreRule[]): Promise<void> => {
        if (files.length >= options.maxFiles) return;
        let entries: import('fs').Dirent[];
        try { entries = await fs.readdir(directory, { withFileTypes: true }); }
        catch { return; }

        const relativeDir = path.relative(root, directory).split(path.sep).join('/');
        let rules = inheritedRules;
        try {
            const ignoreText = await fs.readFile(path.join(directory, '.gitignore'), 'utf8');
            rules = [...inheritedRules, ...parseIgnoreFile(ignoreText, relativeDir === '.' ? '' : relativeDir)];
        } catch { /* no local ignore file */ }

        for (const entry of entries) {
            if (files.length >= options.maxFiles) break;
            if (entry.name === '.gitignore' || entry.isSymbolicLink()) continue;
            if (ALWAYS_IGNORED.has(entry.name)) continue;
            if (!options.includeHidden && entry.name.startsWith('.') && entry.name !== '.github') continue;
            const full = path.join(directory, entry.name);
            const relative = path.relative(root, full).split(path.sep).join('/');
            if (isIgnored(relative, entry.isDirectory(), rules)) continue;
            if (entry.isDirectory()) await walk(full, rules);
            else if (entry.isFile() && options.extensions.test(entry.name)) files.push(full);
        }
    };

    await walk(root, []);
    return files;
}
