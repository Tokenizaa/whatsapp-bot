import crypto from 'crypto';
import type { AppDatabase } from '../../db/database.js';
import type { ContactDTO } from '../../../shared/types.js';

interface ContactRow {
  id: string;
  instance_id: string;
  canonical_jid: string;
  pn_jid: string | null;
  lid_jid: string | null;
  phone_number: string | null;
  name: string | null;
  push_name: string | null;
  is_group: number;
  profile_pic_url: string | null;
  tags_json: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

function mapContact(row: ContactRow): ContactDTO {
  let tags: string[] = [];
  try {
    tags = JSON.parse(row.tags_json) as string[];
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    instanceId: row.instance_id,
    canonicalJid: row.canonical_jid,
    pnJid: row.pn_jid,
    lidJid: row.lid_jid,
    phoneNumber: row.phone_number,
    name: row.name,
    pushName: row.push_name,
    isGroup: row.is_group === 1,
    profilePicUrl: row.profile_pic_url,
    tags,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class ContactRepository {
  constructor(private readonly db: AppDatabase) {}

  upsertContact(input: {
    instanceId: string;
    canonicalJid: string;
    pnJid?: string | null;
    lidJid?: string | null;
    phoneNumber?: string | null;
    name?: string | null;
    pushName?: string | null;
    isGroup?: boolean;
    profilePicUrl?: string | null;
  }): ContactDTO {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT * FROM contacts WHERE instance_id = ? AND canonical_jid = ?')
      .get(input.instanceId, input.canonicalJid) as ContactRow | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE contacts
           SET pn_jid = COALESCE(?, pn_jid),
               lid_jid = COALESCE(?, lid_jid),
               phone_number = COALESCE(?, phone_number),
               name = COALESCE(?, name),
               push_name = COALESCE(?, push_name),
               is_group = COALESCE(?, is_group),
               profile_pic_url = COALESCE(?, profile_pic_url),
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.pnJid ?? null,
          input.lidJid ?? null,
          input.phoneNumber ?? null,
          input.name ?? null,
          input.pushName ?? null,
          input.isGroup === undefined ? null : input.isGroup ? 1 : 0,
          input.profilePicUrl ?? null,
          now,
          existing.id
        );

      return this.getById(existing.id)!;
    }

    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO contacts (id, instance_id, canonical_jid, pn_jid, lid_jid, phone_number, name, push_name, is_group, profile_pic_url, tags_json, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL, ?, ?)`
      )
      .run(
        id,
        input.instanceId,
        input.canonicalJid,
        input.pnJid ?? null,
        input.lidJid ?? null,
        input.phoneNumber ?? null,
        input.name ?? null,
        input.pushName ?? null,
        input.isGroup ? 1 : 0,
        input.profilePicUrl ?? null,
        now,
        now
      );

    return this.getById(id)!;
  }

  getById(id: string): ContactDTO | null {
    const row = this.db.prepare('SELECT * FROM contacts WHERE id = ?').get(id) as ContactRow | undefined;
    return row ? mapContact(row) : null;
  }

  listForInstances(instanceIds: string[], opts?: { instanceId?: string; search?: string }): ContactDTO[] {
    if (instanceIds.length === 0) return [];

    const allowedIds = opts?.instanceId
      ? instanceIds.filter((id) => id === opts.instanceId)
      : instanceIds;

    if (allowedIds.length === 0) return [];

    const placeholders = allowedIds.map(() => '?').join(', ');
    const params: unknown[] = [...allowedIds];
    let searchSql = '';

    if (opts?.search?.trim()) {
      const q = `%${opts.search.trim()}%`;
      searchSql = `AND (COALESCE(name, '') LIKE ? OR COALESCE(push_name, '') LIKE ? OR COALESCE(phone_number, '') LIKE ? OR canonical_jid LIKE ?)`;
      params.push(q, q, q, q);
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM contacts
         WHERE instance_id IN (${placeholders}) ${searchSql}
         ORDER BY COALESCE(name, push_name, phone_number, canonical_jid) ASC
         LIMIT 500`
      )
      .all(...params) as ContactRow[];

    return rows.map(mapContact);
  }

  updateMetadata(contactId: string, input: { name?: string | null; tags?: string[]; notes?: string | null }): ContactDTO | null {
    const existing = this.getById(contactId);
    if (!existing) return null;

    const now = new Date().toISOString();
    const nextName = input.name !== undefined ? input.name : existing.name;
    const nextTags = input.tags !== undefined ? JSON.stringify(input.tags) : JSON.stringify(existing.tags);
    const nextNotes = input.notes !== undefined ? input.notes : existing.notes;

    this.db
      .prepare('UPDATE contacts SET name = ?, tags_json = ?, notes = ?, updated_at = ? WHERE id = ?')
      .run(nextName, nextTags, nextNotes, now, contactId);

    if (nextName) {
      this.db
        .prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE contact_id = ?')
        .run(nextName, now, contactId);
    }

    return this.getById(contactId);
  }
}
