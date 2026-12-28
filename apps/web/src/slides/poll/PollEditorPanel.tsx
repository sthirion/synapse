import {
  createPollOption,
  POLL_MAX_OPTIONS,
  POLL_MIN_OPTIONS,
  POLL_OPTION_MAX_LENGTH,
  POLL_QUESTION_MAX_LENGTH,
} from '@synapse/shared';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { EditorTextField } from '../../components/editor/EditorTextField';
import { OptionRows } from '../../components/editor/OptionRows';
import { textOf } from '../../services/editorModel';
import type { EditorPanelProps } from '../defineSlideEditor';
import { pollOptions } from './pollConfig';

export function PollEditorPanel({ config, issues, onChange, onFocus, onBlur }: EditorPanelProps) {
  const { t } = useTranslation();
  const hintId = useId();
  return (
    <>
      <EditorTextField
        label={t('editor.poll.question')}
        value={textOf(config.title)}
        max={POLL_QUESTION_MAX_LENGTH}
        tooLong={t('editor.poll.questionTooLong', { max: POLL_QUESTION_MAX_LENGTH })}
        issue={issues.title}
        onChange={(value) => onChange('title', value)}
        onFocus={() => onFocus('title')}
        onBlur={() => onBlur('title')}
      />
      <OptionRows
        options={pollOptions(config)}
        min={POLL_MIN_OPTIONS}
        max={POLL_MAX_OPTIONS}
        textMax={POLL_OPTION_MAX_LENGTH}
        issues={issues}
        createOption={createPollOption}
        onChange={(options) => onChange('options', options)}
        onFocus={onFocus}
        onBlur={onBlur}
      />
      <label className="editor-check">
        <input
          type="checkbox"
          checked={config.multiple === true}
          onChange={(event) => onChange('multiple', event.target.checked)}
        />
        {t('editor.poll.multiple')}
      </label>
      <div className="editor-field">
        <label className="editor-check">
          <input
            type="checkbox"
            aria-describedby={hintId}
            checked={config.hideResults === true}
            onChange={(event) => onChange('hideResults', event.target.checked)}
          />
          {t('editor.poll.hideResults')}
        </label>
        <p id={hintId} className="editor-field__hint">
          {t('editor.poll.hideResultsHint')}
        </p>
      </div>
    </>
  );
}
