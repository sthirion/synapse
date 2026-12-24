import { z } from 'zod';

const LIVE_IMAGE_URL = /^\/api\/live\/sessions\/([^/]+)\/images\/([^/]+)$/;

/** The same-origin path that serves one image of a live session. */
export function liveImageUrl(sessionId: string, imageId: string): string {
  return `/api/live/sessions/${sessionId}/images/${imageId}`;
}

/** Exactly `/api/live/sessions/<uuid>/images/<uuid>`: an absolute URL or another path fails. */
export const liveImageUrlSchema = z.string().refine(
  (value) => {
    const match = LIVE_IMAGE_URL.exec(value);
    return (
      match !== null && z.uuid().safeParse(match[1]).success && z.uuid().safeParse(match[2]).success
    );
  },
  { message: 'Must be an image path of a live session.' },
);
