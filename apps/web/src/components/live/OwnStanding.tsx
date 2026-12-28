import type { ParticipantStandingsEvent } from '@synapse/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

function useStandingTexts() {
  const { t } = useTranslation();
  return ({ total, rank, players }: ParticipantStandingsEvent) => ({
    total: t('live.standing.total', { count: total }),
    rank: t('live.standing.rank', { rank, players }),
  });
}

/** My total and rank, as visible text. */
export function OwnStanding({ standing }: { readonly standing: ParticipantStandingsEvent }) {
  const texts = useStandingTexts()(standing);
  return (
    <div className="own-standing">
      <p>{texts.total}</p>
      <p>{texts.rank}</p>
    </div>
  );
}

interface StandingAnnouncerProps {
  readonly slideId: string | null;
  readonly standing: ParticipantStandingsEvent | null;
}

/**
 * Announces my standing when it first arrives on a slide and when its total or rank changes. It
 * holds the last announcement, so that a change of only the number of players says nothing. The
 * slide is part of it: a move to the next revealed slide can render together with its standing.
 */
export function StandingAnnouncer({ slideId, standing }: StandingAnnouncerProps) {
  const { t } = useTranslation();
  const textsOf = useStandingTexts();
  const [announced, setAnnounced] = useState({ slideId, standing });
  if (
    slideId !== announced.slideId ||
    standing?.total !== announced.standing?.total ||
    standing?.rank !== announced.standing?.rank
  ) {
    setAnnounced({ slideId, standing });
  }
  return (
    <p role="status" className="visually-hidden" data-testid="standing-announcer">
      {/* Keyed by slide, so that the same text is inserted anew; the live region stays. */}
      {announced.standing ? (
        <span key={announced.slideId}>
          {t('live.standing.announcement', textsOf(announced.standing))}
        </span>
      ) : null}
    </p>
  );
}
