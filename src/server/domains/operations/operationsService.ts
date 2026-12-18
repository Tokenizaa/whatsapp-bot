import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { DashboardMetricsDTO, DiagnosticsDTO } from '../../../shared/types.js';
import type { AppConfig } from '../../config.js';
import type { AppDatabase } from '../../db/database.js';
import type { WsHub } from '../../realtime/wsHub.js';
import type { BaileysEngine } from '../whatsapp/baileysEngine.js';

export interface BackupFileInfo {
  filename: string;
  sizeBytes: number;
  createdAt: string;
}

export class OperationsService {
  constructor(
    private readonly db: AppDatabase,
    private readonly cfg: AppConfig,
    private readonly engine?: BaileysEngine,
    private readonly wsHub?: WsHub
  ) {}

  getDashboardMetrics(instanceIds: string[]): DashboardMetricsDTO {
    if (instanceIds.length === 0) {
      return {
        instancesTotal: 0,
        instancesConnected: 0,
        instancesDisconnected: 0,
        instancesReconnecting: 0,
        activeConversations: 0,
        messagesSent: 0,
        messagesDelivered: 0,
        messagesRead: 0,
        messagesReceived: 0,
        messagesFailed: 0,
        contactsTotal: 0,
        healthyInstances: 0,
        degradedInstances: 0,
        recentVolume: [],
      };
    }

    const placeholders = instanceIds.map(() => '?').join(', ');

    const instStats = this.db
      .prepare(
        `SELECT
           COUNT(*) as total,
           SUM(CASE WHEN status = 'connected' THEN 1 ELSE 0 END) as connected,
           SUM(CASE WHEN status IN ('disconnected', 'logged_out', 'error') THEN 1 ELSE 0 END) as disconnected,
           SUM(CASE WHEN status IN ('reconnecting', 'connecting', 'qr_ready') THEN 1 ELSE 0 END) as reconnecting,
           SUM(CASE WHEN health_status = 'healthy' THEN 1 ELSE 0 END) as healthy,
           SUM(CASE WHEN health_status = 'degraded' THEN 1 ELSE 0 END) as degraded
         FROM instances
         WHERE id IN (${placeholders})`
      )
      .get(...instanceIds) as Record<string, number | null>;

    const convStats = this.db
      .prepare(`SELECT COUNT(*) as total FROM conversations WHERE instance_id IN (${placeholders}) AND archived = 0`)
      .get(...instanceIds) as { total: number };

    const contactStats = this.db
      .prepare(`SELECT COUNT(*) as total FROM contacts WHERE instance_id IN (${placeholders})`)
      .get(...instanceIds) as { total: number };

    const msgStats = this.db
      .prepare(
        `SELECT
           SUM(CASE WHEN from_me = 1 AND status != 'failed' THEN 1 ELSE 0 END) as sent,
           SUM(CASE WHEN from_me = 1 AND status IN ('delivered', 'read') THEN 1 ELSE 0 END) as delivered,
           SUM(CASE WHEN from_me = 1 AND status = 'read' THEN 1 ELSE 0 END) as read_count,
           SUM(CASE WHEN from_me = 0 THEN 1 ELSE 0 END) as received,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
         FROM messages
         WHERE instance_id IN (${placeholders})`
      )
      .get(...instanceIds) as Record<string, number | null>;

    const volumeRows = this.db
      .prepare(
        `SELECT
           substr(created_at, 1, 10) as day,
           SUM(CASE WHEN from_me = 1 AND status != 'failed' THEN 1 ELSE 0 END) as sent,
           SUM(CASE WHEN from_me = 0 THEN 1 ELSE 0 END) as received,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
         FROM messages
         WHERE instance_id IN (${placeholders})
         GROUP BY day
         ORDER BY day DESC
         LIMIT 14`
      )
      .all(...instanceIds) as Array<{ day: string; sent: number; received: number; failed: number }>;

    return {
      instancesTotal: instStats.total ?? 0,
      instancesConnected: instStats.connected ?? 0,
      instancesDisconnected: instStats.disconnected ?? 0,
      instancesReconnecting: instStats.reconnecting ?? 0,
      activeConversations: convStats.total ?? 0,
      messagesSent: msgStats.sent ?? 0,
      messagesDelivered: msgStats.delivered ?? 0,
      messagesRead: msgStats.read_count ?? 0,
      messagesReceived: msgStats.received ?? 0,
      messagesFailed: msgStats.failed ?? 0,
      contactsTotal: contactStats.total ?? 0,
      healthyInstances: instStats.healthy ?? 0,
      degradedInstances: instStats.degraded ?? 0,
      recentVolume: volumeRows
        .reverse()
        .map((r) => ({ date: r.day, sent: r.sent ?? 0, received: r.received ?? 0, failed: r.failed ?? 0 })),
    };
  }

  getReportsSummary(instanceIds: string[]) {
    if (instanceIds.length === 0) {
      return { byInstance: [], statusBreakdown: [] };
    }
    const placeholders = instanceIds.map(() => '?').join(', ');

    const byInstance = this.db
      .prepare(
        `SELECT
           i.id as instanceId,
           i.name as instanceName,
           i.status as status,
           COUNT(m.id) as totalMessages,
           SUM(CASE WHEN m.from_me = 1 AND m.status != 'failed' THEN 1 ELSE 0 END) as sent,
           SUM(CASE WHEN m.from_me = 1 AND m.status = 'delivered' THEN 1 ELSE 0 END) as delivered,
           SUM(CASE WHEN m.from_me = 1 AND m.status = 'read' THEN 1 ELSE 0 END) as read,
           SUM(CASE WHEN m.from_me = 0 THEN 1 ELSE 0 END) as received,
           SUM(CASE WHEN m.status = 'failed' THEN 1 ELSE 0 END) as failed
         FROM instances i
         LEFT JOIN messages m ON m.instance_id = i.id
         WHERE i.id IN (${placeholders})
         GROUP BY i.id
         ORDER BY totalMessages DESC`
      )
      .all(...instanceIds);

    const statusBreakdown = this.db
      .prepare(
        `SELECT status, COUNT(*) as count
         FROM messages
         WHERE instance_id IN (${placeholders})
         GROUP BY status`
      )
      .all(...instanceIds);

    return { byInstance, statusBreakdown };
  }

  getDiagnostics(instanceIds: string[]): DiagnosticsDTO {
    const mem = process.memoryUsage();
    let databaseSizeBytes = 0;
    if (this.cfg.databasePath !== ':memory:' && fs.existsSync(this.cfg.databasePath)) {
      databaseSizeBytes = fs.statSync(this.cfg.databasePath).size;
    }

    const sessionsCount = fs.existsSync(this.cfg.sessionsDir)
      ? fs.readdirSync(this.cfg.sessionsDir).filter((f) => f.endsWith('.auth.db')).length
      : 0;

    let mediaFilesCount = 0;
    if (fs.existsSync(this.cfg.mediaDir)) {
      for (const entry of fs.readdirSync(this.cfg.mediaDir)) {
        const sub = path.join(this.cfg.mediaDir, entry);
        if (fs.statSync(sub).isDirectory()) {
          mediaFilesCount += fs.readdirSync(sub).length;
        }
      }
    }

    const alerts: DiagnosticsDTO['alerts'] = [];
    if (instanceIds.length > 0) {
      const placeholders = instanceIds.map(() => '?').join(', ');
      const problemInstances = this.db
        .prepare(
          `SELECT id, name, status, last_error, updated_at
           FROM instances
           WHERE id IN (${placeholders}) AND status IN ('error', 'logged_out', 'reconnecting')`
        )
        .all(...instanceIds) as Array<{
        id: string;
        name: string;
        status: string;
        last_error: string | null;
        updated_at: string;
      }>;

      for (const inst of problemInstances) {
        alerts.push({
          id: `alert-${inst.id}`,
          severity: inst.status === 'reconnecting' ? 'warning' : 'critical',
          instanceId: inst.id,
          title: `Instância "${inst.name}" em estado ${inst.status}`,
          detail: inst.last_error || 'Requer verificação operacional.',
          createdAt: inst.updated_at,
        });
      }
    }

    return {
      uptimeSec: Math.floor(process.uptime()),
      nodeVersion: process.version,
      memoryRssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      memoryHeapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      databaseSizeBytes,
      sessionsCount,
      mediaFilesCount,
      activeSocketsCount: this.engine?.getActiveSocketCount() ?? 0,
      wsClientsCount: this.wsHub?.getConnectedCount() ?? 0,
      alerts,
    };
  }

  async createBackup(): Promise<BackupFileInfo> {
    if (!fs.existsSync(this.cfg.backupsDir)) {
      fs.mkdirSync(this.cfg.backupsDir, { recursive: true });
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `wa-connect-backup-${stamp}-${crypto.randomUUID().slice(0, 6)}.db`;
    const targetPath = path.resolve(this.cfg.backupsDir, filename);

    if (!targetPath.startsWith(this.cfg.backupsDir + path.sep)) {
      throw new Error('Caminho de backup inválido.');
    }

    await this.db.backup(targetPath);
    const stat = fs.statSync(targetPath);

    return {
      filename,
      sizeBytes: stat.size,
      createdAt: stat.birthtime.toISOString(),
    };
  }

  listBackups(): BackupFileInfo[] {
    if (!fs.existsSync(this.cfg.backupsDir)) {
      return [];
    }
    return fs
      .readdirSync(this.cfg.backupsDir)
      .filter((f) => f.endsWith('.db'))
      .map((filename) => {
        const stat = fs.statSync(path.join(this.cfg.backupsDir, filename));
        return {
          filename,
          sizeBytes: stat.size,
          createdAt: stat.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getSettings(): Record<string, unknown> {
    const rows = this.db.prepare('SELECT key, value_json FROM app_settings').all() as Array<{
      key: string;
      value_json: string;
    }>;
    const result: Record<string, unknown> = {
      workspaceName: 'WA Connect',
      autoReconnect: true,
      maxMediaMb: 16,
      retentionDays: 90,
    };
    for (const r of rows) {
      try {
        result[r.key] = JSON.parse(r.value_json);
      } catch {
        // ignore invalid json
      }
    }
    return result;
  }

  updateSettings(patch: Record<string, unknown>): Record<string, unknown> {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO app_settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    );

    const tx = this.db.transaction(() => {
      for (const [k, v] of Object.entries(patch)) {
        if (['workspaceName', 'autoReconnect', 'maxMediaMb', 'retentionDays'].includes(k)) {
          stmt.run(k, JSON.stringify(v), now);
        }
      }
    });
    tx();
    return this.getSettings();
  }
}
