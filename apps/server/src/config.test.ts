import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AUTH_SECRET_MIN_LENGTH, ConfigError, DEV_AUTH_SECRET, loadConfig } from './config.js';

const AUTH_SECRET = 'test-secret-0123456789-abcdefghijklmnop';

function catchConfigError(env: Record<string, string>): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('loadConfig did not throw');
}

describe('loadConfig defaults', () => {
  it('uses the defaults when nothing is set', () => {
    const config = loadConfig({});
    expect(config).toMatchObject({
      nodeEnv: 'development',
      port: 3300,
      host: '127.0.0.1',
      publicOrigin: 'http://localhost:3300',
      logLevel: 'info',
    });
    expect(path.isAbsolute(config.dbPath)).toBe(true);
    expect(config.dbPath.replace(/\\/g, '/')).toMatch(/apps\/server\/data\/synapse\.db$/);
  });

  it('defaults STATIC_DIR to apps/web/dist when it exists, otherwise undefined', () => {
    const webDist = fileURLToPath(new URL('../../web/dist', import.meta.url));
    const expected = existsSync(webDist) ? webDist : undefined;
    expect(loadConfig({}).staticDir).toBe(expected);
  });

  it('treats empty strings as unset', () => {
    const config = loadConfig({
      PORT: '',
      HOST: '',
      NODE_ENV: '',
      PUBLIC_ORIGIN: '',
      LOG_LEVEL: '',
      DB_PATH: '',
      STATIC_DIR: '',
    });
    expect(config.port).toBe(3300);
    expect(config.host).toBe('127.0.0.1');
    expect(config.dbPath.replace(/\\/g, '/')).toMatch(/synapse\.db$/);
  });

  it('ignores unknown variables', () => {
    expect(loadConfig({ SOMETHING_ELSE: 'x' }).port).toBe(3300);
  });
});

describe('loadConfig valid values', () => {
  it('parses every variable', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      AUTH_SECRET,
      PORT: '8080',
      HOST: '0.0.0.0',
      PUBLIC_ORIGIN: 'https://synapse.example.com',
      DB_PATH: ':memory:',
      DATA_DIR: 'uploads',
      STATIC_DIR: 'public',
      LOG_LEVEL: 'debug',
      MAIL_TRANSPORT: 'smtp',
      MAIL_FROM: 'no-reply@example.com',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '587',
      SMTP_SECURE: 'false',
      SMTP_USER: 'user',
      SMTP_PASSWORD: 'password',
    });
    expect(config).toEqual({
      nodeEnv: 'production',
      port: 8080,
      host: '0.0.0.0',
      publicOrigin: 'https://synapse.example.com',
      dbPath: ':memory:',
      dataDir: path.resolve('uploads'),
      staticDir: path.resolve('public'),
      logLevel: 'debug',
      authSecret: AUTH_SECRET,
      hibpEnabled: true,
      maxParticipantsPerSession: 500,
      mail: {
        transport: 'smtp',
        from: 'no-reply@example.com',
        smtp: {
          host: 'smtp.example.com',
          port: 587,
          secure: false,
          user: 'user',
          password: 'password',
        },
      },
    });
  });

  it.each(['1', '65535'])('accepts the port boundary %s', (port) => {
    expect(loadConfig({ PORT: port }).port).toBe(Number(port));
  });

  it.each(['::1', '::', 'localhost', '127.0.0.1'])('accepts HOST %s', (host) => {
    expect(loadConfig({ HOST: host }).host).toBe(host);
  });

  it('accepts a HOST of 253 characters and rejects 254', () => {
    expect(loadConfig({ HOST: 'a'.repeat(253) }).host).toHaveLength(253);
    expect(catchConfigError({ HOST: 'a'.repeat(254) }).variables).toEqual(['HOST']);
  });

  it('normalizes PUBLIC_ORIGIN to its origin', () => {
    expect(loadConfig({ PUBLIC_ORIGIN: 'http://localhost:3300/' }).publicOrigin).toBe(
      'http://localhost:3300',
    );
  });

  it('resolves a relative DB_PATH to an absolute path', () => {
    expect(loadConfig({ DB_PATH: 'data/x.db' }).dbPath).toBe(path.resolve('data/x.db'));
  });
});

describe('loadConfig DATA_DIR', () => {
  it.each(['development', 'test'])('defaults to apps/server/data when %s and unset', (nodeEnv) => {
    const { dataDir } = loadConfig({ NODE_ENV: nodeEnv });

    expect(path.isAbsolute(dataDir)).toBe(true);
    expect(dataDir.replace(/\\/g, '/')).toMatch(/apps\/server\/data$/);
  });

  it('treats an empty DATA_DIR as unset', () => {
    expect(loadConfig({ DATA_DIR: '' }).dataDir.replace(/\\/g, '/')).toMatch(/apps\/server\/data$/);
  });

  it('resolves a relative DATA_DIR to an absolute path', () => {
    expect(loadConfig({ DATA_DIR: 'uploads/here' }).dataDir).toBe(path.resolve('uploads/here'));
  });

  it('is required in production and the error names it', () => {
    const error = catchConfigError({ NODE_ENV: 'production', ...PRODUCTION_ENV });

    expect(error.variables).toEqual(['DATA_DIR']);
    expect(error.message).toContain('DATA_DIR is required in production');
  });

  it('accepts a DATA_DIR in production', () => {
    const config = loadConfig({ NODE_ENV: 'production', ...PRODUCTION_ENV, DATA_DIR: '/srv/data' });

    expect(config.dataDir).toBe(path.resolve('/srv/data'));
  });

  it.each([' /srv/data', '/srv/data ', ' '])('refuses the padded value %j', (value) => {
    const error = catchConfigError({ DATA_DIR: value });

    expect(error.variables).toEqual(['DATA_DIR']);
    expect(JSON.stringify(error)).not.toContain('srv');
  });
});

describe('loadConfig invalid values', () => {
  it.each([
    ['PORT', 'abc'],
    ['PORT', '0'],
    ['PORT', '65536'],
    ['PORT', '3300.5'],
    ['PORT', '-1'],
    ['PORT', ' 80'],
    ['NODE_ENV', 'staging'],
    ['HOST', 'bad host'],
    ['HOST', '[::1]'],
    ['PUBLIC_ORIGIN', 'ftp://example.com'],
    ['PUBLIC_ORIGIN', 'http://localhost:3300/app'],
    ['PUBLIC_ORIGIN', 'http://localhost:3300?x=1'],
    ['PUBLIC_ORIGIN', 'http://localhost:3300/#frag'],
    ['PUBLIC_ORIGIN', 'http://user:pw@localhost:3300'],
    ['PUBLIC_ORIGIN', 'not a url'],
    ['LOG_LEVEL', 'verbose'],
  ])('rejects %s=%s without echoing the value', (name, value) => {
    const error = catchConfigError({ [name]: value });
    expect(error.variables).toEqual([name]);
    expect(error.message).toContain(name);
    expect(error.message).not.toContain(value);
    expect(JSON.stringify(error)).not.toContain(value);
  });

  it.each(['PORT', 'HOST', 'NODE_ENV', 'PUBLIC_ORIGIN', 'LOG_LEVEL', 'DB_PATH', 'STATIC_DIR'])(
    'rejects a whitespace-only %s',
    (name) => {
      const error = catchConfigError({ [name]: '  ' });
      expect(error.variables).toEqual([name]);
      expect(error.message).toContain(name);
    },
  );

  it.each([
    ['PUBLIC_ORIGIN', ' http://localhost:3300'],
    ['PUBLIC_ORIGIN', 'http://localhost:3300 '],
    ['DB_PATH', ' data/x.db'],
    ['DB_PATH', 'data/x.db '],
    ['STATIC_DIR', ' public'],
    ['STATIC_DIR', 'public '],
    ['LOG_LEVEL', 'info '],
  ])('rejects %s with surrounding whitespace', (name, value) => {
    const error = catchConfigError({ [name]: value });
    expect(error.variables).toEqual([name]);
    expect(error.message).not.toContain(value);
  });

  it('reports every invalid variable in table order', () => {
    const error = catchConfigError({ LOG_LEVEL: 'verbose', PORT: 'abc' });
    expect(error.variables).toEqual(['PORT', 'LOG_LEVEL']);
    expect(error.message).toBe(
      'Invalid configuration: PORT must be an integer from 1 to 65535; LOG_LEVEL must be one of debug, info, warn, error.',
    );
    expect(error.name).toBe('ConfigError');
  });
});

describe('mail configuration', () => {
  const smtpEnv = {
    MAIL_TRANSPORT: 'smtp',
    MAIL_FROM: 'Synapse <no-reply@example.com>',
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'user-7f3a',
    SMTP_PASSWORD: 'pw-9c1e',
  };

  it('defaults to the outbox and the local sender outside production', () => {
    expect(loadConfig({}).mail).toEqual({
      transport: 'outbox',
      from: 'synapse <no-reply@localhost>',
    });
  });

  it('reads a complete smtp configuration', () => {
    expect(
      loadConfig({ NODE_ENV: 'production', AUTH_SECRET, DATA_DIR: '/srv/data', ...smtpEnv }).mail,
    ).toEqual({
      transport: 'smtp',
      from: 'Synapse <no-reply@example.com>',
      smtp: {
        host: 'smtp.example.com',
        port: 587,
        secure: false,
        user: 'user-7f3a',
        password: 'pw-9c1e',
      },
    });
  });

  it('accepts a bare address as MAIL_FROM and SMTP_SECURE=true', () => {
    const config = loadConfig({
      ...smtpEnv,
      MAIL_FROM: 'no-reply@example.com',
      SMTP_SECURE: 'true',
    });
    expect(config.mail).toMatchObject({ from: 'no-reply@example.com', smtp: { secure: true } });
  });

  it('treats empty mail variables as unset', () => {
    const config = loadConfig({ MAIL_TRANSPORT: '', MAIL_FROM: '' });
    expect(config.mail.transport).toBe('outbox');
    expect(config.mail.from).toBe(loadConfig({}).mail.from);
  });

  it('treats an empty SMTP_PASSWORD as unset with smtp', () => {
    const error = catchConfigError({ ...smtpEnv, SMTP_PASSWORD: '' });
    expect(error.variables).toEqual(['SMTP_PASSWORD']);
  });

  it('rejects an unknown transport in any environment without echoing it', () => {
    const error = catchConfigError({ MAIL_TRANSPORT: 'sendgrid' });
    expect(error.variables).toEqual(['MAIL_TRANSPORT']);
    expect(error.message).not.toContain('sendgrid');
  });

  it('requires MAIL_TRANSPORT in production', () => {
    expect(
      catchConfigError({ NODE_ENV: 'production', AUTH_SECRET, DATA_DIR: '/srv/data' }).variables,
    ).toEqual(['MAIL_TRANSPORT']);
  });

  it('refuses the outbox in production', () => {
    const error = catchConfigError({
      NODE_ENV: 'production',
      AUTH_SECRET,
      DATA_DIR: '/srv/data',
      MAIL_TRANSPORT: 'outbox',
    });
    expect(error.variables).toEqual(['MAIL_TRANSPORT']);
  });

  it.each(['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM'])(
    'requires %s with smtp',
    (name) => {
      const env: Record<string, string> = { ...smtpEnv };
      delete env[name];
      expect(catchConfigError(env).variables).toEqual([name]);
    },
  );

  it('names every failing variable and never logs a value', () => {
    const error = catchConfigError({
      NODE_ENV: 'production',
      AUTH_SECRET,
      DATA_DIR: '/srv/data',
      ...smtpEnv,
      SMTP_HOST: 'bad host!',
      SMTP_PORT: '70000',
      SMTP_SECURE: 'true',
      MAIL_FROM: 'Ada <not-an-address>',
    });
    expect(error.variables).toEqual(['MAIL_FROM', 'SMTP_HOST', 'SMTP_PORT']);
    for (const name of ['MAIL_FROM', 'SMTP_HOST', 'SMTP_PORT']) {
      expect(error.message).toContain(name);
    }
    for (const value of ['bad host!', '70000', 'user-7f3a', 'pw-9c1e', 'not-an-address']) {
      expect(error.message).not.toContain(value);
    }
  });

  it.each(['Ada, Bob <a@b.io>', 'Ada; Bob <a@b.io>', 'Ada < a@b.io>', 'Ada  <a@b.io>'])(
    'rejects MAIL_FROM %s',
    (from) => {
      expect(catchConfigError({ ...smtpEnv, MAIL_FROM: from }).variables).toEqual(['MAIL_FROM']);
    },
  );

  it('rejects an invalid SMTP_SECURE', () => {
    expect(catchConfigError({ ...smtpEnv, SMTP_SECURE: 'yes' }).variables).toEqual(['SMTP_SECURE']);
  });

  it('ignores invalid SMTP variables with the outbox', () => {
    const config = loadConfig({ SMTP_HOST: 'bad host!', SMTP_PORT: '0', SMTP_SECURE: 'maybe' });
    expect(config.mail.transport).toBe('outbox');
  });

  it('validates a set MAIL_FROM with the outbox', () => {
    expect(catchConfigError({ MAIL_FROM: 'nope' }).variables).toEqual(['MAIL_FROM']);
  });

  it.each([
    'Synapse <no-reply@example.com',
    'Syn"apse <no-reply@example.com>',
    'Syn<apse <no-reply@example.com>',
    'Syn\r\nBcc: x@example.com <no-reply@example.com>',
    `${'a'.repeat(65)} <no-reply@example.com>`,
    ' no-reply@example.com',
    'Synapse <no-reply>',
    'no-reply@example.com\nBcc: x@example.com',
  ])('rejects MAIL_FROM %j', (from) => {
    expect(catchConfigError({ MAIL_FROM: from }).variables).toEqual(['MAIL_FROM']);
  });

  it('accepts a 64 character MAIL_FROM name', () => {
    const from = `${'a'.repeat(64)} <no-reply@example.com>`;
    expect(loadConfig({ MAIL_FROM: from }).mail.from).toBe(from);
  });
});

const smtpOnly = {
  MAIL_TRANSPORT: 'smtp',
  MAIL_FROM: 'Synapse <no-reply@example.com>',
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '587',
  SMTP_SECURE: 'false',
  SMTP_USER: 'user-7f3a',
  SMTP_PASSWORD: 'pw-9c1e',
};

/** Everything production requires except DATA_DIR. */
const PRODUCTION_ENV = { AUTH_SECRET, ...smtpOnly };
const DATA_DIR = '/srv/data';

describe('SESSION_MAX_PARTICIPANTS', () => {
  it.each([undefined, ''])('gives 500 when it is %j', (value) => {
    expect(loadConfig({ SESSION_MAX_PARTICIPANTS: value }).maxParticipantsPerSession).toBe(500);
  });

  it.each(['1', '500'])('accepts the boundary %s', (value) => {
    expect(loadConfig({ SESSION_MAX_PARTICIPANTS: value }).maxParticipantsPerSession).toBe(
      Number(value),
    );
  });

  it.each(['0', '501', '1.5', 'many', '-1', ' 5'])('refuses %j and names the variable', (value) => {
    const error = catchConfigError({ SESSION_MAX_PARTICIPANTS: value });

    expect(error.variables).toEqual(['SESSION_MAX_PARTICIPANTS']);
    expect(error.message).toContain('SESSION_MAX_PARTICIPANTS must be an integer from 1 to 500');
  });
});

describe('HIBP_ENABLED', () => {
  const productionEnv = { NODE_ENV: 'production', AUTH_SECRET, DATA_DIR, ...smtpOnly };

  it.each([
    ['unset in development', { NODE_ENV: 'development' }, true],
    ['unset with no NODE_ENV', {}, true],
    [
      'empty in development (as copied from .env.example)',
      { NODE_ENV: 'development', HIBP_ENABLED: '' },
      true,
    ],
    ['unset in production', productionEnv, true],
    ['unset in test', { NODE_ENV: 'test' }, false],
    ['empty in test', { NODE_ENV: 'test', HIBP_ENABLED: '' }, false],
    ['true in test', { NODE_ENV: 'test', HIBP_ENABLED: 'true' }, true],
    ['false in development', { NODE_ENV: 'development', HIBP_ENABLED: 'false' }, false],
    ['false in production', { ...productionEnv, HIBP_ENABLED: 'false' }, false],
    ['true in production', { ...productionEnv, HIBP_ENABLED: 'true' }, true],
  ])('is resolved for %s', (_name, env, expected) => {
    expect(loadConfig(env).hibpEnabled).toBe(expected);
  });

  it.each(['TRUE', 'False', '1', '0', 'yes', ' false', 'true ', 'on'])(
    'rejects %j and names only the variable',
    (value) => {
      const error = catchConfigError({ HIBP_ENABLED: value });
      expect(error.variables).toEqual(['HIBP_ENABLED']);
      expect(error.message).toContain('HIBP_ENABLED must be true or false');
    },
  );
});

describe('AUTH_SECRET', () => {
  const FORTY = 'k'.repeat(40);

  it('uses the fixed development value outside production when unset', () => {
    expect(loadConfig({ NODE_ENV: 'test' }).authSecret).toBe(DEV_AUTH_SECRET);
    expect(loadConfig({}).authSecret).toBe(DEV_AUTH_SECRET);
    expect(DEV_AUTH_SECRET.length).toBeGreaterThanOrEqual(AUTH_SECRET_MIN_LENGTH);
  });

  it('treats an empty value as unset', () => {
    expect(loadConfig({ AUTH_SECRET: '' }).authSecret).toBe(DEV_AUTH_SECRET);
  });

  it('is required in production and names the variable only', () => {
    const error = catchConfigError({ NODE_ENV: 'production', DATA_DIR, ...smtpOnly });
    expect(error.variables).toEqual(['AUTH_SECRET']);
    expect(error.message).toContain('AUTH_SECRET is required in production');
  });

  it('is required in production when it is set to an empty string', () => {
    const error = catchConfigError({
      NODE_ENV: 'production',
      AUTH_SECRET: '',
      DATA_DIR,
      ...smtpOnly,
    });
    expect(error.variables).toEqual(['AUTH_SECRET']);
    expect(error.message).toContain('AUTH_SECRET is required in production');
  });

  it('accepts exactly 32 characters and returns the value', () => {
    const secret = 's'.repeat(AUTH_SECRET_MIN_LENGTH);
    expect(loadConfig({ AUTH_SECRET: secret }).authSecret).toBe(secret);
  });

  it('rejects 31 characters without echoing the value', () => {
    const secret = 's'.repeat(AUTH_SECRET_MIN_LENGTH - 1);
    const error = catchConfigError({ AUTH_SECRET: secret });
    expect(error.variables).toEqual(['AUTH_SECRET']);
    expect(error.message).toContain('must be at least 32 characters');
    expect(error.message).not.toContain(secret);
  });

  it.each([` ${FORTY}`, `${FORTY} `, `${FORTY}\n`, ' short '])(
    'rejects leading or trailing whitespace %j whatever the length',
    (secret) => {
      const error = catchConfigError({ AUTH_SECRET: secret });
      expect(error.variables).toEqual(['AUTH_SECRET']);
      expect(error.message).toContain('must not have leading or trailing whitespace');
      expect(error.message).not.toContain(secret.trim());
    },
  );

  it('refuses the development value in production only', () => {
    const error = catchConfigError({
      NODE_ENV: 'production',
      AUTH_SECRET: DEV_AUTH_SECRET,
      DATA_DIR,
      ...smtpOnly,
    });
    expect(error.variables).toEqual(['AUTH_SECRET']);
    expect(error.message).toContain('must not be the development default');
    expect(error.message).not.toContain(DEV_AUTH_SECRET);
    expect(loadConfig({ NODE_ENV: 'test', AUTH_SECRET: DEV_AUTH_SECRET }).authSecret).toBe(
      DEV_AUTH_SECRET,
    );
  });
});

describe('a public origin in development', () => {
  const PUBLIC = { NODE_ENV: 'development', PUBLIC_ORIGIN: 'https://synapse.example.org' };
  const SMTP = {
    MAIL_TRANSPORT: 'smtp',
    MAIL_FROM: 'synapse@example.org',
    SMTP_HOST: 'smtp.example.org',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'synapse',
    SMTP_PASSWORD: 'smtp-password',
  };
  const SECRET = 'a-secret-of-its-own-0123456789abcdef';

  it('refuses the development secret', () => {
    expect(() => loadConfig({ ...PUBLIC, ...SMTP })).toThrow(/AUTH_SECRET/);
  });

  it('refuses the outbox, which would serve reset links to anyone', () => {
    expect(() => loadConfig({ ...PUBLIC, AUTH_SECRET: SECRET })).toThrow(/MAIL_TRANSPORT/);
  });

  it('starts with a secret of its own and real mail', () => {
    expect(loadConfig({ ...PUBLIC, ...SMTP, AUTH_SECRET: SECRET }).publicOrigin).toBe(
      'https://synapse.example.org',
    );
  });

  it.each(['http://localhost:3300', 'http://127.0.0.1:3300', 'http://[::1]:3300'])(
    'keeps the development defaults for %s',
    (origin) => {
      expect(() => loadConfig({ NODE_ENV: 'development', PUBLIC_ORIGIN: origin })).not.toThrow();
    },
  );
});

describe('loadConfig SIGNUP_CODE', () => {
  it.each([undefined, ''])('leaves sign-up open for %j', (value) => {
    expect(loadConfig({ SIGNUP_CODE: value }).signUpCode).toBeUndefined();
  });

  it.each(['x'.repeat(12), 'x'.repeat(100), 'two words in it'])('accepts "%s"', (value) => {
    expect(loadConfig({ SIGNUP_CODE: value }).signUpCode).toBe(value);
  });

  it.each([
    'x'.repeat(11),
    'x'.repeat(101),
    ` ${'x'.repeat(12)}`,
    `${'x'.repeat(12)} `,
    ' '.repeat(20),
  ])('refuses "%s", naming the variable and never the value', (value) => {
    const error = catchConfigError({ SIGNUP_CODE: value });

    expect(error.variables).toEqual(['SIGNUP_CODE']);
    expect(error.message).not.toContain(value);
  });
});
