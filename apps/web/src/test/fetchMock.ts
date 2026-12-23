import { vi, type Mock } from 'vitest';

export type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export function apiErrorResponse(
  status: number,
  code: string,
  details?: readonly { path: string; message: string; meta?: Record<string, unknown> }[],
  headers?: Readonly<Record<string, string>>,
): Response {
  return jsonResponse(
    status,
    { error: { code, message: 'Server text', ...(details ? { details } : {}) } },
    headers,
  );
}

export function meResponseBody(displayName = 'Ada') {
  return {
    user: { id: 'user-1', email: 'ada@example.com', displayName, emailVerified: true },
    sessionExpiresAt: '2030-01-01T00:00:00.000Z',
  };
}

export const signedOut: Handler = () => apiErrorResponse(401, 'unauthenticated');
export const signedInAs =
  (displayName = 'Ada'): Handler =>
  () =>
    jsonResponse(200, meResponseBody(displayName));
export const ok: Handler = () => jsonResponse(200, {});
/** Never answers: the request stays in flight for the whole test. */
export const pending: Handler = () => new Promise<Response>(() => undefined);

/** Stubs `fetch`; each route is `"METHOD /path"`. An unmatched request fails the test loudly. */
export function installFetch(routes: Readonly<Record<string, Handler>>): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>((input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
    const key = `${init?.method ?? 'GET'} ${url}`;
    const handler = routes[key];
    if (!handler) return Promise.reject(new Error(`Unexpected request: ${key}`));
    return Promise.resolve(handler(init));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** The parsed JSON bodies sent to `"METHOD /path"`, in call order. */
export function bodiesSentTo(fetchMock: Mock<typeof fetch>, key: string): unknown[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => `${init?.method ?? 'GET'} ${String(input)}` === key)
    .map(([, init]) =>
      typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    );
}

/** Requests other than the header's `GET /api/me` session check. */
export function requestsBesidesSession(fetchMock: Mock<typeof fetch>): unknown[] {
  return fetchMock.mock.calls.filter(([input]) => String(input) !== '/api/me');
}

export function requestsTo(fetchMock: Mock<typeof fetch>, key: string): number {
  return bodiesSentTo(fetchMock, key).length;
}

/** The session of a given person (id and email), for tests that depend on who is signed in. */
export function signedInPerson(person: {
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
}): Handler {
  return () =>
    jsonResponse(200, {
      user: {
        id: person.userId,
        email: person.email,
        displayName: person.displayName,
        emailVerified: true,
      },
      sessionExpiresAt: '2030-01-01T00:00:00.000Z',
    });
}
