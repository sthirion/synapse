import { z } from 'zod';

const IMAGE_URL = /^\/api\/workspaces\/([^/]+)\/images\/([^/]+)$/;

/** The same-origin path that serves one image of a workspace. */
export function imageUrl(workspaceId: string, imageId: string): string {
  return `/api/workspaces/${workspaceId}/images/${imageId}`;
}

/** Exactly `/api/workspaces/<uuid>/images/<uuid>`: an absolute URL or another path fails. */
export const imageUrlSchema = z.string().refine(
  (value) => {
    const match = IMAGE_URL.exec(value);
    return (
      match !== null && z.uuid().safeParse(match[1]).success && z.uuid().safeParse(match[2]).success
    );
  },
  { message: 'Must be an image path of a workspace.' },
);
