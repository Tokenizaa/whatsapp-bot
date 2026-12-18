import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from './database.js';

const tempDirs: string[] = [];

function makeLegacyDatabase(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-connect-migration-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'legacy.db');
  const legacy = new Database(dbPath);
  legacy.exec(`
    CREATE TABLE instances (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL
    );
    CREATE TABLE lid_pn_mappings (
      lid TEXT NOT NULL PRIMARY KEY,
      pn TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  legacy.close();
  return dbPath;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('openDatabase legacy instance_id migration', () => {
  it('adds instance_id and preserves legacy rows when exactly one instance exists', () => {
    const dbPath = makeLegacyDatabase();
    const seed = new Database(dbPath);
    seed.prepare('INSERT INTO instances (id, owner_user_id) VALUES (?, ?)').run('instance-1', 'user-1');
    seed.prepare('INSERT INTO lid_pn_mappings (lid, pn, updated_at) VALUES (?, ?, ?)').run('123@lid', '5511999999999@s.whatsapp.net', '2026-01-01T00:00:00.000Z');
    seed.close();

    const db = openDatabase(dbPath);
    const row = db.prepare('SELECT instance_id, lid, pn FROM lid_pn_mappings').get() as {
      instance_id: string;
      lid: string;
      pn: string;
    };

    expect(row).toEqual({
      instance_id: 'instance-1',
      lid: '123@lid',
      pn: '5511999999999@s.whatsapp.net',
    });
    db.close();

    // Reopening must be idempotent and must not duplicate or rewrite the row.
    const reopened = openDatabase(dbPath);
    expect(reopened.prepare('SELECT COUNT(*) AS count FROM lid_pn_mappings').get()).toEqual({ count: 1 });
    reopened.close();
  });

  it('aborts without altering legacy rows when multiple instance mappings are ambiguous', () => {
    const dbPath = makeLegacyDatabase();
    const seed = new Database(dbPath);
    seed.prepare('INSERT INTO instances (id, owner_user_id) VALUES (?, ?)').run('instance-1', 'user-1');
    seed.prepare('INSERT INTO instances (id, owner_user_id) VALUES (?, ?)').run('instance-2', 'user-2');
    seed.prepare('INSERT INTO lid_pn_mappings (lid, pn, updated_at) VALUES (?, ?, ?)').run('123@lid', '5511999999999@s.whatsapp.net', '2026-01-01T00:00:00.000Z');
    seed.close();

    expect(() => openDatabase(dbPath)).toThrow(/Cannot safely migrate legacy table/);

    const verify = new Database(dbPath);
    const columns = verify.prepare('PRAGMA table_info("lid_pn_mappings")').all() as Array<{ name: string }>;
    const row = verify.prepare('SELECT lid, pn FROM lid_pn_mappings').get();
    expect(columns.some((column) => column.name === 'instance_id')).toBe(false);
    expect(row).toEqual({ lid: '123@lid', pn: '5511999999999@s.whatsapp.net' });
    verify.close();
  });
});
