import pino from 'pino';
import { config } from '../config.js';

export const logger = pino({
  level: config.logLevel,
  redact: {
    paths: [
      'password',
      'passwordHash',
      'password_hash',
      'token',
      'tokenHash',
      'authorization',
      'req.headers.authorization',
      'req.headers.cookie',
      'creds',
      'noiseKey',
      'signedIdentityKey',
      'advSecretKey',
      'secret',
      '*.password',
      '*.token',
      '*.authorization',
    ],
    censor: '[REDACTED]',
  },
});

export function createDomainLogger(domain: string, instanceId?: string) {
  return logger.child({ domain, ...(instanceId ? { instanceId } : {}) });
}
