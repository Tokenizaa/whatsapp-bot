import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/server/db/database.js';
import { AuthService } from '../src/server/domains/auth/authService.js';
import { LogRepository } from '../src/server/domains/operations/logRepository.js';
import {
  AddressResolver,
  normalizePhoneInputToPnJid,
  shouldIgnoreRemoteJid,
} from '../src/server/domains/whatsapp/addressResolver.js';

describe('AddressResolver (PN, LID, Group JID)', () => {
  it('normalizes raw phone numbers and preserves group JIDs', async () => {
    const db = openDatabase(':memory:');
    const logs = new LogRepository(db);
    const auth = new AuthService(db, logs);
    const { user } = auth.bootstrapAdmin({ name: 'A', email: 'a@t.com', password: 'Password123!' });
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO instances (id, name, owner_user_id, status, health_status, reconnect_attempts, created_at, updated_at)
       VALUES ('inst-1', 'WA', ?, 'connected', 'healthy', 0, ?, ?)`
    ).run(user.id, now, now);

    const resolver = new AddressResolver(db);
    expect(normalizePhoneInputToPnJid('+55 (11) 98765-4321')).toBe('5511987654321@s.whatsapp.net');

    const groupRes = await resolver.resolve('inst-1', '120363042512345678@g.us');
    expect(groupRes.isGroup).toBe(true);
    expect(groupRes.canonicalJid).toBe('120363042512345678@g.us');

    expect(shouldIgnoreRemoteJid('status@broadcast')).toBe(true);
    expect(shouldIgnoreRemoteJid('12036304@newsletter')).toBe(true);
    expect(shouldIgnoreRemoteJid('5511987654321@s.whatsapp.net')).toBe(false);
  });

  it('persists and resolves LID <-> PN mappings uniformly', async () => {
    const db = openDatabase(':memory:');
    const logs = new LogRepository(db);
    const auth = new AuthService(db, logs);
    const { user } = auth.bootstrapAdmin({ name: 'A', email: 'a@t.com', password: 'Password123!' });
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO instances (id, name, owner_user_id, status, health_status, reconnect_attempts, created_at, updated_at)
       VALUES ('inst-1', 'WA', ?, 'connected', 'healthy', 0, ?, ?)`
    ).run(user.id, now, now);

    const resolver = new AddressResolver(db);
    const resolvedWithAlt = await resolver.resolve('inst-1', '999888777666@lid', {
      altJid: '5511912345678:12@s.whatsapp.net',
    });
    expect(resolvedWithAlt.canonicalJid).toBe('5511912345678@s.whatsapp.net');
    expect(resolvedWithAlt.lidJid).toBe('999888777666@lid');
    expect(resolvedWithAlt.phoneNumber).toBe('5511912345678');

    // Subsequent lookup by LID alone resolves to the stored PN
    const byLidOnly = await resolver.resolve('inst-1', '999888777666@lid');
    expect(byLidOnly.canonicalJid).toBe('5511912345678@s.whatsapp.net');
    expect(byLidOnly.pnJid).toBe('5511912345678@s.whatsapp.net');
  });
});
