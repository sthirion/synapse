import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { PreviewVariant } from './defineSlideEditor';

interface PreviewFrameProps {
  readonly variant: PreviewVariant;
  readonly children: ReactNode;
}

/**
 * The frame of every slide preview. It scrolls when a slide is too tall for it, so it takes the
 * focus: a keyboard user can then scroll it.
 */
export function PreviewFrame({ variant, children }: PreviewFrameProps) {
  const { t } = useTranslation();
  return (
    <div
      className={`preview-frame preview-frame--${variant}`}
      role="group"
      aria-label={t('editor.preview.frame')}
      tabIndex={0}
    >
      {children}
    </div>
  );
}
