import type { RenameWorkspaceRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useFormSubmit } from '../hooks/useFormSubmit';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { endSessionWhenUnauthenticated } from '../services/session';
import { validateWorkspaceName } from '../services/validation';
import { mapWorkspaceAccessError, renameWorkspace } from '../services/workspaces';
import { FormAlert } from './FormAlert';
import { SubmitButton } from './SubmitButton';
import { TextField } from './TextField';

interface WorkspaceRenameFormProps {
  /** Announces the result in the page's status region. */
  readonly onRenamed: () => void;
}

export function WorkspaceRenameForm({ onRenamed }: WorkspaceRenameFormProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const headingId = useId();
  const [name, setName] = useState(workspace.name);
  const form = useFormSubmit<'name', RenameWorkspaceRequest>({
    fieldOrder: ['name'],
    fieldFallbacks: { name: 'workspace.nameInvalid' },
    rateLimited: 'authErrors.rateLimited',
    validate: () => {
      const result = validateWorkspaceName(name);
      return result.ok
        ? { ok: true, body: { name: result.value } }
        : { ok: false, fields: { name: result.message } };
    },
    send: async (body) => {
      const response = await renameWorkspace(workspace.id, body);
      queryClient.setQueryData(QUERY_KEYS.workspace(workspace.id), response);
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
      setName(response.workspace.name);
      onRenamed();
    },
    mapError: mapWorkspaceAccessError,
    onError: (error) => {
      endSessionWhenUnauthenticated(queryClient, error);
      access.report(error);
    },
  });
  const nameError = form.errors.fields.name;

  return (
    <section className="account-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('settings.rename.heading')}</h2>
      <form noValidate onSubmit={form.handleSubmit} className="form">
        <TextField
          label={t('settings.rename.label')}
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
          label={t('settings.rename.submit')}
          busyLabel={t('settings.rename.submitting')}
        />
      </form>
    </section>
  );
}
