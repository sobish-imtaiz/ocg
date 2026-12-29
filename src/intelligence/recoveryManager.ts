import { CheckpointStore } from '../harness/store';
import { SessionCheckpoint } from '../harness/types';
import { GitCheckpointManager } from '../coding/gitTools';

export interface RecoverySnapshot {
    checkpointId: string;
    gitRef: string;
    createdAt: string;
}

export class RecoveryManager {
    private readonly store: CheckpointStore;
    private readonly git: GitCheckpointManager;

    constructor(private readonly workspaceRoot: string) {
        this.store = new CheckpointStore(workspaceRoot);
        this.git = new GitCheckpointManager(workspaceRoot);
    }

    async snapshot(sessionId: string, label: string): Promise<RecoverySnapshot> {
        const gitRef = await this.git.createCheckpoint(label);
        return {
            checkpointId: sessionId,
            gitRef,
            createdAt: new Date().toISOString(),
        };
    }

    async loadSession(sessionId: string): Promise<SessionCheckpoint | null> {
        return this.store.load(sessionId);
    }

    async rollbackToSnapshot(snapshot: RecoverySnapshot): Promise<void> {
        await this.git.restoreCheckpoint(snapshot.gitRef);
    }
}