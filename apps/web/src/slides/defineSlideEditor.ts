import type { ComponentType } from 'react';
import type { MessageKey } from '../services/validation';

export interface EditorPanelProps {
  readonly config: Readonly<Record<string, unknown>>;
  /** Issue texts to show at a field, by config path (`title`, `options.1.text`). */
  readonly issues: Readonly<Record<string, string>>;
  /** `name` is a top-level config field; `value` a new JSON value, never a mutated one. */
  readonly onChange: (name: string, value: unknown) => void;
  readonly onFocus: (path: string) => void;
  readonly onBlur: (path: string) => void;
}

/** A text other than the config's `title` and `body`, with the labels of its unsaved copy. */
export interface TextRule {
  readonly max: number;
  readonly unsavedLabel: MessageKey;
  /** For the text of a slide the host has deleted. */
  readonly deletedLabel: MessageKey;
}

/** A number is the maximum length of `title` or `body`; `null` is a field that is not a text. */
export type FieldRule = number | TextRule | null;

/** By config path, with `*` for any list position. */
export type FieldRules = Readonly<Record<string, FieldRule>>;

export type PreviewVariant = 'screen' | 'phone';

export interface PreviewProps {
  readonly config: Readonly<Record<string, unknown>>;
  readonly image: { readonly url: string; readonly alt: string } | null;
  readonly variant: PreviewVariant;
}

export interface SlideEditorModule {
  readonly type: string;
  readonly labelKey: MessageKey;
  readonly icon: ComponentType;
  readonly EditorPanel: ComponentType<EditorPanelProps>;
  readonly Preview: ComponentType<PreviewProps>;
  /** The fields of the config that can hold a message; an issue on one of them shows there. */
  readonly fields?: FieldRules;
  /** Names the unsaved copy of `title` when it is not called a title, such as a question. */
  readonly titleLabels?: Pick<TextRule, 'unsavedLabel' | 'deletedLabel'>;
  /** Message of each config issue code the panel knows. */
  readonly issueMessages?: Readonly<Record<string, MessageKey>>;
}

export function defineSlideEditor(module: SlideEditorModule): SlideEditorModule {
  return module;
}
