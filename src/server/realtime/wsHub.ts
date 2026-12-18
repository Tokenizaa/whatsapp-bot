import type { IncomingMessage } from 'http';
import type { Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import type { UserDTO, WSEventPayload } from '../../shared/types.js';
import type { AuthService } from '../domains/auth/authService.js';
import { createDomainLogger } from '../utils/logger.js';

interface ClientSession {
  ws: WebSocket;
  user: UserDTO | null;
  authTimer: NodeJS.Timeout;
}

export class WsHub {
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<ClientSession>();
  private readonly log = createDomainLogger('websocket');

  constructor(
    server: HttpServer,
    private readonly authService: AuthService
  ) {
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req));
  }

  getConnectedCount(): number {
    let count = 0;
    for (const c of this.clients) {
      if (c.user && c.ws.readyState === WebSocket.OPEN) {
        count += 1;
      }
    }
    return count;
  }

  broadcastForInstance(instanceId: string, payload: WSEventPayload): void {
    const serialized = JSON.stringify(payload);
    for (const client of this.clients) {
      if (!client.user || client.ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      if (this.authService.canAccessInstance(client.user, instanceId)) {
        client.ws.send(serialized);
      }
    }
  }

  broadcastToAdmins(payload: WSEventPayload): void {
    const serialized = JSON.stringify(payload);
    for (const client of this.clients) {
      if (!client.user || client.ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      if (client.user.role === 'admin') {
        client.ws.send(serialized);
      }
    }
  }

  closeAll(): void {
    for (const client of this.clients) {
      clearTimeout(client.authTimer);
      try {
        client.ws.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    this.wss.close();
  }

  private handleConnection(ws: WebSocket, _req: IncomingMessage): void {
    const authTimer = setTimeout(() => {
      if (!session.user) {
        ws.close(4001, 'Authentication timeout');
      }
    }, 5000);

    const session: ClientSession = { ws, user: null, authTimer };
    this.clients.add(session);

    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as { type?: string; token?: string };
        if (parsed.type === 'auth' && typeof parsed.token === 'string') {
          const user = this.authService.verifySessionToken(parsed.token);
          if (!user) {
            ws.close(4003, 'Invalid session');
            return;
          }
          session.user = user;
          clearTimeout(session.authTimer);
          const ready: WSEventPayload = { type: 'ws:ready', userId: user.id };
          ws.send(JSON.stringify(ready));
        }
      } catch {
        // Ignore malformed frames
      }
    });

    ws.on('close', () => {
      clearTimeout(session.authTimer);
      this.clients.delete(session);
    });

    ws.on('error', (err) => {
      this.log.debug({ err: err.message }, 'WebSocket client error');
    });
  }
}
