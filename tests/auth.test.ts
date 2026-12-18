import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/server/db/database.js';
import { AuthError, AuthService } from '../src/server/domains/auth/authService.js';
import { hashPassword, verifyPassword } from '../src/server/domains/auth/password.js';
import { LogRepository } from '../src/server/domains/operations/logRepository.js';

describe('AuthService & Data Isolation', () => {
  it('hashes and verifies passwords with scrypt and unique salts', () => {
    const h1 = hashPassword('StrongPass!2026');
    const h2 = hashPassword('StrongPass!2026');
    expect(h1).not.toEqual(h2);
    expect(verifyPassword('StrongPass!2026', h1)).toBe(true);
    expect(verifyPassword('WrongPass!2026', h1)).toBe(false);
  });

  it('allows bootstrapping first admin once and permanently locks afterwards', () => {
    const db = openDatabase(':memory:');
    const logs = new LogRepository(db);
    const auth = new AuthService(db, logs);

    expect(auth.isBootstrapRequired()).toBe(true);
    const res = auth.bootstrapAdmin({
      name: 'Admin Principal',
      email: 'admin@waconnect.test',
      password: 'Password123!',
    });
    expect(res.user.role).toBe('admin');
    expect(auth.verifySessionToken(res.token)?.email).toBe('admin@waconnect.test');
    expect(auth.isBootstrapRequired()).toBe(false);

    expect(() =>
      auth.bootstrapAdmin({
        name: 'Attacker',
        email: 'attacker@waconnect.test',
        password: 'Password123!',
      })
    ).toThrowError(AuthError);
  });

  it('enforces RBAC, session revocation on logout, and per-instance isolation', () => {
    const db = openDatabase(':memory:');
    const logs = new LogRepository(db);
    const auth = new AuthService(db, logs);

    const { user: admin } = auth.bootstrapAdmin({
      name: 'Admin',
      email: 'admin@test.com',
      password: 'Password123!',
    });
    const opA = auth.createUser(admin, {
      name: 'Operador A',
      email: 'opa@test.com',
      password: 'Password123!',
      role: 'operator',
    });
    const opB = auth.createUser(admin, {
      name: 'Operador B',
      email: 'opb@test.com',
      password: 'Password123!',
      role: 'operator',
    });
    const viewer = auth.createUser(admin, {
      name: 'Viewer',
      email: 'viewer@test.com',
      password: 'Password123!',
      role: 'viewer',
    });

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO instances (id, name, owner_user_id, status, health_status, reconnect_attempts, created_at, updated_at)
       VALUES ('inst-a', 'Instancia A', ?, 'disconnected', 'offline', 0, ?, ?)`
    ).run(opA.id, now, now);

    expect(auth.canAccessInstance(admin, 'inst-a')).toBe(true);
    expect(auth.canOperateInstance(admin, 'inst-a')).toBe(true);

    expect(auth.canAccessInstance(opA, 'inst-a')).toBe(true);
    expect(auth.canOperateInstance(opA, 'inst-a')).toBe(true);

    expect(auth.canAccessInstance(opB, 'inst-a')).toBe(false);
    expect(auth.canOperateInstance(opB, 'inst-a')).toBe(false);

    auth.setInstanceMember(admin, 'inst-a', viewer.id, 'view');
    expect(auth.canAccessInstance(viewer, 'inst-a')).toBe(true);
    expect(auth.canOperateInstance(viewer, 'inst-a')).toBe(false);

    const loginOpA = auth.login({ email: 'opa@test.com', password: 'Password123!' });
    expect(auth.verifySessionToken(loginOpA.token)?.id).toBe(opA.id);
    auth.logout(loginOpA.token, opA);
    expect(auth.verifySessionToken(loginOpA.token)).toBeNull();
  });
});
