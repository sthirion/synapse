import { useTranslation } from 'react-i18next';
import { ShareBar } from '../choices/ShareBar';
import { pollResults, type PollViewOption } from './pollConfig';

interface PollRowsProps {
  readonly options: readonly PollViewOption[];
  readonly results: unknown;
  /** The options of my stored vote; only the phone has one. */
  readonly mine?: ReadonlySet<string>;
  readonly labelledBy?: string;
}

/** One result row per option: its text, count and percentage, and a bar. */
export function PollRows({ options, results, mine, labelledBy }: PollRowsProps) {
  const { t } = useTranslation();
  const { answered, countFor } = pollResults(results);
  return (
    <ul className="quiz-options" role="list" aria-labelledby={labelledBy}>
      {options.map((option, index) => {
        const count = countFor(option.id);
        const shared = count !== null && answered !== null ? { count, answered } : null;
        return (
          // A damaged config may repeat or lack ids, and the list never reorders while shown.
          <li key={index} className="quiz-option poll-row">
            <span className="quiz-option__label">
              <bdi>{option.text}</bdi>
            </span>{' '}
            {mine?.has(option.id) ? (
              <span className="quiz-option__marks quiz-mark">{t('live.poll.yourVote')}</span>
            ) : null}{' '}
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
