import { useId, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { passwordLength } from '../services/validation';

interface PasswordFieldProps {
  /** `new` states the length rule and counts; `current` only collects an existing password. */
  readonly mode: 'new' | 'current';
  readonly label: string;
  readonly name: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string | undefined;
  /** Changes on every failed submit so the alert is announced again. */
  readonly errorKey?: number;
  readonly inputRef?: Ref<HTMLInputElement>;
}

export function PasswordField({
  mode,
  label,
  name,
  value,
  onChange,
  error,
  errorKey = 0,
  inputRef,
}: PasswordFieldProps) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const inputId = useId();
  const ruleId = useId();
  const countId = useId();
  const errorId = useId();
  const isNew = mode === 'new';
  const describedBy = [isNew ? ruleId : null, isNew ? countId : null, error ? errorId : null]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <label htmlFor={inputId}>{label}</label>
      <div className="password-field">
        <input
          ref={inputRef}
          id={inputId}
          name={name}
          type={visible ? 'text' : 'password'}
          autoComplete={isNew ? 'new-password' : 'current-password'}
          // Shown as text, a password must not reach a spelling service or be rewritten.
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy || undefined}
        />
        <button
          type="button"
          className="password-field__toggle"
          aria-pressed={visible}
          onClick={() => setVisible((current) => !current)}
        >
          {t('password.show')}
        </button>
      </div>
      {isNew ? (
        <>
          <p id={ruleId} className="form__hint">
            {t('password.rule')}
          </p>
          <p id={countId} className="form__hint">
            {t('password.count', { count: passwordLength(value) })}
          </p>
        </>
      ) : null}
      {error ? (
        <p key={errorKey} id={errorId} role="alert" className="form__error">
          {error}
        </p>
      ) : null}
    </>
  );
}
