import type { PresentationSummary } from '@synapse/shared';
import { jsonResponse, type Handler } from './fetchMock';
import { ADA_ID } from './workspaceFixtures';

export const QUIZ_ID = '44444444-4444-4444-8444-444444444441';
export const TALK_ID = '44444444-4444-4444-8444-444444444442';
export const NEW_ID = '44444444-4444-4444-8444-444444444449';

export function listPath(workspaceId: string, query = 'sort=updated'): string {
  return `/api/workspaces/${workspaceId}/presentations?${query}`;
}

export function summary(overrides: Partial<PresentationSummary> = {}): PresentationSummary {
  const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000).toISOString();
  return {
    id: QUIZ_ID,
    title: 'Quiz',
    slideCount: 12,
    version: 4,
    createdAt: fiveMinutesAgo,
    updatedAt: fiveMinutesAgo,
    updatedBy: { id: ADA_ID, displayName: 'Ada' },
    archivedAt: null,
    ...overrides,
  };
}

export function pageResponse(
  presentations: PresentationSummary[],
  nextCursor: string | null = null,
): Handler {
  return () => jsonResponse(200, { presentations, nextCursor });
}
