import type { CreateWorkspaceRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { FormAlert } from '../components/FormAlert';
import { SubmitButton } from '../components/SubmitButton';
import { TextField } from '../components/TextField';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { endSessionWhenUnauthenticated, mapUnauthenticated } from '../services/session';
import { validateWorkspaceName } from '../services/validation';
import { createWorkspace } from '../services/workspaces';

/** Rendered inside `RequireAuth`: a signed-in host creates an organization workspace. */
export function CreateWorkspacePage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  useDocumentTitle(t('createWorkspace.title'));
  const form = useFormSubmit<'name', CreateWorkspaceRequest>({
    fieldOrder: ['name'],
    fieldFallbacks: { name: 'workspace.nameInvalid' },
    rateLimited: 'createWorkspace.rateLimited',
    validate: () => {
      const result = validateWorkspaceName(name);
      return result.ok
        ? { ok: true, body: { name: result.value } }
        : { ok: false, fields: { name: result.message } };
    },
    send: async (body) => {
      const { workspace } = await createWorkspace(body);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
      await navigate(`/w/${workspace.id}`);
    },
    mapError: mapUnauthenticated,
    onError: (error) => endSessionWhenUnauthenticated(queryClient, error),
  });
  const nameError = form.errors.fields.name;

  return (
    <>
      <h1>{t('createWorkspace.heading')}</h1>
      <form noValidate onSubmit={form.handleSubmit} className="form">
        <TextField
          label={t('createWorkspace.nameLabel')}
          name="name"
          autoComplete="off"
          value={name}
          onChange={setName}
          hint={t('workspace.nameHint')}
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
          label={t('createWorkspace.submit')}
          busyLabel={t('createWorkspace.submitting')}
        />
      </form>
    </>
  );
}
