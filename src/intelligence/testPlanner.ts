import type { VerificationCommand } from '../coding/dependencyDetector';

export function isTestCommand(command: { label: string; command: string }): boolean {
    return /test|pytest|cargo test|go test/i.test(`${command.label} ${command.command}`);
}

/** Selects only project-declared test commands; never invents shell commands. */
export function planTestCommands(commands: VerificationCommand[], maxCommands = 2): VerificationCommand[] {
    const limit = Math.max(0, Math.min(4, Math.floor(maxCommands)));
    return commands.filter(isTestCommand).slice(0, limit);
}
