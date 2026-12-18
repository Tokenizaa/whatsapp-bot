import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import type { AppDatabase } from './db/database.js';
import { AuthError, AuthService } from './domains/auth/authService.js';
import { createAuthMiddleware, type AuthenticatedRequest } from './domains/auth/middleware.js';
import { ContactRepository } from './domains/contacts/contactRepository.js';
import { MessageRepository } from './domains/messages/messageRepository.js';
import { LogRepository } from './domains/operations/logRepository.js';
import { OperationsService } from './domains/operations/operationsService.js';
import { AddressResolver } from './domains/whatsapp/addressResolver.js';
import { BaileysEngine } from './domains/whatsapp/baileysEngine.js';
import type { WsHub } from './realtime/wsHub.js';

export interface AppDependencies {
  db: AppDatabase;
  config: AppConfig;
  wsHub?: WsHub;
}

export interface AppContext {
  app: express.Express;
  authService: AuthService;
  engine: BaileysEngine;
  contacts: ContactRepository;
  messages: MessageRepository;
  logs: LogRepository;
  operations: OperationsService;
}

const noopWsHub = {
  getConnectedCount: () => 0,
  broadcastForInstance: () => undefined,
  broadcastToAdmins: () => undefined,
  closeAll: () => undefined,
} as unknown as WsHub;

export function createApp(deps: AppDependencies): AppContext {
  const { db, config } = deps;
  const wsHub = deps.wsHub ?? noopWsHub;

  const logs = new LogRepository(db, (logEntry) => {
    if (logEntry.instanceId) {
      wsHub.broadcastForInstance(logEntry.instanceId, { type: 'log:entry', log: logEntry });
    } else {
      wsHub.broadcastToAdmins({ type: 'log:entry', log: logEntry });
    }
  });

  const authService = new AuthService(db, logs, config.sessionTtlHours);
  const contacts = new ContactRepository(db);
  const messages = new MessageRepository(db);
  const engine = new BaileysEngine(db, config, contacts, messages, logs, wsHub);
  const operations = new OperationsService(db, config, engine, wsHub);
  const resolver = new AddressResolver(db);
  const { requireAuth, requireRole, requireInstanceRead, requireInstanceOperate } = createAuthMiddleware(authService);

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, _file, cb) => {
        const instanceId = req.params.id || 'shared';
        const safeInstance = instanceId.replace(/[^a-zA-Z0-9-]/g, '');
        const dir = path.resolve(config.mediaDir, safeInstance);
        if (!dir.startsWith(config.mediaDir + path.sep)) {
          cb(new Error('Destino inválido.'), '');
          return;
        }
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        cb(null, dir);
      },
      filename: (_req, file, cb) => {
        const safeExt = path.extname(file.originalname).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
        cb(null, `${crypto.randomUUID()}${safeExt}`);
      },
    }),
    limits: { fileSize: 20 * 1024 * 1024 },
  });

  // Health Check
  app.get('/api/health', (_req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({
        status: 'ok',
        uptimeSec: Math.floor(process.uptime()),
        activeSockets: engine.getActiveSocketCount(),
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({ status: 'error' });
    }
  });

  // Auth & Bootstrap
  app.get('/api/auth/status', (req, res) => {
    const bootstrapRequired = authService.isBootstrapRequired();
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : null;
    const user = token ? authService.verifySessionToken(token) : null;
    res.json({
      bootstrapRequired,
      authenticated: Boolean(user),
      user,
    });
  });

  app.post('/api/auth/bootstrap', (req, res, next) => {
    try {
      const schema = z.object({
        name: z.string().min(2).max(80),
        email: z.string().email().max(120),
        password: z.string().min(8).max(128),
      });
      const parsed = schema.parse(req.body);
      const result = authService.bootstrapAdmin({
        ...parsed,
        userAgent: req.headers['user-agent'] ?? null,
        ipAddress: req.ip ?? null,
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', (req, res, next) => {
    try {
      const schema = z.object({
        email: z.string().email(),
        password: z.string().min(1),
      });
      const parsed = schema.parse(req.body);
      const result = authService.login({
        ...parsed,
        userAgent: req.headers['user-agent'] ?? null,
        ipAddress: req.ip ?? null,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
    if (req.authToken) {
      authService.logout(req.authToken, req.user, req.ip ?? null);
    }
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  // Users (Admin RBAC)
  app.get('/api/users', requireAuth, requireRole('admin'), (_req, res) => {
    res.json({ users: authService.listUsers() });
  });

  app.post('/api/users', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        name: z.string().min(2).max(80),
        email: z.string().email().max(120),
        password: z.string().min(8).max(128),
        role: z.enum(['admin', 'operator', 'viewer']),
      });
      const parsed = schema.parse(req.body);
      const user = authService.createUser(req.user!, parsed, req.ip ?? null);
      res.status(201).json({ user });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/users/:id', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        name: z.string().min(2).max(80).optional(),
        role: z.enum(['admin', 'operator', 'viewer']).optional(),
        active: z.boolean().optional(),
        password: z.string().min(8).max(128).optional(),
      });
      const parsed = schema.parse(req.body);
      const user = authService.updateUser(req.user!, req.params.id, parsed, req.ip ?? null);
      res.json({ user });
    } catch (err) {
      next(err);
    }
  });

  // Dashboard & Reports
  app.get('/api/dashboard/metrics', requireAuth, (req: AuthenticatedRequest, res) => {
    const ids = authService.listAccessibleInstanceIds(req.user!);
    res.json({ metrics: operations.getDashboardMetrics(ids) });
  });

  app.get('/api/reports/summary', requireAuth, (req: AuthenticatedRequest, res) => {
    const ids = authService.listAccessibleInstanceIds(req.user!);
    res.json(operations.getReportsSummary(ids));
  });

  // Instances
  app.get('/api/instances', requireAuth, (req: AuthenticatedRequest, res) => {
    const ids = authService.listAccessibleInstanceIds(req.user!);
    res.json({ instances: engine.listInstancesForUser(ids) });
  });

  app.post('/api/instances', requireAuth, requireRole('admin', 'operator'), (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({ name: z.string().min(2).max(60) });
      const parsed = schema.parse(req.body);
      const instance = engine.createInstance(req.user!, parsed.name, req.ip ?? null);
      res.status(201).json({ instance });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/instances/:id', requireAuth, requireInstanceRead('id'), (req, res) => {
    const instance = engine.getInstanceById(req.params.id);
    if (!instance) {
      res.status(404).json({ error: 'Instância não encontrada.' });
      return;
    }
    res.json({ instance });
  });

  app.post('/api/instances/:id/connect', requireAuth, requireInstanceOperate('id'), async (req: AuthenticatedRequest, res, next) => {
    try {
      const instance = await engine.connectInstance(req.params.id, req.user!, req.ip ?? null);
      res.json({ instance });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/instances/:id/disconnect', requireAuth, requireInstanceOperate('id'), async (req: AuthenticatedRequest, res, next) => {
    try {
      const logoutDevice = Boolean(req.body?.logoutDevice);
      const instance = await engine.disconnectInstance(req.params.id, req.user!, logoutDevice, req.ip ?? null);
      res.json({ instance });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/instances/:id', requireAuth, requireRole('admin', 'operator'), requireInstanceOperate('id'), async (req: AuthenticatedRequest, res, next) => {
    try {
      await engine.deleteInstance(req.params.id, req.user!, req.ip ?? null);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/instances/:id/members', requireAuth, requireRole('admin'), (req, res) => {
    res.json({ members: authService.listInstanceMembers(req.params.id) });
  });

  app.post('/api/instances/:id/members', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        userId: z.string().min(1),
        permission: z.enum(['operate', 'view', 'remove']),
      });
      const parsed = schema.parse(req.body);
      authService.setInstanceMember(req.user!, req.params.id, parsed.userId, parsed.permission, req.ip ?? null);
      res.json({ members: authService.listInstanceMembers(req.params.id) });
    } catch (err) {
      next(err);
    }
  });

  // Conversations & Messages
  app.get('/api/conversations', requireAuth, (req: AuthenticatedRequest, res) => {
    const ids = authService.listAccessibleInstanceIds(req.user!);
    const instanceId = typeof req.query.instanceId === 'string' ? req.query.instanceId : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const includeArchived = req.query.includeArchived === 'true';
    res.json({ conversations: messages.listConversations(ids, { instanceId, search, includeArchived }) });
  });

  app.post('/api/conversations/start', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        instanceId: z.string().min(1),
        to: z.string().min(5).max(80),
        name: z.string().max(80).optional(),
      });
      const parsed = schema.parse(req.body);
      if (!authService.canOperateInstance(req.user!, parsed.instanceId)) {
        res.status(403).json({ error: 'Sem permissão operacional para esta instância.' });
        return;
      }
      const resolved = await resolver.resolve(parsed.instanceId, parsed.to);
      const contact = contacts.upsertContact({
        instanceId: parsed.instanceId,
        canonicalJid: resolved.canonicalJid,
        pnJid: resolved.pnJid,
        lidJid: resolved.lidJid,
        phoneNumber: resolved.phoneNumber,
        name: parsed.name?.trim() || null,
        isGroup: resolved.isGroup,
      });
      const conversation = messages.upsertConversation({
        instanceId: parsed.instanceId,
        contactId: contact.id,
        remoteJid: resolved.canonicalJid,
        title: contact.name || contact.pushName || contact.phoneNumber || resolved.canonicalJid,
      });
      res.status(201).json({ conversation, contact });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/conversations/:id/messages', requireAuth, (req: AuthenticatedRequest, res) => {
    const conv = messages.getConversationById(req.params.id);
    if (!conv || !authService.canAccessInstance(req.user!, conv.instanceId)) {
      res.status(404).json({ error: 'Conversa não encontrada.' });
      return;
    }
    res.json({ conversation: conv, messages: messages.listMessages(conv.id) });
  });

  app.post('/api/conversations/:id/read', requireAuth, (req: AuthenticatedRequest, res) => {
    const conv = messages.getConversationById(req.params.id);
    if (!conv || !authService.canAccessInstance(req.user!, conv.instanceId)) {
      res.status(404).json({ error: 'Conversa não encontrada.' });
      return;
    }
    const updated = messages.markConversationRead(conv.id);
    if (updated) {
      wsHub.broadcastForInstance(conv.instanceId, { type: 'conversation:updated', conversation: updated });
    }
    res.json({ conversation: updated });
  });

  app.post('/api/conversations/:id/archive', requireAuth, (req: AuthenticatedRequest, res) => {
    const conv = messages.getConversationById(req.params.id);
    if (!conv || !authService.canOperateInstance(req.user!, conv.instanceId)) {
      res.status(403).json({ error: 'Sem permissão operacional para esta conversa.' });
      return;
    }
    const archived = Boolean(req.body?.archived);
    const updated = messages.setConversationArchived(conv.id, archived);
    res.json({ conversation: updated });
  });

  app.get('/api/messages/:id/transitions', requireAuth, (req: AuthenticatedRequest, res) => {
    const msg = messages.getMessageById(req.params.id);
    if (!msg || !authService.canAccessInstance(req.user!, msg.instanceId)) {
      res.status(404).json({ error: 'Mensagem não encontrada.' });
      return;
    }
    res.json({ transitions: messages.listMessageTransitions(msg.id) });
  });

  app.post(
    '/api/instances/:id/messages',
    requireAuth,
    requireInstanceOperate('id'),
    upload.single('file'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const schema = z.object({
          to: z.string().min(3).max(120),
          text: z.string().max(4096).optional(),
        });
        const parsed = schema.parse(req.body);
        if (!parsed.text?.trim() && !req.file) {
          res.status(400).json({ error: 'Informe um texto ou anexe um arquivo para envio.' });
          return;
        }
        const message = await engine.sendMessage(
          req.params.id,
          req.user!,
          {
            to: parsed.to,
            text: parsed.text?.trim() || undefined,
            mediaPath: req.file?.path,
            mediaMime: req.file?.mimetype,
            mediaName: req.file?.originalname,
            mediaSize: req.file?.size,
          },
          req.ip ?? null
        );
        res.status(201).json({ message });
      } catch (err) {
        next(err);
      }
    }
  );

  // Media serving with strict auth & path confinement
  app.get('/api/media/:instanceId/:filename', requireAuth, (req: AuthenticatedRequest, res) => {
    const { instanceId, filename } = req.params;
    if (!authService.canAccessInstance(req.user!, instanceId)) {
      res.status(403).json({ error: 'Acesso negado.' });
      return;
    }
    const instanceDir = path.resolve(config.mediaDir, instanceId);
    const resolvedFile = path.resolve(instanceDir, filename);
    if (!resolvedFile.startsWith(instanceDir + path.sep) || !fs.existsSync(resolvedFile)) {
      res.status(404).json({ error: 'Arquivo não encontrado.' });
      return;
    }
    res.sendFile(resolvedFile);
  });

  // Contacts
  app.get('/api/contacts', requireAuth, (req: AuthenticatedRequest, res) => {
    const ids = authService.listAccessibleInstanceIds(req.user!);
    const instanceId = typeof req.query.instanceId === 'string' ? req.query.instanceId : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    res.json({ contacts: contacts.listForInstances(ids, { instanceId, search }) });
  });

  app.post('/api/contacts', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        instanceId: z.string().min(1),
        phoneOrJid: z.string().min(5).max(120),
        name: z.string().min(1).max(80),
        notes: z.string().max(500).optional(),
        tags: z.array(z.string().max(30)).max(10).optional(),
      });
      const parsed = schema.parse(req.body);
      if (!authService.canOperateInstance(req.user!, parsed.instanceId)) {
        res.status(403).json({ error: 'Sem permissão operacional para esta instância.' });
        return;
      }
      const resolved = await resolver.resolve(parsed.instanceId, parsed.phoneOrJid);
      const created = contacts.upsertContact({
        instanceId: parsed.instanceId,
        canonicalJid: resolved.canonicalJid,
        pnJid: resolved.pnJid,
        lidJid: resolved.lidJid,
        phoneNumber: resolved.phoneNumber,
        name: parsed.name.trim(),
        isGroup: resolved.isGroup,
      });
      const updated = contacts.updateMetadata(created.id, {
        tags: parsed.tags,
        notes: parsed.notes ?? null,
      });
      res.status(201).json({ contact: updated });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/contacts/:id', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      const existing = contacts.getById(req.params.id);
      if (!existing || !authService.canOperateInstance(req.user!, existing.instanceId)) {
        res.status(404).json({ error: 'Contato não encontrado ou sem permissão.' });
        return;
      }
      const schema = z.object({
        name: z.string().max(80).nullable().optional(),
        tags: z.array(z.string().max(30)).max(10).optional(),
        notes: z.string().max(500).nullable().optional(),
      });
      const parsed = schema.parse(req.body);
      const contact = contacts.updateMetadata(existing.id, parsed);
      res.json({ contact });
    } catch (err) {
      next(err);
    }
  });

  // Operations, Diagnostics, Logs, Audit, Backups & Settings
  app.get('/api/operations/diagnostics', requireAuth, requireRole('admin', 'operator'), (req: AuthenticatedRequest, res) => {
    const ids = authService.listAccessibleInstanceIds(req.user!);
    res.json({ diagnostics: operations.getDiagnostics(ids) });
  });

  app.get('/api/operations/logs', requireAuth, requireRole('admin', 'operator'), (req: AuthenticatedRequest, res) => {
    const instanceId = typeof req.query.instanceId === 'string' ? req.query.instanceId : undefined;
    const level = typeof req.query.level === 'string' ? req.query.level : undefined;
    const domain = typeof req.query.domain === 'string' ? req.query.domain : undefined;
    if (instanceId && !authService.canAccessInstance(req.user!, instanceId)) {
      res.status(403).json({ error: 'Acesso negado.' });
      return;
    }
    const allLogs = logs.listSystemLogs({ instanceId, level, domain, limit: 200 });
    const accessible = new Set(authService.listAccessibleInstanceIds(req.user!));
    const filtered = req.user!.role === 'admin'
      ? allLogs
      : allLogs.filter((l) => !l.instanceId || accessible.has(l.instanceId));
    res.json({ logs: filtered });
  });

  app.get('/api/operations/audit', requireAuth, requireRole('admin'), (_req, res) => {
    res.json({ auditLogs: logs.listAuditLogs(200) });
  });

  app.get('/api/operations/backups', requireAuth, requireRole('admin'), (_req, res) => {
    res.json({ backups: operations.listBackups() });
  });

  app.post('/api/operations/backups', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res, next) => {
    try {
      const backup = await operations.createBackup();
      logs.recordAudit({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        action: 'operations.backup_create',
        resourceType: 'backup',
        resourceId: backup.filename,
        ipAddress: req.ip ?? null,
      });
      res.status(201).json({ backup });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/operations/backups/:filename', requireAuth, requireRole('admin'), (req, res) => {
    const resolved = path.resolve(config.backupsDir, req.params.filename);
    if (!resolved.startsWith(config.backupsDir + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Backup não encontrado.' });
      return;
    }
    res.download(resolved);
  });

  app.get('/api/settings', requireAuth, (_req, res) => {
    res.json({ settings: operations.getSettings() });
  });

  app.put('/api/settings', requireAuth, requireRole('admin'), (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        workspaceName: z.string().min(2).max(60).optional(),
        autoReconnect: z.boolean().optional(),
        maxMediaMb: z.number().min(1).max(50).optional(),
        retentionDays: z.number().min(7).max(3650).optional(),
      });
      const parsed = schema.parse(req.body);
      const settings = operations.updateSettings(parsed);
      logs.recordAudit({
        actorUserId: req.user!.id,
        actorEmail: req.user!.email,
        action: 'settings.update',
        resourceType: 'settings',
        details: parsed,
        ipAddress: req.ip ?? null,
      });
      res.json({ settings });
    } catch (err) {
      next(err);
    }
  });

  // Error Handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AuthError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Dados inválidos.', issues: err.issues });
      return;
    }
    if (err instanceof multer.MulterError) {
      res.status(400).json({ error: `Erro no upload: ${err.message}` });
      return;
    }
    const message = err instanceof Error ? err.message : 'Erro interno do servidor.';
    res.status(400).json({ error: message });
  });

  return {
    app,
    authService,
    engine,
    contacts,
    messages,
    logs,
    operations,
  };
}
