import { useId } from 'react';
import { BigScreenImage } from '../BigScreenImage';
import type { BigScreenProps, PresenterProps } from '../defineSlideLiveViews';
import { quizQuestion } from '../quiz/quizConfig';
import { shownPollOptions } from './pollConfig';
import { PollRows } from './PollRows';
import { PollVotes } from './PollVotes';

/** Hidden results are not rendered at all, so the page never holds them. */
export function PollBigScreen({ config, phase, results, image, imageRetry = 0 }: BigScreenProps) {
  const questionId = useId();
  const question = quizQuestion(config);
  const options = shownPollOptions(config);
  const labelledBy = question ? questionId : undefined;
  // Anything but an explicit `false` hides them until the reveal.
  const hidden = config.hideResults !== false && phase !== 'results';
  let list = null;
  if (options.length > 0) {
    list = hidden ? (
      <ul className="quiz-options" role="list" aria-labelledby={labelledBy}>
        {options.map((option, index) => (
          // A damaged config may repeat or lack ids, and the list never reorders while shown.
          <li key={index} className="quiz-option">
            <span className="quiz-option__label">
              <bdi>{option.text}</bdi>
            </span>
          </li>
        ))}
      </ul>
    ) : (
      <PollRows
        options={options}
        results={results}
        labelledBy={labelledBy}
        revealed={phase === 'results'}
      />
    );
  }
  return (
    <div className="live-slide live-slide--poll" data-fit>
      {question ? (
        <h2 id={questionId} className="live-slide__title">
          <bdi>{question}</bdi>
        </h2>
      ) : null}
      {image ? <BigScreenImage key={image.url} image={image} retry={imageRetry} /> : null}
      {list}
      <PollVotes results={results} />
    </div>
  );
}

/** The host sees the results in every phase, whatever the big screen shows. */
export function PollPresenter({ config, phase, results }: PresenterProps) {
  const questionId = useId();
  const question = quizQuestion(config);
  const options = shownPollOptions(config);
  return (
    <>
      {question ? (
        <h2 id={questionId} className="quiz-question">
          <bdi>{question}</bdi>
        </h2>
      ) : null}
      {options.length > 0 ? (
        <PollRows
          options={options}
          results={results}
          labelledBy={question ? questionId : undefined}
          revealed={phase === 'results'}
        />
      ) : null}
    </>
  );
}
