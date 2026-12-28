/**
 * Reads of a `quiz` config that tolerate a missing question, options that are not a list and
 * entries that are not objects: views receive configs as they come.
 */
type Config = Readonly<Record<string, unknown>>;

export interface ShownOption {
  readonly id: string;
  readonly text: string;
  readonly correct: boolean;
}

const stringOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The options as stored, texts untrimmed, so that the editor keeps what was typed. */
export function quizOptions(config: Config): ShownOption[] {
  if (!Array.isArray(config.options)) return [];
  return (config.options as unknown[]).flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { id, text, correct } = entry as Record<string, unknown>;
    return [{ id: stringOf(id), text: stringOf(text), correct: correct === true }];
  });
}

export function quizQuestion(config: Config): string {
  return stringOf(config.title).trim();
}

export const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
export type OptionLetter = (typeof OPTION_LETTERS)[number];

export interface LetteredOption extends ShownOption {
  readonly letter: OptionLetter;
}

const recordOf = (value: unknown): Config =>
  typeof value === 'object' && value !== null ? (value as Config) : {};

/** The options a live view shows. The letter follows the position in the config. */
export function letteredOptions(config: Config): LetteredOption[] {
  const list = Array.isArray(config.options) ? (config.options as unknown[]) : [];
  return OPTION_LETTERS.flatMap((letter, index) => {
    const { id, text, correct } = recordOf(list[index]);
    const shown = stringOf(text).trim();
    if (shown === '') return [];
    return [{ letter, id: stringOf(id), text: shown, correct: correct === true }];
  });
}

/** The option ids of an answer; none when it cannot be read. */
export function answerIds(answer: unknown): ReadonlySet<string> {
  const { optionIds } = recordOf(answer);
  if (!Array.isArray(optionIds)) return new Set();
  return new Set((optionIds as unknown[]).filter((id) => typeof id === 'string'));
}

const countOf = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

export interface ShownResults {
  readonly answered: number | null;
  readonly countFor: (optionId: string) => number | null;
}

export function quizResults(results: unknown): ShownResults {
  const { answered, counts } = recordOf(results);
  const total = countOf(answered);
  return {
    answered: total,
    countFor: (optionId) => (total === null ? null : countOf(recordOf(counts)[optionId])),
  };
}

export function quizFeedback(feedback: unknown): { correct: boolean; points: number } | null {
  const { correct, points } = recordOf(feedback);
  const value = countOf(points);
  return typeof correct === 'boolean' && value !== null ? { correct, points: value } : null;
}
