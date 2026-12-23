import {
  createPresentationRequest,
  listPresentationsQuery,
  renamePresentationRequest,
  type PresentationDetailResponse,
  type PresentationListResponse,
  type PresentationSummaryResponse,
} from '@synapse/shared';
import type { Context } from 'hono';
import { ValidationError, toDetails } from '../errors.js';
import type { Logger } from '../logger.js';
import type { AppEnv } from '../middleware.js';
import { parseJsonBody } from '../workspaces/parse-body.js';
import { requireWorkspace } from '../workspaces/require-workspace.js';
import type { WorkspaceRouter } from '../workspaces/workspace-sub-routes.js';
import type { PresentationService } from './presentation-service.js';
import { IF_MATCH_HEADER, parseIfMatch } from './presentation-text.js';

export const PRESENTATIONS_PATH = '/presentations';
const PRESENTATION_PATH = `${PRESENTATIONS_PATH}/:presentationId`;

export interface PresentationRoutesOptions {
  service: PresentationService;
  logger: Logger;
}

const etag = (version: number) => `"${version}"`;

/**
 * The library routes, registered on the workspace sub-router before it is mounted; each declares
 * one action. Archive, restore and delete read no body: a body, if sent, is ignored. Nothing but
 * ids is logged.
 */
export function registerPresentationRoutes(
  router: WorkspaceRouter,
  { service, logger }: PresentationRoutesOptions,
): void {
  const logSuccess = (c: Context<AppEnv>, event: string, presentationId: string): void => {
    logger.info(event, {
      requestId: c.get('requestId'),
      userId: c.get('user').id,
      workspaceId: c.get('workspace').id,
      presentationId,
    });
  };

  router.get(PRESENTATIONS_PATH, requireWorkspace('workspace.view'), (c) => {
    const parsed = listPresentationsQuery.safeParse(c.req.query());
    if (!parsed.success) throw new ValidationError(toDetails(parsed.error));
    const body: PresentationListResponse = service.list(c.get('workspace').id, parsed.data);
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.post(PRESENTATIONS_PATH, requireWorkspace('content.edit'), async (c) => {
    const { title } = await parseJsonBody(c, createPresentationRequest);
    const presentation = service.create(c.get('workspace').id, c.get('user'), title);
    logSuccess(c, 'presentation_created', presentation.id);
    const body: PresentationDetailResponse = { presentation };
    c.header('ETag', etag(presentation.version));
    return c.json(body, 201);
  });

  router.get(PRESENTATION_PATH, requireWorkspace('workspace.view'), (c) => {
    const presentation = service.get(c.get('workspace').id, c.req.param('presentationId'));
    const body: PresentationDetailResponse = { presentation };
    c.header('Cache-Control', 'no-store');
    c.header('ETag', etag(presentation.version));
    return c.json(body);
  });

  router.patch(PRESENTATION_PATH, requireWorkspace('content.edit'), async (c) => {
    const { title } = await parseJsonBody(c, renamePresentationRequest);
    const expectedVersion = parseIfMatch(c.req.header(IF_MATCH_HEADER));
    const presentationId = c.req.param('presentationId');
    const presentation = service.rename(
      c.get('workspace').id,
      c.get('user'),
      presentationId,
      expectedVersion,
      title,
    );
    logSuccess(c, 'presentation_renamed', presentationId);
    const body: PresentationSummaryResponse = { presentation };
    c.header('ETag', etag(presentation.version));
    return c.json(body);
  });

  router.post(`${PRESENTATION_PATH}/archive`, requireWorkspace('content.edit'), (c) => {
    const presentationId = c.req.param('presentationId');
    const presentation = service.archive(c.get('workspace').id, c.get('user'), presentationId);
    logSuccess(c, 'presentation_archived', presentationId);
    const body: PresentationSummaryResponse = { presentation };
    return c.json(body);
  });

  router.post(`${PRESENTATION_PATH}/restore`, requireWorkspace('content.edit'), (c) => {
    const presentationId = c.req.param('presentationId');
    const presentation = service.restore(c.get('workspace').id, c.get('user'), presentationId);
    logSuccess(c, 'presentation_restored', presentationId);
    const body: PresentationSummaryResponse = { presentation };
    return c.json(body);
  });

  router.delete(PRESENTATION_PATH, requireWorkspace('content.edit'), (c) => {
    const presentationId = c.req.param('presentationId');
    service.remove(c.get('workspace').id, presentationId);
    logSuccess(c, 'presentation_deleted', presentationId);
    return c.body(null, 204);
  });
}
