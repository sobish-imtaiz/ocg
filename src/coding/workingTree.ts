import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { resolveWorkspacePath } from '../security/workspacePaths';

// Never let repository config run a helper, or a look-alike bare repository supply that config.
export const SAFE_GIT_ARGS = ['-c', 'core.fsmonitor=false', '-c', 'safe.bareRepository=explicit'];

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const NOT_AGENT_DATA = ':(exclude).ollama-agent';
const LOCKFILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'];

function gitRaw(root: string, args: string[], options: { env?: NodeJS.ProcessEnv; input?: string } = {}): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const child = execFile('git', [...SAFE_GIT_ARGS, ...args], {
            cwd: root,
            env: options.env ?? process.env,
            encoding: 'buffer',
            maxBuffer: 64 * 1024 * 1024,
            windowsHide: true,
        }, (error, stdout) => error ? reject(error) : resolve(stdout));
        if (options.input !== undefined) child.stdin?.end(options.input);
    });
}

export async function git(root: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
    return (await gitRaw(root, args, { env })).toString('utf8').trim();
}

/**
 * Write the current files (staged, unstaged and untracked, but not ignored) to a Git tree.
 * A temporary index is used, so the user's index and files are left alone.
 */
export async function snapshotWorkingTree(root: string): Promise<string> {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ollama-agent-index-'));
    const env = { ...process.env, GIT_INDEX_FILE: path.join(directory, 'index') };
    try {
        // A repository without commits has no HEAD; the empty index is then correct.
        await git(root, ['read-tree', 'HEAD'], env).catch(() => undefined);
        await git(root, ['add', '-A', '--', '.'], env);
        return await git(root, ['write-tree'], env);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
}

/** Everything that differs from HEAD, including staged and new files. */
export async function workingDiff(root: string): Promise<string> {
    const head = await git(root, ['rev-parse', '--verify', '-q', 'HEAD^{tree}']).catch(() => EMPTY_TREE);
    const current = await snapshotWorkingTree(root);
    const diffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--relative'];
    const diff = await git(root, [...diffArgs, head, current, '--', '.', NOT_AGENT_DATA,
        ...LOCKFILES.map((name) => `:(exclude,glob)**/${name}`)]);
    const lockfiles = await git(root, [...diffArgs, '--name-only', head, current, '--',
        ...LOCKFILES.map((name) => `:(glob)**/${name}`)]);
    const note = lockfiles
        ? `diff --git lockfiles\nLockfiles changed (contents omitted from review): ${lockfiles.split('\n').join(', ')}`
        : '';
    return [diff, note].filter(Boolean).join('\n');
}

export interface FileChange {
    path: string;
    oldMode: string;
    newMode: string;
    oldHash: string;
    newHash: string;
}

const ABSENT = '000000';

export async function listChanges(root: string, before: string, after: string): Promise<FileChange[]> {
    const fields = (await git(root, ['diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--relative',
        before, after, '--', '.', NOT_AGENT_DATA])).split('\0');
    const changes: FileChange[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
        const [oldMode, newMode, oldHash, newHash] = fields[i].slice(1).split(' ');
        changes.push({ path: fields[i + 1], oldMode, newMode, oldHash, newHash });
    }
    return changes;
}

/** Resolve the parent safely but keep the last segment, so a symlink is handled as itself. */
async function locate(root: string, relative: string): Promise<string> {
    const parent = path.dirname(relative);
    const directory = parent === '.' ? await fs.realpath(root) : await resolveWorkspacePath(root, parent);
    return path.join(directory, path.basename(relative));
}

async function currentHash(root: string, relative: string): Promise<string | undefined> {
    const full = await locate(root, relative);
    const stat = await fs.lstat(full).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
        throw error;
    });
    if (!stat) return undefined;
    if (stat.isSymbolicLink()) {
        return (await gitRaw(root, ['hash-object', '--stdin'], { input: await fs.readlink(full) })).toString().trim();
    }
    if (!stat.isFile()) return 'not-a-file';
    return git(root, ['hash-object', `--path=${relative}`, '--', full]);
}

export interface UndoPlan {
    restore: FileChange[];
    /** Changed again since the task finished, so left alone. */
    skipped: string[];
}

export async function planUndo(root: string, before: string, after: string): Promise<UndoPlan> {
    const plan: UndoPlan = { restore: [], skipped: [] };
    for (const change of await listChanges(root, before, after)) {
        const expected = change.newMode === ABSENT ? undefined : change.newHash;
        const safe = change.oldMode !== '160000' && change.newMode !== '160000'
            && await currentHash(root, change.path).then((hash) => hash === expected, () => false);
        if (safe) plan.restore.push(change);
        else plan.skipped.push(change.path);
    }
    return plan;
}

export async function restoreFile(root: string, change: FileChange): Promise<void> {
    const full = await locate(root, change.path);
    if (change.oldMode === ABSENT) {
        await fs.rm(full, { force: true });
        return;
    }
    const repoPath = (await git(root, ['rev-parse', '--show-prefix'])) + change.path;
    const isLink = change.oldMode === '120000';
    const content = await gitRaw(root, isLink
        ? ['cat-file', 'blob', change.oldHash]
        : ['cat-file', '--filters', `--path=${repoPath}`, change.oldHash]);
    await fs.mkdir(path.dirname(full), { recursive: true });
    // Never write through a symlink that now sits at this path.
    if (isLink || change.newMode === '120000') await fs.rm(full, { force: true });
    if (isLink) {
        await fs.symlink(content.toString(), full);
        return;
    }
    await fs.writeFile(full, content);
    if (change.oldMode !== change.newMode) await fs.chmod(full, change.oldMode === '100755' ? 0o755 : 0o644);
}
