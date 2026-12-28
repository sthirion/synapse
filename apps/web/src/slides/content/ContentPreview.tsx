import { useTranslation } from 'react-i18next';
import { textOf } from '../../services/editorModel';
import type { PreviewProps } from '../defineSlideEditor';
import { PreviewFrame } from '../PreviewFrame';

/** No headings and nothing focusable in the frame: the slide text is shown as plain text nodes. */
export function ContentPreview({ config, image, variant }: PreviewProps) {
  const { t } = useTranslation();
  const title = textOf(config.title).trim();
  const body = textOf(config.body).trim();
  return (
    <PreviewFrame variant={variant}>
      {title || body ? (
        <div className="preview-frame__text">
          {title ? <p className="preview-frame__title">{title}</p> : null}
          {body ? <p className="preview-frame__body">{body}</p> : null}
        </div>
      ) : null}
      {image ? <img className="preview-frame__image" src={image.url} alt={image.alt} /> : null}
      {!title && !body && !image ? (
        <p className="preview-frame__empty">{t('editor.preview.empty')}</p>
      ) : null}
    </PreviewFrame>
  );
}
