import { useTranslation } from 'react-i18next';
import type { AudienceProps, BigScreenProps, PresenterProps } from '../defineSlideLiveViews';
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

export function ContentBigScreen({ config, image }: BigScreenProps) {
  const title = contentText(config, 'title');
  const body = contentText(config, 'body');
  return (
    <>
      {title ? <h2>{title}</h2> : null}
      {body ? <p className="live-body">{body}</p> : null}
      {image ? (
        <img
          className="live-image"
          src={image.url}
          width={image.width}
          height={image.height}
          alt={image.decorative ? '' : image.alt}
        />
      ) : null}
    </>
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
