import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { createTestDatabase, createTestMail } from '../test-support.js';
import {
  createOutboxStore,
  type OutboxMessage,
  type OutboxStore,
} from '../mail/outbox-transport.js';

const ORIGIN = 'http://localhost:3300';
const AUTH_SECRET = 'dev-outbox-test-secret-0123456789abcdefgh';

function message(to: string, subject: string): OutboxMessage {
  return {
    to,
    kind: 'verify-email',
    subject,
    text: 'text',
    links: ['http://localhost:3300/x'],
    sentAt: '2026-12-20T10:00:00.000Z',
  };
}

function build(env: Record<string, string>, outbox: OutboxStore) {
  const logger = createLogger({ level: 'error', write: () => undefined });
  const config = loadConfig({
    STATIC_DIR: '',
    PUBLIC_ORIGIN: ORIGIN,
    AUTH_SECRET,
    DATA_DIR: '/srv/data',
    ...env,
  });
  const withoutStatic = { ...config, staticDir: undefined };
  return createApp({
    config: withoutStatic,
    logger,
    db: createTestDatabase().db,
    mail: createTestMail(withoutStatic, logger, outbox),
    outbox,
  });
}

describe('GET /api/dev/outbox', () => {
  it('returns the address messages with only the public fields', async () => {
    const store = createOutboxStore();
    store.add(message('ada@example.com', 'one'));
    store.add(message('bob@example.com', 'other'));
    const response = await build({}, store).request('/api/dev/outbox?to=Ada@Example.com');
    expect(await response.json()).toEqual({
      messages: [
        {
          kind: 'verify-email',
          subject: 'one',
          text: 'text',
          links: ['http://localhost:3300/x'],
          sentAt: '2026-12-20T10:00:00.000Z',
        },
      ],
    });
  });

  it('answers 200 with an empty list for an address without mail', async () => {
    const response = await build({}, createOutboxStore()).request('/api/dev/outbox?to=a@x.io');
    expect([response.status, await response.json()]).toEqual([200, { messages: [] }]);
  });

  it.each(['', '?to=', '?to=ada', '?to=a@x.io&to=b@x.io'])(
    'answers 400 for the query %j',
    async (query) => {
      const response = await build({}, createOutboxStore()).request(`/api/dev/outbox${query}`);
      expect([response.status, await response.json()]).toEqual([
        400,
        {
          error: {
            code: 'validation_failed',
            message: 'Request is invalid.',
            details: [{ path: 'to', message: 'A valid email address is required.' }],
          },
        },
      ]);
    },
  );

  it('answers HEAD like GET with an empty body', async () => {
    const store = createOutboxStore();
    store.add(message('ada@example.com', 'one'));
    const response = await build({}, store).request('/api/dev/outbox?to=ada@example.com', {
      method: 'HEAD',
    });
    expect([response.status, await response.text()]).toEqual([200, '']);
  });

  it('answers 500 without internals when the store throws', async () => {
    const store: OutboxStore = {
      add: () => undefined,
      listFor: () => {
        throw new Error('store exploded');
      },
    };
    const response = await build({}, store).request('/api/dev/outbox?to=ada@example.com');
    const text = await response.text();
    expect(response.status).toBe(500);
    expect(text).not.toContain('store exploded');
    expect(JSON.parse(text)).toEqual({
      error: { code: 'internal_error', message: 'An unexpected error occurred.' },
    });
  });
});

describe('route registration', () => {
  const smtpEnv = {
    MAIL_TRANSPORT: 'smtp',
    MAIL_FROM: 'no-reply@example.com',
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'u',
    SMTP_PASSWORD: 'p',
  };

  it.each(['development', 'test', 'production'])('is absent with smtp in %s', async (nodeEnv) => {
    const app = build({ ...smtpEnv, NODE_ENV: nodeEnv }, createOutboxStore());
    const response = await app.request('/api/dev/outbox?to=ada@example.com');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: 'not_found', message: 'Not found.' } });
  });

  it('is absent with the outbox in production', async () => {
    const logger = createLogger({ level: 'error', write: () => undefined });
    const base = loadConfig({ PUBLIC_ORIGIN: ORIGIN });
    const config = { ...base, nodeEnv: 'production' as const, staticDir: undefined };
    const app = createApp({
      config,
      logger,
      db: createTestDatabase().db,
      mail: createTestMail(config, logger, createOutboxStore()),
    });
    const response = await app.request('/api/dev/outbox?to=a@x.io');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: 'not_found', message: 'Not found.' } });
  });

  it.each([
    ['POST', ORIGIN, 404],
    ['DELETE', ORIGIN, 404],
    ['POST', undefined, 403],
    ['PUT', 'https://evil.example', 403],
  ])('answers %s with origin %s as %i', async (method, origin, status) => {
    const headers: Record<string, string> = origin ? { Origin: origin } : {};
    const response = await build({ NODE_ENV: 'test' }, createOutboxStore()).request(
      '/api/dev/outbox',
      { method, headers },
    );
    expect(response.status).toBe(status);
  });
});
