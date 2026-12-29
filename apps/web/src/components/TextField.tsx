import { useId, type HTMLInputAutoCompleteAttribute, type Ref } from 'react';

interface TextFieldProps {
  readonly label: string;
  readonly name: string;
  readonly type?: 'text' | 'email';
  readonly autoComplete: HTMLInputAutoCompleteAttribute;
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** The translated error, when the field is invalid. */
  readonly error?: string | undefined;
  /** Changes on every failed submit so the alert is announced again. */
  readonly errorKey?: number;
  readonly inputRef?: Ref<HTMLInputElement>;
  /** Help text under the field, linked with `aria-describedby`. */
  readonly hint?: string;
  readonly required?: boolean;
  /** For secrets and codes: the keyboard must not capitalize, correct or spell-check the value. */
  readonly verbatim?: boolean;
}

export function TextField({
  label,
  name,
  type = 'text',
  autoComplete,
  value,
  onChange,
  error,
  errorKey = 0,
  inputRef,
  hint,
  required = false,
  verbatim = false,
}: TextFieldProps) {
  const inputId = useId();
  const errorId = useId();
  const hintId = useId();
  const describedBy = [error ? errorId : undefined, hint ? hintId : undefined]
    .filter(Boolean)
    .join(' ');
  return (
    <>
      <label htmlFor={inputId}>{label}</label>
      <input
        ref={inputRef}
        id={inputId}
        name={name}
        type={type}
        autoComplete={autoComplete}
        required={required}
        {...(verbatim ? { spellCheck: false, autoCapitalize: 'none', autoCorrect: 'off' } : {})}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy || undefined}
      />
      {hint ? (
        <p id={hintId} className="form__hint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p key={errorKey} id={errorId} role="alert" className="form__error">
          {error}
        </p>
      ) : null}
    </>
  );
}
