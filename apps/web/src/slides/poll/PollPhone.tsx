import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { answerIds } from '../choices/choiceValues';
import type { AudienceProps } from '../defineSlideLiveViews';
import { quizQuestion } from '../quiz/quizConfig';
import { shownPollOptions, type PollViewOption } from './pollConfig';
import { PollRows } from './PollRows';
import { PollVotes } from './PollVotes';

const sameIds = (first: ReadonlySet<string>, second: ReadonlySet<string>) =>
  first.size === second.size && [...first].every((id) => second.has(id));

/** Reports that the element is about to be removed while it, or a child, has the focus. */
function useFocusLoss(ref: RefObject<HTMLElement | null>, onLost: () => void): void {
  const report = useRef(onLost);
  useLayoutEffect(() => {
    report.current = onLost;
  });
  useLayoutEffect(() => {
    const node = ref.current;
    // Runs before the node leaves the page, while the focus is still where it was.
    return () => {
      if (node?.contains(document.activeElement)) report.current();
    };
  }, [ref]);
}

interface OptionsGroupProps {
  readonly target: RefObject<HTMLDivElement | null>;
  readonly labelledBy?: string;
  readonly onFocusLost: () => void;
  readonly children: ReactNode;
}

function OptionsGroup({ target, labelledBy, onFocusLost, children }: OptionsGroupProps) {
  useFocusLoss(target, onFocusLost);
  return (
    <div
      ref={target}
      className="poll-options"
      role="group"
      aria-labelledby={labelledBy}
      tabIndex={-1}
    >
      {children}
    </div>
  );
}

interface VoteButtonProps {
  readonly label: string;
  readonly disabled: boolean;
  readonly onVote: () => void;
  readonly onFocusLost: () => void;
}

function VoteButton({ label, disabled, onVote, onFocusLost }: VoteButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  useFocusLoss(ref, onFocusLost);
  return (
    <button
      ref={ref}
      type="button"
      className="button button--primary quiz-submit"
      // Stays focusable, so the focus is not lost when the vote is sent.
      aria-disabled={disabled || undefined}
      data-answer-control
      onClick={onVote}
    >
      {label}
    </button>
  );
}

interface ChoiceProps {
  readonly option: PollViewOption;
  readonly selected: boolean;
  readonly stored: boolean;
  readonly locked: boolean;
  readonly onUse: () => void;
}

function Choice({ option, selected, stored, locked, onUse }: ChoiceProps) {
  const { t } = useTranslation();
  const textId = useId();
  const markId = useId();
  return (
    <button
      type="button"
      className="quiz-option poll-choice"
      aria-pressed={selected}
      // The name holds all the visible text, the mark included (WCAG 2.5.3).
      aria-labelledby={stored ? `${textId} ${markId}` : textId}
      aria-disabled={locked || undefined}
      data-answer-control
      onClick={onUse}
    >
      <svg className="poll-choice__check" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="4" />
        {selected ? <path d="M6 13l4 4 8-9" /> : null}
      </svg>
      <span id={textId} className="quiz-option__label">
        <bdi>{option.text}</bdi>
      </span>{' '}
      {stored ? (
        <span id={markId} className="quiz-option__marks quiz-mark">
          {t('live.poll.yourVote')}
        </span>
      ) : null}
    </button>
  );
}

export function PollAudience({
  config,
  phase,
  results,
  answer,
  respond,
  sending,
  sentAnswer,
  answerFailed = false,
}: AudienceProps) {
  const { t } = useTranslation();
  const questionId = useId();
  const question = quizQuestion(config);
  const options = shownPollOptions(config);
  const multiple = config.multiple === true;
  const open = phase === 'open';
  const locked = !open || sending;
  const stored = answerIds(answer);
  const sent = answerIds(sentAnswer);
  // A selection of several options that differs from the stored vote; `null` follows that vote.
  const [draft, setDraft] = useState<ReadonlySet<string> | null>(() =>
    sending && multiple ? sent : null,
  );
  if (draft && (!open || sameIds(draft, stored))) setDraft(null);

  let selected = stored;
  if (open && sending) selected = sent;
  else if (open && multiple) selected = draft ?? stored;

  // In config order, so the same selection is always the same answer.
  const chosen = options.filter(({ id }) => selected.has(id)).map(({ id }) => id);
  // After a failure the stored vote may be sent again.
  const submittable =
    !locked && chosen.length > 0 && (answerFailed || !sameIds(new Set(chosen), stored));

  function use({ id }: PollViewOption) {
    if (locked) return;
    if (!multiple) {
      if (answerFailed || !stored.has(id)) void respond({ optionIds: [id] });
      return;
    }
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setDraft(next);
  }

  const target = useRef<HTMLDivElement>(null);
  const focusLost = useRef(false);
  const onFocusLost = () => {
    focusLost.current = true;
  };
  // Voting closed or the results show: the focus goes to what took the control's place.
  useLayoutEffect(() => {
    if (!focusLost.current) return;
    focusLost.current = false;
    target.current?.focus();
  });

  const labelledBy = question ? questionId : undefined;
  return (
    <>
      {question ? (
        <h2 id={questionId} className="quiz-question">
          <bdi>{question}</bdi>
        </h2>
      ) : null}
      <div className="stage__sheet">
        {phase === 'results' ? (
          <div ref={target} role="group" aria-labelledby={labelledBy} tabIndex={-1}>
            {options.length > 0 ? (
              <PollRows
                options={options}
                results={results}
                mine={stored}
                labelledBy={labelledBy}
                revealed
              />
            ) : null}
            <PollVotes results={results} />
          </div>
        ) : (
          <>
            {multiple && open && options.length > 0 ? <p>{t('live.poll.hint')}</p> : null}
            {options.length > 0 ? (
              <OptionsGroup target={target} labelledBy={labelledBy} onFocusLost={onFocusLost}>
                {options.map((option, index) => (
                  <Choice
                    // A damaged config may repeat or lack ids, and the list never reorders.
                    key={index}
                    option={option}
                    selected={selected.has(option.id)}
                    stored={stored.has(option.id)}
                    locked={locked}
                    onUse={() => use(option)}
                  />
                ))}
              </OptionsGroup>
            ) : null}
            {sending ? <p>{t('live.quiz.sending')}</p> : null}
            {multiple && open && options.length > 0 ? (
              <VoteButton
                label={t(answer === null ? 'live.poll.vote' : 'live.poll.change')}
                disabled={!submittable}
                onVote={() => {
                  if (submittable) void respond({ optionIds: chosen });
                }}
                onFocusLost={onFocusLost}
              />
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
