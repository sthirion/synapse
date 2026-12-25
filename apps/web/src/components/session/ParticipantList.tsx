import type { ControlCommand, HostParticipantsEvent } from '@synapse/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LiveOutcome } from '../../hooks/useLiveSession';

type Participant = HostParticipantsEvent['list'][number];

interface Intent {
  readonly status: Participant['status'];
  /** Whose "Remove" button gets the focus; `null` for the list heading. */
  readonly focusId: string | null;
}

interface ParticipantListProps {
  /** `null` until the list arrives. */
  readonly participants: HostParticipantsEvent | null;
  readonly send: (command: ControlCommand) => Promise<LiveOutcome | null>;
}

export function ParticipantList({ participants, send }: ParticipantListProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const intents = useRef(new Map<string, Intent>());
  const [status, setStatus] = useState({ count: 0, text: '' });

  const list = participants?.list ?? [];
  const active = list.filter((person) => person.status === 'active');
  const removed = list.filter((person) => person.status === 'removed');

  // The status and the focus wait for the list, which may arrive before or after the ack.
  useEffect(() => {
    for (const [id, intent] of intents.current) {
      const person = participants?.list.find((item) => item.id === id);
      if (person?.status !== intent.status) continue;
      intents.current.delete(id);
      const text = t(
        intent.status === 'removed'
          ? 'sessions.participants.wasRemoved'
          : 'sessions.participants.wasRestored',
        { nickname: person.nickname },
      );
      setStatus((current) => ({ count: current.count + 1, text }));
      // Only when the pressed button took the focus with it.
      if (document.activeElement !== document.body) continue;
      const next = sectionRef.current?.querySelector<HTMLElement>(
        `[data-participant="${intent.focusId}"]`,
      );
      (next ?? headingRef.current)?.focus();
    }
  }, [participants, t]);

  async function change(id: string, intent: Intent) {
    intents.current.set(id, intent);
    const command = intent.status === 'removed' ? 'removeParticipant' : 'restoreParticipant';
    const outcome = await send({ cmd: command, participantId: id });
    if (outcome && !outcome.ok) intents.current.delete(id);
  }

  return (
    <section ref={sectionRef} aria-labelledby={headingId} className="participants">
      <h2 id={headingId} ref={headingRef} tabIndex={-1}>
        {t('sessions.participants.heading')}
      </h2>
      <p role="status" className="visually-hidden">
        <span key={status.count}>{status.text}</span>
      </p>
      {participants && active.length === 0 ? (
        <p>
          {t(removed.length > 0 ? 'sessions.participants.noActive' : 'sessions.participants.none')}
        </p>
      ) : null}
      <ul className="participants__list">
        {active.map((person, index) => (
          <li key={person.id} className="participants__item">
            <bdi>{person.nickname}</bdi>
            <button
              type="button"
              className="button button--secondary"
              data-participant={person.id}
              aria-label={t('sessions.participants.removeLabel', { nickname: person.nickname })}
              onClick={() =>
                void change(person.id, {
                  status: 'removed',
                  focusId: active[index + 1]?.id ?? null,
                })
              }
            >
              {t('sessions.participants.remove')}
            </button>
          </li>
        ))}
      </ul>
      {removed.length > 0 ? (
        <>
          <h3>{t('sessions.participants.removed', { n: removed.length })}</h3>
          <ul className="participants__list">
            {removed.map((person) => (
              <li key={person.id} className="participants__item">
                <bdi>{person.nickname}</bdi>
                <button
                  type="button"
                  className="button button--secondary"
                  aria-label={t('sessions.participants.restoreLabel', {
                    nickname: person.nickname,
                  })}
                  onClick={() => void change(person.id, { status: 'active', focusId: person.id })}
                >
                  {t('sessions.participants.restore')}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
