import '../zod-config';
import { ApiError, type ApiErrorCode, type ApiErrorDetail } from '@synapse/shared';

const GENERIC_ERROR_MESSAGE = 'Request failed';
const GENERIC_ERROR_CODE: ApiErrorCode = 'internal_error';
const NO_CONTENT = 204;

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: ApiErrorDetail[];

  constructor(status: number, code: ApiErrorCode, message: string, details?: ApiErrorDetail[]) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    if (details) this.details = details;
  }
}

export interface ApiRequestOptions {
  readonly method?: string;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
}

async function toApiRequestError(response: Response): Promise<ApiRequestError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return new ApiRequestError(response.status, GENERIC_ERROR_CODE, GENERIC_ERROR_MESSAGE);
  }
  const parsed = ApiError.safeParse(body);
  if (!parsed.success) {
    return new ApiRequestError(response.status, GENERIC_ERROR_CODE, GENERIC_ERROR_MESSAGE);
  }
  const { code, message, details } = parsed.data.error;
  return new ApiRequestError(response.status, code, message, details);
}

/** Sends a same-origin JSON request. Network failures and aborts propagate unchanged. */
export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    throw new TypeError('API paths must be same-origin and start with a single "/"');
  }
  const hasBody = options.body !== undefined;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (hasBody) headers['Content-Type'] = 'application/json';

  const response = await fetch(path, {
    method: options.method ?? (hasBody ? 'POST' : 'GET'),
    headers,
    credentials: 'same-origin',
    ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (!response.ok) throw await toApiRequestError(response);
  if (response.status === NO_CONTENT) return undefined as T;
  return (await response.json()) as T;
}
