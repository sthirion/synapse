import { describe, expect, it } from 'vitest';
import { ApiError } from '@synapse/shared';
import { createApp, type App } from './app.js';
import { loadConfig, type Config } from './config.js';
import { createLogger } from './logger.js';
import {
  createMailService,
  createOutboxStore,
  createOutboxTransport,
  createSmtpTransport,
  renderMail,
  MAIL_KINDS,
  type MailKind,
  type MailService,
  type OutboxStore,
} from './mail/index.js';
import type { SmtpSender } from './mail/smtp-transport.js';
import { createTestDatabase } from './test-support.js';
import type { TemplateDataByKind } from './mail/templates.js';

const ORIGIN = 'http://localhost:3300';
const OUTBOX_PATH = '/api/dev/outbox';
const ADA = 'ada@example.com';
const BOB = 'bob@example.com';
const BASE = 'http://localhost:3300/api/auth';
const AUTH_SECRET_FOR_TESTS = 'dev-outbox-spec-secret-0123456789abcdef';

const smtpEnv: Record<string, string> = {
  MAIL_TRANSPORT: 'smtp',
  MAIL_FROM: 'Synapse <noreply@example.com>',
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '587',
  SMTP_SECURE: 'false',
  SMTP_USER: 'user-Qx71-distinct',
  SMTP_PASSWORD: 'pw-Zk93-distinct',
};

const NOT_FOUND_BODY = { error: { code: 'not_found', message: expect.any(String) as unknown } };

type RenderedKind = { [K in MailKind]: [K, TemplateDataByKind[K]] }[MailKind];

const MAILS: RenderedKind[] = [
  ['verify-email', { displayName: 'Ada', url: `${BASE}/verify-email?token=v1` }],
  [
    'already-registered',
    { displayName: 'Ada', signInUrl: `${BASE}/sign-in`, resetUrl: `${BASE}/reset?token=r0` },
  ],
  ['reset-password', { displayName: 'Ada', url: `${BASE}/reset-password?token=r1` }],
  ['change-email-approve', { displayName: 'Ada', url: `${BASE}/approve?token=c1` }],
  ['change-email-verify', { displayName: 'Ada', url: `${BASE}/change-verify?token=c2` }],
  ['account-deleted', { displayName: 'Ada' }],
  [
    'workspace-invitation',
    {
      inviterName: 'Grace',
      workspaceName: 'Training team',
      role: 'editor',
      url: `${BASE}/invite/t0ken`,
      expiresAt: new Date('2026-12-29T10:00:00Z'),
    },
  ],
];

interface Harness {
  app: App;
  mail: MailService;
  store: OutboxStore;
  lines: string[];
}

function configFor(env: Record<string, string>): Config {
  return loadConfig({
    PUBLIC_ORIGIN: ORIGIN,
    STATIC_DIR: 'static-test',
    AUTH_SECRET: AUTH_SECRET_FOR_TESTS,
    ...env,
  });
}

function harness(config: Config = configFor({ NODE_ENV: 'test' }), store?: OutboxStore): Harness {
  const lines: string[] = [];
  const logger = createLogger({ level: 'debug', write: (line) => lines.push(line) });
  const outbox = store ?? createOutboxStore();
  const mail = createMailService(createOutboxTransport(outbox, logger), logger);
  const app = createApp({ config, logger, db: createTestDatabase().db, mail, outbox });
  return { app, mail, store: outbox, lines };
}

function render(kind: MailKind, data: unknown) {
  return renderMail('en', kind, data as never);
}

async function sendMail(mail: MailService, to: string, [kind, data]: RenderedKind): Promise<void> {
  const rendered = render(kind, data);
  await mail.send({
    to,
    kind,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    userId: 'user-1',
  });
}

async function sendAll(mail: MailService, to: string): Promise<void> {
  for (const entry of MAILS) await sendMail(mail, to, entry);
}

async function getJson(app: App, url: string, init?: RequestInit) {
  const response = await app.request(url, init);
  const text = await response.text();
  return { response, text, body: text ? (JSON.parse(text) as Record<string, unknown>) : undefined };
}

function headersWithoutRequestId(response: Response): [string, string][] {
  return [...response.headers.entries()]
    .filter(([name]) => name.toLowerCase() !== 'x-request-id')
    .sort(([a], [b]) => a.localeCompare(b));
}

describe('GET /api/dev/outbox returns the mail of one address (AC-014)', () => {
  it('GET /api/dev/outbox with a mixed-case address returns every kind oldest first with the five public fields', async () => {
    // Given
    const { app, mail } = harness();
    await sendAll(mail, ADA);

    // When
    const { response, body } = await getJson(app, `${OUTBOX_PATH}?to=Ada@Example.COM`);

    // Then
    expect(response.status).toBe(200);
    const messages = (body as { messages: Record<string, unknown>[] }).messages;
    expect(messages.map((message) => message['kind'])).toEqual(MAIL_KINDS.map((kind) => kind));
    for (const [index, message] of messages.entries()) {
      const [kind, data] = MAILS[index] as RenderedKind;
      const rendered = render(kind, data);
      expect(Object.keys(message).sort()).toEqual(['kind', 'links', 'sentAt', 'subject', 'text']);
      expect(message).toMatchObject({
        subject: rendered.subject,
        text: rendered.text,
        links: rendered.links,
      });
      expect(new Date(message['sentAt'] as string).toISOString()).toBe(message['sentAt']);
    }
  });

  it('GET /api/dev/outbox for an address without mail returns 200 with no messages', async () => {
    // Given
    const { app, mail } = harness();
    await sendMail(mail, ADA, MAILS[0] as RenderedKind);

    // When
    const { response, body } = await getJson(app, `${OUTBOX_PATH}?to=nobody@example.com`);

    // Then
    expect(response.status).toBe(200);
    expect(body).toEqual({ messages: [] });
  });

  it('GET /api/dev/outbox never returns the mail of other addresses', async () => {
    // Given
    const { app, mail } = harness();
    await sendAll(mail, BOB);
    await sendMail(mail, ADA, MAILS[2] as RenderedKind);

    // When
    const { text, body } = await getJson(app, `${OUTBOX_PATH}?to=${ADA}`);

    // Then
    const messages = (body as { messages: { kind: string; text: string }[] }).messages;
    expect(messages.map((message) => message.kind)).toEqual(['reset-password']);
    expect(text).not.toContain(BOB);
    expect(text).not.toContain('token=v1');
  });

  it('GET /api/dev/outbox ignores other query parameters', async () => {
    // Given
    const { app, mail } = harness();
    await sendMail(mail, ADA, MAILS[0] as RenderedKind);

    // When
    const { response, body } = await getJson(app, `${OUTBOX_PATH}?foo=bar&to=${ADA}&limit=0`);

    // Then
    expect(response.status).toBe(200);
    expect((body as { messages: unknown[] }).messages).toHaveLength(1);
  });

  it('GET /api/dev/outbox works in development and in test', async () => {
    // Given
    const statuses: number[] = [];

    // When
    for (const nodeEnv of ['development', 'test']) {
      const { app } = harness(configFor({ NODE_ENV: nodeEnv }));
      statuses.push((await app.request(`${OUTBOX_PATH}?to=${ADA}`)).status);
    }

    // Then
    expect(statuses).toEqual([200, 200]);
  });

  it('HEAD /api/dev/outbox returns the GET status and headers with an empty body', async () => {
    // Given
    const { app, mail } = harness();
    await sendMail(mail, ADA, MAILS[0] as RenderedKind);
    const get = await app.request(`${OUTBOX_PATH}?to=${ADA}`);

    // When
    const head = await app.request(`${OUTBOX_PATH}?to=${ADA}`, { method: 'HEAD' });

    // Then
    expect(head.status).toBe(get.status);
    expect(headersWithoutRequestId(head)).toEqual(headersWithoutRequestId(get));
    expect(await head.text()).toBe('');
  });

  it('GET /api/dev/outbox writes no address to the log', async () => {
    // Given
    const { app, mail, lines } = harness();
    await sendAll(mail, ADA);

    // When
    await app.request(`${OUTBOX_PATH}?to=${ADA}`);

    // Then
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('')).not.toContain(ADA);
  });
});

describe('GET /api/dev/outbox query validation (AC-015)', () => {
  it.each([
    ['missing', ''],
    ['empty', '?to='],
    ['not an address', '?to=notanemail-Zz91'],
    ['repeated', '?to=first-Aa11@x.io&to=second-Bb22@x.io'],
  ])(
    'GET /api/dev/outbox with a %s to returns 400 validation_failed without echoing the input',
    async (_name, query) => {
      // Given
      const { app } = harness();

      // When
      const { response, body, text } = await getJson(app, `${OUTBOX_PATH}${query}`);

      // Then
      expect(response.status).toBe(400);
      expect(body).toEqual({
        error: {
          code: 'validation_failed',
          message: 'Request is invalid.',
          details: [{ path: 'to', message: 'A valid email address is required.' }],
        },
      });
      for (const input of ['notanemail-Zz91', 'first-Aa11', 'second-Bb22']) {
        expect(text).not.toContain(input);
      }
    },
  );
});

describe('GET /api/dev/outbox is absent where real mail is sent (AC-016)', () => {
  const absentCases: [string, () => Config][] = [
    ['smtp in development', () => configFor({ NODE_ENV: 'development', ...smtpEnv })],
    ['smtp in test', () => configFor({ NODE_ENV: 'test', ...smtpEnv })],
    ['smtp in production', () => configFor({ NODE_ENV: 'production', ...smtpEnv })],
    [
      'outbox in production (Config built directly)',
      () => ({ ...configFor({ NODE_ENV: 'test' }), nodeEnv: 'production' }),
    ],
  ];

  it.each(absentCases)(
    'GET /api/dev/outbox with %s returns the standard 404 with and without to',
    async (_name, build) => {
      // Given
      const { app } = harness(build());
      const unknown = await getJson(app, '/api/unknown-path');

      // When
      const withTo = await getJson(app, `${OUTBOX_PATH}?to=${ADA}`);
      const withoutTo = await getJson(app, OUTBOX_PATH);

      // Then
      for (const result of [withTo, withoutTo]) {
        expect(result.response.status).toBe(404);
        expect(result.body).toEqual(NOT_FOUND_BODY);
        expect(result.body).toEqual(unknown.body);
      }
    },
  );
});

describe('state-changing and other methods on /api/dev/outbox (AC-016)', () => {
  const METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];
  const apps: [string, () => Config][] = [
    ['outbox registered', () => configFor({ NODE_ENV: 'test' })],
    ['route absent (smtp)', () => configFor({ NODE_ENV: 'test', ...smtpEnv })],
  ];

  describe.each(apps)('with %s', (_name, build) => {
    it.each(METHODS)(
      '%s with Origin equal to PUBLIC_ORIGIN returns 404 not_found',
      async (method) => {
        // Given
        const { app } = harness(build());

        // When
        const { response, body } = await getJson(app, OUTBOX_PATH, {
          method,
          headers: { Origin: ORIGIN },
        });

        // Then
        expect(response.status).toBe(404);
        expect(body).toEqual(NOT_FOUND_BODY);
      },
    );

    it.each(METHODS)('%s without Origin returns 403 origin_rejected', async (method) => {
      // Given
      const { app } = harness(build());

      // When
      const { response, body } = await getJson(app, OUTBOX_PATH, { method });

      // Then
      expect(response.status).toBe(403);
      expect(ApiError.parse(body).error.code).toBe('origin_rejected');
    });

    it.each(METHODS)('%s with another Origin returns 403 origin_rejected', async (method) => {
      // Given
      const { app } = harness(build());

      // When
      const { response, body } = await getJson(app, OUTBOX_PATH, {
        method,
        headers: { Origin: 'https://other.example' },
      });

      // Then
      expect(response.status).toBe(403);
      expect(ApiError.parse(body).error.code).toBe('origin_rejected');
    });

    it('OPTIONS returns 404 not_found', async () => {
      // Given
      const { app } = harness(build());

      // When
      const { response, body } = await getJson(app, OUTBOX_PATH, { method: 'OPTIONS' });

      // Then
      expect(response.status).toBe(404);
      expect(body).toEqual(NOT_FOUND_BODY);
    });
  });
});

describe('no address, link or internals in logs and errors (AC-017)', () => {
  const smtp = { host: 'smtp.example.com', port: 587, secure: false, user: 'u', password: 'p' };

  function smtpHarness(sender: SmtpSender) {
    const lines: string[] = [];
    const logger = createLogger({ level: 'debug', write: (line) => lines.push(line) });
    const mail = createMailService(
      createSmtpTransport(smtp, 'Synapse <noreply@example.com>', () => sender),
      logger,
    );
    return { mail, lines };
  }

  it('smtp sends of every kind succeed and log no address and no link', async () => {
    // Given
    const sent: unknown[] = [];
    const { mail, lines } = smtpHarness({
      sendMail: (message) => {
        sent.push(message);
        return Promise.resolve({});
      },
    });

    // When
    await sendAll(mail, ADA);

    // Then
    expect(sent).toHaveLength(MAILS.length);
    const output = lines.join('');
    expect(output).not.toContain(ADA);
    expect(output).not.toContain('http');
  });

  it('smtp sends of every kind fail with an error quoting the address and log only kind and userId', async () => {
    // Given
    const { mail, lines } = smtpHarness({
      sendMail: () =>
        Promise.reject(new Error(`550 ${ADA} unknown at ${BASE}/verify-email?token=v1`)),
    });

    // When
    await sendAll(mail, ADA);

    // Then
    const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed).toHaveLength(MAILS.length);
    for (const [index, line] of parsed.entries()) {
      expect(line).toMatchObject({ level: 'warn', msg: 'mail_send_failed', userId: 'user-1' });
      expect(line['kind']).toBe((MAILS[index] as RenderedKind)[0]);
      expect(Object.keys(line).sort()).toEqual(['kind', 'level', 'msg', 'time', 'userId']);
    }
    const output = lines.join('');
    expect(output).not.toContain(ADA);
    expect(output).not.toContain('http');
    expect(output).not.toContain('550');
  });

  it('GET /api/dev/outbox with a store that throws returns 500 internal_error without internals', async () => {
    // Given
    const store: OutboxStore = {
      add: () => undefined,
      listFor: () => {
        throw new Error('store exploded');
      },
    };
    const { app } = harness(configFor({ NODE_ENV: 'test' }), store);

    // When
    const { response, body, text } = await getJson(app, `${OUTBOX_PATH}?to=${ADA}`);

    // Then
    expect(response.status).toBe(500);
    expect(ApiError.parse(body).error.code).toBe('internal_error');
    expect(Object.keys((body as { error: object }).error).sort()).toEqual(['code', 'message']);
    expect(text).not.toContain('store exploded');
    expect(text).not.toMatch(/\bat\s.+\(|\.ts|\.js|node_modules|apps[\\/]|Error:/);
  });

  it.each([
    ['400', `${OUTBOX_PATH}?to=nope`, undefined],
    ['404', '/api/unknown-path', undefined],
    ['403', OUTBOX_PATH, { method: 'POST' }],
  ])(
    'a %s response from the outbox path has the standard ApiError shape',
    async (_status, url, init) => {
      // Given
      const { app } = harness();

      // When
      const { response, body } = await getJson(app, url, init);

      // Then
      expect(response.status).toBe(Number(_status));
      expect(ApiError.safeParse(body).success).toBe(true);
    },
  );
});
