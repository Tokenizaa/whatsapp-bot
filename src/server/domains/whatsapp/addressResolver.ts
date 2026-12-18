import {
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isJidStatusBroadcast,
  isLidUser,
  isPnUser,
  jidDecode,
  jidEncode,
  jidNormalizedUser,
} from '@whiskeysockets/baileys';
import type { WASocket } from '@whiskeysockets/baileys';
import type { AppDatabase } from '../../db/database.js';

export interface ResolvedAddress {
  canonicalJid: string;
  sendJid: string;
  pnJid: string | null;
  lidJid: string | null;
  phoneNumber: string | null;
  isGroup: boolean;
}

export function normalizePhoneInputToPnJid(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (trimmed.includes('@')) {
    return jidNormalizedUser(trimmed);
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 16) {
    throw new Error('Número de telefone inválido para formato WhatsApp.');
  }
  return jidEncode(digits, 's.whatsapp.net');
}

export function extractPhoneFromJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  if (!isPnUser(jid)) return null;
  const decoded = jidDecode(jid);
  return decoded?.user ?? null;
}

export function shouldIgnoreRemoteJid(jid: string | null | undefined): boolean {
  if (!jid) return true;
  if (isJidStatusBroadcast(jid)) return true;
  if (isJidBroadcast(jid)) return true;
  if (isJidNewsletter(jid)) return true;
  return false;
}

export class AddressResolver {
  constructor(private readonly db: AppDatabase) {}

  saveLidPnMapping(instanceId: string, lid: string, pn: string): void {
    const normalizedLid = jidNormalizedUser(lid);
    const normalizedPn = jidNormalizedUser(pn);
    if (!isLidUser(normalizedLid) || !isPnUser(normalizedPn)) {
      return;
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO lid_pn_mappings (instance_id, lid, pn, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(instance_id, lid) DO UPDATE SET pn = excluded.pn, updated_at = excluded.updated_at`
      )
      .run(instanceId, normalizedLid, normalizedPn, now);
  }

  getStoredPnForLid(instanceId: string, lid: string): string | null {
    const normalizedLid = jidNormalizedUser(lid);
    const row = this.db
      .prepare('SELECT pn FROM lid_pn_mappings WHERE instance_id = ? AND lid = ?')
      .get(instanceId, normalizedLid) as { pn: string } | undefined;
    return row?.pn ?? null;
  }

  getStoredLidForPn(instanceId: string, pn: string): string | null {
    const normalizedPn = jidNormalizedUser(pn);
    const row = this.db
      .prepare('SELECT lid FROM lid_pn_mappings WHERE instance_id = ? AND pn = ? ORDER BY updated_at DESC LIMIT 1')
      .get(instanceId, normalizedPn) as { lid: string } | undefined;
    return row?.lid ?? null;
  }

  async resolve(
    instanceId: string,
    rawJidOrPhone: string,
    opts?: { altJid?: string | null; sock?: WASocket | null }
  ): Promise<ResolvedAddress> {
    const normalizedPrimary = rawJidOrPhone.includes('@')
      ? jidNormalizedUser(rawJidOrPhone)
      : normalizePhoneInputToPnJid(rawJidOrPhone);

    const normalizedAlt = opts?.altJid ? jidNormalizedUser(opts.altJid) : null;

    if (isJidGroup(normalizedPrimary)) {
      return {
        canonicalJid: normalizedPrimary,
        sendJid: normalizedPrimary,
        pnJid: null,
        lidJid: null,
        phoneNumber: null,
        isGroup: true,
      };
    }

    let pnJid: string | null = isPnUser(normalizedPrimary) ? normalizedPrimary : null;
    let lidJid: string | null = isLidUser(normalizedPrimary) ? normalizedPrimary : null;

    if (normalizedAlt) {
      if (isPnUser(normalizedAlt) && !pnJid) pnJid = normalizedAlt;
      if (isLidUser(normalizedAlt) && !lidJid) lidJid = normalizedAlt;
    }

    if (lidJid && pnJid) {
      this.saveLidPnMapping(instanceId, lidJid, pnJid);
    }

    if (lidJid && !pnJid) {
      pnJid = this.getStoredPnForLid(instanceId, lidJid);
      if (!pnJid && opts?.sock?.signalRepository?.lidMapping) {
        try {
          const fromSignal = await opts.sock.signalRepository.lidMapping.getPNForLID(lidJid);
          if (fromSignal) {
            pnJid = jidNormalizedUser(fromSignal);
            this.saveLidPnMapping(instanceId, lidJid, pnJid);
          }
        } catch {
          // Non-fatal: fallback to LID if PN lookup is unavailable
        }
      }
    }

    if (pnJid && !lidJid) {
      lidJid = this.getStoredLidForPn(instanceId, pnJid);
      if (!lidJid && opts?.sock?.signalRepository?.lidMapping) {
        try {
          const fromSignal = await opts.sock.signalRepository.lidMapping.getLIDForPN(pnJid, { useUSync: false });
          if (fromSignal) {
            lidJid = jidNormalizedUser(fromSignal);
            this.saveLidPnMapping(instanceId, lidJid, pnJid);
          }
        } catch {
          // Non-fatal
        }
      }
    }

    const canonicalJid = pnJid ?? lidJid ?? normalizedPrimary;
    const sendJid = pnJid ?? lidJid ?? normalizedPrimary;

    return {
      canonicalJid,
      sendJid,
      pnJid,
      lidJid,
      phoneNumber: extractPhoneFromJid(pnJid),
      isGroup: false,
    };
  }
}
