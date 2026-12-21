import nodemailer from 'nodemailer';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { createMailService, createMailTransport } from './mail-service.js';
import { createOutboxStore } from './outbox-transport.js';
import { buildSmtpOptions } from './smtp-transport.js';
import { renderMail } from './templates.js';
import { MAIL_KINDS, type MailKind, type MailMessage, type MailTransport } from './types.js';

vi.mock('nodemailer', () => ({ default: { createTransport: vi.fn() } }));

const RESET_LINK = 'https://synapse.example.com/reset-password?token=secret-token';

function captureLogger(): { lines: string[]; logger: ReturnType<typeof createLogger> } {
  const lines: string[] = [];
  return { lines, logger: createLogger({ level: 'debug', write: (line) => lines.push(line) }) };
}

function message(kind: MailKind = 'reset-password'): MailMessage {
  const rendered = renderMail('en', 'reset-password', { displayName: 'Ada', url: RESET_LINK });
  return {
    to: 'ada@example.com',
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    kind,
    userId: 'u1',
  };
}

describe('createMailService', () => {
  const failures: [string, MailTransport][] = [
    ['rejects', { send: () => Promise.reject(new Error('550 ada@example.com unknown')) }],
    [
      'throws',
      {
        send: () => {
          throw new Error(`550 ada@example.com unknown ${RESET_LINK}`);
        },
      },
    ],
  ];

  it.each(failures)('resolves when the transport %s', async (_name, transport) => {
    const { logger } = captureLogger();
    await expect(createMailService(transport, logger).send(message())).resolves.toBeUndefined();
  });

  it.each(failures)('logs one warn line with only kind and userId when it %s', async (_n, t) => {
    const { lines, logger } = captureLogger();
    await createMailService(t, logger).send(message());
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    delete entry.time;
    expect(entry).toEqual({
      level: 'warn',
      msg: 'mail_send_failed',
      kind: 'reset-password',
      userId: 'u1',
    });
  });

  it.each(failures)(
    'keeps address, link and error text out of the log when it %s',
    async (_n, t) => {
      const { lines, logger } = captureLogger();
      await createMailService(t, logger).send(message());
      const output = lines.join('');
      expect(['ada@example.com', 'secret-token', '550'].some((text) => output.includes(text))).toBe(
        false,
      );
    },
  );

  it('logs nothing when the transport succeeds', async () => {
    const { lines, logger } = captureLogger();
    await createMailService({ send: () => Promise.resolve() }, logger).send(message());
    expect(lines).toEqual([]);
  });

  it('delivers the message to the transport unchanged', async () => {
    const sent: MailMessage[] = [];
    const transport: MailTransport = {
      send: (m) => {
        sent.push(m);
        return Promise.resolve();
      },
    };
    await createMailService(transport, captureLogger().logger).send(message());
    expect(sent).toEqual([message()]);
  });

  it.each(MAIL_KINDS)('logs the %s kind when delivery fails', async (kind) => {
    const { lines, logger } = captureLogger();
    const transport: MailTransport = { send: () => Promise.reject(new Error('x')) };
    await createMailService(transport, logger).send(message(kind));
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ kind });
  });
});

describe('createMailTransport', () => {
  it('captures into the outbox store with the outbox transport', async () => {
    const store = createOutboxStore();
    const transport = createMailTransport(loadConfig({}), captureLogger().logger, store);
    await transport.send(message());
    expect(store.listFor('ada@example.com')).toHaveLength(1);
  });

  it.each([
    ['development', true],
    ['test', false],
  ])('logs the captured links in %s: %s', async (nodeEnv, logsLinks) => {
    const { lines, logger } = captureLogger();
    const config = loadConfig({ NODE_ENV: nodeEnv });
    await createMailTransport(config, logger, createOutboxStore()).send(message());
    expect(lines.join('').includes('secret-token')).toBe(logsLinks);
  });

  it('sends through nodemailer with MAIL_FROM and leaves the outbox store empty with smtp', async () => {
    const store = createOutboxStore();
    const config = loadConfig({
      MAIL_TRANSPORT: 'smtp',
      MAIL_FROM: 'no-reply@example.com',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '587',
      SMTP_SECURE: 'false',
      SMTP_USER: 'u',
      SMTP_PASSWORD: 'p',
    });
    const sendMail = vi.fn().mockResolvedValue({});
    vi.mocked(nodemailer.createTransport).mockReturnValue({ sendMail } as never);

    const transport = createMailTransport(config, captureLogger().logger, store);
    await transport.send(message());

    expect(nodemailer.createTransport).toHaveBeenCalledWith(buildSmtpOptions(config.mail.smtp));
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ from: config.mail.from, to: 'ada@example.com' }),
    );
    expect(store.listFor('ada@example.com')).toEqual([]);
  });
});
