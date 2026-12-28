import { useTranslation } from 'react-i18next';
import type { PreviewProps } from '../defineSlideEditor';
import { PreviewFrame } from '../PreviewFrame';
import { quizOptions, quizQuestion } from './quizConfig';

/** What the audience sees before the reveal: no correct marks, no headings, plain text. */
export function QuizPreview({ config, image, variant }: PreviewProps) {
  const { t } = useTranslation();
  const question = quizQuestion(config);
  const options = quizOptions(config).map(({ id, text }) => ({ id, text: text.trim() }));
  const hasText = question !== '' || options.some(({ text }) => text !== '');
  return (
    <PreviewFrame variant={variant}>
      {hasText || image ? (
        <div className="preview-frame__text">
          {question ? <p className="preview-frame__title">{question}</p> : null}
          {options.length > 0 ? (
            <ul className="preview-frame__options preview-frame__options--lettered">
              {options.map((option, index) => (
                <li key={option.id}>
                  {option.text || t('editor.preview.option', { n: index + 1 })}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {image ? <img className="preview-frame__image" src={image.url} alt={image.alt} /> : null}
      {!hasText && !image ? (
        <p className="preview-frame__empty">{t('editor.preview.empty')}</p>
      ) : null}
    </PreviewFrame>
  );
}
