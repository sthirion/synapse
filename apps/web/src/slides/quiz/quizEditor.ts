import { QUIZ_OPTION_MAX_LENGTH, QUIZ_QUESTION_MAX_LENGTH } from '@synapse/shared';
import { defineSlideEditor } from '../defineSlideEditor';
import { QuizEditorPanel } from './QuizEditorPanel';
import { QuizIcon } from './QuizIcon';
import { QuizPreview } from './QuizPreview';

export const quizEditor = defineSlideEditor({
  type: 'quiz',
  labelKey: 'editor.types.quiz',
  icon: QuizIcon,
  EditorPanel: QuizEditorPanel,
  Preview: QuizPreview,
  fields: {
    title: QUIZ_QUESTION_MAX_LENGTH,
    options: null,
    'options.*.text': {
      max: QUIZ_OPTION_MAX_LENGTH,
      unsavedLabel: 'editor.unsaved.optionText',
      deletedLabel: 'editor.unsaved.deleted.optionText',
    },
    timeLimitSeconds: null,
  },
  titleLabels: {
    unsavedLabel: 'editor.unsaved.question',
    deletedLabel: 'editor.unsaved.deleted.question',
  },
  issueMessages: {
    question_required: 'editor.issues.questionRequired',
    option_text_required: 'editor.issues.optionTextRequired',
    too_few_options: 'editor.issues.tooFewOptions',
    correct_option_required: 'editor.issues.correctOptionRequired',
  },
});
