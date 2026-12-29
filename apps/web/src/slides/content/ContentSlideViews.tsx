import { useTranslation } from 'react-i18next';
import { BigScreenImage } from '../BigScreenImage';
import type { AudienceProps, BigScreenProps, PresenterProps } from '../defineSlideLiveViews';
import { contentText } from './contentText';

export function ContentAudience({ config }: AudienceProps) {
  const { t } = useTranslation();
  const title = contentText(config, 'title');
  return (
    <div className="live-card stage__card">
      <p>{t('live.content.lookAtScreen')}</p>
      {title ? (
        <h2>
          <bdi>{title}</bdi>
        </h2>
      ) : null}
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
