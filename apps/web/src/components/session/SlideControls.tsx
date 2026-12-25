import type { ControlCommand, HostStateView } from '@synapse/shared';
import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import type { CommandError } from '../../hooks/useHostCommands';

export type Send = (command: ControlCommand) => void;

interface ControlButtonProps {
  readonly label: string;
  /** `aria-disabled`, so the button keeps the focus; a press then sends nothing. */
  readonly disabled?: boolean;
  readonly primary?: boolean;
  readonly onClick: () => void;
  readonly ref?: Ref<HTMLButtonElement> | undefined;
}

export function ControlButton({
  label,
  disabled = false,
  primary = false,
  onClick,
  ref,
}: ControlButtonProps) {
  return (
    <button
      ref={ref}
      type="button"
      className={`button ${primary ? 'button--primary' : 'button--secondary'} host-control`}
      aria-disabled={disabled ? 'true' : undefined}
      onClick={() => {
        if (!disabled) onClick();
      }}
    >
      {label}
    </button>
  );
}

interface ControlsProps {
  readonly state: HostStateView;
  readonly send: Send;
}

/** "Start" in the lobby, then "Previous" and "Next"; `nextFirst` is the remote's order. */
export function MoveControls({
  state,
  send,
  nextFirst = false,
  nextRef,
}: ControlsProps & {
  readonly nextFirst?: boolean;
  readonly nextRef?: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation();
  if (state.status === 'lobby') {
    return (
      <div className="host-controls">
        <ControlButton
          label={t('sessions.host.start')}
          primary
          onClick={() => send({ cmd: 'start' })}
        />
      </div>
    );
  }
  const previous = (
    <ControlButton
      key="prev"
      label={t('sessions.host.previous')}
      disabled={state.slideIndex === 0}
      onClick={() => send({ cmd: 'prev' })}
    />
  );
  const next = (
    <ControlButton
      key="next"
      ref={nextRef}
      label={t('sessions.host.next')}
      primary
      disabled={state.slideIndex >= state.slideCount - 1}
      onClick={() => send({ cmd: 'next' })}
    />
  );
  return <div className="host-controls">{nextFirst ? [next, previous] : [previous, next]}</div>;
}

export function AnswerControls({ state, send }: ControlsProps) {
  const { t } = useTranslation();
  return (
    <div className="host-controls">
      <ControlButton
        label={t('sessions.host.closeAnswers')}
        disabled={state.phase !== 'open'}
        onClick={() => send({ cmd: 'closeAnswers' })}
      />
      <ControlButton
        label={t('sessions.host.revealResults')}
        disabled={state.phase !== 'open' && state.phase !== 'closed'}
        onClick={() => send({ cmd: 'revealResults' })}
      />
    </div>
  );
}

export function CommandAlert({ error }: { readonly error: CommandError | null }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="form__error">
      {error ? <p key={error.key}>{t(error.message)}</p> : null}
    </div>
  );
}
