import { quizOptions } from '../quiz/quizConfig';

type Config = Readonly<Record<string, unknown>>;

/**
 * Every option as stored, for up to the poll's 8. Without the quiz's `correct`: a saved poll option
 * with that key is refused.
 */
export function pollOptions(config: Config): { id: string; text: string }[] {
  return quizOptions(config).map(({ id, text }) => ({ id, text }));
}
