import type { NextFunction, Request, Response } from 'express';
import type { UserDTO, UserRole } from '../../../shared/types.js';
import type { AuthService } from './authService.js';

export interface AuthenticatedRequest extends Request {
  user?: UserDTO;
  authToken?: string;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export function createAuthMiddleware(authService: AuthService) {
  const requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Autenticação necessária.' });
      return;
    }
    const user = authService.verifySessionToken(token);
    if (!user) {
      res.status(401).json({ error: 'Sessão inválida ou expirada.' });
      return;
    }
    req.user = user;
    req.authToken = token;
    next();
  };

  const requireRole = (...roles: UserRole[]) => {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
      if (!req.user) {
        res.status(401).json({ error: 'Autenticação necessária.' });
        return;
      }
      if (!roles.includes(req.user.role)) {
        res.status(403).json({ error: 'Permissão insuficiente para executar esta operação.' });
        return;
      }
      next();
    };
  };

  const requireInstanceRead = (paramKey = 'id') => {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
      if (!req.user) {
        res.status(401).json({ error: 'Autenticação necessária.' });
        return;
      }
      const instanceId = req.params[paramKey];
      if (!instanceId || !authService.canAccessInstance(req.user, instanceId)) {
        res.status(403).json({ error: 'Acesso negado a esta instância.' });
        return;
      }
      next();
    };
  };

  const requireInstanceOperate = (paramKey = 'id') => {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
      if (!req.user) {
        res.status(401).json({ error: 'Autenticação necessária.' });
        return;
      }
      const instanceId = req.params[paramKey];
      if (!instanceId || !authService.canOperateInstance(req.user, instanceId)) {
        res.status(403).json({ error: 'Sem permissão operacional para esta instância.' });
        return;
      }
      next();
    };
  };

  return {
    requireAuth,
    requireRole,
    requireInstanceRead,
    requireInstanceOperate,
  };
}
