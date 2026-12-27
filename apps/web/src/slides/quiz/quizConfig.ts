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
