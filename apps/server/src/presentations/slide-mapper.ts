import { imageUrl, type ConfigIssue, type Slide, type SlideRegistry } from '@synapse/shared';
import type { SlideDbRow } from './presentation-repository.js';

export const IMAGE_ALT_ISSUE: ConfigIssue = { path: 'imageAlt', code: 'image_alt_required' };

/**
 * The one row-to-slide mapper for API responses and for snapshots. `config`, `configVersion`,
 * `ready` and `issues` come from `parseDraft` at read time (an older config is migrated in the
 * result, never written back), plus the common rule: an image that is not decorative needs alt
 * text. A config `parseDraft` rejects throws, which surfaces as a server fault.
 */
export function toSlide(row: SlideDbRow, workspaceId: string, registry: SlideRegistry): Slide {
  const parsed = registry.parseDraft(row.type, row.configVersion, row.config);
  const image =
    row.imageId !== null && row.imageWidth !== null && row.imageHeight !== null
      ? {
          id: row.imageId,
          url: imageUrl(workspaceId, row.imageId),
          width: row.imageWidth,
          height: row.imageHeight,
          alt: row.imageAlt,
          decorative: row.imageDecorative,
        }
      : null;
  const missingAlt = image !== null && !row.imageDecorative && row.imageAlt.trim() === '';
  return {
    id: row.id,
    position: row.position,
    type: row.type,
    configVersion: parsed.configVersion,
    config: parsed.config as Record<string, unknown>,
    ready: parsed.ready && !missingAlt,
    issues: missingAlt ? [...parsed.issues, IMAGE_ALT_ISSUE] : parsed.issues,
    notes: row.notes,
    image,
  };
}
