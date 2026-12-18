import { describe, expect, it } from 'vitest';
import { WAMessageStatus } from '@whiskeysockets/baileys';
import { openDatabase } from '../src/server/db/database.js';
import { AuthService } from '../src/server/domains/auth/authService.js';
import { MessageRepository } from '../src/server/domains/messages/messageRepository.js';
import {
  mapBaileysAckToStatus,
  mapReceiptTypeToStatus,
  MessageStateMachine,
} from '../src/server/domains/messages/stateMachine.js';
import { LogRepository } from '../src/server/domains/operations/logRepository.js';

describe('MessageStateMachine & ACK/Receipt Evidence', () => {
  function setupMsg() {
    const db = openDatabase(':memory:');
    const logs = new LogRepository(db);
    const auth = new AuthService(db, logs);
    const { user } = auth.bootstrapAdmin({ name: 'Admin', email: 'a@t.com', password: 'Password123!' });
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO instances (id, name, owner_user_id, status, health_status, reconnect_attempts, created_at, updated_at)
       VALUES ('inst-1', 'WA 1', ?, 'connected', 'healthy', 0, ?, ?)`
    ).run(user.id, now, now);

    const msgRepo = new MessageRepository(db);
    const conv = msgRepo.upsertConversation({
      instanceId: 'inst-1',
      contactId: null,
      remoteJid: '5511999998888@s.whatsapp.net',
      title: 'Cliente Teste',
    });
    const msg = msgRepo.createMessage({
      instanceId: 'inst-1',
      conversationId: conv.id,
      remoteJid: '5511999998888@s.whatsapp.net',
      recipientJid: '5511999998888@s.whatsapp.net',
      fromMe: true,
      messageType: 'text',
      body: 'Olá!',
      status: 'queued',
      timestampMs: Date.now(),
    });
    const sm = new MessageStateMachine(db);
    sm.recordInitialTransition({
      messageId: msg.id,
      instanceId: 'inst-1',
      providerMessageId: null,
      recipientJid: msg.recipientJid,
      status: 'queued',
      sourceEvent: 'test.init',
    });
    return { msgRepo, sm, msg };
  }

  it('transitions queued -> sending -> sent -> delivered -> read and records evidence', () => {
    const { msgRepo, sm, msg } = setupMsg();

    const r1 = sm.transition({ messageId: msg.id, toStatus: 'sending', sourceEvent: 'dispatch' });
    expect(r1.changed).toBe(true);

    const r2 = sm.transition({
      messageId: msg.id,
      toStatus: 'sent',
      sourceEvent: 'server_ack',
      providerMessageId: 'WA_ID_123',
    });
    expect(r2.changed).toBe(true);

    const r3 = sm.transition({
      messageId: msg.id,
      toStatus: 'delivered',
      sourceEvent: 'baileys.messages.update',
      evidence: { ack: 3 },
    });
    expect(r3.changed).toBe(true);

    const r4 = sm.transition({
      messageId: msg.id,
      toStatus: 'read',
      sourceEvent: 'baileys.message-receipt.update',
      evidence: { receipt: 'read' },
    });
    expect(r4.changed).toBe(true);

    // Prevent regression from read back to delivered
    const rRegression = sm.transition({
      messageId: msg.id,
      toStatus: 'delivered',
      sourceEvent: 'late_delivery_ack',
    });
    expect(rRegression.changed).toBe(false);
    expect(msgRepo.getMessageById(msg.id)?.status).toBe('read');

    const trail = msgRepo.listMessageTransitions(msg.id);
    expect(trail.map((t) => t.toStatus)).toEqual(['queued', 'sending', 'sent', 'delivered', 'read']);
    expect(trail[2]?.providerMessageId).toBe('WA_ID_123');
  });

  it('prevents jumping directly from queued to read without sending/sent', () => {
    const { msgRepo, sm, msg } = setupMsg();
    const res = sm.transition({ messageId: msg.id, toStatus: 'read', sourceEvent: 'invalid_jump' });
    expect(res.changed).toBe(false);
    expect(msgRepo.getMessageById(msg.id)?.status).toBe('queued');
  });

  it('maps Baileys WAMessageStatus and receipt types accurately', () => {
    expect(mapBaileysAckToStatus(WAMessageStatus.ERROR)).toBe('failed');
    expect(mapBaileysAckToStatus(WAMessageStatus.PENDING)).toBe('sending');
    expect(mapBaileysAckToStatus(WAMessageStatus.SERVER_ACK)).toBe('sent');
    expect(mapBaileysAckToStatus(WAMessageStatus.DELIVERY_ACK)).toBe('delivered');
    expect(mapBaileysAckToStatus(WAMessageStatus.READ)).toBe('read');
    expect(mapBaileysAckToStatus(WAMessageStatus.PLAYED)).toBe('read');

    expect(mapReceiptTypeToStatus(undefined)).toBe('delivered');
    expect(mapReceiptTypeToStatus('sender')).toBe('delivered');
    expect(mapReceiptTypeToStatus('read')).toBe('read');
    expect(mapReceiptTypeToStatus('played')).toBe('read');
  });
});
