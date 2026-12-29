import { countOf, recordOf } from '../choices/choiceValues';
import { quizOptions } from '../quiz/quizConfig';

type Config = Readonly<Record<string, unknown>>;

export interface PollViewOption {
  readonly id: string;
  readonly text: string;
}

/**
 * Every option as stored, for up to the poll's 8. Without the quiz's `correct`: a saved poll option
 * with that key is refused.
 */
export function pollOptions(config: Config): { id: string; text: string }[] {
  return quizOptions(config).map(({ id, text }) => ({ id, text }));
}

/** The options a live view shows, in config order; one with a blank text is left out. */
export function shownPollOptions(config: Config): PollViewOption[] {
  return pollOptions(config).flatMap(({ id, text }) => {
    const shown = text.trim();
    return shown === '' ? [] : [{ id, text: shown }];
  });
}

export interface PollShownResults {
  readonly answered: number | null;
  readonly countFor: (optionId: string) => number | null;
}

/** Unlike the quiz, a count shows without `answered`; only its percentage and bar need that. */
export function pollResults(results: unknown): PollShownResults {
  const { answered, counts } = recordOf(results);
  return {
    answered: countOf(answered),
    countFor: (optionId) => countOf(recordOf(counts)[optionId]),
  };
}

/** The options with the most votes: several when they tie, none without a vote. */
export function mostVoted(
  options: readonly PollViewOption[],
  { countFor }: PollShownResults,
): ReadonlySet<string> {
  const most = Math.max(0, ...options.map(({ id }) => countFor(id) ?? 0));
  return new Set(
    most === 0 ? [] : options.flatMap(({ id }) => (countFor(id) === most ? [id] : [])),
  );
}
