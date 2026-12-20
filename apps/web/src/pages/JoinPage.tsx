import { useId, useRef, useState, type SubmitEvent } from 'react';
import { useParams } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

const JOIN_CODE_PATTERN = /^[0-9]{6}$/;
const JOIN_CODE_ERROR = 'Enter the 6-digit session code.';

interface JoinFormProps {
  readonly initialCode: string;
}

function JoinForm({ initialCode }: JoinFormProps) {
  const [code, setCode] = useState(initialCode);
  // Counts failed submits; it keys the alert so assistive technology announces every failure.
  const [failedSubmits, setFailedSubmits] = useState(0);
  const [hasError, setHasError] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const errorId = useId();

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (JOIN_CODE_PATTERN.test(code.trim())) {
      setHasError(false);
      return;
    }
    setHasError(true);
    setFailedSubmits((count) => count + 1);
    inputRef.current?.focus();
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="form">
      <label htmlFor={inputId}>Session code</label>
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
          {JOIN_CODE_ERROR}
        </p>
      ) : null}
      <button type="submit" className="button button--primary">
        Join
      </button>
    </form>
  );
}

export function JoinPage() {
  const { code } = useParams();
  useDocumentTitle('Join a session - Synapse');
  return (
    <>
      <h1>Join a session</h1>
      <JoinForm key={code ?? ''} initialCode={code ?? ''} />
    </>
  );
}
