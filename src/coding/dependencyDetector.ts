import * as fs from 'fs/promises';
import * as path from 'path';

export interface ProjectEnvironment {
    ecosystems: string[];
    scripts: Record<string, string>;
    keyDependencies: string[];
}

export interface VerificationCommand {
    label: string;
    command: string;
    source: 'package-script' | 'python' | 'rust' | 'go';
}

const PACKAGE_SCRIPT_PRIORITY = ['typecheck', 'type-check', 'check:types', 'lint', 'test', 'build', 'check'];

export class DependencyDetector {
    constructor(private readonly workspaceRoot: string) { }

    async detect(): Promise<ProjectEnvironment> {
        const env: ProjectEnvironment = { ecosystems: [], scripts: {}, keyDependencies: [] };

        try {
            const pkgRaw = await fs.readFile(path.join(this.workspaceRoot, 'package.json'), 'utf-8');
            const pkg = JSON.parse(pkgRaw);
            env.ecosystems.push('Node.js / TypeScript');
            if (pkg.scripts && typeof pkg.scripts === 'object') Object.assign(env.scripts, pkg.scripts);
            const deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
            env.keyDependencies.push(...deps.slice(0, 20));
        } catch { /* package.json is optional */ }

        try {
            const pyRaw = await fs.readFile(path.join(this.workspaceRoot, 'pyproject.toml'), 'utf-8');
            env.ecosystems.push('Python (pyproject.toml)');
            if (/pytest/i.test(pyRaw)) env.scripts['test'] ??= 'python -m pytest';
        } catch {
            try {
                const requirements = await fs.readFile(path.join(this.workspaceRoot, 'requirements.txt'), 'utf-8');
                env.ecosystems.push('Python (requirements.txt)');
                if (/^pytest(?:[<=>~!].*)?$/im.test(requirements)) env.scripts['test'] ??= 'python -m pytest';
            } catch { /* Python project files are optional */ }
        }

        try {
            await fs.access(path.join(this.workspaceRoot, 'Cargo.toml'));
            env.ecosystems.push('Rust (Cargo)');
            env.scripts['test'] ??= 'cargo test';
        } catch { /* Rust project file is optional */ }

        try {
            await fs.access(path.join(this.workspaceRoot, 'go.mod'));
            env.ecosystems.push('Go');
            env.scripts['test'] ??= 'go test ./...';
        } catch { /* Go project file is optional */ }

        return env;
    }

    /**
     * Returns conservative, project-declared verification commands. Commands are
     * still passed through run_terminal_command, which requires explicit approval.
     */
    async getVerificationCommands(maxCommands = 4): Promise<VerificationCommand[]> {
        const commands: VerificationCommand[] = [];
        const packagePath = path.join(this.workspaceRoot, 'package.json');

        try {
            const pkg = JSON.parse(await fs.readFile(packagePath, 'utf-8'));
            const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
            const scriptNames = PACKAGE_SCRIPT_PRIORITY.filter((name) =>
                typeof scripts[name] === 'string' && scripts[name].trim().length > 0
            );
            let runner = 'npm';
            try { await fs.access(path.join(this.workspaceRoot, 'pnpm-lock.yaml')); runner = 'pnpm'; }
            catch {
                try { await fs.access(path.join(this.workspaceRoot, 'yarn.lock')); runner = 'yarn'; }
                catch { /* npm is the default when no other lockfile exists */ }
            }
            for (const name of scriptNames) {
                const command = runner === 'yarn' ? `yarn ${name}` : `${runner} run ${name}`;
                commands.push({ label: `Node ${name}`, command, source: 'package-script' });
            }
        } catch { /* no valid package.json */ }

        if (commands.length === 0) {
            try {
                const pyproject = await fs.readFile(path.join(this.workspaceRoot, 'pyproject.toml'), 'utf-8');
                if (/pytest/i.test(pyproject)) {
                    commands.push({ label: 'Python tests', command: 'python -m pytest', source: 'python' });
                }
            } catch {
                try {
                    const requirements = await fs.readFile(path.join(this.workspaceRoot, 'requirements.txt'), 'utf-8');
                    if (/^pytest(?:[<=>~!].*)?$/im.test(requirements)) {
                        commands.push({ label: 'Python tests', command: 'python -m pytest', source: 'python' });
                    }
                } catch { /* no Python test manifest */ }
            }
        }

        if (commands.length === 0) {
            try {
                await fs.access(path.join(this.workspaceRoot, 'Cargo.toml'));
                commands.push({ label: 'Rust tests', command: 'cargo test', source: 'rust' });
            } catch { /* no Cargo project */ }
            try {
                await fs.access(path.join(this.workspaceRoot, 'go.mod'));
                commands.push({ label: 'Go tests', command: 'go test ./...', source: 'go' });
            } catch { /* no Go project */ }
        }

        return commands.slice(0, Math.max(0, Math.min(maxCommands, 8)));
    }

    formatForPrompt(env: ProjectEnvironment): string {
        const lines = [`Ecosystems: ${env.ecosystems.join(', ') || 'Unknown'}`];
        if (Object.keys(env.scripts).length > 0) {
            lines.push(`Available scripts: ${Object.entries(env.scripts).map(([k, v]) => `${k}="${v}"`).join(', ')}`);
        }
        if (env.keyDependencies.length > 0) lines.push(`Dependencies: ${env.keyDependencies.join(', ')}`);
        return lines.join('\n');
    }
}
