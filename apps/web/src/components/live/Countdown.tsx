import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LivePhase } from '../../slides/defineSlideLiveViews';

const TICK_MS = 200;
const FIRST_WARNING = 10;
const LAST_WARNING = 5;

interface CountdownProps {
  readonly phase: LivePhase;
  readonly deadline: number | null;
  readonly serverNow: number;
  /** `performance.now()` when the state with `serverNow` arrived; the device clock is not used. */
  readonly receivedAt: number;
  /** Off on the big screen. */
  readonly announce?: boolean;
}

/** The warning that `seconds` has reached: 0, 5, 10 or none. */
function warningFor(seconds: number): number {
  if (seconds === 0) return 0;
  if (seconds <= LAST_WARNING) return LAST_WARNING;
  return seconds <= FIRST_WARNING ? FIRST_WARNING : Infinity;
}

interface Spoken {
  readonly deadline: number | null;
  readonly warning: number;
  readonly message: string;
}

const SILENT: Spoken = { deadline: null, warning: Infinity, message: '' };

/** Stays mounted without a countdown, so its live region exists before the first announcement. */
export function Countdown({
  phase,
  deadline,
  serverNow,
  receivedAt,
  announce = true,
}: CountdownProps) {
  const { t } = useTranslation();
  const end = phase === 'open' ? deadline : null;
  const [now, setNow] = useState(() => performance.now());
  const [spoken, setSpoken] = useState(SILENT);

  useEffect(() => {
    if (end === null) return;
    const tick = () => setNow(performance.now());
    tick();
    const timer = setInterval(tick, TICK_MS);
    return () => clearInterval(timer);
  }, [end, receivedAt]);

  const elapsed = Math.max(0, now - receivedAt);
  const seconds = end === null ? null : Math.max(0, Math.ceil((end - serverNow - elapsed) / 1000));

  const say = (left: number) =>
    left === 0 ? t('live.countdown.timeUp') : t('live.countdown.secondsLeft', { seconds: left });

  if (seconds === null) {
    if (spoken !== SILENT) setSpoken(SILENT);
  } else if (spoken.deadline !== end) {
    const warning = warningFor(seconds);
    setSpoken({ deadline: end, warning, message: warning === Infinity ? '' : say(seconds) });
  } else if (warningFor(seconds) < spoken.warning) {
    const warning = warningFor(seconds);
    setSpoken({ deadline: end, warning, message: say(warning) });
  }

  return (
    <>
      {seconds === null ? null : (
        <div className="live-countdown">
          <p>
            <span>{t('live.countdown.label')}</span>{' '}
            <span>{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}</span>
          </p>
          {seconds === 0 ? <p>{t('live.countdown.timeUp')}</p> : null}
        </div>
      )}
      <p role="status" className="visually-hidden" data-testid="countdown-announcer">
        {announce ? spoken.message : ''}
      </p>
    </>
  );
}
