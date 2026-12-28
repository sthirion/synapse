import { QUIZ_TIME_LIMIT_MAX_SECONDS, QUIZ_TIME_LIMIT_MIN_SECONDS } from '@synapse/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DEBOUNCE_MS } from '../../services/editorStore';

interface TimeLimitFieldProps {
  /** The limit in the config: always the last valid one. */
  readonly value: number | null;
  readonly issue?: string | undefined;
  readonly onChange: (seconds: number) => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
}

function secondsOf(entry: string): number | null {
  if (!/^\d+$/.test(entry.trim())) return null;
  const seconds = Number(entry);
  return seconds >= QUIZ_TIME_LIMIT_MIN_SECONDS && seconds <= QUIZ_TIME_LIMIT_MAX_SECONDS
    ? seconds
    : null;
}

export function TimeLimitField({ value, issue, onChange, onFocus, onBlur }: TimeLimitFieldProps) {
  const { t } = useTranslation();
  const id = useId();
  /** What the host typed; `null` shows the config. */
  const [entry, setEntry] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  // The limit to keep when the entry turns invalid: "12" on the way to "121" was never chosen.
  const settled = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  function change(next: string) {
    setEntry(next);
    clearTimeout(timer.current);
    const seconds = secondsOf(next);
    if (seconds === null) {
      if (settled.current !== null && settled.current !== value) onChange(settled.current);
      return;
    }
    setRefused(false);
    onChange(seconds);
    // By then the editor has sent it.
    timer.current = setTimeout(() => {
      settled.current = seconds;
    }, DEBOUNCE_MS);
  }

  function blur() {
    clearTimeout(timer.current);
    if (entry !== null) {
      const seconds = secondsOf(entry);
      if (seconds === null) setRefused(true);
      else {
        settled.current = seconds;
        setEntry(null);
      }
    }
    onBlur();
  }

  const describedBy = [refused ? `${id}-error` : null, issue ? `${id}-issue` : null]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="editor-field">
      <label htmlFor={id}>{t('editor.quiz.timeLimit')}</label>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        value={entry ?? String(value ?? '')}
        aria-invalid={refused}
        aria-describedby={describedBy || undefined}
        onChange={(event) => change(event.target.value)}
        onFocus={() => {
          settled.current = value;
          onFocus();
        }}
        onBlur={blur}
      />
      {refused ? (
        <p id={`${id}-error`} role="alert" className="form__error">
          {t('editor.quiz.timeLimitInvalid', {
            min: QUIZ_TIME_LIMIT_MIN_SECONDS,
            max: QUIZ_TIME_LIMIT_MAX_SECONDS,
            n: value,
          })}
        </p>
      ) : null}
      {issue ? (
        <p id={`${id}-issue`} className="editor-field__issue">
          {issue}
        </p>
      ) : null}
    </div>
  );
}
