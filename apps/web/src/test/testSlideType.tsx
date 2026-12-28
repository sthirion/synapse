/** A slide type with a list, used only by tests: the editor contract for structured values. */
import { textOf } from '../services/editorModel';
import { EditorTextField } from '../components/editor/EditorTextField';
import {
  defineSlideEditor,
  type EditorPanelProps,
  type PreviewProps,
} from '../slides/defineSlideEditor';

export const OPTION_MAX = 10;
export const OPTION_TOO_LONG = 'Option is too long.';

export interface TestOption {
  readonly id: string;
  readonly text: string;
  readonly correct: boolean;
}

export function testConfig(...texts: string[]) {
  return {
    title: 'Capitals',
    options: texts.map((text, index) => ({
      id: String.fromCharCode(97 + index),
      text,
      correct: index === 0,
    })),
    timeLimitSeconds: 30,
  };
}

/** Tolerates a malformed config, as a real panel must. */
function optionsOf(config: Readonly<Record<string, unknown>>): TestOption[] {
  if (!Array.isArray(config.options)) return [];
  return (config.options as unknown[]).map((option) => ({
    id: '',
    correct: false,
    ...(option as Partial<TestOption> | null),
    text: textOf((option as Partial<TestOption> | null)?.text),
  }));
}

function TestPanel({ config, issues, onChange, onFocus, onBlur }: EditorPanelProps) {
  const options = optionsOf(config);
  const change = (next: TestOption[]) => onChange('options', next);
  return (
    <>
      <EditorTextField
        label="Question"
        value={textOf(config.title)}
        max={150}
        tooLong="Question is too long."
        issue={issues.title}
        onChange={(value) => onChange('title', value)}
        onFocus={() => onFocus('title')}
        onBlur={() => onBlur('title')}
      />
      {options.map((option, index) => (
        <div key={option.id}>
          <EditorTextField
            label={`Option ${index + 1}`}
            value={option.text}
            max={OPTION_MAX}
            tooLong={OPTION_TOO_LONG}
            issue={issues[`options.${index}.text`]}
            onChange={(text) => change(options.with(index, { ...option, text }))}
            onFocus={() => onFocus(`options.${index}.text`)}
            onBlur={() => onBlur(`options.${index}.text`)}
          />
          <button type="button" onClick={() => change(options.toSpliced(index, 1))}>
            Remove option {index + 1}
          </button>
          <button type="button" onClick={() => change([option, ...options.toSpliced(index, 1)])}>
            Move option {index + 1} first
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => change([...options, { id: 'new', text: '', correct: false }])}
      >
        Add option
      </button>
      <button type="button" onClick={() => onChange('timeLimitSeconds', 0)}>
        No time limit
      </button>
      <p data-testid="list-issue">{issues.options}</p>
      <p data-testid="time-issue">{issues.timeLimitSeconds}</p>
      <p data-testid="issue-paths">{Object.keys(issues).join(' ')}</p>
    </>
  );
}

function TestPreview({ config }: PreviewProps) {
  return (
    <ul>
      {optionsOf(config).map((option) => (
        <li key={option.id}>{option.text}</li>
      ))}
    </ul>
  );
}

function TestIcon() {
  return <span aria-hidden="true">?</span>;
}

export const testEditor = defineSlideEditor({
  type: 'test',
  labelKey: 'editor.types.content',
  icon: TestIcon,
  EditorPanel: TestPanel,
  Preview: TestPreview,
  fields: {
    title: 150,
    options: null,
    'options.*.text': {
      max: OPTION_MAX,
      unsavedLabel: 'editor.unsaved.optionText',
      deletedLabel: 'editor.unsaved.deleted.optionText',
    },
    timeLimitSeconds: null,
  },
  issueMessages: { known_code: 'editor.issues.titleOrBody' },
});
