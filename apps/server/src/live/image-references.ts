import { and, eq, inArray } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { sessionImages, sessions } from '../db/schema.js';
import type { ImageReferenceProvider } from '../images/image-references.js';

/** Keeps the images of every session, ended ones too, for as long as the session row lives. */
export function createSessionImageReferenceProvider(db: Database): ImageReferenceProvider {
  return {
    name: 'sessions',
    claimedImageIds(workspaceId, imageIds) {
      if (imageIds.length === 0) return new Set();
      const rows = db
        .selectDistinct({ imageId: sessionImages.imageId })
        .from(sessionImages)
        .innerJoin(sessions, eq(sessions.id, sessionImages.sessionId))
        .where(
          and(eq(sessions.workspaceId, workspaceId), inArray(sessionImages.imageId, [...imageIds])),
        )
        .all();
      return new Set(rows.map((row) => row.imageId));
    },
  };
}
