import fs from 'fs';
import path from 'path';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  appUrl: string;
  dataDir: string;
  databasePath: string;
  sessionsDir: string;
  mediaDir: string;
  backupsDir: string;
  waReconnectBaseMs: number;
  waReconnectMaxMs: number;
  waMaxReconnectAttempts: number;
  logLevel: string;
  sessionTtlHours: number;
}

function parseIntEnv(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(): AppConfig {
  const dataDir = path.resolve(process.env.DATA_DIR || './data');
  const databasePath = path.resolve(process.env.DATABASE_PATH || path.join(dataDir, 'wa-connect.db'));
  const sessionsDir = path.resolve(process.env.SESSIONS_DIR || path.join(dataDir, 'sessions'));
  const mediaDir = path.resolve(process.env.MEDIA_DIR || path.join(dataDir, 'media'));
  const backupsDir = path.resolve(process.env.BACKUPS_DIR || path.join(dataDir, 'backups'));

  return {
    port: parseIntEnv(process.env.PORT, 3000),
    nodeEnv: process.env.NODE_ENV || 'development',
    appUrl: process.env.APP_URL || 'http://localhost:3000',
    dataDir,
    databasePath,
    sessionsDir,
    mediaDir,
    backupsDir,
    waReconnectBaseMs: parseIntEnv(process.env.WA_RECONNECT_BASE_MS, 2000),
    waReconnectMaxMs: parseIntEnv(process.env.WA_RECONNECT_MAX_MS, 60000),
    waMaxReconnectAttempts: parseIntEnv(process.env.WA_MAX_RECONNECT_ATTEMPTS, 12),
    logLevel: process.env.LOG_LEVEL || 'info',
    sessionTtlHours: parseIntEnv(process.env.SESSION_TTL_HOURS, 72),
  };
}

export function ensureStorageDirectories(cfg: AppConfig): void {
  const dirs = [cfg.dataDir, path.dirname(cfg.databasePath), cfg.sessionsDir, cfg.mediaDir, cfg.backupsDir];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

export const config = loadConfig();
