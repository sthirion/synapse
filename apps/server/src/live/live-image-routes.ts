import type { App } from '../app.js';
import { ImageNotFoundError, mapError } from '../errors.js';
import { IMAGE_CACHE_CONTROL } from '../images/image-routes.js';
import type { ImageService } from '../images/image-service.js';
import { isUuid } from '../images/image-store.js';
import { viewerWorkspace, type CallerDeps } from './access.js';
import { LIVE_PATH } from './live-routes.js';

export interface LiveImageRoutesOptions {
  access: CallerDeps;
  images: Pick<ImageService, 'read'>;
}

/**
 * The images of an active session, for its host, its participants and its display. Everything is
 * read from the database, so it also answers for a session that is not held. Every refusal is the
 * same `404`, so it does not say which check failed. No rate limit: a room shares one IP address.
 */
export function registerLiveImageRoutes(
  app: App,
  { access, images }: LiveImageRoutesOptions,
): void {
  app.get(`${LIVE_PATH}/sessions/:sessionId/images/:imageId`, async (c) => {
    const { sessionId, imageId } = c.req.param();
    try {
      if (!isUuid(sessionId) || !isUuid(imageId)) throw new ImageNotFoundError();
      const workspaceId = await viewerWorkspace(access, sessionId, c.req.header('Cookie'));
      if (workspaceId === undefined || !access.repository.hasImage(sessionId, imageId)) {
        throw new ImageNotFoundError();
      }
      const bytes = await images.read(workspaceId, imageId);
      return c.body(new Uint8Array(bytes), 200, {
        'Content-Type': 'image/webp',
        'Content-Length': String(bytes.length),
        'Cache-Control': IMAGE_CACHE_CONTROL,
        'X-Content-Type-Options': 'nosniff',
      });
    } catch (error) {
      if (!(error instanceof ImageNotFoundError)) throw error;
      const { body, status } = mapError(error);
      return c.json(body, status, { 'Cache-Control': 'no-store' });
    }
  });
}
