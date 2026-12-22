import { assignableRoles, type AssignableRole, type InviteMemberRequest } from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import type { ApiRequestError } from '../services/api';
import { inviteMember } from '../services/invitations';
import { endSessionWhenUnauthenticated } from '../services/session';
import { validateEmail } from '../services/validation';
import { mapWorkspaceAccessError } from '../services/workspaces';
import { FormAlert } from './FormAlert';
import { SubmitButton } from './SubmitButton';
import { TextField } from './TextField';

type InviteField = 'email' | 'role';

const DEFAULT_ROLE: AssignableRole = 'viewer';

function mapInviteError(error: ApiRequestError): FormErrors<InviteField> | undefined {
  if (error.status === 409 && error.code === 'already_member') {
    return { fields: { email: 'members.invite.alreadyMember' } };
  }
  if (error.status === 409 && error.code === 'too_many_invitations') {
    return { fields: {}, form: 'members.invite.tooMany' };
  }
  return mapWorkspaceAccessError(error);
}

interface InviteFormProps {
  readonly onInvited: (email: string) => void;
}

/** Owners and admins invite an address with a role; the pending list is refreshed afterwards. */
export function InviteForm({ onInvited }: InviteFormProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const roleId = useId();
  const roleErrorId = useId();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<AssignableRole>(DEFAULT_ROLE);
  // The address of the last failed submit: the "already a member" message names it.
  const [submittedEmail, setSubmittedEmail] = useState('');

  const form = useFormSubmit<InviteField, InviteMemberRequest>({
    fieldOrder: ['email', 'role'],
    fieldFallbacks: { email: 'authErrors.emailInvalid', role: 'members.invite.roleInvalid' },
    rateLimited: 'members.invite.rateLimited',
    validate: () => {
      const result = validateEmail(email);
      return result.ok
        ? { ok: true, body: { email: result.value, role } }
        : { ok: false, fields: { email: result.message } };
    },
    send: async (body) => {
      await inviteMember(workspace.id, body);
      await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.invitations(workspace.id) });
      setEmail('');
      onInvited(body.email);
    },
    mapError: mapInviteError,
    onError: (error, body) => {
      setSubmittedEmail(body.email);
      endSessionWhenUnauthenticated(queryClient, error);
      access.report(error);
    },
  });
  const { fields } = form.errors;

  return (
    <form noValidate className="form" onSubmit={form.handleSubmit}>
      <TextField
        label={t('members.invite.emailLabel')}
        name="email"
        type="email"
        autoComplete="off"
        value={email}
        onChange={setEmail}
        error={fields.email ? t(fields.email, { email: submittedEmail }) : undefined}
        errorKey={form.failedSubmits}
        inputRef={form.fieldRef('email')}
      />
      <label htmlFor={roleId}>{t('members.invite.roleLabel')}</label>
      <select
        id={roleId}
        className="form__select"
        value={role}
        onChange={(event) => setRole(event.target.value as AssignableRole)}
        aria-invalid={fields.role ? 'true' : undefined}
        aria-describedby={fields.role ? roleErrorId : undefined}
      >
        {assignableRoles.map((value) => (
          <option key={value} value={value}>
            {t(`workspace.role.${value}`)}
          </option>
        ))}
      </select>
      {fields.role ? (
        <p key={form.failedSubmits} id={roleErrorId} role="alert" className="form__error">
          {t(fields.role)}
        </p>
      ) : null}
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
      <SubmitButton
        pending={form.pending}
        label={t('members.invite.submit')}
        busyLabel={t('members.invite.submitting')}
      />
    </form>
  );
}
