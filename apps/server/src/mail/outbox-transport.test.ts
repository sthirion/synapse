import { describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import {
  OUTBOX_CAPACITY,
  createOutboxStore,
  createOutboxTransport,
  extractLinks,
  type OutboxMessage,
} from './outbox-transport.js';
import type { MailMessage } from './types.js';

function captureLogger(): { lines: string[]; logger: ReturnType<typeof createLogger> } {
  const lines: string[] = [];
  return { lines, logger: createLogger({ level: 'debug', write: (line) => lines.push(line) }) };
}

function mailTo(to: string, text = 'Open:\nhttp://localhost:3300/a?x=1\n'): MailMessage {
  return { to, subject: 'Subject', text, html: '<p>x</p>', kind: 'verify-email', userId: 'u1' };
}

function stored(to: string, n: number): OutboxMessage {
  return { to, kind: 'verify-email', subject: `s${n}`, text: 't', links: [], sentAt: 'now' };
}

describe('createOutboxTransport', () => {
  const fixedNow = (): Date => new Date('2026-12-20T10:00:00.000Z');

  it('stores the message with a normalized address, links and sentAt', async () => {
    const store = createOutboxStore();
    const transport = createOutboxTransport(store, captureLogger().logger, fixedNow);
    await transport.send(mailTo('  Ada@Example.COM '));
    expect(store.listFor('ada@example.com')).toEqual([
      {
        to: 'ada@example.com',
        kind: 'verify-email',
        subject: 'Subject',
        text: 'Open:\nhttp://localhost:3300/a?x=1\n',
        links: ['http://localhost:3300/a?x=1'],
        sentAt: '2026-12-20T10:00:00.000Z',
      },
    ]);
  });

  it('logs one mail_captured line with kind and links but never the address', async () => {
    const { lines, logger } = captureLogger();
    await createOutboxTransport(createOutboxStore(), logger, fixedNow).send(
      mailTo('ada@example.com'),
    );
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(entry).toMatchObject({
      level: 'info',
      msg: 'mail_captured',
      kind: 'verify-email',
      links: ['http://localhost:3300/a?x=1'],
    });
  });

  it('logs only the kind, never the links, when links are not to be logged', async () => {
    const { lines, logger } = captureLogger();
    const store = createOutboxStore();
    await createOutboxTransport(store, logger, fixedNow, false).send(mailTo('ada@example.com'));
    const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(entry).toEqual({
      time: expect.any(String) as unknown,
      level: 'info',
      msg: 'mail_captured',
      kind: 'verify-email',
    });
    expect(lines.join('')).not.toContain('localhost:3300/a');
    expect(store.listFor('ada@example.com')[0]?.links).toEqual(['http://localhost:3300/a?x=1']);
  });

  it('keeps the address out of the log line', async () => {
    const { lines, logger } = captureLogger();
    await createOutboxTransport(createOutboxStore(), logger).send(mailTo('ada@example.com'));
    expect(lines.join('')).not.toContain('ada@example.com');
  });
});

describe('createOutboxStore', () => {
  it('holds 100 messages at the limit', () => {
    const store = createOutboxStore();
    for (let n = 0; n < OUTBOX_CAPACITY; n += 1) store.add(stored('a@x.io', n));
    expect(store.listFor('a@x.io')).toHaveLength(100);
  });

  it('drops the oldest message on the 101st', () => {
    const store = createOutboxStore();
    for (let n = 0; n <= OUTBOX_CAPACITY; n += 1) store.add(stored('a@x.io', n));
    const subjects = store.listFor('a@x.io').map((message) => message.subject);
    expect([subjects.length, subjects[0], subjects.at(-1)]).toEqual([100, 's1', 's100']);
  });

  it('counts the limit across all addresses', () => {
    const store = createOutboxStore(2);
    store.add(stored('a@x.io', 1));
    store.add(stored('b@x.io', 2));
    store.add(stored('b@x.io', 3));
    expect(store.listFor('a@x.io')).toEqual([]);
  });

  it('lists only the requested address, oldest first, case-insensitively', () => {
    const store = createOutboxStore();
    store.add(stored('a@x.io', 1));
    store.add(stored('b@x.io', 2));
    store.add(stored('a@x.io', 3));
    expect(store.listFor('A@X.io').map((message) => message.subject)).toEqual(['s1', 's3']);
  });

  it('returns an empty list for an unknown address', () => {
    expect(createOutboxStore().listFor('none@x.io')).toEqual([]);
  });
});

describe('extractLinks', () => {
  it('returns every http and https URL in order', () => {
    const text = 'a\nhttp://one.test/x\nb https://two.test/y?z=1\n';
    expect(extractLinks(text)).toEqual(['http://one.test/x', 'https://two.test/y?z=1']);
  });

  it('returns an empty list without URLs', () => {
    expect(extractLinks('no links, ftp://x.test')).toEqual([]);
  });
});
