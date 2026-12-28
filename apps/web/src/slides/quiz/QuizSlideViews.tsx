import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { OwnStanding } from '../../components/live/OwnStanding';
import { BigScreenImage } from '../BigScreenImage';
import { answerIds } from '../choices/choiceValues';
import type { AudienceProps, BigScreenProps, PresenterProps } from '../defineSlideLiveViews';
import {
  letteredOptions,
  quizFeedback,
  quizQuestion,
  quizResults,
  type LetteredOption,
} from './quizConfig';
import { CorrectMark, OptionBar, OptionCount, OptionLabel } from './QuizOptionParts';

function Question({
  text,
  id,
  className = 'quiz-question',
}: {
  readonly text: string;
  readonly id: string;
  readonly className?: string;
}) {
  if (!text) return null;
  return (
    <h2 id={id} className={className}>
      <bdi>{text}</bdi>
    </h2>
  );
}

/** Brings a new alert into view, above the status area of the phone. */
const reveal = (node: HTMLElement | null) => node?.scrollIntoView?.({ block: 'nearest' });

interface ResultProps {
  readonly answered: boolean;
  readonly feedback: unknown;
}

/** My result; nothing while the feedback for my answer has not arrived. */
function Result({ answered, feedback }: ResultProps) {
  const { t } = useTranslation();
  const own = quizFeedback(feedback);
  const missed = !answered && feedback === null;
  if (!own && !missed) return null;
  let verdict = t('live.quiz.noAnswer');
  if (own) verdict = t(own.correct ? 'live.quiz.correct' : 'live.quiz.notCorrect');
  return (
    <>
      <p className="quiz-result__verdict">{verdict}</p>
      <p className="quiz-result__points">{t('live.quiz.points', { count: own?.points ?? 0 })}</p>
    </>
  );
}

interface ChoiceProps {
  readonly option: LetteredOption;
  readonly multiple: boolean;
  readonly chosen: boolean;
  readonly correct: boolean;
  readonly checked: boolean;
  readonly locked: boolean;
  readonly onUse: () => void;
}

/**
 * One option on the phone. A locked one keeps its element and stays focusable, so the focus is not
 * lost when the answer is sent or the question closes.
 */
function Choice({ option, multiple, chosen, correct, checked, locked, onUse }: ChoiceProps) {
  const { t } = useTranslation();
  const marksId = useId();
  const marked = chosen || correct;
  const shared = {
    // Named as one text; browsers would put spaces around the hidden colon of the visible label.
    'aria-label': t('live.quiz.option', { letter: option.letter, text: option.text }),
    'aria-describedby': marked ? marksId : undefined,
    'aria-disabled': locked || undefined,
    'data-answer-control': true,
  };
  const marks = marked ? (
    <span id={marksId} className="quiz-option__marks">
      {chosen ? <span className="quiz-mark">{t('live.quiz.yourAnswer')}</span> : null}{' '}
      {correct ? <CorrectMark /> : null}
    </span>
  ) : null;
  const className = chosen ? 'quiz-choice quiz-choice--chosen' : 'quiz-choice';
  if (multiple) {
    return (
      <label className={className}>
        <input type="checkbox" {...shared} checked={checked} onChange={onUse} />
        <OptionLabel option={option} />
        {marks}
      </label>
    );
  }
  // The button lies empty over the whole row: with the marks as its content, its name would not
  // hold its visible text (WCAG 2.5.3).
  return (
    <div className={className}>
      <button type="button" className="quiz-choice__control" {...shared} onClick={onUse} />
      <OptionLabel option={option} />
      {marks}
    </div>
  );
}

export function QuizAudience({
  config,
  phase,
  answer,
  respond,
  sending,
  sentAnswer,
  answerRefused,
  feedback,
  standing = null,
}: AudienceProps) {
  const { t } = useTranslation();
  const questionId = useId();
  // A return to this slide while its answer is on the way keeps the selection.
  const [selected, setSelected] = useState(() => answerIds(sentAnswer));
  const [nothingSelected, setNothingSelected] = useState(false);
  const question = quizQuestion(config);
  const options = letteredOptions(config);
  const multiple = config.multiple === true;
  const locked = phase !== 'open' || answer !== null || sending || answerRefused === true;
  const mine = answerIds(sending ? sentAnswer : answer);
  const revealed = phase === 'results';

  function use({ id }: LetteredOption) {
    if (locked) return;
    if (!multiple) {
      void respond({ optionIds: [id] });
      return;
    }
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
    setNothingSelected(false);
  }

  function submit() {
    if (locked) return;
    // In config order, so the same selection is always the same answer.
    const optionIds = options.filter(({ id }) => selected.has(id)).map(({ id }) => id);
    setNothingSelected(optionIds.length === 0);
    if (optionIds.length > 0) void respond({ optionIds });
  }

  return (
    <>
      <Question text={question} id={questionId} />
      {/* Always mounted, so that the result is announced when it appears. */}
      <div role="status" className="quiz-result">
        {revealed && !sending && !answerRefused ? (
          <Result answered={answer !== null} feedback={feedback} />
        ) : null}
      </div>
      <div className="stage__sheet">
        {/* Outside the status area: a change of only the number of players is not announced. */}
        {revealed && standing ? <OwnStanding standing={standing} /> : null}
        {multiple && phase === 'open' && answer === null && options.length > 0 ? (
          <p>{t('live.quiz.hint')}</p>
        ) : null}
        {options.length > 0 ? (
          <ul
            className="quiz-options"
            role="list"
            aria-labelledby={question ? questionId : undefined}
          >
            {options.map((option) => (
              <li key={option.letter}>
                <Choice
                  option={option}
                  multiple={multiple}
                  chosen={mine.has(option.id)}
                  correct={revealed && option.correct}
                  checked={locked ? mine.has(option.id) : selected.has(option.id)}
                  locked={locked}
                  onUse={() => use(option)}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {sending ? <p>{t('live.quiz.sending')}</p> : null}
        {nothingSelected && !locked ? (
          <p ref={reveal} role="alert" className="form__error quiz-alert">
            {t('live.quiz.selectOne')}
          </p>
        ) : null}
        {multiple && options.length > 0 ? (
          <button
            type="button"
            className="button button--primary quiz-submit"
            aria-disabled={locked || undefined}
            data-answer-control
            onClick={submit}
          >
            {t('live.quiz.submit')}
          </button>
        ) : null}
      </div>
    </>
  );
}

/** Counts and correct options are rendered only after the reveal, so the page never holds them. */
export function QuizBigScreen({ config, phase, results, image, imageRetry = 0 }: BigScreenProps) {
  const { t } = useTranslation();
  const questionId = useId();
  const question = quizQuestion(config);
  const options = letteredOptions(config);
  const shown = quizResults(results);
  const revealed = phase === 'results';
  return (
    <div className="live-slide live-slide--quiz" data-fit>
      <Question text={question} id={questionId} className="live-slide__title" />
      {image ? <BigScreenImage key={image.url} image={image} retry={imageRetry} /> : null}
      {options.length > 0 ? (
        <ul
          className="quiz-options"
          role="list"
          aria-labelledby={question ? questionId : undefined}
        >
          {options.map((option) => (
            <li key={option.letter} className="quiz-option">
              <OptionLabel option={option} />{' '}
              {revealed ? (
                <>
                  <span className="quiz-option__marks">
                    {option.correct ? <CorrectMark /> : null}{' '}
                    <OptionCount count={shown.countFor(option.id)} />
                  </span>
                  <OptionBar option={option} results={shown} />
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="quiz-answered">{t('live.quiz.answered', { n: shown.answered ?? '-' })}</p>
    </div>
  );
}

interface HostOptionsProps {
  readonly config: PresenterProps['config'];
  readonly results: unknown;
  readonly labelledBy?: string;
  readonly label?: string;
  /** A bar per option; the presenter view has the room. */
  readonly bars?: boolean;
}

/** For the host: the correct options and the live counts. */
function HostOptions({ config, results, labelledBy, label, bars = false }: HostOptionsProps) {
  const options = letteredOptions(config);
  const shown = quizResults(results);
  if (options.length === 0) return null;
  return (
    <ul className="quiz-options" role="list" aria-labelledby={labelledBy} aria-label={label}>
      {options.map((option) => (
        <li key={option.letter} className="quiz-option">
          <OptionLabel option={option} />{' '}
          <span className="quiz-option__marks">
            {option.correct ? <CorrectMark /> : null}{' '}
            <OptionCount count={shown.countFor(option.id)} />
          </span>
          {bars ? <OptionBar option={option} results={shown} /> : null}
        </li>
      ))}
    </ul>
  );
}

export function QuizPresenter({ config, results }: PresenterProps) {
  const questionId = useId();
  const question = quizQuestion(config);
  return (
    <>
      <Question text={question} id={questionId} />
      <HostOptions
        bars
        config={config}
        results={results}
        labelledBy={question ? questionId : undefined}
      />
    </>
  );
}

/** The remote shows the question as its title already. */
export function QuizRemote({ config, results }: PresenterProps) {
  return (
    <HostOptions config={config} results={results} label={quizQuestion(config) || undefined} />
  );
}
