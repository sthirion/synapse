import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AudienceProps,
  BigScreenProps,
  LiveImage,
  PresenterProps,
} from '../defineSlideLiveViews';
import { contentText } from './contentText';

export function ContentAudience({ config }: AudienceProps) {
  const { t } = useTranslation();
  const title = contentText(config, 'title');
  return (
    <div className="live-card">
      <p>{t('live.content.lookAtScreen')}</p>
      {title ? (
        <h2>
          <bdi>{title}</bdi>
        </h2>
      ) : null}
    </div>
  );
}

/** Whole and in proportion; when it cannot load, its alt text takes its place. */
function BigScreenImage({ image, retry }: { readonly image: LiveImage; readonly retry: number }) {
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

export function ContentBigScreen({ config, image, imageRetry = 0 }: BigScreenProps) {
  const title = contentText(config, 'title');
  const body = contentText(config, 'body');
  if (!title && !body && !image) return null;
  return (
    <div className="live-slide">
      {title ? <h2 className="live-slide__title">{title}</h2> : null}
      {/* Before the body, so that text which does not fit is cut off at the bottom. */}
      {image ? <BigScreenImage key={image.url} image={image} retry={imageRetry} /> : null}
      {body ? <p className="live-body live-slide__body">{body}</p> : null}
    </div>
  );
}

export function ContentPresenter({ config }: PresenterProps) {
  const { t } = useTranslation();
  const title = contentText(config, 'title');
  const body = contentText(config, 'body');
  if (!title && !body) return <p>{t('live.content.empty')}</p>;
  return (
    <>
      {title ? <h2>{title}</h2> : null}
      {body ? <p className="live-body">{body}</p> : null}
    </>
  );
}
