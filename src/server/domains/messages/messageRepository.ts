import crypto from 'crypto';
import type { AppDatabase } from '../../db/database.js';
import type {
  ConversationDTO,
  MessageDTO,
  MessageStatus,
  MessageTransitionDTO,
  MessageType,
} from '../../../shared/types.js';

interface ConversationRow {
  id: string;
  instance_id: string;
  instance_name?: string;
  contact_id: string | null;
  remote_jid: string;
  title: string;
  phone_number?: string | null;
  is_group?: number;
  unread_count: number;
  last_message_id: string | null;
  last_message_preview: string | null;
  last_message_at: string | null;
  archived: number;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  instance_id: string;
  conversation_id: string;
  provider_message_id: string | null;
  remote_jid: string;
  recipient_jid: string;
  from_me: number;
  sender_jid: string | null;
  message_type: MessageType;
  body: string | null;
  media_url: string | null;
  media_mime: string | null;
  media_name: string | null;
  media_size: number | null;
  status: MessageStatus;
  failure_reason: string | null;
  timestamp_ms: number;
  created_at: string;
  updated_at: string;
}

function mapConversation(row: ConversationRow): ConversationDTO {
  return {
    id: row.id,
    instanceId: row.instance_id,
    instanceName: row.instance_name,
    contactId: row.contact_id,
    remoteJid: row.remote_jid,
    title: row.title,
    phoneNumber: row.phone_number ?? null,
    isGroup: row.is_group === 1,
    unreadCount: row.unread_count,
    lastMessageId: row.last_message_id,
    lastMessagePreview: row.last_message_preview,
    lastMessageAt: row.last_message_at,
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapMessageRow(row: MessageRow): MessageDTO {
  return {
    id: row.id,
    instanceId: row.instance_id,
    conversationId: row.conversation_id,
    providerMessageId: row.provider_message_id,
    remoteJid: row.remote_jid,
    recipientJid: row.recipient_jid,
    fromMe: row.from_me === 1,
    senderJid: row.sender_jid,
    messageType: row.message_type,
    body: row.body,
    mediaUrl: row.media_url,
    mediaMime: row.media_mime,
    mediaName: row.media_name,
    mediaSize: row.media_size,
    status: row.status,
    failureReason: row.failure_reason,
    timestampMs: row.timestamp_ms,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class MessageRepository {
  constructor(private readonly db: AppDatabase) {}

  upsertConversation(input: {
    instanceId: string;
    contactId: string | null;
    remoteJid: string;
    title: string;
  }): ConversationDTO {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT id FROM conversations WHERE instance_id = ? AND remote_jid = ?')
      .get(input.instanceId, input.remoteJid) as { id: string } | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE conversations
           SET contact_id = COALESCE(?, contact_id),
               title = CASE WHEN ? != '' AND ? != remote_jid THEN ? ELSE title END,
               updated_at = ?
           WHERE id = ?`
        )
        .run(input.contactId, input.title, input.title, input.title, now, existing.id);
      return this.getConversationById(existing.id)!;
    }

    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO conversations (id, instance_id, contact_id, remote_jid, title, unread_count, archived, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)`
      )
      .run(id, input.instanceId, input.contactId, input.remoteJid, input.title, now, now);

    return this.getConversationById(id)!;
  }

  getConversationById(id: string): ConversationDTO | null {
    const row = this.db
      .prepare(
        `SELECT c.*, i.name as instance_name, ct.phone_number, ct.is_group
         FROM conversations c
         INNER JOIN instances i ON i.id = c.instance_id
         LEFT JOIN contacts ct ON ct.id = c.contact_id
         WHERE c.id = ?`
      )
      .get(id) as ConversationRow | undefined;
    return row ? mapConversation(row) : null;
  }

  listConversations(instanceIds: string[], opts?: { instanceId?: string; search?: string; includeArchived?: boolean }): ConversationDTO[] {
    if (instanceIds.length === 0) return [];
    const allowedIds = opts?.instanceId ? instanceIds.filter((id) => id === opts.instanceId) : instanceIds;
    if (allowedIds.length === 0) return [];

    const placeholders = allowedIds.map(() => '?').join(', ');
    const params: unknown[] = [...allowedIds];
    const extraFilters: string[] = [];

    if (!opts?.includeArchived) {
      extraFilters.push('c.archived = 0');
    }

    if (opts?.search?.trim()) {
      const q = `%${opts.search.trim()}%`;
      extraFilters.push(`(c.title LIKE ? OR c.remote_jid LIKE ? OR COALESCE(ct.phone_number, '') LIKE ? OR COALESCE(c.last_message_preview, '') LIKE ?)`);
      params.push(q, q, q, q);
    }

    const extraSql = extraFilters.length > 0 ? `AND ${extraFilters.join(' AND ')}` : '';

    const rows = this.db
      .prepare(
        `SELECT c.*, i.name as instance_name, ct.phone_number, ct.is_group
         FROM conversations c
         INNER JOIN instances i ON i.id = c.instance_id
         LEFT JOIN contacts ct ON ct.id = c.contact_id
         WHERE c.instance_id IN (${placeholders}) ${extraSql}
         ORDER BY COALESCE(c.last_message_at, c.updated_at) DESC
         LIMIT 250`
      )
      .all(...params) as ConversationRow[];

    return rows.map(mapConversation);
  }

  markConversationRead(conversationId: string): ConversationDTO | null {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE conversations SET unread_count = 0, updated_at = ? WHERE id = ?').run(now, conversationId);
    return this.getConversationById(conversationId);
  }

  setConversationArchived(conversationId: string, archived: boolean): ConversationDTO | null {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE conversations SET archived = ?, updated_at = ? WHERE id = ?')
      .run(archived ? 1 : 0, now, conversationId);
    return this.getConversationById(conversationId);
  }

  createMessage(input: {
    id?: string;
    instanceId: string;
    conversationId: string;
    providerMessageId?: string | null;
    remoteJid: string;
    recipientJid: string;
    fromMe: boolean;
    senderJid?: string | null;
    messageType: MessageType;
    body?: string | null;
    mediaUrl?: string | null;
    mediaMime?: string | null;
    mediaName?: string | null;
    mediaSize?: number | null;
    status: MessageStatus;
    timestampMs: number;
    incrementUnread?: boolean;
  }): MessageDTO {
    const id = input.id ?? crypto.randomUUID();
    const now = new Date().toISOString();
    const msgTimeIso = new Date(input.timestampMs).toISOString();

    const preview =
      input.body?.trim() ||
      (input.messageType !== 'text' ? `[${input.messageType.toUpperCase()}] ${input.mediaName || ''}`.trim() : '[Mensagem]');

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages (
             id, instance_id, conversation_id, provider_message_id, remote_jid, recipient_jid,
             from_me, sender_jid, message_type, body, media_url, media_mime, media_name, media_size,
             status, failure_reason, timestamp_ms, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
        )
        .run(
          id,
          input.instanceId,
          input.conversationId,
          input.providerMessageId ?? null,
          input.remoteJid,
          input.recipientJid,
          input.fromMe ? 1 : 0,
          input.senderJid ?? null,
          input.messageType,
          input.body ?? null,
          input.mediaUrl ?? null,
          input.mediaMime ?? null,
          input.mediaName ?? null,
          input.mediaSize ?? null,
          input.status,
          input.timestampMs,
          now,
          now
        );

      this.db
        .prepare(
          `UPDATE conversations
           SET last_message_id = ?,
               last_message_preview = ?,
               last_message_at = ?,
               unread_count = unread_count + ?,
               archived = 0,
               updated_at = ?
           WHERE id = ?`
        )
        .run(id, preview.slice(0, 180), msgTimeIso, input.incrementUnread ? 1 : 0, now, input.conversationId);
    });

    tx();
    return this.getMessageById(id)!;
  }

  getMessageById(id: string): MessageDTO | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined;
    return row ? mapMessageRow(row) : null;
  }

  findByProviderId(instanceId: string, providerMessageId: string): MessageDTO | null {
    const row = this.db
      .prepare('SELECT * FROM messages WHERE instance_id = ? AND provider_message_id = ?')
      .get(instanceId, providerMessageId) as MessageRow | undefined;
    return row ? mapMessageRow(row) : null;
  }

  listMessages(conversationId: string, limit = 150): MessageDTO[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM messages WHERE conversation_id = ? ORDER BY timestamp_ms DESC LIMIT ?
         ) sub ORDER BY timestamp_ms ASC`
      )
      .all(conversationId, limit) as MessageRow[];
    return rows.map(mapMessageRow);
  }

  listMessageTransitions(messageId: string): MessageTransitionDTO[] {
    const rows = this.db
      .prepare(
        `SELECT id, message_id, instance_id, provider_message_id, recipient_jid, from_status, to_status, source_event, evidence_json, failure_reason, occurred_at
         FROM message_state_transitions
         WHERE message_id = ?
         ORDER BY occurred_at ASC`
      )
      .all(messageId) as Array<{
      id: string;
      message_id: string;
      instance_id: string;
      provider_message_id: string | null;
      recipient_jid: string;
      from_status: MessageStatus | null;
      to_status: MessageStatus;
      source_event: string;
      evidence_json: string | null;
      failure_reason: string | null;
      occurred_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      messageId: r.message_id,
      instanceId: r.instance_id,
      providerMessageId: r.provider_message_id,
      recipientJid: r.recipient_jid,
      fromStatus: r.from_status,
      toStatus: r.to_status,
      sourceEvent: r.source_event,
      evidenceJson: r.evidence_json,
      failureReason: r.failure_reason,
      occurredAt: r.occurred_at,
    }));
  }
}
