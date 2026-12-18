import crypto from 'crypto';
import { WAMessageStatus } from '@whiskeysockets/baileys';
import type { AppDatabase } from '../../db/database.js';
import type { MessageStatus, MessageTransitionDTO } from '../../../shared/types.js';

const ALLOWED_TRANSITIONS: Record<MessageStatus, ReadonlyArray<MessageStatus>> = {
  queued: ['sending', 'failed'],
  sending: ['sent', 'failed'],
  sent: ['delivered', 'read', 'failed'],
  delivered: ['read', 'failed'],
  read: [],
  failed: ['queued'],
};

const STATUS_RANK: Record<MessageStatus, number> = {
  queued: 0,
  sending: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: -1,
};

export function isValidMessageTransition(from: MessageStatus | null, to: MessageStatus): boolean {
  if (from === null) {
    return to === 'queued' || to === 'delivered' || to === 'read' || to === 'sent';
  }
  if (from === to) {
    return false;
  }
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function mapBaileysAckToStatus(ackStatus: number | null | undefined): MessageStatus | null {
  if (ackStatus === null || ackStatus === undefined) {
    return null;
  }
  switch (ackStatus) {
    case WAMessageStatus.ERROR:
      return 'failed';
    case WAMessageStatus.PENDING:
      return 'sending';
    case WAMessageStatus.SERVER_ACK:
      return 'sent';
    case WAMessageStatus.DELIVERY_ACK:
      return 'delivered';
    case WAMessageStatus.READ:
    case WAMessageStatus.PLAYED:
      return 'read';
    default:
      return null;
  }
}

export function mapReceiptTypeToStatus(receiptType: string | undefined): MessageStatus | null {
  if (receiptType === 'read' || receiptType === 'read-self' || receiptType === 'played') {
    return 'read';
  }
  if (receiptType === undefined || receiptType === 'sender') {
    return 'delivered';
  }
  return null;
}

export function mapUserReceiptToStatus(receipt: {
  readTimestamp?: number | object | null;
  playedTimestamp?: number | object | null;
  receiptTimestamp?: number | object | null;
} | undefined): MessageStatus | null {
  if (!receipt) return null;
  if (receipt.readTimestamp || receipt.playedTimestamp) {
    return 'read';
  }
  if (receipt.receiptTimestamp) {
    return 'delivered';
  }
  return null;
}

export class MessageStateMachine {
  constructor(private readonly db: AppDatabase) {}

  transition(input: {
    messageId: string;
    toStatus: MessageStatus;
    sourceEvent: string;
    evidence?: Record<string, unknown> | null;
    providerMessageId?: string | null;
    failureReason?: string | null;
  }): { changed: boolean; currentStatus: MessageStatus; transition?: MessageTransitionDTO } {
    const tx = this.db.transaction(() => {
      const msg = this.db
        .prepare(
          `SELECT id, instance_id, provider_message_id, recipient_jid, status
           FROM messages WHERE id = ?`
        )
        .get(input.messageId) as
        | {
            id: string;
            instance_id: string;
            provider_message_id: string | null;
            recipient_jid: string;
            status: MessageStatus;
          }
        | undefined;

      if (!msg) {
        throw new Error(`Mensagem não encontrada para transição: ${input.messageId}`);
      }

      const fromStatus = msg.status;
      if (fromStatus === input.toStatus) {
        return { changed: false, currentStatus: fromStatus };
      }

      // Prevent out-of-order regressions (e.g. delivered arriving after read)
      if (
        input.toStatus !== 'failed' &&
        fromStatus !== 'failed' &&
        STATUS_RANK[input.toStatus] < STATUS_RANK[fromStatus]
      ) {
        return { changed: false, currentStatus: fromStatus };
      }

      if (!isValidMessageTransition(fromStatus, input.toStatus)) {
        return { changed: false, currentStatus: fromStatus };
      }

      const now = new Date().toISOString();
      const nextProviderId = input.providerMessageId ?? msg.provider_message_id;
      const nextFailureReason =
        input.toStatus === 'failed'
          ? input.failureReason ?? 'Falha não especificada no envio'
          : input.toStatus === 'queued'
            ? null
            : null;

      this.db
        .prepare(
          `UPDATE messages
           SET status = ?,
               provider_message_id = COALESCE(?, provider_message_id),
               failure_reason = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(input.toStatus, input.providerMessageId ?? null, nextFailureReason, now, msg.id);

      const transitionId = crypto.randomUUID();
      const evidenceJson = input.evidence ? JSON.stringify(input.evidence) : null;

      this.db
        .prepare(
          `INSERT INTO message_state_transitions
           (id, message_id, instance_id, provider_message_id, recipient_jid, from_status, to_status, source_event, evidence_json, failure_reason, occurred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          transitionId,
          msg.id,
          msg.instance_id,
          nextProviderId,
          msg.recipient_jid,
          fromStatus,
          input.toStatus,
          input.sourceEvent,
          evidenceJson,
          nextFailureReason,
          now
        );

      const transition: MessageTransitionDTO = {
        id: transitionId,
        messageId: msg.id,
        instanceId: msg.instance_id,
        providerMessageId: nextProviderId,
        recipientJid: msg.recipient_jid,
        fromStatus,
        toStatus: input.toStatus,
        sourceEvent: input.sourceEvent,
        evidenceJson,
        failureReason: nextFailureReason,
        occurredAt: now,
      };

      return { changed: true, currentStatus: input.toStatus, transition };
    });

    return tx();
  }

  recordInitialTransition(input: {
    messageId: string;
    instanceId: string;
    providerMessageId: string | null;
    recipientJid: string;
    status: MessageStatus;
    sourceEvent: string;
    evidence?: Record<string, unknown> | null;
  }): MessageTransitionDTO {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const evidenceJson = input.evidence ? JSON.stringify(input.evidence) : null;

    this.db
      .prepare(
        `INSERT INTO message_state_transitions
         (id, message_id, instance_id, provider_message_id, recipient_jid, from_status, to_status, source_event, evidence_json, failure_reason, occurred_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?)`
      )
      .run(
        id,
        input.messageId,
        input.instanceId,
        input.providerMessageId,
        input.recipientJid,
        input.status,
        input.sourceEvent,
        evidenceJson,
        now
      );

    return {
      id,
      messageId: input.messageId,
      instanceId: input.instanceId,
      providerMessageId: input.providerMessageId,
      recipientJid: input.recipientJid,
      fromStatus: null,
      toStatus: input.status,
      sourceEvent: input.sourceEvent,
      evidenceJson,
      failureReason: null,
      occurredAt: now,
    };
  }
}
