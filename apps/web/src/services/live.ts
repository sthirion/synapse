import {
  codeLookupResponse,
  displaySessionResponse,
  joinSessionResponse,
  type CodeLookupResponse,
  type DisplaySessionRequest,
  type DisplaySessionResponse,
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

/** Exchanges a display link's token for the display cookie. The token goes in the body only. */
export async function openDisplay(request: DisplaySessionRequest): Promise<DisplaySessionResponse> {
  const body = await apiRequest<unknown>('/api/live/display', { body: request });
  return displaySessionResponse.parse(body);
}

export async function joinSession(request: JoinSessionRequest): Promise<JoinSessionResponse> {
  const body = await apiRequest<unknown>('/api/live/join', { body: request });
  return joinSessionResponse.parse(body);
}
