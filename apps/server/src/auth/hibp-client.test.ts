import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../logger.js';
import { HIBP_RANGE_URL, HIBP_TIMEOUT_MS, createHibpClient } from './hibp-client.js';

const PASSWORD = 'unit-test-passphrase-Vk42-zebra';

function sha1(value: string): { prefix: string; suffix: string; full: string } {
  const full = createHash('sha1').update(value, 'utf8').digest('hex').toUpperCase();
  return { prefix: full.slice(0, 5), suffix: full.slice(5), full };
}

function setup(respond: (url: string, init: RequestInit) => Promise<Response>, timeoutMs?: number) {
  const lines: Record<string, unknown>[] = [];
  const rawLines: string[] = [];
  const logger = createLogger({
    level: 'debug',
    write: (line) => {
      rawLines.push(line);
      lines.push(JSON.parse(line) as Record<string, unknown>);
    },
  });
  const fetchStub = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(respond);
  const client = createHibpClient({
    logger,
    fetch: ((input: string, init: RequestInit) => fetchStub(input, init)) as typeof fetch,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return { client, fetchStub, lines, rawLines };
}

const ok = (body: string) => () => Promise.resolve(new Response(body, { status: 200 }));

describe('createHibpClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses a 2000 ms default timeout', () => {
    expect(HIBP_TIMEOUT_MS).toBe(2000);
  });

  it('sends exactly one GET for the 5-character upper-case SHA-1 prefix with the two headers and no body', async () => {
    const { client, fetchStub } = setup(ok(''));

    await client.isBreached(PASSWORD);

    expect(fetchStub).toHaveBeenCalledTimes(1);
    const [url, init] = fetchStub.mock.calls[0] ?? [];
    expect(url).toBe(`${HIBP_RANGE_URL}${sha1(PASSWORD).prefix}`);
    expect(init?.method).toBe('GET');
    expect(init?.headers).toEqual({ 'Add-Padding': 'true', 'User-Agent': 'synapse' });
    expect(init?.body).toBeUndefined();
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('hashes the UTF-8 bytes of the given string', async () => {
    const { client, fetchStub } = setup(ok(''));
    const text = 'pässwörd-émoji-😀-passphrase';

    await client.isBreached(text);

    expect(fetchStub.mock.calls[0]?.[0]).toBe(`${HIBP_RANGE_URL}${sha1(text).prefix}`);
  });

  it('reports a breach when the suffix is listed with a count above zero', async () => {
    const { client } = setup(
      ok(`0018A45C4D1DEF81644B54AB7F969B88D65:3\r\n${sha1(PASSWORD).suffix}:42\r\n`),
    );
    expect(await client.isBreached(PASSWORD)).toBe(true);
  });

  it('compares the suffix case-insensitively', async () => {
    const { client } = setup(ok(`${sha1(PASSWORD).suffix.toLowerCase()}:7`));
    expect(await client.isBreached(PASSWORD)).toBe(true);
  });

  it('accepts a password whose suffix is absent', async () => {
    const { client } = setup(ok('0018A45C4D1DEF81644B54AB7F969B88D65:3\r\n'));
    expect(await client.isBreached(PASSWORD)).toBe(false);
  });

  it('accepts a padding entry with count 0', async () => {
    const { client, lines } = setup(ok(`${sha1(PASSWORD).suffix}:0`));
    expect(await client.isBreached(PASSWORD)).toBe(false);
    expect(lines).toEqual([]);
  });

  it('ignores lines that are not 35 hex characters, a colon and a count', async () => {
    const suffix = sha1(PASSWORD).suffix;
    const body = [
      `${suffix}`,
      `${suffix}:x`,
      `${suffix.slice(1)}:5`,
      `${suffix}0:5`,
      `Z${suffix.slice(1)}:5`,
    ].join('\n');
    const { client, lines } = setup(ok(body));
    expect(await client.isBreached(PASSWORD)).toBe(false);
    expect(lines).toEqual([]);
  });

  it('aborts at the timeout, accepts and logs one hibp_unavailable warning with only the reason', async () => {
    const { client, fetchStub, lines } = setup(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
      50,
    );

    const pending = client.isBreached(PASSWORD);
    await vi.advanceTimersByTimeAsync(49);
    expect(fetchStub.mock.calls[0]?.[1].signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toBe(false);
    expect(fetchStub.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    expect(lines).toEqual([
      expect.objectContaining({ level: 'warn', msg: 'hibp_unavailable', reason: 'timeout' }),
    ]);
    expect(Object.keys(lines[0] ?? {}).sort()).toEqual(['level', 'msg', 'reason', 'time']);
  });

  it('uses 2000 ms when no timeout is given', async () => {
    const { client, fetchStub } = setup(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );

    const pending = client.isBreached(PASSWORD);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchStub.mock.calls[0]?.[1].signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toBe(false);
  });

  it('covers a body that does not finish within the timeout', async () => {
    const stream = new ReadableStream<Uint8Array>({ start: () => undefined });
    const { client, lines } = setup((_url, init) => {
      init.signal?.addEventListener('abort', () => undefined);
      const response = new Response(stream, { status: 200 });
      response.text = () =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      return Promise.resolve(response);
    }, 50);

    const pending = client.isBreached(PASSWORD);
    await vi.advanceTimersByTimeAsync(50);

    expect(await pending).toBe(false);
    expect(lines).toEqual([
      expect.objectContaining({ msg: 'hibp_unavailable', reason: 'timeout' }),
    ]);
  });

  it('accepts and logs one warning with reason network on a network error', async () => {
    const { client, lines } = setup(() => Promise.reject(new TypeError('fetch failed')));

    expect(await client.isBreached(PASSWORD)).toBe(false);
    expect(lines).toEqual([
      expect.objectContaining({ level: 'warn', msg: 'hibp_unavailable', reason: 'network' }),
    ]);
    expect(Object.keys(lines[0] ?? {}).sort()).toEqual(['level', 'msg', 'reason', 'time']);
  });

  it.each([404, 429, 500, 503, 204])('accepts and logs reason status with %i', async (status) => {
    const { client, lines } = setup(() =>
      Promise.resolve(new Response(status === 204 ? null : 'x', { status })),
    );

    expect(await client.isBreached(PASSWORD)).toBe(false);
    expect(lines).toEqual([
      expect.objectContaining({ level: 'warn', msg: 'hibp_unavailable', reason: 'status', status }),
    ]);
    expect(Object.keys(lines[0] ?? {}).sort()).toEqual([
      'level',
      'msg',
      'reason',
      'status',
      'time',
    ]);
  });

  it('never puts a password-derived value in a log line', async () => {
    const { client, rawLines } = setup(() => Promise.resolve(new Response('', { status: 503 })));
    await client.isBreached(PASSWORD);
    const { prefix, suffix, full } = sha1(PASSWORD);

    const text = rawLines.join('');
    for (const secret of [PASSWORD, prefix, suffix, full, full.toLowerCase()]) {
      expect(text).not.toContain(secret);
    }
  });

  it('clears the timer after a response so nothing is left pending', async () => {
    const { client } = setup(ok(''));
    await client.isBreached(PASSWORD);
    expect(vi.getTimerCount()).toBe(0);
  });
});
