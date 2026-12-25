import {
  codeLookupResponse,
  joinSessionResponse,
  type CodeLookupResponse,
  type JoinSessionRequest,
  type JoinSessionResponse,
} from '@synapse/shared';
import { apiRequest } from './api';

export async function lookupCode(code: string, signal?: AbortSignal): Promise<CodeLookupResponse> {
  const body = await apiRequest<unknown>(
    `/api/live/codes/${encodeURIComponent(code)}`,
    signal ? { signal } : {},
  );
  return codeLookupResponse.parse(body);
}

export async function joinSession(request: JoinSessionRequest): Promise<JoinSessionResponse> {
  const body = await apiRequest<unknown>('/api/live/join', { body: request });
  return joinSessionResponse.parse(body);
}
