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
}: TextFieldProps) {
  const inputId = useId();
  const errorId = useId();
  return (
    <>
      <label htmlFor={inputId}>{label}</label>
      <input
        ref={inputRef}
        id={inputId}
        name={name}
        type={type}
        autoComplete={autoComplete}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? errorId : undefined}
      />
      {error ? (
        <p key={errorKey} id={errorId} role="alert" className="form__error">
          {error}
        </p>
      ) : null}
    </>
  );
}
