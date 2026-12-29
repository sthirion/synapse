import { useTranslation } from 'react-i18next';
import { ShareBar } from '../choices/ShareBar';
import { mostVoted, pollResults, type PollViewOption } from './pollConfig';

interface PollRowsProps {
  readonly options: readonly PollViewOption[];
  readonly results: unknown;
  /** The options of my stored vote; only the phone has one. */
  readonly mine?: ReadonlySet<string>;
  readonly labelledBy?: string;
  /** The results are final: the options with the most votes are marked. */
  readonly revealed?: boolean;
}

/** One result row per option: its text, count and percentage, and a bar. */
export function PollRows({ options, results, mine, labelledBy, revealed = false }: PollRowsProps) {
  const { t } = useTranslation();
  const shown = pollResults(results);
  const { answered, countFor } = shown;
  const top = revealed ? mostVoted(options, shown) : null;
  return (
    <ul className="quiz-options" role="list" aria-labelledby={labelledBy}>
      {options.map((option, index) => {
        const count = countFor(option.id);
        const shared = count !== null && answered !== null ? { count, answered } : null;
        return (
          // A damaged config may repeat or lack ids, and the list never reorders while shown.
          <li
            key={index}
            className={
              top?.has(option.id) ? 'quiz-option poll-row poll-row--top' : 'quiz-option poll-row'
            }
          >
            <span className="quiz-option__label">
              <bdi>{option.text}</bdi>
            </span>{' '}
            {mine?.has(option.id) ? (
              <span className="quiz-option__marks quiz-mark">{t('live.poll.yourVote')}</span>
            ) : null}{' '}
            {top?.has(option.id) ? (
              <>
                <span className="poll-row__top">{t('live.poll.mostVotes')}</span>{' '}
              </>
            ) : null}
            <div className="poll-row__side">
              <span className="poll-row__values">
                <span className="poll-row__count">
                  {count === null ? '-' : t('live.poll.number', { n: count })}
                </span>
                {shared ? (
                  <>
                    {' '}
                    <span className="poll-row__percent">
                      {t('live.poll.percent', {
                        // Rounded to whole percent first, halves up.
                        n:
                          shared.answered === 0
                            ? 0
                            : Math.round((shared.count * 100) / shared.answered) / 100,
                      })}
                    </span>
                  </>
                ) : null}
              </span>
              {shared ? <ShareBar {...shared} /> : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
