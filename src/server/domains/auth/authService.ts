import crypto from 'crypto';
import type { AppDatabase } from '../../db/database.js';
import type { UserDTO, UserRole } from '../../../shared/types.js';
import { generateOpaqueToken, hashPassword, hashToken, verifyPassword } from './password.js';
import type { LogRepository } from '../operations/logRepository.js';

interface UserRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  role: UserRole;
  active: number;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

function mapUserRow(row: UserRow): UserDTO {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at,
  };
}

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export class AuthService {
  constructor(
    private readonly db: AppDatabase,
    private readonly logs: LogRepository,
    private readonly sessionTtlHours = 72
  ) {}

  isBootstrapRequired(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) as total FROM users').get() as { total: number };
    return row.total === 0;
  }

  bootstrapAdmin(input: {
    name: string;
    email: string;
    password: string;
    userAgent?: string | null;
    ipAddress?: string | null;
  }): { user: UserDTO; token: string; expiresAt: string } {
    const normalizedEmail = input.email.trim().toLowerCase();
    const now = new Date().toISOString();
    const userId = crypto.randomUUID();
    const passwordHash = hashPassword(input.password);

    const claimTx = this.db.transaction(() => {
      const countRow = this.db.prepare('SELECT COUNT(*) as total FROM users').get() as { total: number };
      if (countRow.total > 0) {
        throw new AuthError('O administrador inicial já foi configurado neste workspace.', 409);
      }

      this.db
        .prepare(
          `INSERT INTO users (id, name, email, password_hash, role, active, created_at, updated_at, last_login_at)
           VALUES (?, ?, ?, ?, 'admin', 1, ?, ?, ?)`
        )
        .run(userId, input.name.trim(), normalizedEmail, passwordHash, now, now, now);

      return this.issueSession(userId, input.userAgent ?? null, input.ipAddress ?? null);
    });

    const session = claimTx();
    const user = this.getUserById(userId)!;

    this.logs.recordAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'auth.bootstrap_admin',
      resourceType: 'user',
      resourceId: user.id,
      ipAddress: input.ipAddress ?? null,
    });

    return { user, token: session.rawToken, expiresAt: session.expiresAt };
  }

  login(input: {
    email: string;
    password: string;
    userAgent?: string | null;
    ipAddress?: string | null;
  }): { user: UserDTO; token: string; expiresAt: string } {
    const normalizedEmail = input.email.trim().toLowerCase();
    const row = this.db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail) as UserRow | undefined;

    if (!row || !verifyPassword(input.password, row.password_hash)) {
      this.logs.recordAudit({
        actorEmail: normalizedEmail,
        action: 'auth.login_failed',
        resourceType: 'user',
        ipAddress: input.ipAddress ?? null,
      });
      throw new AuthError('Credenciais inválidas.', 401);
    }

    if (row.active !== 1) {
      throw new AuthError('Conta de usuário desativada. Contate o administrador.', 403);
    }

    const now = new Date().toISOString();
    this.db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(now, now, row.id);

    const session = this.issueSession(row.id, input.userAgent ?? null, input.ipAddress ?? null);
    const user = this.getUserById(row.id)!;

    this.logs.recordAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      action: 'auth.login',
      resourceType: 'user_session',
      resourceId: session.sessionId,
      ipAddress: input.ipAddress ?? null,
    });

    return { user, token: session.rawToken, expiresAt: session.expiresAt };
  }

  verifySessionToken(rawToken: string): UserDTO | null {
    if (!rawToken || rawToken.length < 32) {
      return null;
    }
    const tokenHash = hashToken(rawToken);
    const now = new Date().toISOString();

    const row = this.db
      .prepare(
        `SELECT u.*
         FROM user_sessions s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?
           AND s.revoked_at IS NULL
           AND s.expires_at > ?
           AND u.active = 1`
      )
      .get(tokenHash, now) as UserRow | undefined;

    return row ? mapUserRow(row) : null;
  }

  logout(rawToken: string, actor?: UserDTO | null, ipAddress?: string | null): void {
    const tokenHash = hashToken(rawToken);
    const now = new Date().toISOString();
    this.db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(now, tokenHash);

    if (actor) {
      this.logs.recordAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        action: 'auth.logout',
        resourceType: 'user_session',
        ipAddress: ipAddress ?? null,
      });
    }
  }

  getUserById(id: string): UserDTO | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
    return row ? mapUserRow(row) : null;
  }

  listUsers(): UserDTO[] {
    const rows = this.db.prepare('SELECT * FROM users ORDER BY created_at ASC').all() as UserRow[];
    return rows.map(mapUserRow);
  }

  createUser(
    actor: UserDTO,
    input: { name: string; email: string; password: string; role: UserRole },
    ipAddress?: string | null
  ): UserDTO {
    const normalizedEmail = input.email.trim().toLowerCase();
    const existing = this.db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
    if (existing) {
      throw new AuthError('Já existe um usuário cadastrado com este e-mail.', 409);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const passwordHash = hashPassword(input.password);

    this.db
      .prepare(
        `INSERT INTO users (id, name, email, password_hash, role, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(id, input.name.trim(), normalizedEmail, passwordHash, input.role, now, now);

    const created = this.getUserById(id)!;
    this.logs.recordAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: 'users.create',
      resourceType: 'user',
      resourceId: created.id,
      details: { email: created.email, role: created.role },
      ipAddress: ipAddress ?? null,
    });
    return created;
  }

  updateUser(
    actor: UserDTO,
    targetUserId: string,
    input: { name?: string; role?: UserRole; active?: boolean; password?: string },
    ipAddress?: string | null
  ): UserDTO {
    const existing = this.db.prepare('SELECT * FROM users WHERE id = ?').get(targetUserId) as UserRow | undefined;
    if (!existing) {
      throw new AuthError('Usuário não encontrado.', 404);
    }

    if (targetUserId === actor.id && input.active === false) {
      throw new AuthError('Você não pode desativar sua própria conta ativa.', 400);
    }

    if (existing.role === 'admin' && (input.role && input.role !== 'admin' || input.active === false)) {
      const activeAdmins = this.db
        .prepare("SELECT COUNT(*) as total FROM users WHERE role = 'admin' AND active = 1 AND id != ?")
        .get(targetUserId) as { total: number };
      if (activeAdmins.total === 0) {
        throw new AuthError('O sistema deve manter pelo menos um administrador ativo.', 400);
      }
    }

    const now = new Date().toISOString();
    const nextName = input.name?.trim() || existing.name;
    const nextRole = input.role ?? existing.role;
    const nextActive = input.active === undefined ? existing.active : input.active ? 1 : 0;
    const nextHash = input.password ? hashPassword(input.password) : existing.password_hash;

    this.db
      .prepare('UPDATE users SET name = ?, role = ?, active = ?, password_hash = ?, updated_at = ? WHERE id = ?')
      .run(nextName, nextRole, nextActive, nextHash, now, targetUserId);

    if (nextActive === 0) {
      this.db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(now, targetUserId);
    }

    const updated = this.getUserById(targetUserId)!;
    this.logs.recordAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: 'users.update',
      resourceType: 'user',
      resourceId: targetUserId,
      details: { role: nextRole, active: nextActive === 1, passwordChanged: Boolean(input.password) },
      ipAddress: ipAddress ?? null,
    });
    return updated;
  }

  canAccessInstance(user: UserDTO, instanceId: string): boolean {
    if (user.role === 'admin') {
      return true;
    }
    const row = this.db
      .prepare(
        `SELECT i.id
         FROM instances i
         LEFT JOIN instance_members m ON m.instance_id = i.id AND m.user_id = ?
         WHERE i.id = ? AND (i.owner_user_id = ? OR m.user_id IS NOT NULL)`
      )
      .get(user.id, instanceId, user.id);
    return Boolean(row);
  }

  canOperateInstance(user: UserDTO, instanceId: string): boolean {
    if (user.role === 'admin') {
      return true;
    }
    if (user.role === 'viewer') {
      return false;
    }
    const row = this.db
      .prepare(
        `SELECT i.id
         FROM instances i
         LEFT JOIN instance_members m ON m.instance_id = i.id AND m.user_id = ?
         WHERE i.id = ? AND (i.owner_user_id = ? OR (m.user_id IS NOT NULL AND m.permission = 'operate'))`
      )
      .get(user.id, instanceId, user.id);
    return Boolean(row);
  }

  listAccessibleInstanceIds(user: UserDTO): string[] {
    if (user.role === 'admin') {
      const rows = this.db.prepare('SELECT id FROM instances').all() as Array<{ id: string }>;
      return rows.map((r) => r.id);
    }
    const rows = this.db
      .prepare(
        `SELECT DISTINCT i.id
         FROM instances i
         LEFT JOIN instance_members m ON m.instance_id = i.id AND m.user_id = ?
         WHERE i.owner_user_id = ? OR m.user_id IS NOT NULL`
      )
      .all(user.id, user.id) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  setInstanceMember(
    actor: UserDTO,
    instanceId: string,
    targetUserId: string,
    permission: 'operate' | 'view' | 'remove',
    ipAddress?: string | null
  ): void {
    if (actor.role !== 'admin') {
      throw new AuthError('Apenas administradores podem gerenciar permissões de instância.', 403);
    }
    const now = new Date().toISOString();
    if (permission === 'remove') {
      this.db.prepare('DELETE FROM instance_members WHERE instance_id = ? AND user_id = ?').run(instanceId, targetUserId);
    } else {
      this.db
        .prepare(
          `INSERT INTO instance_members (instance_id, user_id, permission, created_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(instance_id, user_id) DO UPDATE SET permission = excluded.permission`
        )
        .run(instanceId, targetUserId, permission, now);
    }

    this.logs.recordAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: 'instance_members.update',
      resourceType: 'instance',
      resourceId: instanceId,
      details: { targetUserId, permission },
      ipAddress: ipAddress ?? null,
    });
  }

  listInstanceMembers(instanceId: string): Array<{ userId: string; name: string; email: string; role: UserRole; permission: 'operate' | 'view' }> {
    return this.db
      .prepare(
        `SELECT u.id as userId, u.name, u.email, u.role, m.permission
         FROM instance_members m
         INNER JOIN users u ON u.id = m.user_id
         WHERE m.instance_id = ?`
      )
      .all(instanceId) as Array<{
      userId: string;
      name: string;
      email: string;
      role: UserRole;
      permission: 'operate' | 'view';
    }>;
  }

  private issueSession(userId: string, userAgent: string | null, ipAddress: string | null) {
    const sessionId = crypto.randomUUID();
    const { rawToken, tokenHash } = generateOpaqueToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.sessionTtlHours * 3600 * 1000).toISOString();

    this.db
      .prepare(
        `INSERT INTO user_sessions (id, user_id, token_hash, user_agent, ip_address, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(sessionId, userId, tokenHash, userAgent, ipAddress, expiresAt, now.toISOString());

    return { sessionId, rawToken, expiresAt };
  }
}
