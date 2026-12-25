import { useState } from 'react';
import { NICKNAME_MAX_LENGTH, codePointLength, nicknameKey, nicknameSchema } from '@synapse/shared';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useFormSubmit, type FormErrors } from '../../hooks/useFormSubmit';
import { saveJoinMarker } from '../../services/joinMarker';
import { joinSession } from '../../services/live';
import type { MessageKey } from '../../services/validation';
import { FormAlert } from '../FormAlert';
import { TextField } from '../TextField';

/** A refusal that replaces the form. */
export type JoinRefusal = 'participant_removed' | 'session_not_found';

interface NicknameFormProps {
  readonly code: string;
  readonly onRefused: (refusal: JoinRefusal) => void;
}

function nicknameMessage(value: string): MessageKey {
  const trimmed = value.trim();
  if (nicknameKey(trimmed) === '') return 'live.join.required';
  if (codePointLength(trimmed) > NICKNAME_MAX_LENGTH) return 'live.join.tooLong';
  return 'live.join.control';
}

export function NicknameForm({ code, onRefused }: NicknameFormProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [nickname, setNickname] = useState('');

  const { errors, failedSubmits, pending, handleSubmit, fieldRef } = useFormSubmit<
    'nickname',
    string
  >({
    fieldOrder: ['nickname'],
    fieldFallbacks: { nickname: 'live.join.invalid' },
    rateLimited: 'authErrors.rateLimited',
    validate: () => {
      const parsed = nicknameSchema.safeParse(nickname);
      return parsed.success
        ? { ok: true, body: parsed.data }
        : { ok: false, fields: { nickname: nicknameMessage(nickname) } };
    },
    send: async (value) => {
      const { sessionId } = await joinSession({ code, nickname: value });
      saveJoinMarker(sessionId, code);
      // Replaced, so Back does not return to the form.
      await navigate(`/live/${sessionId}`, { replace: true });
    },
    mapError: (error): FormErrors<'nickname'> | undefined => {
      switch (error.code) {
        case 'nickname_taken':
          return { fields: { nickname: 'live.join.taken' } };
        case 'validation_failed':
          return { fields: { nickname: 'live.join.invalid' } };
        case 'joining_locked':
          return { fields: {}, form: 'live.lookup.locked' };
        case 'session_full':
          return { fields: {}, form: 'live.lookup.full' };
        case 'participant_removed':
        case 'session_not_found':
          onRefused(error.code);
          return { fields: {} };
        default:
          return undefined;
      }
    },
  });

  return (
    <form noValidate onSubmit={handleSubmit} className="form">
      <TextField
        label={t('live.join.label')}
        hint={t('live.join.hint')}
        name="nickname"
        autoComplete="nickname"
        value={nickname}
        onChange={setNickname}
        inputRef={fieldRef('nickname')}
        error={errors.fields.nickname ? t(errors.fields.nickname) : undefined}
        errorKey={failedSubmits}
      />
      <FormAlert message={errors.form ? t(errors.form) : undefined} alertKey={failedSubmits} />
      <button type="submit" className="button button--primary">
        {pending ? t('live.join.submitting') : t('live.join.submit')}
      </button>
    </form>
  );
}
