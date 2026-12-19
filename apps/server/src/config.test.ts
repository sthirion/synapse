import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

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
      PORT: '8080',
      HOST: '0.0.0.0',
      PUBLIC_ORIGIN: 'https://synapse.example.com',
      DB_PATH: ':memory:',
      STATIC_DIR: 'public',
      LOG_LEVEL: 'debug',
    });
    expect(config).toEqual({
      nodeEnv: 'production',
      port: 8080,
      host: '0.0.0.0',
      publicOrigin: 'https://synapse.example.com',
      dbPath: ':memory:',
      staticDir: path.resolve('public'),
      logLevel: 'debug',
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
