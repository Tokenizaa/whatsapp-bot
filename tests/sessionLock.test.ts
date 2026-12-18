import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/server/db/database.js';
import { AuthService } from '../src/server/domains/auth/authService.js';
import { LogRepository } from '../src/server/domains/operations/logRepository.js';
import { SessionLockManager } from '../src/server/domains/whatsapp/sessionLock.js';

describe('SessionLockManager (Concurrency & Process Lease)', () => {
  it('prevents two processes from acquiring the same instance session lease simultaneously', () => {
    const db = openDatabase(':memory:');
    const logs = new LogRepository(db);
    const auth = new AuthService(db, logs);
    const { user } = auth.bootstrapAdmin({ name: 'A', email: 'a@t.com', password: 'Password123!' });
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO instances (id, name, owner_user_id, status, health_status, reconnect_attempts, created_at, updated_at)
       VALUES ('inst-lock', 'Lock Test', ?, 'disconnected', 'offline', 0, ?, ?)`
    ).run(user.id, now, now);

    const procA = new SessionLockManager(db, 30_000);
    const procB = new SessionLockManager(db, 30_000);

    expect(procA.acquireDbLease('inst-lock')).toBe(true);
    expect(procB.acquireDbLease('inst-lock')).toBe(false);

    procA.releaseDbLease('inst-lock');
    expect(procB.acquireDbLease('inst-lock')).toBe(true);
  });

  it('serializes concurrent operations on the same instance via runExclusive', async () => {
    const db = openDatabase(':memory:');
    const lock = new SessionLockManager(db);
    const order: string[] = [];

    await Promise.all([
      lock.runExclusive('inst-1', async () => {
        order.push('start-1');
        await new Promise((r) => setTimeout(r, 25));
        order.push('end-1');
      }),
      lock.runExclusive('inst-1', async () => {
        order.push('start-2');
        order.push('end-2');
      }),
    ]);

    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
  });
});
