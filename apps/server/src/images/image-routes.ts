import { IMAGE_MAX_BYTES, imageUrl, type ImageUploadResponse } from '@synapse/shared';
import { bodyLimit } from 'hono/body-limit';
import type { MiddlewareHandler } from 'hono';
import { AppError, PayloadTooLargeError, ValidationError } from '../errors.js';
import type { Logger } from '../logger.js';
import type { AppEnv } from '../middleware.js';
import { requireWorkspace } from '../workspaces/require-workspace.js';
import type { WorkspaceRouter } from '../workspaces/workspace-sub-routes.js';
import type { ImageService, ProcessingGate } from './image-service.js';
import type { ImageUploadLimiter } from './image-upload-limiter.js';

export const IMAGES_PATH = '/images';
const IMAGE_PATH = `${IMAGES_PATH}/:imageId`;
/** What the multipart framing may add to a file of `IMAGE_MAX_BYTES`. */
export const MULTIPART_OVERHEAD_BYTES = 65_536;
export const IMAGE_UPLOAD_BODY_LIMIT = IMAGE_MAX_BYTES + MULTIPART_OVERHEAD_BYTES;
export const IMAGE_CACHE_CONTROL = 'private, max-age=31536000, immutable';

const FILE_FIELD = 'file';
const MULTIPART_TYPE = /^multipart\/form-data\s*(;|$)/i;

export interface ImageRoutesOptions {
  service: ImageService;
  logger: Logger;
  /** Absent when the limits are turned off (tests). */
  limiter?: ImageUploadLimiter | undefined;
}

const invalidFile = (): ValidationError =>
  new ValidationError([{ path: FILE_FIELD, message: 'Send exactly one file part named "file".' }]);

/** Reads the one file part; any other shape is `400 validation_failed`, never echoing a name. */
async function readFilePart(request: Request): Promise<File> {
  if (!MULTIPART_TYPE.test(request.headers.get('content-type') ?? '')) throw invalidFile();
  let entries: [string, File | string][];
  try {
    entries = [...(await request.formData()).entries()];
  } catch {
    throw invalidFile();
  }
  const [only] = entries;
  if (entries.length !== 1 || !only || only[0] !== FILE_FIELD || typeof only[1] === 'string') {
    throw invalidFile();
  }
  return only[1];
}

/** Takes the user's in-flight slot before the body is read and gives it back on every outcome. */
function inFlightGuard(limiter: ImageUploadLimiter | undefined): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!limiter) {
      await next();
      return;
    }
    const permit = limiter.begin(c.get('user').id);
    try {
      await next();
    } finally {
      permit.release();
    }
  };
}

/**
 * The body limit reads the stream itself; when the client breaks off mid-stream the raw stream
 * error would end as `500` and an error-level log. That is an ordinary outcome, answered `400`
 * without a log (the slots are released by the guard around it). The limit's own 413 passes
 * through; Hono's error handler answers a failure of the handler itself before it gets here.
 */
function quietOnBrokenBody(inner: MiddlewareHandler<AppEnv>): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    try {
      await inner(c, next);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw invalidFile();
    }
  };
}

/**
 * The image routes, registered on the workspace sub-router; each declares one action. Order of
 * the upload: guard (membership and role), rate limit, body limit, then the handler. Only ids and
 * counts are logged: never a file name, content type or decoder message.
 */
export function registerImageRoutes(
  router: WorkspaceRouter,
  { service, logger, limiter }: ImageRoutesOptions,
): void {
  const gate: ProcessingGate | undefined = limiter
    ? (work) => limiter.runProcessing(work)
    : undefined;

  router.post(
    IMAGES_PATH,
    requireWorkspace('content.edit'),
    inFlightGuard(limiter),
    quietOnBrokenBody(
      bodyLimit({
        maxSize: IMAGE_UPLOAD_BODY_LIMIT,
        onError: () => {
          throw new PayloadTooLargeError();
        },
      }),
    ),
    async (c) => {
      const file = await readFilePart(c.req.raw);
      if (file.size > IMAGE_MAX_BYTES) throw new PayloadTooLargeError();
      // Taken only now: a slow client never holds one of the few global slots.
      const slot = limiter?.acquireGlobal();
      const userId = c.get('user').id;
      const workspaceId = c.get('workspace').id;
      try {
        const image = await service.upload(
          workspaceId,
          userId,
          Buffer.from(await file.arrayBuffer()),
          gate,
        );
        logger.info('image_uploaded', {
          requestId: c.get('requestId'),
          userId,
          workspaceId,
          imageId: image.id,
          reused: image.reused,
          bytes: image.bytes,
        });
        const body: ImageUploadResponse = {
          image: {
            id: image.id,
            url: imageUrl(workspaceId, image.id),
            width: image.width,
            height: image.height,
          },
        };
        return c.json(body, 201);
      } finally {
        slot?.release();
      }
    },
  );

  router.get(IMAGE_PATH, requireWorkspace('workspace.view'), async (c) => {
    const bytes = await service.read(c.get('workspace').id, c.req.param('imageId'));
    return c.body(new Uint8Array(bytes), 200, {
      'Content-Type': 'image/webp',
      'Content-Length': String(bytes.length),
      'Cache-Control': IMAGE_CACHE_CONTROL,
      'X-Content-Type-Options': 'nosniff',
    });
  });
}
