import { useState } from 'react';
import type { LiveImage } from './defineSlideLiveViews';

/** Whole and in proportion; when it cannot load, its alt text takes its place. */
export function BigScreenImage({
  image,
  retry,
}: {
  readonly image: LiveImage;
  readonly retry: number;
}) {
  // A failure counts only until the next retry; a loaded image is left alone.
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const failed = failedAt === retry;
  if (failed && image.decorative) return null;
  return (
    <div className="live-slide__image">
      {failed ? (
        <p>{image.alt}</p>
      ) : (
        <img
          src={image.url}
          width={image.width}
          height={image.height}
          alt={image.decorative ? '' : image.alt}
          onError={() => setFailedAt(retry)}
        />
      )}
    </div>
  );
}
