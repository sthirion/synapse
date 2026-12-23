import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError, apiRequest } from './api';

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('apiRequest', () => {
  it('sends If-Match only when a version is given', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({})));

    await apiRequest('/api/x', { ifMatch: 7 });
    await apiRequest('/api/x');

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
      Accept: 'application/json',
      'If-Match': '7',
    });
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toEqual({ Accept: 'application/json' });
  });

  it.each([
    ['5', 5],
    [null, null],
    ['abc', null],
    ['Wed, 23 Dec 2026 10:00:00 GMT', null],
  ])('reads Retry-After %s as %s', async (header, expected) => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'x' } }), {
        status: 429,
        headers: header === null ? {} : { 'Retry-After': header },
      }),
    );

    const error = await catchError(apiRequest('/api/x'));

    expect((error as ApiRequestError).retryAfterSeconds).toBe(expected);
  });

  it('sends a same-origin JSON request with headers, credentials and signal', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));
    const controller = new AbortController();

    await apiRequest('/api/x', { body: { a: 1 }, signal: controller.signal });

    expect(fetchMock).toHaveBeenCalledWith('/api/x', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: '{"a":1}',
      signal: controller.signal,
    });
  });

  it('uses GET without a body or Content-Type when no body is given', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));

    await apiRequest('/api/x');

    expect(fetchMock).toHaveBeenCalledWith('/api/x', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
  });

  it('uses the given method without a body', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));

    await apiRequest('/api/x', { method: 'DELETE' });

    expect(fetchMock).toHaveBeenCalledWith('/api/x', {
      method: 'DELETE',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
  });

  it('uses the given method with a JSON body', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));

    await apiRequest('/api/x', { method: 'PUT', body: { a: 1 } });

    expect(fetchMock).toHaveBeenCalledWith('/api/x', {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: '{"a":1}',
    });
  });

  it('resolves with the parsed body on 2xx', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));

    await expect(apiRequest('/api/x')).resolves.toEqual({ ok: true });
  });

  it('resolves with undefined on 204', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(apiRequest('/api/x')).resolves.toBeUndefined();
  });

  it('throws ApiRequestError with status, code, message and details for an ApiError body', async () => {
    const details = [{ path: 'name', message: 'Required' }];
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: 'validation_failed', message: 'Invalid', details } }, 422),
    );

    const error = await catchError(apiRequest('/api/x'));

    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({
      status: 422,
      code: 'validation_failed',
      message: 'Invalid',
      details,
    });
  });

  it('throws ApiRequestError for a 404 ApiError body without details', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: 'not_found', message: 'Not found' } }, 404),
    );

    const error = await catchError(apiRequest('/api/x'));

    expect(error).toMatchObject({ status: 404, code: 'not_found', message: 'Not found' });
    expect((error as ApiRequestError).details).toBeUndefined();
  });

  it.each([
    ['an HTML body', () => new Response('<html>secret stack</html>', { status: 502 })],
    ['an empty body', () => new Response(null, { status: 502 })],
    ['JSON that is not an ApiError', () => jsonResponse({ error: 'x' }, 502)],
    [
      'an unknown error code',
      () => jsonResponse({ error: { code: 'weird', message: 'raw' } }, 502),
    ],
  ])('maps %s to a generic ApiRequestError without the raw body', async (_name, makeResponse) => {
    fetchMock.mockResolvedValue(makeResponse());

    const error = await catchError(apiRequest('/api/x'));

    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ status: 502, code: 'internal_error', message: 'Request failed' });
  });

  it('propagates a fetch rejection unchanged', async () => {
    const abortError = new DOMException('Aborted', 'AbortError');
    fetchMock.mockRejectedValue(abortError);

    await expect(apiRequest('/api/x')).rejects.toBe(abortError);
  });

  it.each(['https://evil.example/api', '//evil.example/api', 'api/x', '/\\evil.example'])(
    'rejects the non same-origin path %s without calling fetch',
    async (path) => {
      await expect(apiRequest(path)).rejects.toThrow(TypeError);

      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});
