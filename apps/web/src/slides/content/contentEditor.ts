import { CONTENT_BODY_MAX_LENGTH, CONTENT_TITLE_MAX_LENGTH } from '@synapse/shared';
import { defineSlideEditor } from '../defineSlideEditor';
import { ContentIcon } from './ContentIcon';
import { ContentEditorPanel } from './ContentEditorPanel';
import { ContentPreview } from './ContentPreview';

export const content = defineSlideEditor({
  type: 'content',
  labelKey: 'editor.types.content',
  icon: ContentIcon,
  EditorPanel: ContentEditorPanel,
  Preview: ContentPreview,
  fields: { title: CONTENT_TITLE_MAX_LENGTH, body: CONTENT_BODY_MAX_LENGTH },
  issueMessages: { title_or_body_required: 'editor.issues.titleOrBody' },
});
