import type { DisplayParticipantsEvent, HostParticipantsEvent } from '@synapse/shared';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useFit } from '../../hooks/useFit';
import { JoinArea } from './JoinArea';

export const MAX_NAMES = 40;

type Participants = HostParticipantsEvent | DisplayParticipantsEvent;

/** The server sends the oldest first and, to a host, removed people too. */
function newestActive(participants: Participants): string[] {
  const list: readonly { readonly nickname: string; readonly status?: string }[] =
    participants.list;
  return list
    .filter((person) => person.status !== 'removed')
    .map((person) => person.nickname)
    .reverse();
}

function Joined({ participants }: { readonly participants: Participants }) {
  const { t } = useTranslation();
  if (participants.count === 0) return <p>{t('bigScreen.waiting')}</p>;
  const names = newestActive(participants);
  const hidden = names.length - MAX_NAMES;
  return (
    <>
      <p>{t('bigScreen.participants', { count: participants.count })}</p>
      <ul className="bigscreen__names">
        {names.slice(0, MAX_NAMES).map((name) => (
          // Nicknames are unique within a session.
          <li key={name}>
            <bdi>{name}</bdi>
          </li>
        ))}
      </ul>
      {hidden > 0 ? <p>{t('bigScreen.more', { n: hidden })}</p> : null}
    </>
  );
}

interface LobbyProps {
  readonly title: string;
  /** `null` when the join banner is hidden. */
  readonly code: string | null;
  readonly locked: boolean;
  readonly participants: Participants | null;
}

export function Lobby({ title, code, locked, participants }: LobbyProps) {
  const ref = useRef<HTMLDivElement>(null);
  useFit(ref);
  return (
    <div className="bigscreen__lobby" ref={ref}>
      <h1 className="bigscreen__title" data-fit>
        <bdi>{title}</bdi>
      </h1>
      <div className="bigscreen__columns" data-fit>
        {code === null ? null : <JoinArea code={code} locked={locked} />}
        <div className="bigscreen__people" data-fit>
          {participants ? <Joined participants={participants} /> : null}
        </div>
      </div>
    </div>
  );
}
