import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { LetteredOption, OptionLetter, ShownResults } from './quizConfig';

const SHAPES: Record<OptionLetter, { readonly name: string; readonly shape: ReactNode }> = {
  A: { name: 'circle', shape: <circle cx="12" cy="12" r="10" /> },
  B: { name: 'triangle', shape: <polygon points="12,2 23,21 1,21" /> },
  C: { name: 'square', shape: <rect x="3" y="3" width="18" height="18" /> },
  D: { name: 'diamond', shape: <polygon points="12,1 23,12 12,23 1,12" /> },
  E: {
    name: 'star',
    shape: <polygon points="12,1 15,9 23,9 17,14 19,22 12,17 5,22 7,14 1,9 9,9" />,
  },
  F: { name: 'hexagon', shape: <polygon points="7,3 17,3 23,12 17,21 7,21 1,12" /> },
};

/** The shape and the "A: text" of an option. */
export function OptionLabel({ option }: { readonly option: LetteredOption }) {
  const { name, shape } = SHAPES[option.letter];
  return (
    <>
      <svg className="quiz-shape" data-shape={name} viewBox="0 0 24 24" aria-hidden="true">
        {shape}
      </svg>
      <span className="quiz-option__label">
        <span className="quiz-option__letter">{option.letter}</span>
        <span className="visually-hidden">:</span> <bdi>{option.text}</bdi>
      </span>
    </>
  );
}

export function CorrectMark() {
  const { t } = useTranslation();
  return (
    <span className="quiz-mark">
      <svg className="quiz-mark__icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 13l6 6L21 5" />
      </svg>
      {t('live.quiz.correct')}
    </span>
  );
}

export function OptionCount({ count }: { readonly count: number | null }) {
  const { t } = useTranslation();
  return <span className="quiz-option__count">{t('live.quiz.chosen', { n: count ?? '-' })}</span>;
}

/** Without a bar when the count or the number of answers is not known. */
export function OptionBar({
  option,
  results,
}: {
  readonly option: LetteredOption;
  readonly results: ShownResults;
}) {
  const count = results.countFor(option.id);
  if (count === null || results.answered === null) return null;
  const share = results.answered === 0 ? 0 : Math.min(count / results.answered, 1);
  return (
    <svg className="quiz-bar" aria-hidden="true">
      <rect className="quiz-bar__fill" width={`${share * 100}%`} height="100%" />
    </svg>
  );
}
