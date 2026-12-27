/** Read-only views: the question and the options. None offers an answer or marks a correct one. */
import { BigScreenImage } from '../BigScreenImage';
import type { AudienceProps, BigScreenProps, PresenterProps } from '../defineSlideLiveViews';
import { quizOptions, quizQuestion } from './quizConfig';

function Options({ config }: { readonly config: PresenterProps['config'] }) {
  const options = quizOptions(config).filter(({ text }) => text.trim() !== '');
  if (options.length === 0) return null;
  return (
    <ul className="live-options">
      {options.map((option) => (
        <li key={option.id}>
          <bdi>{option.text.trim()}</bdi>
        </li>
      ))}
    </ul>
  );
}

function Question({
  config,
  className,
}: {
  readonly config: PresenterProps['config'];
  readonly className?: string;
}) {
  const question = quizQuestion(config);
  if (!question) return null;
  return (
    <h2 className={className}>
      <bdi>{question}</bdi>
    </h2>
  );
}

export function QuizAudience({ config }: AudienceProps) {
  return (
    <>
      <Question config={config} />
      <Options config={config} />
    </>
  );
}

export function QuizBigScreen({ config, image, imageRetry = 0 }: BigScreenProps) {
  return (
    <div className="live-slide">
      <Question config={config} className="live-slide__title" />
      {image ? <BigScreenImage key={image.url} image={image} retry={imageRetry} /> : null}
      <Options config={config} />
    </div>
  );
}

export function QuizPresenter({ config }: PresenterProps) {
  return (
    <>
      <Question config={config} />
      <Options config={config} />
    </>
  );
}
