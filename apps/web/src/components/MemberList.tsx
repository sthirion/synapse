import {
  assignableRoles,
  type AssignableRole,
  type MemberListResponse,
  type MemberSummary,
} from '@synapse/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { useFormSubmit, type FormErrors } from '../hooks/useFormSubmit';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import { useMembersQuery } from '../hooks/useWorkspaceQueries';
import { ApiRequestError } from '../services/api';
import { endSessionWhenUnauthenticated, isUnauthenticated } from '../services/session';
import type { MessageKey } from '../services/validation';
import {
  changeMemberRole,
  isAccessChange,
  reportAccessChangeOnce,
  mapWorkspaceAccessError,
  removeMember,
} from '../services/workspaces';
import { ConfirmDialog } from './ConfirmDialog';
import { FormAlert } from './FormAlert';
import { SessionError, SessionLoading } from './SessionStatus';

function isMemberGone(error: unknown): boolean {
  return (
    error instanceof ApiRequestError && error.status === 404 && error.code === 'member_not_found'
  );
}

/** A stale list: the person became the owner or the caller itself meanwhile. */
function isStaleTarget(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    ((error.status === 403 && error.code === 'cannot_modify_owner') ||
      (error.status === 409 && error.code === 'cannot_modify_self'))
  );
}

interface RemoveDialogProps {
  readonly target: MemberSummary | null;
  readonly openerRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onRemoved: (member: MemberSummary) => void;
  readonly onMemberGone: () => void;
}

/** Mounted afresh for every opening (the list changes its `key`), so errors start empty. */
function RemoveDialog({ target, openerRef, onClose, onRemoved, onMemberGone }: RemoveDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const name = target?.displayName ?? '';
  const form = useFormSubmit<never, MemberSummary>({
    fieldOrder: [],
    fieldFallbacks: {},
    rateLimited: 'authErrors.rateLimited',
    validate: () => (target ? { ok: true, body: target } : { ok: false, fields: {} }),
    send: async (member) => {
      await removeMember(workspace.id, member.userId);
      queryClient.setQueryData<MemberListResponse>(
        QUERY_KEYS.members(workspace.id),
        (data) => data && { members: data.members.filter((item) => item.userId !== member.userId) },
      );
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.members(workspace.id) });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspace(workspace.id) });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
      onClose();
      onRemoved(member);
    },
    mapError: (error): FormErrors<never> | undefined =>
      isStaleTarget(error)
        ? { fields: {}, form: 'members.remove.cannotRemove' }
        : mapWorkspaceAccessError(error),
    onError: (error) => {
      endSessionWhenUnauthenticated(queryClient, error);
      if (isMemberGone(error)) {
        onClose();
        onMemberGone();
      } else if (isStaleTarget(error)) {
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.members(workspace.id) });
      }
      access.report(error);
    },
  });

  return (
    <ConfirmDialog
      open={target !== null}
      title={t('members.remove.dialogTitle', { name })}
      description={t('members.remove.dialogDescription', { name })}
      confirmLabel={t('members.remove.confirm')}
      busyConfirmLabel={t('members.remove.confirming')}
      cancelLabel={t('members.remove.cancel')}
      pending={form.pending}
      onSubmit={form.handleSubmit}
      onCancel={onClose}
      returnFocusRef={openerRef}
    >
      <FormAlert
        message={form.errors.form ? t(form.errors.form) : undefined}
        alertKey={form.failedSubmits}
      />
    </ConfirmDialog>
  );
}

interface MemberRowProps {
  readonly member: MemberSummary;
  readonly isSelf: boolean;
  readonly managed: boolean;
  readonly onRoleChanged: (member: MemberSummary, role: string) => void;
  readonly onProblem: (key: MessageKey) => void;
  readonly onRemove: (member: MemberSummary, opener: HTMLElement) => void;
}

function MemberRow({
  member,
  isSelf,
  managed,
  onRoleChanged,
  onProblem,
  onRemove,
}: MemberRowProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const access = useWorkspaceAccess();
  const selectId = useId();
  // `null` follows the stored role; a value is a choice that is not sent yet.
  const [chosen, setChosen] = useState<AssignableRole | null>(null);
  const shown = chosen ?? (member.role as AssignableRole);

  const form = useFormSubmit<never, AssignableRole>({
    fieldOrder: [],
    fieldFallbacks: {},
    rateLimited: 'authErrors.rateLimited',
    // The current role (or an untouched select) sends nothing.
    validate: () =>
      chosen && chosen !== member.role ? { ok: true, body: chosen } : { ok: false, fields: {} },
    send: async (role) => {
      const response = await changeMemberRole(workspace.id, member.userId, { role });
      queryClient.setQueryData<MemberListResponse>(
        QUERY_KEYS.members(workspace.id),
        (data) =>
          data && {
            members: data.members.map((item) =>
              item.userId === member.userId ? response.member : item,
            ),
          },
      );
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.members(workspace.id) });
      setChosen(null);
      onRoleChanged(response.member, response.member.role);
    },
    mapError: () => ({ fields: {} }),
    onError: (error) => {
      setChosen(null);
      endSessionWhenUnauthenticated(queryClient, error);
      access.report(error);
      const limited = error.status === 429 || error.code === 'rate_limited';
      if (isAccessChange(error) || isUnauthenticated(error)) return;
      if (isMemberGone(error)) {
        onProblem('members.role.gone');
      } else if (isStaleTarget(error)) {
        onProblem('members.role.cannotChange');
      } else if (limited) {
        onProblem('authErrors.rateLimited');
        return;
      } else {
        onProblem('authErrors.generic');
        return;
      }
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.members(workspace.id) });
    },
  });

  return (
    <li className="member-row">
      <div className="member-row__info">
        <p className="member-row__name text-wrap-anywhere">
          {member.displayName}
          {isSelf ? ` ${t('members.you')}` : ''}
        </p>
        <p className="member-row__email text-wrap-anywhere">{member.email}</p>
        {managed ? null : (
          <p className="member-row__detail">{t(`workspace.role.${member.role}`)}</p>
        )}
      </div>
      {managed ? (
        <div className="member-row__controls">
          <label htmlFor={selectId} className="member-row__role-label">
            {t('members.role.label', { name: member.displayName })}
          </label>
          <select
            id={selectId}
            className="form__select"
            value={shown}
            onChange={(event) => setChosen(event.target.value as AssignableRole)}
          >
            {assignableRoles.map((value) => (
              <option key={value} value={value}>
                {t(`workspace.role.${value}`)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="button button--secondary"
            aria-label={t('members.role.changeLabel', { name: member.displayName })}
            aria-disabled={form.pending ? 'true' : undefined}
            onClick={() => void form.submit()}
          >
            {t('members.role.change')}
          </button>
          <button
            type="button"
            className="button button--danger"
            aria-label={t('members.remove.label', { name: member.displayName })}
            onClick={(event) => onRemove(member, event.currentTarget)}
          >
            {t('members.remove.button')}
          </button>
        </div>
      ) : null}
    </li>
  );
}

interface MemberListProps {
  readonly announce: (message: string) => void;
  /** Called after a removal; the page moves focus to its "Members" heading. */
  readonly onRemoved: () => void;
}

/** Every member sees the list; owners and admins also get the role and remove controls (via `can()`). */
export function MemberList({ announce, onRemoved }: MemberListProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { workspace, can } = useWorkspace();
  const access = useWorkspaceAccess();
  const session = useCurrentUser();
  const members = useMembersQuery(workspace.id);
  const openerRef = useRef<HTMLElement | null>(null);
  const [target, setTarget] = useState<MemberSummary | null>(null);
  const [openings, setOpenings] = useState(0);
  const [problem, setProblem] = useState<{ key: MessageKey; n: number } | null>(null);

  const { error, refetch } = members;
  const { report } = access;
  useEffect(() => {
    reportAccessChangeOnce(report, error);
  }, [error, report]);

  const selfId = session.status === 'signedIn' ? session.user.id : '';
  const canManage = can('members.manage');

  function showProblem(key: MessageKey) {
    setProblem((current) => ({ key, n: (current?.n ?? 0) + 1 }));
  }

  if (members.isPending) return <SessionLoading message={t('members.loading')} />;
  if (members.isError) {
    return (
      <SessionError
        message={t('members.loadError')}
        retryLabel={t('members.retry')}
        onRetry={() => void refetch()}
      />
    );
  }

  return (
    <>
      {problem ? <FormAlert message={t(problem.key)} alertKey={problem.n} /> : null}
      <ul className="member-list">
        {members.data.map((member) => (
          <MemberRow
            key={member.userId}
            member={member}
            isSelf={member.userId === selfId}
            managed={canManage && member.role !== 'owner' && member.userId !== selfId}
            onRoleChanged={(changed, role) => {
              setProblem(null);
              announce(
                t('members.role.changed', {
                  name: changed.displayName,
                  role: t(`workspace.role.${role as AssignableRole}`),
                }),
              );
            }}
            onProblem={showProblem}
            onRemove={(item, opener) => {
              openerRef.current = opener;
              setOpenings((count) => count + 1);
              setTarget(item);
            }}
          />
        ))}
      </ul>
      <RemoveDialog
        key={openings}
        target={target}
        openerRef={openerRef}
        onClose={() => setTarget(null)}
        onRemoved={(member) => {
          setProblem(null);
          announce(t('members.remove.done', { name: member.displayName }));
          onRemoved();
        }}
        onMemberGone={() => {
          showProblem('members.role.gone');
          void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.members(workspace.id) });
        }}
      />
    </>
  );
}
