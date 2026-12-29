import { useRef, useState, type RefCallback, type SubmitEvent } from 'react';
import { ApiRequestError } from '../services/api';
import type { MessageKey } from '../services/validation';

export type FieldMessages<Field extends string> = Partial<Record<Field, MessageKey>>;

export interface FormErrors<Field extends string> {
  readonly fields: FieldMessages<Field>;
  readonly form?: MessageKey;
}

export type Validation<Field extends string, Body> =
  | { readonly ok: true; readonly body: Body }
  | { readonly ok: false; readonly fields: FieldMessages<Field> };

export interface FormSubmitOptions<Field extends string, Body> {
  /** Field names in visual order; focus goes to the first one with an error. */
  readonly fieldOrder: readonly Field[];
  /** Message for a `validation_failed` detail that names a field. */
  readonly fieldFallbacks: FieldMessages<Field>;
  /** Message for `429`. */
  readonly rateLimited: MessageKey;
  readonly validate: () => Validation<Field, Body>;
  /** Sends the request and runs the success follow-up. A thrown error becomes a form error. */
  readonly send: (body: Body) => Promise<void>;
  /** Form specific mapping; return `undefined` to use the shared mapping. */
  readonly mapError?: (error: ApiRequestError) => FormErrors<Field> | undefined;
  /** Side effects of a failed request (clear a field, remember the submitted body); runs before the mapping. */
  readonly onError?: (error: ApiRequestError, body: Body) => void;
}

/** Maps an API failure to messages: `429`, `validation_failed` paths, then a generic message. */
function mapSharedError<Field extends string>(
  error: unknown,
  options: Pick<FormSubmitOptions<Field, unknown>, 'fieldFallbacks' | 'rateLimited'>,
): FormErrors<Field> {
  if (error instanceof ApiRequestError) {
    if (error.status === 429 || error.code === 'rate_limited') {
      return { fields: {}, form: options.rateLimited };
    }
    if (error.code === 'validation_failed') {
      const fields: FieldMessages<Field> = {};
      for (const detail of error.details ?? []) {
        const message = Object.hasOwn(options.fieldFallbacks, detail.path)
          ? options.fieldFallbacks[detail.path as Field]
          : undefined;
        if (message) fields[detail.path as Field] = message;
      }
      if (Object.keys(fields).length > 0) return { fields };
      return { fields: {}, form: 'authErrors.checkDetails' };
    }
  }
  return { fields: {}, form: 'authErrors.generic' };
}

const NO_ERRORS = { fields: {} } as const;

/** Validation, one request at a time, API error mapping and focus handling for the auth forms. */
export function useFormSubmit<Field extends string, Body>(options: FormSubmitOptions<Field, Body>) {
  const [errors, setErrors] = useState<FormErrors<Field>>(NO_ERRORS);
  // Counts failed submits; it keys the alerts so assistive technology announces every failure.
  const [failedSubmits, setFailedSubmits] = useState(0);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const fieldElements = useRef<Partial<Record<Field, HTMLInputElement | null>>>({});
  // An invalid field that the failure itself brings on screen is focused once it is there.
  const awaitedFocus = useRef<Field | undefined>(undefined);

  function fail(next: FormErrors<Field>) {
    setErrors(next);
    setFailedSubmits((count) => count + 1);
    const firstInvalid = options.fieldOrder.find((name) => next.fields[name]);
    const element = firstInvalid ? fieldElements.current[firstInvalid] : undefined;
    element?.focus();
    awaitedFocus.current = element ? undefined : firstInvalid;
  }

  async function submit() {
    if (inFlight.current) return;
    const result = options.validate();
    if (!result.ok) {
      fail({ fields: result.fields });
      return;
    }
    inFlight.current = true;
    setPending(true);
    setErrors(NO_ERRORS);
    try {
      await options.send(result.body);
    } catch (error) {
      if (error instanceof ApiRequestError) options.onError?.(error, result.body);
      const mapped = error instanceof ApiRequestError ? options.mapError?.(error) : undefined;
      fail(mapped ?? mapSharedError(error, options));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit();
  }

  function fieldRef(name: Field): RefCallback<HTMLInputElement> {
    return (element) => {
      fieldElements.current[name] = element;
      if (element && awaitedFocus.current === name) {
        awaitedFocus.current = undefined;
        element.focus();
      }
    };
  }

  return { errors, failedSubmits, pending, submit, handleSubmit, fieldRef };
}
