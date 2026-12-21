import { describe, expect, it } from 'vitest';
import { createLogger } from './logger.js';
import type { LogLevel } from './config.js';

function setup(level: LogLevel) {
  const lines: string[] = [];
  const logger = createLogger({ level, write: (line) => lines.push(line) });
  const parsed = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { lines, logger, parsed };
}

describe('createLogger', () => {
  it('writes one JSON line per call with time, level, msg and fields', () => {
    const { lines, logger, parsed } = setup('info');
    logger.info('hello', { a: 1 });
    logger.warn('careful');
    logger.error('bad');
    expect(lines).toHaveLength(3);
    expect(lines.every((line) => line.endsWith('\n'))).toBe(true);
    const [first, second, third] = parsed();
    expect(first).toMatchObject({ level: 'info', msg: 'hello', a: 1 });
    expect(new Date(first?.time as string).toISOString()).toBe(first?.time);
    expect(second).toMatchObject({ level: 'warn', msg: 'careful' });
    expect(third).toMatchObject({ level: 'error', msg: 'bad' });
  });

  it('writes debug lines at debug level', () => {
    const { logger, parsed } = setup('debug');
    logger.debug('d');
    expect(parsed()).toHaveLength(1);
  });

  it('filters calls below the configured level', () => {
    const { logger, lines } = setup('warn');
    logger.debug('d');
    logger.info('i');
    expect(lines).toHaveLength(0);
    logger.warn('w');
    expect(lines).toHaveLength(1);
  });

  it('writes only errors at error level', () => {
    const { logger, lines } = setup('error');
    logger.warn('w');
    logger.error('e');
    expect(lines).toHaveLength(1);
  });

  it('lets reserved fields win over caller fields', () => {
    const { logger, parsed } = setup('info');
    logger.info('real', { level: 'fake', msg: 'fake', time: 'fake' });
    const [entry] = parsed();
    expect(entry).toMatchObject({ level: 'info', msg: 'real' });
    expect(entry?.time).not.toBe('fake');
  });

  it('redacts forbidden keys at any depth, case and separator insensitively', () => {
    const { logger, parsed } = setup('info');
    logger.info('x', {
      headers: { Authorization: 'x', 'Set-Cookie': 'c', safe: 'ok' },
      user: { email: 'a@b.c', list: [{ nick_name: 'zed' }, { Password: 'p' }] },
      body: { a: 1 },
      query: 'q',
      token: 't',
      cookie: 'c',
    });
    const [entry] = parsed();
    const json = JSON.stringify(entry);
    expect(json).not.toMatch(/a@b\.c|zed|"p"|"c"|"t"|"q"/);
    expect(entry).toMatchObject({
      headers: { Authorization: '[redacted]', 'Set-Cookie': '[redacted]', safe: 'ok' },
      user: {
        email: '[redacted]',
        list: [{ nick_name: '[redacted]' }, { Password: '[redacted]' }],
      },
      body: '[redacted]',
      query: '[redacted]',
      token: '[redacted]',
      cookie: '[redacted]',
    });
  });

  it.each(['to', 'currentPassword', 'newPassword', 'secret', 'current_password', 'NEW-PASSWORD'])(
    'redacts the key %s',
    (key) => {
      const { logger, parsed } = setup('info');
      logger.info('x', { [key]: 'ada@example.com', nested: { [key]: 'ada@example.com' } });
      const [entry] = parsed();
      expect(entry).toMatchObject({ [key]: '[redacted]', nested: { [key]: '[redacted]' } });
      expect(JSON.stringify(entry)).not.toContain('ada@example.com');
    },
  );

  it('does not throw on circular input and marks the cycle', () => {
    const { logger, parsed } = setup('info');
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(() => logger.info('c', { a })).not.toThrow();
    expect(parsed()[0]).toMatchObject({ a: { self: '[circular]' } });
  });

  it('does not mark a repeated, non-circular object as circular', () => {
    const { logger, parsed } = setup('info');
    const shared = { v: 1 };
    logger.info('r', { x: shared, y: shared });
    expect(parsed()[0]).toMatchObject({ x: { v: 1 }, y: { v: 1 } });
  });

  it('serializes Error values as name, message and stack', () => {
    const { logger, parsed } = setup('info');
    logger.error('e', { error: new Error('boom') });
    const entry = parsed()[0] as { error: { name: string; message: string; stack: string } };
    expect(entry.error.name).toBe('Error');
    expect(entry.error.message).toBe('boom');
    expect(typeof entry.error.stack).toBe('string');
  });

  it('never throws when the write function throws', () => {
    const logger = createLogger({
      level: 'info',
      write: () => {
        throw new Error('disk full');
      },
    });
    expect(() => logger.info('x')).not.toThrow();
  });

  it('serializes bigint values instead of throwing', () => {
    const { logger, parsed } = setup('info');
    logger.info('b', { n: 10n });
    expect(parsed()[0]).toMatchObject({ n: '10' });
  });

  it('serializes a Date as an ISO string', () => {
    const { logger, parsed } = setup('info');
    logger.info('d', { at: new Date('2026-01-02T03:04:05.000Z') });
    expect(parsed()[0]).toMatchObject({ at: '2026-01-02T03:04:05.000Z' });
  });

  it('serializes an invalid Date as null instead of throwing', () => {
    const { logger, parsed } = setup('info');
    logger.info('d', { at: new Date('nope') });
    expect(parsed()[0]).toMatchObject({ at: null });
  });
});
