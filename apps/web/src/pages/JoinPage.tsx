import { useId, useRef, useState, type SubmitEvent } from 'react';
import { joinCodeSchema } from '@synapse/shared';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { Stage } from '../components/live/Stage';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

interface JoinFormProps {
  readonly initialCode: string;
}

function JoinForm({ initialCode }: JoinFormProps) {
  const { t } = useTranslation();
  const [code, setCode] = useState(initialCode);
  // Counts failed submits; it keys the alert so assistive technology announces every failure.
  const [failedSubmits, setFailedSubmits] = useState(0);
  const [hasError, setHasError] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const errorId = useId();
  const navigate = useNavigate();

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = joinCodeSchema.safeParse(code);
    if (parsed.success) {
      void navigate(`/j/${parsed.data}`);
      return;
    }
    setHasError(true);
    setFailedSubmits((count) => count + 1);
    inputRef.current?.focus();
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="form">
      <label htmlFor={inputId}>{t('join.codeLabel')}</label>
      <input
        ref={inputRef}
        id={inputId}
        name="code"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        aria-invalid={hasError ? 'true' : undefined}
        aria-describedby={hasError ? errorId : undefined}
      />
      {hasError ? (
        <p key={failedSubmits} id={errorId} role="alert" className="form__error">
          {t('join.codeError')}
        </p>
      ) : null}
      <button type="submit" className="button button--primary">
        {t('join.submit')}
      </button>
    </form>
  );
}

export function JoinPage() {
  const { t } = useTranslation();
  const { code } = useParams();
  useDocumentTitle(t('join.title'));
  return (
    <Stage art>
      <h1>{t('join.heading')}</h1>
      <JoinForm key={code ?? ''} initialCode={code ?? ''} />
    </Stage>
  );
}
