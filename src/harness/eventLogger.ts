import * as fs from 'fs/promises';
import * as path from 'path';
import { HarnessEvent } from './types';

export class EventLogger {
    private readonly logPath: string;

    constructor(
        workspaceRoot: string,
        sessionId: string,
        private readonly forward?: (event: HarnessEvent) => void
    ) {
        this.logPath = path.join(workspaceRoot, '.ollama-agent', 'logs', `${sessionId}.jsonl`);
    }

    async emit(event: HarnessEvent): Promise<void> {
        this.forward?.(event);
        if (event.type === 'token') return; // Avoid flooding JSONL with per-token records

        try {
            await fs.mkdir(path.dirname(this.logPath), { recursive: true });
            const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n';
            await fs.appendFile(this.logPath, line, 'utf-8');
        } catch {
            // Logging failures should never abort agent execution
        }
    }
}