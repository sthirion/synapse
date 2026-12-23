import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { ImageReferenceRegistry } from './images/image-references.js';
import { createLogger } from './logger.js';
import { createOutboxStore } from './mail/outbox-transport.js';
import { createTestDatabase, createTestMail } from './test-support.js';

const AUTH_SECRET = 'app-test-secret-0123456789-abcdefghijklmn';
const SMTP_ENV = {
  MAIL_TRANSPORT: 'smtp',
  MAIL_FROM: 'no-reply@example.com',
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '587',
  SMTP_SECURE: 'false',
  SMTP_USER: 'u',
  SMTP_PASSWORD: 'p',
};

const logger = createLogger({ level: 'error', write: () => undefined });

describe('createApp image reference registry', () => {
  function build(imageReferences?: ImageReferenceRegistry): ImageReferenceRegistry[] {
    const config = loadConfig({ NODE_ENV: 'test', STATIC_DIR: 'static-test' });
    const outbox = createOutboxStore();
    const received: ImageReferenceRegistry[] = [];
    createApp({
      config,
      logger,
      db: createTestDatabase().db,
      mail: createTestMail(config, logger, outbox),
      outbox,
      ...(imageReferences ? { imageReferences } : {}),
      registerWorkspaceRoutes: (_router, registry) => {
        received.push(registry);
      },
    });
    return received;
  }

  it('hands the registry it was given to the workspace route hook', () => {
    const registry = new ImageReferenceRegistry();

    expect(build(registry)[0]).toBe(registry);
  });

  it('hands the hook a new registry when none was given', () => {
    expect(build()[0]).toBeInstanceOf(ImageReferenceRegistry);
  });
});

describe('createApp outbox requirement', () => {
  it.each(['development', 'test'])(
    'throws without an outbox for the outbox transport in %s',
    (nodeEnv) => {
      const config = loadConfig({ NODE_ENV: nodeEnv, STATIC_DIR: 'static-test' });
      const { db } = createTestDatabase();
      const mail = createTestMail(config, logger, createOutboxStore());

      expect(() => createApp({ config, logger, db, mail })).toThrow(/shared outbox/);
    },
  );

  it('does not throw with an outbox', () => {
    const config = loadConfig({ NODE_ENV: 'test', STATIC_DIR: 'static-test' });
    const outbox = createOutboxStore();
    const mail = createTestMail(config, logger, outbox);

    expect(() =>
      createApp({ config, logger, db: createTestDatabase().db, mail, outbox }),
    ).not.toThrow();
  });

  it.each(['development', 'test', 'production'])(
    'does not need an outbox for smtp in %s',
    (nodeEnv) => {
      const config = loadConfig({
        NODE_ENV: nodeEnv,
        STATIC_DIR: 'static-test',
        AUTH_SECRET,
        DATA_DIR: '/srv/data',
        ...SMTP_ENV,
      });
      const mail = createTestMail(config, logger, createOutboxStore());

      expect(() => createApp({ config, logger, db: createTestDatabase().db, mail })).not.toThrow();
    },
  );

  it('does not need an outbox for the outbox transport in production (Config built directly)', () => {
    const base = loadConfig({ NODE_ENV: 'test', STATIC_DIR: 'static-test' });
    const config = { ...base, nodeEnv: 'production' as const };
    const mail = createTestMail(config, logger, createOutboxStore());

    expect(() => createApp({ config, logger, db: createTestDatabase().db, mail })).not.toThrow();
  });
});
