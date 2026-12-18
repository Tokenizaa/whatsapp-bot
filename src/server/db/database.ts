import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

export type AppDatabase = Database.Database;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT,
  ip_address TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_token ON user_sessions(token_hash);

CREATE TABLE IF NOT EXISTS instances (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  phone_number TEXT,
  jid TEXT,
  lid TEXT,
  status TEXT NOT NULL CHECK (status IN ('disconnected', 'connecting', 'qr_ready', 'connected', 'reconnecting', 'error', 'logged_out')),
  health_status TEXT NOT NULL DEFAULT 'offline' CHECK (health_status IN ('healthy', 'degraded', 'offline', 'pairing')),
  qr_code TEXT,
  pairing_code TEXT,
  last_error TEXT,
  reconnect_attempts INTEGER NOT NULL DEFAULT 0,
  process_lock_id TEXT,
  process_lock_until TEXT,
  connected_at TEXT,
  last_seen_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_instances_owner ON instances(owner_user_id);

CREATE TABLE IF NOT EXISTS instance_members (
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL DEFAULT 'operate' CHECK (permission IN ('operate', 'view')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (instance_id, user_id)
);

CREATE TABLE IF NOT EXISTS lid_pn_mappings (
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  lid TEXT NOT NULL,
  pn TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (instance_id, lid)
);

CREATE INDEX IF NOT EXISTS idx_lid_pn_pn ON lid_pn_mappings(instance_id, pn);

CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  canonical_jid TEXT NOT NULL,
  pn_jid TEXT,
  lid_jid TEXT,
  phone_number TEXT,
  name TEXT,
  push_name TEXT,
  is_group INTEGER NOT NULL DEFAULT 0,
  profile_pic_url TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (instance_id, canonical_jid)
);

CREATE INDEX IF NOT EXISTS idx_contacts_instance ON contacts(instance_id);
CREATE INDEX IF NOT EXISTS idx_contacts_phone ON contacts(instance_id, phone_number);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  remote_jid TEXT NOT NULL,
  title TEXT NOT NULL,
  unread_count INTEGER NOT NULL DEFAULT 0,
  last_message_id TEXT,
  last_message_preview TEXT,
  last_message_at TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (instance_id, remote_jid)
);

CREATE INDEX IF NOT EXISTS idx_conversations_instance_recent ON conversations(instance_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  provider_message_id TEXT,
  remote_jid TEXT NOT NULL,
  recipient_jid TEXT NOT NULL,
  from_me INTEGER NOT NULL DEFAULT 0,
  sender_jid TEXT,
  message_type TEXT NOT NULL CHECK (message_type IN ('text', 'image', 'video', 'audio', 'document', 'sticker', 'system')),
  body TEXT,
  media_url TEXT,
  media_mime TEXT,
  media_name TEXT,
  media_size INTEGER,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed')),
  failure_reason TEXT,
  timestamp_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (instance_id, provider_message_id)
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_time ON messages(conversation_id, timestamp_ms ASC);
CREATE INDEX IF NOT EXISTS idx_messages_instance_status ON messages(instance_id, status);

CREATE TABLE IF NOT EXISTS message_state_transitions (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  provider_message_id TEXT,
  recipient_jid TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL CHECK (to_status IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed')),
  source_event TEXT NOT NULL,
  evidence_json TEXT,
  failure_reason TEXT,
  occurred_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_msg_transitions_msg ON message_state_transitions(message_id, occurred_at ASC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  details_json TEXT,
  ip_address TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS system_logs (
  id TEXT PRIMARY KEY,
  level TEXT NOT NULL,
  domain TEXT NOT NULL,
  instance_id TEXT,
  message TEXT NOT NULL,
  meta_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_system_logs_created ON system_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const INDEX_STATEMENT_PATTERN = /CREATE INDEX IF NOT EXISTS [^;]+;/g;

// These tables gained instance scoping when WA Connect moved to multi-instance storage.
// Older SQLite files may already contain the tables, so CREATE TABLE IF NOT EXISTS alone
// cannot add the new column. Keep this list explicit: identifiers are never user input.
const INSTANCE_SCOPED_TABLES = [
  'instance_members',
  'lid_pn_mappings',
  'contacts',
  'conversations',
  'messages',
  'message_state_transitions',
  'system_logs',
] as const;

function tableExists(db: AppDatabase, table: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
  );
}

function tableHasColumn(db: AppDatabase, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>;
  return columns.some((entry) => entry.name === column);
}

/**
 * Upgrade legacy single-instance tables without dropping or recreating user data.
 * Rows can only be assigned automatically when exactly one instance exists; when
 * multiple instances exist, guessing would silently attach customer data to the
 * wrong WhatsApp account, so the transaction aborts with a diagnostic.
 */
function migrateLegacyInstanceColumns(db: AppDatabase): void {
  const migrate = db.transaction(() => {
    const instances = db.prepare('SELECT id FROM instances LIMIT 2').all() as Array<{ id: string }>;

    for (const table of INSTANCE_SCOPED_TABLES) {
      if (!tableExists(db, table) || tableHasColumn(db, table, 'instance_id')) {
        continue;
      }

      const rowCount = (db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get() as { count: number }).count;
      if (rowCount > 0 && instances.length !== 1) {
        throw new Error(
          `Cannot safely migrate legacy table "${table}": found ${rowCount} rows and ${instances.length > 1 ? 'multiple instances' : 'no existing instance'}. No rows were changed; resolve the instance mapping before retrying.`
        );
      }

      db.exec(`ALTER TABLE "${table}" ADD COLUMN instance_id TEXT`);
      if (rowCount > 0) {
        db.prepare(`UPDATE "${table}" SET instance_id = ? WHERE instance_id IS NULL`).run(instances[0].id);
      }
    }
  });

  migrate();
}

export function openDatabase(dbPath: string): AppDatabase {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(dbPath);
  try {
    if (dbPath !== ':memory:') {
      db.pragma('journal_mode = WAL');
    }
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');

    // Create/retain tables first, then upgrade existing legacy tables, and only
    // then create indexes that reference instance_id.
    const indexStatements = SCHEMA_SQL.match(INDEX_STATEMENT_PATTERN) ?? [];
    const tablesSql = SCHEMA_SQL.replace(INDEX_STATEMENT_PATTERN, '');
    db.exec(tablesSql);
    migrateLegacyInstanceColumns(db);
    db.exec(indexStatements.join('\n'));

    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
