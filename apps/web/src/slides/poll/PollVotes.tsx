import { useTranslation } from 'react-i18next';
import { pollResults } from './pollConfig';

/** "Votes: {n}": how many participants voted, "-" when that is not known. */
export function PollVotes({ results }: { readonly results: unknown }) {
  const { t } = useTranslation();
  const { answered } = pollResults(results);
  const n = answered === null ? '-' : t('live.poll.number', { n: answered });
  return <p className="quiz-answered">{t('live.poll.votes', { n })}</p>;
}
