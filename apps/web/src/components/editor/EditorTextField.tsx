import { codePointLength } from '@synapse/shared';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

interface EditorTextFieldProps {
  readonly label: string;
  readonly value: string;
  readonly max: number;
  /** Counted after trimming, as the server does for alt text. */
  readonly trimmed?: boolean;
  readonly tooLong: string;
  readonly multiline?: boolean;
  readonly hint?: string | undefined;
  readonly issue?: string | undefined;
  readonly onChange: (value: string) => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
}

export function EditorTextField({
  label,
  value,
  max,
  trimmed = false,
  tooLong,
  multiline = false,
  hint,
  issue,
  onChange,
  onFocus,
  onBlur,
}: EditorTextFieldProps) {
  const { t } = useTranslation();
  const id = useId();
  const used = codePointLength(trimmed ? value.trim() : value);
  const over = used > max;
  const describedBy = [
    hint ? `${id}-hint` : null,
    `${id}-count`,
    over ? `${id}-error` : null,
    issue ? `${id}-issue` : null,
  ]
    .filter(Boolean)
    .join(' ');
  const control = {
    id,
    value,
    'aria-describedby': describedBy,
    'aria-invalid': over,
    onFocus,
    onBlur,
  };
  return (
    <div className="editor-field">
      <label htmlFor={id}>{label}</label>
      {hint ? (
        <p id={`${id}-hint`} className="editor-field__hint">
          {hint}
        </p>
      ) : null}
      {multiline ? (
        <textarea {...control} rows={5} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input {...control} type="text" onChange={(event) => onChange(event.target.value)} />
      )}
      <p id={`${id}-count`} className="editor-field__count">
        {t('editor.field.count', { used, max })}
      </p>
      {over ? (
        <p id={`${id}-error`} role="alert" className="form__error">
          {tooLong}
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
