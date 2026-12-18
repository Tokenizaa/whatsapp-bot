import crypto from 'crypto';
import type { AppDatabase } from '../../db/database.js';
import type { AuditLogDTO, SystemLogDTO } from '../../../shared/types.js';

export class LogRepository {
  constructor(
    private readonly db: AppDatabase,
    private readonly onSystemLog?: (log: SystemLogDTO) => void
  ) {}

  recordAudit(input: {
    actorUserId?: string | null;
    actorEmail?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    details?: Record<string, unknown> | null;
    ipAddress?: string | null;
  }): AuditLogDTO {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const detailsJson = input.details ? JSON.stringify(input.details) : null;

    this.db
      .prepare(
        `INSERT INTO audit_logs (id, actor_user_id, actor_email, action, resource_type, resource_id, details_json, ip_address, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.actorUserId ?? null,
        input.actorEmail ?? null,
        input.action,
        input.resourceType,
        input.resourceId ?? null,
        detailsJson,
        input.ipAddress ?? null,
        createdAt
      );

    return {
      id,
      actorUserId: input.actorUserId ?? null,
      actorEmail: input.actorEmail ?? null,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      details: input.details ?? null,
      ipAddress: input.ipAddress ?? null,
      createdAt,
    };
  }

  recordSystemLog(input: {
    level: 'info' | 'warn' | 'error' | 'debug';
    domain: string;
    instanceId?: string | null;
    message: string;
    meta?: Record<string, unknown> | null;
  }): SystemLogDTO {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const metaJson = input.meta ? JSON.stringify(input.meta) : null;

    this.db
      .prepare(
        `INSERT INTO system_logs (id, level, domain, instance_id, message, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.level, input.domain, input.instanceId ?? null, input.message, metaJson, createdAt);

    const dto: SystemLogDTO = {
      id,
      level: input.level,
      domain: input.domain,
      instanceId: input.instanceId ?? null,
      message: input.message,
      meta: input.meta ?? null,
      createdAt,
    };

    if (this.onSystemLog) {
      this.onSystemLog(dto);
    }

    return dto;
  }

  listAuditLogs(limit = 100): AuditLogDTO[] {
    const rows = this.db
      .prepare(
        `SELECT id, actor_user_id, actor_email, action, resource_type, resource_id, details_json, ip_address, created_at
         FROM audit_logs
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(limit) as Array<{
      id: string;
      actor_user_id: string | null;
      actor_email: string | null;
      action: string;
      resource_type: string;
      resource_id: string | null;
      details_json: string | null;
      ip_address: string | null;
      created_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      actorUserId: row.actor_user_id,
      actorEmail: row.actor_email,
      action: row.action,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      details: row.details_json ? (JSON.parse(row.details_json) as Record<string, unknown>) : null,
      ipAddress: row.ip_address,
      createdAt: row.created_at,
    }));
  }

  listSystemLogs(filters?: { instanceId?: string; level?: string; domain?: string; limit?: number }): SystemLogDTO[] {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters?.instanceId) {
      conditions.push('instance_id = ?');
      params.push(filters.instanceId);
    }
    if (filters?.level) {
      conditions.push('level = ?');
      params.push(filters.level);
    }
    if (filters?.domain) {
      conditions.push('domain = ?');
      params.push(filters.domain);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Math.max(filters?.limit ?? 150, 1), 500);
    params.push(limit);

    const rows = this.db
      .prepare(
        `SELECT id, level, domain, instance_id, message, meta_json, created_at
         FROM system_logs
         ${whereClause}
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(...params) as Array<{
      id: string;
      level: string;
      domain: string;
      instance_id: string | null;
      message: string;
      meta_json: string | null;
      created_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      level: row.level,
      domain: row.domain,
      instanceId: row.instance_id,
      message: row.message,
      meta: row.meta_json ? (JSON.parse(row.meta_json) as Record<string, unknown>) : null,
      createdAt: row.created_at,
    }));
  }
}
