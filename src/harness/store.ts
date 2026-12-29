import * as fs from 'fs/promises';
import * as path from 'path';
import { SessionCheckpoint } from './types';

export class CheckpointStore {
    private readonly dir: string;

    constructor(workspaceRoot: string) {
        this.dir = path.join(workspaceRoot, '.ollama-agent', 'checkpoints');
    }

    private filePath(sessionId: string): string {
        return path.join(this.dir, `${sessionId}.json`);
    }

    async save(checkpoint: SessionCheckpoint): Promise<void> {
        await fs.mkdir(this.dir, { recursive: true });
        checkpoint.updatedAt = new Date().toISOString();
        const tmpPath = `${this.filePath(checkpoint.sessionId)}.tmp`;
        await fs.writeFile(tmpPath, JSON.stringify(checkpoint, null, 2), 'utf-8');
        await fs.rename(tmpPath, this.filePath(checkpoint.sessionId));
    }

    async load(sessionId: string): Promise<SessionCheckpoint | null> {
        try {
            const raw = await fs.readFile(this.filePath(sessionId), 'utf-8');
            return JSON.parse(raw) as SessionCheckpoint;
        } catch {
            return null;
        }
    }
}