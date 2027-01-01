import { CheckpointStore } from '../harness/store';
import { SessionCheckpoint } from '../harness/types';
import { git, listChanges, planUndo, restoreFile, snapshotWorkingTree, UndoPlan } from '../coding/workingTree';

/** The files as they were just before and just after one task. */
export interface RecoverySnapshot {
    checkpointId: string;
    before: string;
    after: string;
    createdAt: string;
}

export class RecoveryManager {
    private readonly store: CheckpointStore;

    constructor(private readonly workspaceRoot: string) {
        this.store = new CheckpointStore(workspaceRoot);
    }

    /** Call before a task starts. */
    async snapshot(): Promise<string> {
        return snapshotWorkingTree(this.workspaceRoot);
    }

    /** Call when the task ends. Returns nothing if the task changed no files. */
    async finish(sessionId: string, before: string): Promise<RecoverySnapshot | undefined> {
        const after = await snapshotWorkingTree(this.workspaceRoot);
        if ((await listChanges(this.workspaceRoot, before, after)).length === 0) return undefined;
        // References stop Git from garbage-collecting the snapshots.
        const ref = `refs/agent-checkpoints/${Date.now()}`;
        await git(this.workspaceRoot, ['update-ref', `${ref}-before`, before]);
        await git(this.workspaceRoot, ['update-ref', `${ref}-after`, after]);
        return { checkpointId: sessionId, before, after, createdAt: new Date().toISOString() };
    }

    async loadSession(sessionId: string): Promise<SessionCheckpoint | null> {
        return this.store.load(sessionId);
    }

    async planRollback(snapshot: RecoverySnapshot): Promise<UndoPlan> {
        return planUndo(this.workspaceRoot, snapshot.before, snapshot.after);
    }

    /** Restores only confirmed files that are still exactly as the task left them. */
    async rollbackToSnapshot(snapshot: RecoverySnapshot, confirmed: string[]): Promise<string[]> {
        const allowed = new Set(confirmed);
        const { restore } = await this.planRollback(snapshot);
        const restored: string[] = [];
        for (const change of restore.filter((item) => allowed.has(item.path))) {
            await restoreFile(this.workspaceRoot, change);
            restored.push(change.path);
        }
        return restored;
    }
}
