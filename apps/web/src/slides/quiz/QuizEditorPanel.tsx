import {
  createQuizOption,
  QUIZ_MAX_OPTIONS,
  QUIZ_MIN_OPTIONS,
  QUIZ_OPTION_MAX_LENGTH,
  QUIZ_QUESTION_MAX_LENGTH,
} from '@synapse/shared';
import { useTranslation } from 'react-i18next';
import { EditorTextField } from '../../components/editor/EditorTextField';
import { OptionRows } from '../../components/editor/OptionRows';
import { textOf } from '../../services/editorModel';
import type { EditorPanelProps } from '../defineSlideEditor';
import { quizOptions } from './quizConfig';
import { TimeLimitField } from './TimeLimitField';

export function QuizEditorPanel({ config, issues, onChange, onFocus, onBlur }: EditorPanelProps) {
  const { t } = useTranslation();
  return (
    <>
      <EditorTextField
        label={t('editor.quiz.question')}
        value={textOf(config.title)}
        max={QUIZ_QUESTION_MAX_LENGTH}
        tooLong={t('editor.quiz.questionTooLong', { max: QUIZ_QUESTION_MAX_LENGTH })}
        issue={issues.title}
        onChange={(value) => onChange('title', value)}
        onFocus={() => onFocus('title')}
        onBlur={() => onBlur('title')}
      />
      <OptionRows
        markable
        options={quizOptions(config)}
        min={QUIZ_MIN_OPTIONS}
        max={QUIZ_MAX_OPTIONS}
        textMax={QUIZ_OPTION_MAX_LENGTH}
        issues={issues}
        createOption={createQuizOption}
        onChange={(options) => onChange('options', options)}
        onFocus={onFocus}
        onBlur={onBlur}
      />
      <TimeLimitField
        value={typeof config.timeLimitSeconds === 'number' ? config.timeLimitSeconds : null}
        issue={issues.timeLimitSeconds}
        onChange={(seconds) => onChange('timeLimitSeconds', seconds)}
        onFocus={() => onFocus('timeLimitSeconds')}
        onBlur={() => onBlur('timeLimitSeconds')}
      />
    </>
  );
}
