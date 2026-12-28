import { useId, type ReactNode } from 'react';
import { BigScreenImage } from '../BigScreenImage';
import type { BigScreenProps, PresenterProps } from '../defineSlideLiveViews';
import { quizQuestion } from '../quiz/quizConfig';
import { pollOptions } from './pollConfig';

interface PollTextsProps {
  readonly config: PresenterProps['config'];
  readonly headingClass?: string;
  /** Between the question and the options. */
  readonly image?: ReactNode;
}

/** The question and the options as plain text: no way to vote and no results yet. */
function PollTexts({ config, headingClass = 'quiz-question', image }: PollTextsProps) {
  const questionId = useId();
  const question = quizQuestion(config);
  const options = pollOptions(config).flatMap(({ id, text }) => {
    const shown = text.trim();
    return shown === '' ? [] : [{ id, text: shown }];
  });
  return (
    <>
      {question ? (
        <h2 id={questionId} className={headingClass}>
          <bdi>{question}</bdi>
        </h2>
      ) : null}
      {image}
      {options.length > 0 ? (
        <ul
          className="quiz-options"
          role="list"
          aria-labelledby={question ? questionId : undefined}
        >
          {options.map((option, index) => (
            // A damaged config may repeat or lack ids, and the list never reorders while shown.
            <li key={index} className="quiz-option">
              <span className="quiz-option__label">
                <bdi>{option.text}</bdi>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** The phone and the presenter view. */
export function PollTextView({ config }: PresenterProps) {
  return <PollTexts config={config} />;
}

export function PollBigScreen({ config, image, imageRetry = 0 }: BigScreenProps) {
  return (
    <div className="live-slide live-slide--poll">
      <PollTexts
        config={config}
        headingClass="live-slide__title"
        image={image ? <BigScreenImage key={image.url} image={image} retry={imageRetry} /> : null}
      />
    </div>
  );
}
