import crypto from 'crypto';
import type { AppDatabase } from '../../db/database.js';

export class SessionLockManager {
  private readonly processId = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  private readonly localQueues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly db: AppDatabase,
    private readonly leaseMs = 45_000
  ) {}

  getOwnerId(): string {
    return this.processId;
  }

  acquireDbLease(instanceId: string): boolean {
    const now = new Date();
    const nowIso = now.toISOString();
    const untilIso = new Date(now.getTime() + this.leaseMs).toISOString();

    const tx = this.db.transaction(() => {
      const row = this.db
        .prepare('SELECT process_lock_id, process_lock_until FROM instances WHERE id = ?')
        .get(instanceId) as { process_lock_id: string | null; process_lock_until: string | null } | undefined;

      if (!row) {
        return false;
      }

      const isLockedByOther =
        row.process_lock_id &&
        row.process_lock_id !== this.processId &&
        row.process_lock_until &&
        row.process_lock_until > nowIso;

      if (isLockedByOther) {
        return false;
      }

      this.db
        .prepare('UPDATE instances SET process_lock_id = ?, process_lock_until = ? WHERE id = ?')
        .run(this.processId, untilIso, instanceId);

      return true;
    });

    return tx();
  }

  renewDbLease(instanceId: string): boolean {
    const untilIso = new Date(Date.now() + this.leaseMs).toISOString();
    const res = this.db
      .prepare('UPDATE instances SET process_lock_until = ? WHERE id = ? AND process_lock_id = ?')
      .run(untilIso, instanceId, this.processId);
    return res.changes > 0;
  }

  releaseDbLease(instanceId: string): void {
    this.db
      .prepare('UPDATE instances SET process_lock_id = NULL, process_lock_until = NULL WHERE id = ? AND process_lock_id = ?')
      .run(instanceId, this.processId);
  }

  async runExclusive<T>(instanceId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.localQueues.get(instanceId) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const tail = prev.then(() => current, () => current);
    this.localQueues.set(instanceId, tail);

    await prev.catch(() => undefined);
    try {
      return await fn();
    } finally {
      releaseCurrent();
      if (this.localQueues.get(instanceId) === tail) {
        this.localQueues.delete(instanceId);
      }
    }
  }
}
