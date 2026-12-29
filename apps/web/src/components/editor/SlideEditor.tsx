import { SLIDE_NOTES_MAX_LENGTH, type ConfigIssue } from '@synapse/shared';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { notesTooLong, overLimitPaths, type EditorSlide } from '../../services/editorModel';
import type { EditorSnapshot, EditorStore } from '../../services/editorStore';
import { matchField, ownValue, sameJson, topField } from '../../services/fieldPaths';
import type { MessageKey } from '../../services/validation';
import type { SlideEditorModule } from '../../slides/defineSlideEditor';
import { EditorTextField } from './EditorTextField';
import { ImageField } from './ImageField';

const IMAGE_PATHS = new Set(['imageId', 'imageAlt', 'imageDecorative']);
const IMAGE_ISSUES: Readonly<Record<string, MessageKey>> = {
  image_alt_required: 'editor.issues.imageAlt',
};

interface PlacedIssues {
  readonly config: Record<string, string>;
  readonly notes: string | undefined;
  readonly image: string | undefined;
  readonly unknown: boolean;
}

/** Each issue goes to exactly one place; one with an unknown path or code goes to the top. */
function placeIssues(
  issues: readonly ConfigIssue[],
  module: SlideEditorModule | undefined,
  t: TFunction,
  isStale: (path: string) => boolean,
): PlacedIssues {
  const config: Record<string, string> = {};
  const notes: string[] = [];
  const image: string[] = [];
  let unknown = false;
  const known = { ...IMAGE_ISSUES, ...module?.issueMessages };
  for (const { path, code } of issues) {
    if (isStale(path)) continue;
    const key = Object.hasOwn(known, code) ? known[code] : undefined;
    if (!key) unknown = true;
    else if (path === 'notes') notes.push(t(key));
    else if (IMAGE_PATHS.has(path)) image.push(t(key));
    else if (matchField(module?.fields ?? {}, path) !== undefined) config[path] = t(key);
    else unknown = true;
  }
  return {
    config,
    notes: notes.join(' ') || undefined,
    image: image.join(' ') || undefined,
    unknown,
  };
}

/**
 * The messages the panel shows, by config path: readiness issues, with refused values over them.
 * A text over its limit shows its own message instead of a refusal, and inside a list or object
 * instead of an issue too.
 */
function placeMessages(
  store: EditorStore,
  slide: EditorSlide,
  module: SlideEditorModule | undefined,
  t: TFunction,
): PlacedIssues {
  const fields = module?.fields ?? {};
  const saved = store.savedConfig(slide.id);
  // Issue positions are those of the saved list, so they wait while the local one differs.
  const isStale = (path: string) => {
    const name = topField(path);
    return (
      (matchField(fields, path)?.includes('*') ?? false) &&
      !sameJson(ownValue(slide.config, name), ownValue(saved, name))
    );
  };
  const placed = placeIssues(slide.issues, module, t, isStale);
  const over = overLimitPaths(slide.config, fields);
  const config = Object.fromEntries(
    Object.entries(placed.config).filter(([path]) => !(path.includes('.') && over.has(path))),
  );
  for (const path of store.refusedPaths(slide.id)) {
    if (matchField(fields, path) !== undefined && !over.has(path)) {
      config[path] = t('editor.issues.refused');
    }
  }
  return { ...placed, config };
}

interface SlideEditorProps {
  readonly store: EditorStore;
  readonly slide: EditorSlide;
  readonly module: SlideEditorModule | undefined;
  readonly uploading: boolean;
  readonly uploadError: EditorSnapshot['uploadError'];
}

export function SlideEditor({ store, slide, module, uploading, uploadError }: SlideEditorProps) {
  const { t } = useTranslation();
  const issues = placeMessages(store, slide, module, t);
  return (
    <div className="slide-editor">
      <div className="slide-editor__settings">
        {issues.unknown ? (
          <p className="editor-field__issue">{t('editor.issues.unknown')}</p>
        ) : null}
        {module ? (
          <module.EditorPanel
            config={slide.config}
            issues={issues.config}
            onChange={(name, value) => store.setConfig(slide.id, name, value)}
            onFocus={(path) => store.focus(`${slide.id}:config.${path}`)}
            onBlur={(path) => store.blur(`${slide.id}:config.${path}`)}
          />
        ) : (
          <p>{t('editor.unsupportedType')}</p>
        )}
        <ImageField
          store={store}
          slide={slide}
          uploading={uploading}
          error={uploadError}
          issue={issues.image}
        />
      </div>
      <div className="slide-editor__notes">
        <EditorTextField
          multiline
          label={t('editor.notes.label')}
          value={slide.notes}
          max={SLIDE_NOTES_MAX_LENGTH}
          tooLong={t('editor.notes.tooLong', { max: SLIDE_NOTES_MAX_LENGTH })}
          issue={notesTooLong(slide.notes) ? undefined : issues.notes}
          onChange={(value) => store.setNotes(slide.id, value)}
          onFocus={() => store.focus(`${slide.id}:notes`)}
          onBlur={() => store.blur(`${slide.id}:notes`)}
        />
      </div>
    </div>
  );
}
