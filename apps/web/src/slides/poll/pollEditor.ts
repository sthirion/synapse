import { POLL_OPTION_MAX_LENGTH, POLL_QUESTION_MAX_LENGTH } from '@synapse/shared';
import { defineSlideEditor } from '../defineSlideEditor';
// Its display rules are the poll's too, and it shows neither marks nor results.
import { QuizPreview } from '../quiz/QuizPreview';
import { PollEditorPanel } from './PollEditorPanel';
import { PollIcon } from './PollIcon';

export const pollEditor = defineSlideEditor({
  type: 'poll',
  labelKey: 'editor.types.poll',
  icon: PollIcon,
  EditorPanel: PollEditorPanel,
  Preview: QuizPreview,
  fields: {
    title: POLL_QUESTION_MAX_LENGTH,
    options: null,
    'options.*.text': {
      max: POLL_OPTION_MAX_LENGTH,
      unsavedLabel: 'editor.unsaved.optionText',
      deletedLabel: 'editor.unsaved.deleted.optionText',
    },
  },
  titleLabels: {
    unsavedLabel: 'editor.unsaved.question',
    deletedLabel: 'editor.unsaved.deleted.question',
  },
  issueMessages: {
    question_required: 'editor.issues.questionRequired',
    option_text_required: 'editor.issues.optionTextRequired',
    too_few_options: 'editor.issues.tooFewOptions',
  },
});
