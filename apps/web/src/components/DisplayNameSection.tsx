import type { MeResponse, UpdateDisplayNameRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { updateDisplayName } from '../services/auth';
import { endSessionWhenUnauthenticated, mapUnauthenticated } from '../services/session';
import { validateDisplayName } from '../services/validation';
import { FormAlert } from './FormAlert';
import { SubmitButton } from './SubmitButton';
import { TextField } from './TextField';

interface DisplayNameSectionProps {
  readonly displayName: string;
}

export function DisplayNameSection({ displayName }: DisplayNameSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const headingId = useId();
  const [name, setName] = useState(displayName);
  const [saved, setSaved] = useState(false);
  const form = useFormSubmit<'name', UpdateDisplayNameRequest>({
    fieldOrder: ['name'],
    fieldFallbacks: { name: 'authErrors.nameInvalid' },
    rateLimited: 'authErrors.rateLimited',
    validate: () => {
      const result = validateDisplayName(name);
      return result.ok
        ? { ok: true, body: { name: result.value } }
        : { ok: false, fields: { name: result.message } };
    },
    send: async (body) => {
      await updateDisplayName(body);
      // The header reads the session cache: write the new name now, the refetch only reconciles.
      queryClient.setQueryData<MeResponse | null>(QUERY_KEYS.me, (old) =>
        old ? { ...old, user: { ...old.user, displayName: body.name } } : old,
      );
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me });
      setName(body.name);
      setSaved(true);
    },
    mapError: mapUnauthenticated,
    onError: (error) => endSessionWhenUnauthenticated(queryClient, error),
  });
  const nameError = form.errors.fields.name;

  // A new submit empties the status first, including one that fails validation.
  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    setSaved(false);
    form.handleSubmit(event);
  }

  return (
    <section className="account-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('account.displayName.heading')}</h2>
      <form noValidate onSubmit={handleSubmit} className="form">
        <TextField
          label={t('account.displayName.label')}
          name="name"
          autoComplete="nickname"
          value={name}
          onChange={setName}
          error={nameError ? t(nameError) : undefined}
          errorKey={form.failedSubmits}
          inputRef={form.fieldRef('name')}
        />
        <FormAlert
          message={form.errors.form ? t(form.errors.form) : undefined}
          alertKey={form.failedSubmits}
        />
        <SubmitButton
          pending={form.pending}
          label={t('account.displayName.submit')}
          busyLabel={t('account.displayName.submitting')}
        />
        <p role="status" className="form__status">
          {saved ? t('account.displayName.saved') : ''}
        </p>
      </form>
    </section>
  );
}
