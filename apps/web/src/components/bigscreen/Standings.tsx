import type { RankedStandingsView, StaffStandingsEvent } from '@synapse/shared';
import { useTranslation } from 'react-i18next';

interface StandingsProps {
  readonly view: RankedStandingsView;
  /** `null` while no readable entries of this view have arrived. */
  readonly entries: StaffStandingsEvent['entries'] | null;
}

function place(rank: number): string {
  if (rank === 1) return 'standings__entry standings__entry--first';
  if (rank === 2) return 'standings__entry standings__entry--second';
  return 'standings__entry';
}

/** The leaderboard or podium, in the order and with the ranks the server sent. */
export function Standings({ view, entries }: StandingsProps) {
  const { t } = useTranslation();
  return (
    <div className={`standings standings--${view}`}>
      <h2 className="standings__heading">{t(`live.standings.${view}`)}</h2>
      {entries === null || entries.length === 0 ? (
        <p>{t(entries === null ? 'live.standings.waiting' : 'live.standings.empty')}</p>
      ) : (
        <ol className="standings__list" role="list">
          {entries.map(({ rank, nickname, total }, index) => (
            <li key={index} className={place(rank)}>
              <span className="standings__rank">{rank}</span>{' '}
              <bdi className="standings__name">{nickname}</bdi>{' '}
              <span className="standings__total">{t('live.quiz.points', { count: total })}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
