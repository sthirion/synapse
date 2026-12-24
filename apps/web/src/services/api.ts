import '../zod-config';
import { ApiError, type ApiErrorCode, type ApiErrorDetail } from '@synapse/shared';

const GENERIC_ERROR_MESSAGE = 'Request failed';
const GENERIC_ERROR_CODE: ApiErrorCode = 'internal_error';
const NO_CONTENT = 204;

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: ApiErrorDetail[];
  /** `Retry-After` in whole seconds; `null` when absent or not such a number (an HTTP date, for example). */
  readonly retryAfterSeconds: number | null;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    details?: ApiErrorDetail[],
    retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    if (details) this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface ApiRequestOptions {
  readonly method?: string;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  /** Version the caller last saw; sent as `If-Match`. */
  readonly ifMatch?: number;
}

function parseRetryAfter(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

async function toApiRequestError(response: Response): Promise<ApiRequestError> {
  const retryAfter = parseRetryAfter(response.headers.get('Retry-After'));
  const generic = () =>
    new ApiRequestError(
      response.status,
      GENERIC_ERROR_CODE,
      GENERIC_ERROR_MESSAGE,
      undefined,
      retryAfter,
    );
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return generic();
  }
  const parsed = ApiError.safeParse(body);
  if (!parsed.success) return generic();
  const { code, message, details } = parsed.data.error;
  return new ApiRequestError(response.status, code, message, details, retryAfter);
}

/** Sends a same-origin request, JSON or `FormData`. Network failures and aborts propagate unchanged. */
export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new TypeError('API paths must be same-origin and start with a single "/"');
  }
  const hasBody = options.body !== undefined;
  const headers: Record<string, string> = { Accept: 'application/json' };
  // A `FormData` body goes as it is: the browser sets the multipart boundary itself.
  const form = options.body instanceof FormData ? options.body : null;
  if (hasBody && !form) headers['Content-Type'] = 'application/json';
  if (options.ifMatch !== undefined) headers['If-Match'] = String(options.ifMatch);

  const response = await fetch(path, {
    method: options.method ?? (hasBody ? 'POST' : 'GET'),
    headers,
    credentials: 'same-origin',
    ...(hasBody ? { body: form ?? JSON.stringify(options.body) } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (!response.ok) throw await toApiRequestError(response);
  if (response.status === NO_CONTENT) return undefined as T;
  return (await response.json()) as T;
}
