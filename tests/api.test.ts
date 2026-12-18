import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';
import type { AppConfig } from '../src/server/config.js';
import { ensureStorageDirectories } from '../src/server/config.js';
import { openDatabase } from '../src/server/db/database.js';

describe('WA Connect HTTP API Integration', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  function createTestContext() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'waconnect-api-'));
    tempDirs.push(tmp);
    const cfg: AppConfig = {
      port: 0,
      nodeEnv: 'test',
      appUrl: 'http://localhost:3000',
      dataDir: tmp,
      databasePath: path.join(tmp, 'test.db'),
      sessionsDir: path.join(tmp, 'sessions'),
      mediaDir: path.join(tmp, 'media'),
      backupsDir: path.join(tmp, 'backups'),
      waReconnectBaseMs: 500,
      waReconnectMaxMs: 2000,
      waMaxReconnectAttempts: 3,
      logLevel: 'silent',
      sessionTtlHours: 24,
    };
    ensureStorageDirectories(cfg);
    const db = openDatabase(cfg.databasePath);
    const ctx = createApp({ db, config: cfg });
    return { ctx, db, cfg };
  }

  it('enforces auth bootstrap, RBAC, instance isolation, backup creation, and real metrics', async () => {
    const { ctx, db } = createTestContext();
    const server = ctx.app;

    // Health check works publicly
    const health = await request(server).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');

    // Unauthenticated access to instances is rejected
    const unauth = await request(server).get('/api/instances');
    expect(unauth.status).toBe(401);

    // Bootstrap first admin
    const boot = await request(server).post('/api/auth/bootstrap').send({
      name: 'Admin',
      email: 'admin@waconnect.dev',
      password: 'Password123!',
    });
    expect(boot.status).toBe(201);
    const adminToken = boot.body.token as string;

    // Second bootstrap fails
    const secondBoot = await request(server).post('/api/auth/bootstrap').send({
      name: 'Hacker',
      email: 'hacker@waconnect.dev',
      password: 'Password123!',
    });
    expect(secondBoot.status).toBe(409);

    // Admin creates an operator
    const opRes = await request(server)
      .post('/api/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Operador',
        email: 'op@waconnect.dev',
        password: 'Password123!',
        role: 'operator',
      });
    expect(opRes.status).toBe(201);

    const opLogin = await request(server).post('/api/auth/login').send({
      email: 'op@waconnect.dev',
      password: 'Password123!',
    });
    expect(opLogin.status).toBe(200);
    const opToken = opLogin.body.token as string;

    // Admin creates an instance
    const instRes = await request(server)
      .post('/api/instances')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Comercial 01' });
    expect(instRes.status).toBe(201);
    const instanceId = instRes.body.instance.id as string;

    // Operator cannot access unassigned admin instance
    const opInstances = await request(server)
      .get('/api/instances')
      .set('Authorization', `Bearer ${opToken}`);
    expect(opInstances.status).toBe(200);
    expect(opInstances.body.instances).toHaveLength(0);

    const opForbidden = await request(server)
      .get(`/api/instances/${instanceId}`)
      .set('Authorization', `Bearer ${opToken}`);
    expect(opForbidden.status).toBe(403);

    // Admin creates conversation & contact, verifies metrics & backup
    const startConv = await request(server)
      .post('/api/conversations/start')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ instanceId, to: '5511999991111', name: 'Contato Teste' });
    expect(startConv.status).toBe(201);

    const metrics = await request(server)
      .get('/api/dashboard/metrics')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(metrics.status).toBe(200);
    expect(metrics.body.metrics.instancesTotal).toBe(1);
    expect(metrics.body.metrics.activeConversations).toBe(1);
    expect(metrics.body.metrics.contactsTotal).toBe(1);

    // Media path traversal blocked
    const traversal = await request(server)
      .get(`/api/media/${instanceId}/..%2F..%2Fpackage.json`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(traversal.status).toBe(404);

    // Backup creation succeeds
    const backup = await request(server)
      .post('/api/operations/backups')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(backup.status).toBe(201);
    expect(backup.body.backup.filename).toContain('wa-connect-backup-');

    db.close();
  });
});
