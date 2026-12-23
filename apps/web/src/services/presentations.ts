import {
  copyPresentationResponse,
  presentationDetailResponse,
  presentationListResponse,
  presentationSummaryResponse,
  type CopyPresentationResponse,
  type CreatePresentationRequest,
  type ListPresentationsQuery,
  type PresentationDetail,
  type PresentationListResponse,
  type PresentationSummary,
} from '@synapse/shared';
import { apiRequest } from './api';

export type PresentationSort = ListPresentationsQuery['sort'];

export interface PresentationListParams {
  readonly archived?: boolean;
  readonly q?: string;
  readonly sort?: PresentationSort;
  readonly cursor?: string;
}

function collectionPath(workspaceId: string): string {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/presentations`;
}

function presentationPath(workspaceId: string, presentationId: string): string {
  return `${collectionPath(workspaceId)}/${encodeURIComponent(presentationId)}`;
}

function summaryOf(body: unknown): PresentationSummary {
  return presentationSummaryResponse.parse(body).presentation;
}

export async function fetchPresentations(
  workspaceId: string,
  { archived, q, sort, cursor }: PresentationListParams = {},
  signal?: AbortSignal,
): Promise<PresentationListResponse> {
  const params = new URLSearchParams();
  if (archived) params.set('archived', 'true');
  if (q) params.set('q', q);
  if (sort) params.set('sort', sort);
  if (cursor) params.set('cursor', cursor);
  const query = params.toString();
  const path = `${collectionPath(workspaceId)}${query ? `?${query}` : ''}`;
  return presentationListResponse.parse(await apiRequest<unknown>(path, signal ? { signal } : {}));
}

export async function createPresentation(
  workspaceId: string,
  body: CreatePresentationRequest = {},
): Promise<PresentationDetail> {
  const response = await apiRequest<unknown>(collectionPath(workspaceId), { body });
  return presentationDetailResponse.parse(response).presentation;
}

export async function fetchPresentation(
  workspaceId: string,
  presentationId: string,
  signal?: AbortSignal,
): Promise<PresentationDetail> {
  const response = await apiRequest<unknown>(
    presentationPath(workspaceId, presentationId),
    signal ? { signal } : {},
  );
  return presentationDetailResponse.parse(response).presentation;
}

export async function renamePresentation(
  workspaceId: string,
  presentationId: string,
  title: string,
  version: number,
): Promise<PresentationSummary> {
  return summaryOf(
    await apiRequest<unknown>(presentationPath(workspaceId, presentationId), {
      method: 'PATCH',
      body: { title },
      ifMatch: version,
    }),
  );
}

async function postAction(
  workspaceId: string,
  presentationId: string,
  action: 'archive' | 'restore' | 'duplicate',
): Promise<PresentationSummary> {
  return summaryOf(
    await apiRequest<unknown>(`${presentationPath(workspaceId, presentationId)}/${action}`, {
      method: 'POST',
    }),
  );
}

export function archivePresentation(workspaceId: string, presentationId: string) {
  return postAction(workspaceId, presentationId, 'archive');
}

export function restorePresentation(workspaceId: string, presentationId: string) {
  return postAction(workspaceId, presentationId, 'restore');
}

export function duplicatePresentation(workspaceId: string, presentationId: string) {
  return postAction(workspaceId, presentationId, 'duplicate');
}

export async function deletePresentation(
  workspaceId: string,
  presentationId: string,
): Promise<void> {
  await apiRequest<unknown>(presentationPath(workspaceId, presentationId), { method: 'DELETE' });
}

export async function copyPresentation(
  workspaceId: string,
  presentationId: string,
  targetWorkspaceId: string,
): Promise<CopyPresentationResponse> {
  return copyPresentationResponse.parse(
    await apiRequest<unknown>(`${presentationPath(workspaceId, presentationId)}/copy`, {
      body: { targetWorkspaceId },
    }),
  );
}
