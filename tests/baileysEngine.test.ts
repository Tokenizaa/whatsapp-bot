import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DisconnectReason, WAMessageStatus } from '@whiskeysockets/baileys';
import { openDatabase } from '../src/server/db/database.js';
import type { AppConfig } from '../src/server/config.js';
import { ensureStorageDirectories } from '../src/server/config.js';
import { AuthService } from '../src/server/domains/auth/authService.js';
import { ContactRepository } from '../src/server/domains/contacts/contactRepository.js';
import { MessageRepository } from '../src/server/domains/messages/messageRepository.js';
import { LogRepository } from '../src/server/domains/operations/logRepository.js';
import type { WsHub } from '../src/server/realtime/wsHub.js';

const mockState = vi.hoisted(() => {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const emitter = {
    on(event: string, fn: (...args: unknown[]) => void) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
    emit(event: string, ...args: unknown[]) {
      for (const fn of listeners.get(event) ?? []) {
        void fn(...args);
      }
    },
    removeAllListeners() {
      listeners.clear();
    },
  };
  const sock = {
    status: 'connecting' as string,
    user: undefined as { id: string; lid?: string } | undefined,
    ev: emitter,
    logger: { level: 'warn', info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), child: vi.fn() },
    signalRepository: {
      lidMapping: {
        getPNForLID: vi.fn().mockResolvedValue(null),
        getLIDForPN: vi.fn().mockResolvedValue(null),
      },
    },
    sendMessage: vi.fn().mockResolvedValue({ key: { id: 'WA_OUT_1', remoteJid: '5511999990000@s.whatsapp.net', fromMe: true } }),
    logout: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    updateMediaMessage: vi.fn(),
  };
  return { emitter, sock };
});

vi.mock('@whiskeysockets/baileys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@whiskeysockets/baileys')>();
  return {
    ...actual,
    default: vi.fn(() => mockState.sock),
    makeWASocket: vi.fn(() => mockState.sock),
    fetchLatestBaileysVersion: vi.fn().mockResolvedValue({ version: [2, 3000, 1020000], isLatest: true }),
  };
});

import { BaileysEngine } from '../src/server/domains/whatsapp/baileysEngine.js';

describe('BaileysEngine (Pairing, Lifecycle, Sending, ACK, Ingestion)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    mockState.emitter.removeAllListeners();
    mockState.sock.status = 'connecting';
    mockState.sock.user = undefined;
    vi.clearAllMocks();
    for (const d of tempDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  function setupEngine() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'waconnect-baileys-'));
    tempDirs.push(tmp);
    const cfg: AppConfig = {
      port: 0,
      nodeEnv: 'test',
      appUrl: 'http://localhost:3000',
      dataDir: tmp,
      databasePath: path.join(tmp, 'test.db'),
      sessionsDir: path.join(tmp, 'sessions'),
      mediaDir: path.join(tmp, 'media'),
      backupsDir: path.join(tmp, 'backups'),
      waReconnectBaseMs: 200,
      waReconnectMaxMs: 1000,
      waMaxReconnectAttempts: 3,
      logLevel: 'silent',
      sessionTtlHours: 24,
    };
    ensureStorageDirectories(cfg);
    const db = openDatabase(cfg.databasePath);
    const logs = new LogRepository(db);
    const auth = new AuthService(db, logs);
    const { user } = auth.bootstrapAdmin({ name: 'Admin', email: 'a@t.com', password: 'Password123!' });
    const contacts = new ContactRepository(db);
    const messages = new MessageRepository(db);
    const broadcasts: unknown[] = [];
    const wsHub = {
      getConnectedCount: () => 0,
      broadcastForInstance: (_id: string, payload: unknown) => broadcasts.push(payload),
      broadcastToAdmins: () => undefined,
      closeAll: () => undefined,
    } as unknown as WsHub;

    const engine = new BaileysEngine(db, cfg, contacts, messages, logs, wsHub);
    return { db, engine, user, messages, broadcasts, cfg };
  }

  it('handles QR pairing, connection open, message sending, ACK transitions, incoming messages, and logout cleanup', async () => {
    const { db, engine, user, messages, cfg } = setupEngine();
    const inst = engine.createInstance(user, 'Instância Teste');

    await engine.connectInstance(inst.id, user);

    // Emit QR code
    mockState.emitter.emit('connection.update', { qr: 'mock-qr-string-payload' });
    await new Promise((r) => setTimeout(r, 30));
    const qrInst = engine.getInstanceById(inst.id)!;
    expect(qrInst.status).toBe('qr_ready');
    expect(qrInst.qrCodeDataUrl).toContain('data:image/png;base64');

    // Emit connection open
    mockState.sock.status = 'open';
    mockState.sock.user = { id: '5511988887777:1@s.whatsapp.net', lid: '1122334455@lid' };
    mockState.emitter.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 20));

    const openInst = engine.getInstanceById(inst.id)!;
    expect(openInst.status).toBe('connected');
    expect(openInst.healthStatus).toBe('healthy');
    expect(openInst.phoneNumber).toBe('5511988887777');

    // Send outgoing text message -> transitions queued -> sending -> sent (NOT delivered yet!)
    const sentMsg = await engine.sendMessage(inst.id, user, {
      to: '5511999990000',
      text: 'Teste de envio real',
    });
    expect(sentMsg.status).toBe('sent');
    expect(sentMsg.providerMessageId).toBe('WA_OUT_1');

    // Receive DELIVERY_ACK and READ from Baileys
    mockState.emitter.emit('messages.update', [
      { key: { id: 'WA_OUT_1', remoteJid: '5511999990000@s.whatsapp.net', fromMe: true }, update: { status: WAMessageStatus.DELIVERY_ACK } },
    ]);
    expect(messages.getMessageById(sentMsg.id)?.status).toBe('delivered');

    mockState.emitter.emit('message-receipt.update', [
      { key: { id: 'WA_OUT_1', remoteJid: '5511999990000@s.whatsapp.net', fromMe: true }, receipt: { readTimestamp: Math.floor(Date.now() / 1000) } },
    ]);
    expect(messages.getMessageById(sentMsg.id)?.status).toBe('read');

    // Ingest incoming message with LID + remoteJidAlt PN mapping
    mockState.emitter.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            id: 'WA_IN_99',
            remoteJid: '888777666@lid',
            remoteJidAlt: '5511977776666@s.whatsapp.net',
            fromMe: false,
          },
          pushName: 'Maria Cliente',
          messageTimestamp: Math.floor(Date.now() / 1000),
          message: { conversation: 'Recebido com sucesso!' },
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 30));
    const inbound = messages.findByProviderId(inst.id, 'WA_IN_99');
    expect(inbound).not.toBeNull();
    expect(inbound?.remoteJid).toBe('5511977776666@s.whatsapp.net');
    expect(inbound?.body).toBe('Recebido com sucesso!');

    // Emit loggedOut -> clears SQLite auth state & sets logged_out
    mockState.emitter.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut }, message: 'Logged Out' }, date: new Date() },
    });
    await new Promise((r) => setTimeout(r, 30));

    const loggedOutInst = engine.getInstanceById(inst.id)!;
    expect(loggedOutInst.status).toBe('logged_out');
    expect(fs.existsSync(path.join(cfg.sessionsDir, `${inst.id}.auth.db`))).toBe(false);

    await engine.shutdownAll();
    db.close();
  });
});
