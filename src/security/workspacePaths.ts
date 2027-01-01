import * as fs from 'fs/promises';
import * as path from 'path';

function isWithin(root: string, candidate: string): boolean {
    const relative = path.relative(root, candidate);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

/** Git config and hooks can execute commands, so file tools must never reach them. */
function touchesGitDirectory(root: string, candidate: string): boolean {
    return path.relative(root, candidate).split(path.sep)
        // Case and trailing dots/spaces are ignored by some filesystems.
        .some((segment) => segment.toLowerCase().replace(/[. ]+$/, '') === '.git');
}

/**
 * Resolve a workspace-relative path while checking both lexical traversal and
 * symlink resolution. For a new file, the nearest existing parent is realpathed.
 * This is defense in depth, not an OS-level sandbox (there remains a narrow TOCTOU
 * window between validation and a later filesystem operation).
 */
export async function resolveWorkspacePath(workspaceRoot: string, targetPath: string): Promise<string> {
    if (typeof targetPath !== 'string' || targetPath.length === 0 || targetPath.includes('\0')) {
        throw new Error('A non-empty, valid workspace-relative path is required.');
    }
    if (path.isAbsolute(targetPath)) {
        throw new Error(`Access denied: absolute paths are not allowed: "${targetPath}".`);
    }

    const root = await fs.realpath(path.resolve(workspaceRoot));
    const lexical = path.resolve(root, targetPath);
    if (!isWithin(root, lexical)) {
        throw new Error(`Access denied: "${targetPath}" is outside the workspace.`);
    }

    let existing = lexical;
    const missing: string[] = [];
    while (true) {
        try {
            await fs.lstat(existing);
            break;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
            const parent = path.dirname(existing);
            if (parent === existing) throw error;
            missing.unshift(path.basename(existing));
            existing = parent;
        }
    }

    const realExisting = await fs.realpath(existing);
    const resolved = path.resolve(realExisting, ...missing);
    if (!isWithin(root, realExisting) || !isWithin(root, resolved)) {
        throw new Error(`Access denied: "${targetPath}" resolves outside the workspace (possibly through a symlink).`);
    }
    // Check both forms: the requested path, and where symlinks actually lead.
    if (touchesGitDirectory(root, lexical) || touchesGitDirectory(root, resolved)) {
        throw new Error(`Access denied: "${targetPath}" is inside a .git directory.`);
    }
    return resolved;
}
