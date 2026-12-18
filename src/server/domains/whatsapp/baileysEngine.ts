import { Boom } from '@hapi/boom';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  proto,
  useSqliteAuthState,
  type AnyMessageContent,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import QRCode from 'qrcode';
import type {
  InstanceDTO,
  InstanceHealthStatus,
  InstanceStatus,
  MessageDTO,
  MessageType,
  UserDTO,
} from '../../../shared/types.js';
import type { AppConfig } from '../../config.js';
import type { AppDatabase } from '../../db/database.js';
import type { WsHub } from '../../realtime/wsHub.js';
import { createDomainLogger } from '../../utils/logger.js';
import type { ContactRepository } from '../contacts/contactRepository.js';
import type { MessageRepository } from '../messages/messageRepository.js';
import {
  mapBaileysAckToStatus,
  mapUserReceiptToStatus,
  MessageStateMachine,
} from '../messages/stateMachine.js';
import type { LogRepository } from '../operations/logRepository.js';
import { AddressResolver, shouldIgnoreRemoteJid } from './addressResolver.js';
import { SessionLockManager } from './sessionLock.js';

interface InstanceRow {
  id: string;
  name: string;
  owner_user_id: string;
  phone_number: string | null;
  jid: string | null;
  lid: string | null;
  status: InstanceStatus;
  health_status: InstanceHealthStatus;
  qr_code: string | null;
  pairing_code: string | null;
  last_error: string | null;
  reconnect_attempts: number;
  connected_at: string | null;
  last_seen_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ManagedSocket {
  instanceId: string;
  sock: WASocket;
  closeAuth: () => void;
  reconnectTimer: NodeJS.Timeout | null;
  leaseTimer: NodeJS.Timeout | null;
  disposed: boolean;
  generation: number;
}

export function mapInstanceRow(row: InstanceRow): InstanceDTO {
  return {
    id: row.id,
    name: row.name,
    ownerUserId: row.owner_user_id,
    phoneNumber: row.phone_number,
    jid: row.jid,
    lid: row.lid,
    status: row.status,
    healthStatus: row.health_status,
    qrCodeDataUrl: row.qr_code,
    pairingCode: row.pairing_code,
    lastError: row.last_error,
    reconnectAttempts: row.reconnect_attempts,
    connectedAt: row.connected_at,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class BaileysEngine {
  private readonly activeSockets = new Map<string, ManagedSocket>();
  private readonly lockManager: SessionLockManager;
  private readonly resolver: AddressResolver;
  private readonly stateMachine: MessageStateMachine;
  private readonly log = createDomainLogger('baileys-engine');
  private generationCounter = 0;
  private shuttingDown = false;

  constructor(
    private readonly db: AppDatabase,
    private readonly cfg: AppConfig,
    private readonly contacts: ContactRepository,
    private readonly messages: MessageRepository,
    private readonly logs: LogRepository,
    private readonly wsHub: WsHub
  ) {
    this.lockManager = new SessionLockManager(db);
    this.resolver = new AddressResolver(db);
    this.stateMachine = new MessageStateMachine(db);
  }

  getActiveSocketCount(): number {
    let count = 0;
    for (const m of this.activeSockets.values()) {
      if (!m.disposed && m.sock.status === 'open') {
        count += 1;
      }
    }
    return count;
  }

  listInstancesForUser(instanceIds: string[]): InstanceDTO[] {
    if (instanceIds.length === 0) return [];
    const placeholders = instanceIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT * FROM instances WHERE id IN (${placeholders}) ORDER BY created_at DESC`)
      .all(...instanceIds) as InstanceRow[];
    return rows.map(mapInstanceRow);
  }

  getInstanceById(instanceId: string): InstanceDTO | null {
    const row = this.db.prepare('SELECT * FROM instances WHERE id = ?').get(instanceId) as InstanceRow | undefined;
    return row ? mapInstanceRow(row) : null;
  }

  createInstance(actor: UserDTO, name: string, ipAddress?: string | null): InstanceDTO {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO instances (id, name, owner_user_id, status, health_status, reconnect_attempts, created_at, updated_at)
         VALUES (?, ?, ?, 'disconnected', 'offline', 0, ?, ?)`
      )
      .run(id, name.trim(), actor.id, now, now);

    const created = this.getInstanceById(id)!;
    this.logs.recordAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: 'instances.create',
      resourceType: 'instance',
      resourceId: id,
      details: { name: created.name },
      ipAddress: ipAddress ?? null,
    });
    this.logs.recordSystemLog({
      level: 'info',
      domain: 'instances',
      instanceId: id,
      message: `Instância "${created.name}" criada.`,
    });
    this.wsHub.broadcastForInstance(id, { type: 'instance:updated', instance: created });
    return created;
  }

  async connectInstance(instanceId: string, actor?: UserDTO, ipAddress?: string | null): Promise<InstanceDTO> {
    if (this.shuttingDown) {
      throw new Error('Servidor em encerramento.');
    }

    return this.lockManager.runExclusive(instanceId, async () => {
      const existing = this.getInstanceById(instanceId);
      if (!existing) {
        throw new Error('Instância não encontrada.');
      }

      if (!this.lockManager.acquireDbLease(instanceId)) {
        throw new Error('Sessão já está sob controle de outro processo ativo.');
      }

      await this.teardownManagedSocket(instanceId, false);

      this.updateInstanceState(instanceId, {
        status: 'connecting',
        healthStatus: 'pairing',
        qrCodeDataUrl: null,
        lastError: null,
      });

      const authDbPath = path.join(this.cfg.sessionsDir, `${instanceId}.auth.db`);
      const { state, saveCreds, close: closeAuth } = await useSqliteAuthState({ dbPath: authDbPath });

      let version: [number, number, number] | undefined;
      try {
        const fetched = await fetchLatestBaileysVersion();
        version = fetched.version;
      } catch (err) {
        this.logs.recordSystemLog({
          level: 'warn',
          domain: 'baileys',
          instanceId,
          message: 'Falha ao consultar versão WA remota; usando versão padrão embutida.',
          meta: { error: err instanceof Error ? err.message : String(err) },
        });
      }

      const generation = ++this.generationCounter;
      const baileysLogger = createDomainLogger('baileys-socket', instanceId);
      baileysLogger.level = 'warn';

      const sock = makeWASocket({
        auth: state,
        ...(version ? { version } : {}),
        browser: Browsers.ubuntu('WA Connect'),
        logger: baileysLogger,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        keepAliveIntervalMs: 30_000,
        connectTimeoutMs: 30_000,
        getMessage: async (key) => {
          if (!key.id) return undefined;
          const stored = this.messages.findByProviderId(instanceId, key.id);
          if (!stored?.body) return undefined;
          return proto.Message.create({ conversation: stored.body });
        },
      });

      const leaseTimer = setInterval(() => {
        this.lockManager.renewDbLease(instanceId);
      }, 20_000);
      leaseTimer.unref();

      const managed: ManagedSocket = {
        instanceId,
        sock,
        closeAuth,
        reconnectTimer: null,
        leaseTimer,
        disposed: false,
        generation,
      };
      this.activeSockets.set(instanceId, managed);

      this.registerSocketEvents(managed, saveCreds);

      if (actor) {
        this.logs.recordAudit({
          actorUserId: actor.id,
          actorEmail: actor.email,
          action: 'instances.connect',
          resourceType: 'instance',
          resourceId: instanceId,
          ipAddress: ipAddress ?? null,
        });
      }

      return this.getInstanceById(instanceId)!;
    });
  }

  async disconnectInstance(instanceId: string, actor?: UserDTO, logoutDevice = false, ipAddress?: string | null): Promise<InstanceDTO> {
    return this.lockManager.runExclusive(instanceId, async () => {
      const existing = this.getInstanceById(instanceId);
      if (!existing) {
        throw new Error('Instância não encontrada.');
      }

      const managed = this.activeSockets.get(instanceId);
      if (managed && logoutDevice && managed.sock.status === 'open') {
        try {
          await managed.sock.logout('Desconectado pelo operador WA Connect');
        } catch {
          // Proceed to teardown
        }
      }

      await this.teardownManagedSocket(instanceId, logoutDevice);
      this.lockManager.releaseDbLease(instanceId);

      const updated = this.updateInstanceState(instanceId, {
        status: logoutDevice ? 'logged_out' : 'disconnected',
        healthStatus: 'offline',
        qrCodeDataUrl: null,
        pairingCode: null,
        reconnectAttempts: 0,
        lastError: null,
      });

      if (actor) {
        this.logs.recordAudit({
          actorUserId: actor.id,
          actorEmail: actor.email,
          action: logoutDevice ? 'instances.logout' : 'instances.disconnect',
          resourceType: 'instance',
          resourceId: instanceId,
          ipAddress: ipAddress ?? null,
        });
      }

      this.logs.recordSystemLog({
        level: 'info',
        domain: 'instances',
        instanceId,
        message: logoutDevice ? 'Sessão WhatsApp encerrada e credenciais removidas.' : 'Instância desconectada com segurança.',
      });

      return updated;
    });
  }

  async deleteInstance(instanceId: string, actor: UserDTO, ipAddress?: string | null): Promise<void> {
    await this.lockManager.runExclusive(instanceId, async () => {
      const existing = this.getInstanceById(instanceId);
      if (!existing) {
        throw new Error('Instância não encontrada.');
      }

      await this.teardownManagedSocket(instanceId, true);
      this.lockManager.releaseDbLease(instanceId);

      this.db.prepare('DELETE FROM instances WHERE id = ?').run(instanceId);

      const mediaInstanceDir = path.resolve(this.cfg.mediaDir, instanceId);
      if (mediaInstanceDir.startsWith(this.cfg.mediaDir + path.sep) && fs.existsSync(mediaInstanceDir)) {
        fs.rmSync(mediaInstanceDir, { recursive: true, force: true });
      }

      this.logs.recordAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        action: 'instances.delete',
        resourceType: 'instance',
        resourceId: instanceId,
        details: { name: existing.name },
        ipAddress: ipAddress ?? null,
      });
    });
  }

  async sendMessage(
    instanceId: string,
    actor: UserDTO,
    input: {
      to: string;
      text?: string;
      mediaPath?: string;
      mediaMime?: string;
      mediaName?: string;
      mediaSize?: number;
      messageType?: MessageType;
    },
    ipAddress?: string | null
  ): Promise<MessageDTO> {
    const managed = this.activeSockets.get(instanceId);
    const instance = this.getInstanceById(instanceId);

    if (!instance) {
      throw new Error('Instância não encontrada.');
    }

    if (!managed || managed.disposed || instance.status !== 'connected' || managed.sock.status !== 'open' || !managed.sock.user?.id) {
      throw new Error('Instância não está conectada e autenticada ao WhatsApp.');
    }

    const resolved = await this.resolver.resolve(instanceId, input.to, { sock: managed.sock });
    const contact = this.contacts.upsertContact({
      instanceId,
      canonicalJid: resolved.canonicalJid,
      pnJid: resolved.pnJid,
      lidJid: resolved.lidJid,
      phoneNumber: resolved.phoneNumber,
      isGroup: resolved.isGroup,
    });

    const conversation = this.messages.upsertConversation({
      instanceId,
      contactId: contact.id,
      remoteJid: resolved.canonicalJid,
      title: contact.name || contact.pushName || contact.phoneNumber || resolved.canonicalJid,
    });

    const msgType: MessageType = input.messageType ?? (input.mediaPath ? this.inferTypeFromMime(input.mediaMime) : 'text');
    const nowMs = Date.now();
    const publicMediaUrl = input.mediaPath ? `/api/media/${instanceId}/${path.basename(input.mediaPath)}` : null;

    const queuedMsg = this.messages.createMessage({
      instanceId,
      conversationId: conversation.id,
      remoteJid: resolved.canonicalJid,
      recipientJid: resolved.sendJid,
      fromMe: true,
      senderJid: instance.jid,
      messageType: msgType,
      body: input.text ?? null,
      mediaUrl: publicMediaUrl,
      mediaMime: input.mediaMime ?? null,
      mediaName: input.mediaName ?? null,
      mediaSize: input.mediaSize ?? null,
      status: 'queued',
      timestampMs: nowMs,
      incrementUnread: false,
    });

    this.stateMachine.recordInitialTransition({
      messageId: queuedMsg.id,
      instanceId,
      providerMessageId: null,
      recipientJid: resolved.sendJid,
      status: 'queued',
      sourceEvent: 'api.send.queued',
      evidence: { actorUserId: actor.id },
    });

    this.wsHub.broadcastForInstance(instanceId, {
      type: 'message:upsert',
      message: queuedMsg,
      conversation: this.messages.getConversationById(conversation.id)!,
    });

    const sendingRes = this.stateMachine.transition({
      messageId: queuedMsg.id,
      toStatus: 'sending',
      sourceEvent: 'baileys.dispatch.start',
      evidence: { targetJid: resolved.sendJid },
    });
    if (sendingRes.changed && sendingRes.transition) {
      this.wsHub.broadcastForInstance(instanceId, {
        type: 'message:status',
        messageId: queuedMsg.id,
        conversationId: conversation.id,
        instanceId,
        status: 'sending',
        failureReason: null,
        transition: sendingRes.transition,
      });
    }

    try {
      let waContent: AnyMessageContent;
      if (input.mediaPath) {
        const buffer = fs.readFileSync(input.mediaPath);
        if (msgType === 'image') {
          waContent = { image: buffer, caption: input.text || undefined, mimetype: input.mediaMime };
        } else if (msgType === 'video') {
          waContent = { video: buffer, caption: input.text || undefined, mimetype: input.mediaMime };
        } else if (msgType === 'audio') {
          waContent = { audio: buffer, mimetype: input.mediaMime || 'audio/mp4', ptt: false };
        } else {
          waContent = {
            document: buffer,
            mimetype: input.mediaMime || 'application/octet-stream',
            fileName: input.mediaName || path.basename(input.mediaPath),
            caption: input.text || undefined,
          };
        }
      } else {
        waContent = { text: input.text || '' };
      }

      const sentResult = await managed.sock.sendMessage(resolved.sendJid, waContent);
      const providerId = sentResult?.key?.id ?? null;

      if (!providerId) {
        throw new Error('Provedor não retornou identificador da mensagem.');
      }

      const sentRes = this.stateMachine.transition({
        messageId: queuedMsg.id,
        toStatus: 'sent',
        sourceEvent: 'baileys.sendMessage.server_ack',
        providerMessageId: providerId,
        evidence: { key: sentResult?.key ?? null },
      });

      if (sentRes.changed && sentRes.transition) {
        this.wsHub.broadcastForInstance(instanceId, {
          type: 'message:status',
          messageId: queuedMsg.id,
          conversationId: conversation.id,
          instanceId,
          status: 'sent',
          failureReason: null,
          transition: sentRes.transition,
        });
      }

      this.logs.recordAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        action: 'messages.send',
        resourceType: 'message',
        resourceId: queuedMsg.id,
        details: { instanceId, recipientJid: resolved.sendJid, messageType: msgType, providerId },
        ipAddress: ipAddress ?? null,
      });

      return this.messages.getMessageById(queuedMsg.id)!;
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Erro desconhecido no envio Baileys';
      const failedRes = this.stateMachine.transition({
        messageId: queuedMsg.id,
        toStatus: 'failed',
        sourceEvent: 'baileys.sendMessage.error',
        failureReason: reason,
        evidence: { error: reason },
      });

      if (failedRes.changed && failedRes.transition) {
        this.wsHub.broadcastForInstance(instanceId, {
          type: 'message:status',
          messageId: queuedMsg.id,
          conversationId: conversation.id,
          instanceId,
          status: 'failed',
          failureReason: reason,
          transition: failedRes.transition,
        });
      }

      this.logs.recordSystemLog({
        level: 'error',
        domain: 'messages',
        instanceId,
        message: `Falha ao enviar mensagem ${queuedMsg.id}: ${reason}`,
      });

      return this.messages.getMessageById(queuedMsg.id)!;
    }
  }

  async recoverInstancesOnBoot(): Promise<void> {
    const rows = this.db
      .prepare("SELECT id FROM instances WHERE status IN ('connected', 'reconnecting', 'connecting')")
      .all() as Array<{ id: string }>;

    for (const row of rows) {
      try {
        this.logs.recordSystemLog({
          level: 'info',
          domain: 'baileys',
          instanceId: row.id,
          message: 'Recuperando sessão WhatsApp após reinicialização do servidor.',
        });
        await this.connectInstance(row.id);
      } catch (err) {
        this.logs.recordSystemLog({
          level: 'error',
          domain: 'baileys',
          instanceId: row.id,
          message: 'Falha ao recuperar instância no boot.',
          meta: { error: err instanceof Error ? err.message : String(err) },
        });
      }
    }
  }

  async shutdownAll(): Promise<void> {
    this.shuttingDown = true;
    const ids = Array.from(this.activeSockets.keys());
    for (const id of ids) {
      try {
        await this.teardownManagedSocket(id, false);
        this.lockManager.releaseDbLease(id);
      } catch {
        // ignore shutdown errors
      }
    }
  }

  private registerSocketEvents(managed: ManagedSocket, saveCreds: () => Promise<void>): void {
    const { sock, instanceId, generation } = managed;

    const isStale = (): boolean => {
      const current = this.activeSockets.get(instanceId);
      return managed.disposed || !current || current.generation !== generation;
    };

    sock.ev.on('creds.update', async () => {
      if (isStale()) return;
      try {
        await saveCreds();
      } catch (err) {
        this.logs.recordSystemLog({
          level: 'error',
          domain: 'baileys',
          instanceId,
          message: 'Erro ao persistir credenciais Signal.',
          meta: { error: err instanceof Error ? err.message : String(err) },
        });
      }
    });

    sock.ev.on('connection.update', async (update) => {
      if (isStale()) return;

      if (update.qr) {
        try {
          const qrDataUrl = await QRCode.toDataURL(update.qr, { width: 280, margin: 2 });
          this.updateInstanceState(instanceId, {
            status: 'qr_ready',
            healthStatus: 'pairing',
            qrCodeDataUrl: qrDataUrl,
            lastError: null,
          });
          this.wsHub.broadcastForInstance(instanceId, {
            type: 'instance:qr',
            instanceId,
            qrCodeDataUrl: qrDataUrl,
          });
          this.logs.recordSystemLog({
            level: 'info',
            domain: 'baileys',
            instanceId,
            message: 'Novo QR Code gerado para pareamento.',
          });
        } catch (err) {
          this.log.error({ err }, 'QR generation failed');
        }
      }

      if (update.connection === 'open') {
        const userJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : null;
        const userLid = sock.user?.lid ? jidNormalizedUser(sock.user.lid) : null;
        const phoneNumber = userJid ? userJid.split('@')[0] : null;

        if (userJid && userLid) {
          this.resolver.saveLidPnMapping(instanceId, userLid, userJid);
        }

        const now = new Date().toISOString();
        this.updateInstanceState(instanceId, {
          status: 'connected',
          healthStatus: 'healthy',
          jid: userJid,
          lid: userLid,
          phoneNumber,
          qrCodeDataUrl: null,
          pairingCode: null,
          lastError: null,
          reconnectAttempts: 0,
          connectedAt: now,
          lastSeenAt: now,
        });

        this.logs.recordSystemLog({
          level: 'info',
          domain: 'baileys',
          instanceId,
          message: `Instância autenticada e online (${phoneNumber || userJid || 'desconhecido'}).`,
        });
      }

      if (update.connection === 'close') {
        const error = update.lastDisconnect?.error as Boom | Error | undefined;
        const statusCode = (error as Boom)?.output?.statusCode;
        const reasonText = error?.message || `Conexão encerrada (código ${statusCode ?? 'desconhecido'})`;

        if (statusCode === DisconnectReason.loggedOut) {
          await this.teardownManagedSocket(instanceId, true);
          this.lockManager.releaseDbLease(instanceId);
          this.updateInstanceState(instanceId, {
            status: 'logged_out',
            healthStatus: 'offline',
            qrCodeDataUrl: null,
            lastError: 'Dispositivo desconectado pelo WhatsApp (logged out). Novo pareamento necessário.',
            reconnectAttempts: 0,
          });
          this.logs.recordSystemLog({
            level: 'warn',
            domain: 'baileys',
            instanceId,
            message: 'Sessão encerrada pelo WhatsApp (loggedOut). Credenciais limpas.',
          });
          return;
        }

        if (statusCode === DisconnectReason.connectionReplaced) {
          await this.teardownManagedSocket(instanceId, false);
          this.lockManager.releaseDbLease(instanceId);
          this.updateInstanceState(instanceId, {
            status: 'error',
            healthStatus: 'degraded',
            qrCodeDataUrl: null,
            lastError: 'Conexão substituída por outra sessão utilizando as mesmas credenciais.',
          });
          this.logs.recordSystemLog({
            level: 'error',
            domain: 'baileys',
            instanceId,
            message: 'Conexão substituída (connectionReplaced). Reconexão automática bloqueada.',
          });
          return;
        }

        if (this.shuttingDown) {
          return;
        }

        const current = this.getInstanceById(instanceId);
        const attempts = (current?.reconnectAttempts ?? 0) + 1;

        if (attempts > this.cfg.waMaxReconnectAttempts) {
          await this.teardownManagedSocket(instanceId, false);
          this.lockManager.releaseDbLease(instanceId);
          this.updateInstanceState(instanceId, {
            status: 'error',
            healthStatus: 'degraded',
            lastError: `Limite de reconexões atingido (${this.cfg.waMaxReconnectAttempts} tentativas). Último erro: ${reasonText}`,
          });
          return;
        }

        const delayMs =
          statusCode === DisconnectReason.restartRequired
            ? 500
            : Math.min(
                this.cfg.waReconnectBaseMs * Math.pow(2, attempts - 1) + Math.floor(Math.random() * 500),
                this.cfg.waReconnectMaxMs
              );

        this.updateInstanceState(instanceId, {
          status: 'reconnecting',
          healthStatus: 'degraded',
          reconnectAttempts: attempts,
          lastError: reasonText,
        });

        this.logs.recordSystemLog({
          level: 'warn',
          domain: 'baileys',
          instanceId,
          message: `Conexão perdida (${reasonText}). Reconectando em ${delayMs}ms (tentativa ${attempts}/${this.cfg.waMaxReconnectAttempts}).`,
        });

        managed.reconnectTimer = setTimeout(() => {
          if (isStale() || this.shuttingDown) return;
          void this.connectInstance(instanceId).catch((reconnectErr) => {
            this.logs.recordSystemLog({
              level: 'error',
              domain: 'baileys',
              instanceId,
              message: `Erro na tentativa de reconexão: ${reconnectErr instanceof Error ? reconnectErr.message : String(reconnectErr)}`,
            });
          });
        }, delayMs);
      }
    });

    sock.ev.on('lid-mapping.update', (mapping) => {
      if (isStale()) return;
      if (mapping.lid && mapping.pn) {
        this.resolver.saveLidPnMapping(instanceId, mapping.lid, mapping.pn);
      }
    });

    sock.ev.on('contacts.upsert', async (contactList) => {
      if (isStale()) return;
      for (const c of contactList) {
        if (!c.id || shouldIgnoreRemoteJid(c.id)) continue;
        const resolved = await this.resolver.resolve(instanceId, c.id, { altJid: c.phoneNumber, sock });
        this.contacts.upsertContact({
          instanceId,
          canonicalJid: resolved.canonicalJid,
          pnJid: resolved.pnJid,
          lidJid: resolved.lidJid,
          phoneNumber: resolved.phoneNumber,
          name: c.name ?? null,
          pushName: c.notify ?? null,
          isGroup: resolved.isGroup,
        });
      }
    });

    sock.ev.on('contacts.update', async (updates) => {
      if (isStale()) return;
      for (const u of updates) {
        if (!u.id || shouldIgnoreRemoteJid(u.id)) continue;
        const resolved = await this.resolver.resolve(instanceId, u.id, { sock });
        this.contacts.upsertContact({
          instanceId,
          canonicalJid: resolved.canonicalJid,
          pnJid: resolved.pnJid,
          lidJid: resolved.lidJid,
          phoneNumber: resolved.phoneNumber,
          name: u.name ?? null,
          pushName: u.notify ?? null,
          isGroup: resolved.isGroup,
        });
      }
    });

    sock.ev.on('messaging-history.set', async (history) => {
      if (isStale()) return;
      if (history.lidPnMappings) {
        for (const m of history.lidPnMappings) {
          if (m.lid && m.pn) {
            this.resolver.saveLidPnMapping(instanceId, m.lid, m.pn);
          }
        }
      }
      for (const c of history.contacts) {
        if (!c.id || shouldIgnoreRemoteJid(c.id)) continue;
        const resolved = await this.resolver.resolve(instanceId, c.id, { altJid: c.phoneNumber, sock });
        this.contacts.upsertContact({
          instanceId,
          canonicalJid: resolved.canonicalJid,
          pnJid: resolved.pnJid,
          lidJid: resolved.lidJid,
          phoneNumber: resolved.phoneNumber,
          name: c.name ?? null,
          pushName: c.notify ?? null,
          isGroup: resolved.isGroup,
        });
      }
      for (const m of history.messages) {
        await this.ingestIncomingMessage(managed, m, false);
      }
    });

    sock.ev.on('messages.upsert', async (event) => {
      if (isStale()) return;
      for (const msg of event.messages) {
        await this.ingestIncomingMessage(managed, msg, event.type === 'notify');
      }
    });

    sock.ev.on('messages.update', (updates) => {
      if (isStale()) return;
      for (const upd of updates) {
        const msgId = upd.key?.id;
        if (!msgId) continue;
        const existing = this.messages.findByProviderId(instanceId, msgId);
        if (!existing) continue;

        const nextStatus = mapBaileysAckToStatus(upd.update?.status);
        if (!nextStatus) continue;

        const res = this.stateMachine.transition({
          messageId: existing.id,
          toStatus: nextStatus,
          sourceEvent: 'baileys.messages.update',
          evidence: { key: upd.key, status: upd.update?.status },
        });

        if (res.changed && res.transition) {
          this.wsHub.broadcastForInstance(instanceId, {
            type: 'message:status',
            messageId: existing.id,
            conversationId: existing.conversationId,
            instanceId,
            status: nextStatus,
            failureReason: res.transition.failureReason,
            transition: res.transition,
          });
        }
      }
    });

    sock.ev.on('message-receipt.update', (receipts) => {
      if (isStale()) return;
      for (const r of receipts) {
        const msgId = r.key?.id;
        if (!msgId) continue;
        const existing = this.messages.findByProviderId(instanceId, msgId);
        if (!existing) continue;

        const nextStatus = mapUserReceiptToStatus(r.receipt);
        if (!nextStatus) continue;

        const res = this.stateMachine.transition({
          messageId: existing.id,
          toStatus: nextStatus,
          sourceEvent: 'baileys.message-receipt.update',
          evidence: { key: r.key, receipt: r.receipt },
        });

        if (res.changed && res.transition) {
          this.wsHub.broadcastForInstance(instanceId, {
            type: 'message:status',
            messageId: existing.id,
            conversationId: existing.conversationId,
            instanceId,
            status: nextStatus,
            failureReason: null,
            transition: res.transition,
          });
        }
      }
    });
  }

  private async ingestIncomingMessage(managed: ManagedSocket, waMsg: WAMessage, isRealtimeNotify: boolean): Promise<void> {
    const { instanceId, sock } = managed;
    const remoteJid = waMsg.key?.remoteJid;
    if (!remoteJid || shouldIgnoreRemoteJid(remoteJid)) {
      return;
    }
    if (!waMsg.message) {
      return;
    }
    const providerId = waMsg.key.id;
    if (providerId) {
      const duplicate = this.messages.findByProviderId(instanceId, providerId);
      if (duplicate) {
        return;
      }
    }

    const resolved = await this.resolver.resolve(instanceId, remoteJid, {
      altJid: waMsg.key.remoteJidAlt ?? null,
      sock,
    });

    const fromMe = Boolean(waMsg.key.fromMe);
    const contact = this.contacts.upsertContact({
      instanceId,
      canonicalJid: resolved.canonicalJid,
      pnJid: resolved.pnJid,
      lidJid: resolved.lidJid,
      phoneNumber: resolved.phoneNumber,
      pushName: !fromMe ? waMsg.pushName ?? null : null,
      isGroup: resolved.isGroup,
    });

    const conversation = this.messages.upsertConversation({
      instanceId,
      contactId: contact.id,
      remoteJid: resolved.canonicalJid,
      title: contact.name || contact.pushName || contact.phoneNumber || resolved.canonicalJid,
    });

    const extracted = await this.extractMessageContent(managed, waMsg);
    const timestampSec =
      typeof waMsg.messageTimestamp === 'number'
        ? waMsg.messageTimestamp
        : Number(waMsg.messageTimestamp ?? Math.floor(Date.now() / 1000));
    const timestampMs = timestampSec > 1e12 ? timestampSec : timestampSec * 1000;

    const initialStatus = fromMe ? 'sent' : 'delivered';
    const stored = this.messages.createMessage({
      instanceId,
      conversationId: conversation.id,
      providerMessageId: providerId ?? null,
      remoteJid: resolved.canonicalJid,
      recipientJid: resolved.canonicalJid,
      fromMe,
      senderJid: waMsg.key.participant || (fromMe ? sock.user?.id ?? null : resolved.canonicalJid),
      messageType: extracted.messageType,
      body: extracted.body,
      mediaUrl: extracted.mediaUrl,
      mediaMime: extracted.mediaMime,
      mediaName: extracted.mediaName,
      mediaSize: extracted.mediaSize,
      status: initialStatus,
      timestampMs,
      incrementUnread: isRealtimeNotify && !fromMe,
    });

    this.stateMachine.recordInitialTransition({
      messageId: stored.id,
      instanceId,
      providerMessageId: providerId ?? null,
      recipientJid: resolved.canonicalJid,
      status: initialStatus,
      sourceEvent: isRealtimeNotify ? 'baileys.messages.upsert.notify' : 'baileys.history.sync',
      evidence: { fromMe, remoteJid },
    });

    this.updateInstanceLastSeen(instanceId);

    this.wsHub.broadcastForInstance(instanceId, {
      type: 'message:upsert',
      message: stored,
      conversation: this.messages.getConversationById(conversation.id)!,
    });
  }

  private async extractMessageContent(
    managed: ManagedSocket,
    waMsg: WAMessage
  ): Promise<{
    messageType: MessageType;
    body: string | null;
    mediaUrl: string | null;
    mediaMime: string | null;
    mediaName: string | null;
    mediaSize: number | null;
  }> {
    const content = waMsg.message!;
    const text =
      content.conversation ||
      content.extendedTextMessage?.text ||
      content.imageMessage?.caption ||
      content.videoMessage?.caption ||
      content.documentMessage?.caption ||
      null;

    let messageType: MessageType = 'text';
    let mediaMime: string | null = null;
    let mediaName: string | null = null;
    let mediaUrl: string | null = null;
    let mediaSize: number | null = null;

    if (content.imageMessage) {
      messageType = 'image';
      mediaMime = content.imageMessage.mimetype || 'image/jpeg';
      mediaName = `image-${waMsg.key.id || Date.now()}.jpg`;
    } else if (content.videoMessage) {
      messageType = 'video';
      mediaMime = content.videoMessage.mimetype || 'video/mp4';
      mediaName = `video-${waMsg.key.id || Date.now()}.mp4`;
    } else if (content.audioMessage) {
      messageType = 'audio';
      mediaMime = content.audioMessage.mimetype || 'audio/ogg';
      mediaName = `audio-${waMsg.key.id || Date.now()}.ogg`;
    } else if (content.documentMessage) {
      messageType = 'document';
      mediaMime = content.documentMessage.mimetype || 'application/octet-stream';
      mediaName = content.documentMessage.fileName || `document-${waMsg.key.id || Date.now()}.bin`;
    } else if (content.stickerMessage) {
      messageType = 'sticker';
      mediaMime = content.stickerMessage.mimetype || 'image/webp';
      mediaName = `sticker-${waMsg.key.id || Date.now()}.webp`;
    }

    if (messageType !== 'text') {
      try {
        const buffer = await downloadMediaMessage(
          waMsg,
          'buffer',
          {},
          {
            logger: managed.sock.logger,
            reuploadRequest: managed.sock.updateMediaMessage,
          }
        );
        if (Buffer.isBuffer(buffer) && buffer.length > 0 && buffer.length <= 25 * 1024 * 1024) {
          const instanceMediaDir = path.resolve(this.cfg.mediaDir, managed.instanceId);
          if (!fs.existsSync(instanceMediaDir)) {
            fs.mkdirSync(instanceMediaDir, { recursive: true });
          }
          const safeBase = `${crypto.randomUUID()}-${(mediaName || 'media.bin').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          const targetPath = path.resolve(instanceMediaDir, safeBase);
          if (targetPath.startsWith(instanceMediaDir + path.sep)) {
            fs.writeFileSync(targetPath, buffer);
            mediaUrl = `/api/media/${managed.instanceId}/${safeBase}`;
            mediaSize = buffer.length;
          }
        }
      } catch (err) {
        this.logs.recordSystemLog({
          level: 'warn',
          domain: 'media',
          instanceId: managed.instanceId,
          message: 'Não foi possível baixar mídia recebida do WhatsApp.',
          meta: { error: err instanceof Error ? err.message : String(err) },
        });
      }
    }

    return {
      messageType,
      body: text,
      mediaUrl,
      mediaMime,
      mediaName,
      mediaSize,
    };
  }

  private inferTypeFromMime(mime?: string): MessageType {
    if (!mime) return 'document';
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return 'document';
  }

  private async teardownManagedSocket(instanceId: string, clearAuthFiles: boolean): Promise<void> {
    const managed = this.activeSockets.get(instanceId);
    if (managed) {
      managed.disposed = true;
      if (managed.reconnectTimer) {
        clearTimeout(managed.reconnectTimer);
        managed.reconnectTimer = null;
      }
      if (managed.leaseTimer) {
        clearInterval(managed.leaseTimer);
        managed.leaseTimer = null;
      }
      try {
        await managed.sock.destroy();
      } catch {
        // ignore socket destroy errors
      }
      try {
        managed.closeAuth();
      } catch {
        // ignore auth close errors
      }
      this.activeSockets.delete(instanceId);
    }

    if (clearAuthFiles) {
      const base = path.join(this.cfg.sessionsDir, `${instanceId}.auth.db`);
      for (const suffix of ['', '-wal', '-shm']) {
        const candidate = `${base}${suffix}`;
        if (fs.existsSync(candidate)) {
          fs.rmSync(candidate, { force: true });
        }
      }
    }
  }

  private updateInstanceLastSeen(instanceId: string): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE instances SET last_seen_at = ?, updated_at = ? WHERE id = ?').run(now, now, instanceId);
  }

  private updateInstanceState(
    instanceId: string,
    patch: {
      status?: InstanceStatus;
      healthStatus?: InstanceHealthStatus;
      jid?: string | null;
      lid?: string | null;
      phoneNumber?: string | null;
      qrCodeDataUrl?: string | null;
      pairingCode?: string | null;
      lastError?: string | null;
      reconnectAttempts?: number;
      connectedAt?: string | null;
      lastSeenAt?: string | null;
    }
  ): InstanceDTO {
    const now = new Date().toISOString();
    const sets: string[] = ['updated_at = ?'];
    const params: unknown[] = [now];

    if (patch.status !== undefined) {
      sets.push('status = ?');
      params.push(patch.status);
    }
    if (patch.healthStatus !== undefined) {
      sets.push('health_status = ?');
      params.push(patch.healthStatus);
    }
    if (patch.jid !== undefined) {
      sets.push('jid = ?');
      params.push(patch.jid);
    }
    if (patch.lid !== undefined) {
      sets.push('lid = ?');
      params.push(patch.lid);
    }
    if (patch.phoneNumber !== undefined) {
      sets.push('phone_number = ?');
      params.push(patch.phoneNumber);
    }
    if (patch.qrCodeDataUrl !== undefined) {
      sets.push('qr_code = ?');
      params.push(patch.qrCodeDataUrl);
    }
    if (patch.pairingCode !== undefined) {
      sets.push('pairing_code = ?');
      params.push(patch.pairingCode);
    }
    if (patch.lastError !== undefined) {
      sets.push('last_error = ?');
      params.push(patch.lastError);
    }
    if (patch.reconnectAttempts !== undefined) {
      sets.push('reconnect_attempts = ?');
      params.push(patch.reconnectAttempts);
    }
    if (patch.connectedAt !== undefined) {
      sets.push('connected_at = ?');
      params.push(patch.connectedAt);
    }
    if (patch.lastSeenAt !== undefined) {
      sets.push('last_seen_at = ?');
      params.push(patch.lastSeenAt);
    }

    params.push(instanceId);
    this.db.prepare(`UPDATE instances SET ${sets.join(', ')} WHERE id = ?`).run(...params);

    const updated = this.getInstanceById(instanceId)!;
    this.wsHub.broadcastForInstance(instanceId, { type: 'instance:updated', instance: updated });
    return updated;
  }
}
