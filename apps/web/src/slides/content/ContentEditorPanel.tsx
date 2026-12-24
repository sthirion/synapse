import { CONTENT_BODY_MAX_LENGTH, CONTENT_TITLE_MAX_LENGTH } from '@synapse/shared';
import { useTranslation } from 'react-i18next';
import { EditorTextField } from '../../components/editor/EditorTextField';
import { textOf } from '../../services/editorModel';
import type { EditorPanelProps } from '../defineSlideEditor';

export function ContentEditorPanel({
  config,
  issues,
  onChange,
  onFocus,
  onBlur,
}: EditorPanelProps) {
  const { t } = useTranslation();
  return (
    <>
      <EditorTextField
        label={t('editor.content.title')}
        value={textOf(config.title)}
        max={CONTENT_TITLE_MAX_LENGTH}
        tooLong={t('editor.content.titleTooLong', { max: CONTENT_TITLE_MAX_LENGTH })}
        issue={issues.title}
        onChange={(value) => onChange('title', value)}
        onFocus={() => onFocus('title')}
        onBlur={() => onBlur('title')}
      />
      <EditorTextField
        multiline
        label={t('editor.content.body')}
        value={textOf(config.body)}
        max={CONTENT_BODY_MAX_LENGTH}
        tooLong={t('editor.content.bodyTooLong', { max: CONTENT_BODY_MAX_LENGTH })}
        issue={issues.body}
        onChange={(value) => onChange('body', value)}
        onFocus={() => onFocus('body')}
        onBlur={() => onBlur('body')}
      />
    </>
  );
}
