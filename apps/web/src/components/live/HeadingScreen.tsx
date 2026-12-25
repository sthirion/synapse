import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';

interface HeadingScreenProps {
  readonly heading: string;
  readonly link?: { readonly to: string; readonly label: string };
  /** For a screen that replaces what the person was looking at. */
  readonly focus?: boolean;
}

/** A screen that is only a heading and, at most, one way on. */
export function HeadingScreen({ heading, link, focus = false }: HeadingScreenProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLHeadingElement>(null);
  useDocumentTitle(t('live.documentTitle', { title: heading }));

  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus, heading]);

  return (
    <>
      <h1 ref={ref} tabIndex={-1}>
        {heading}
      </h1>
      {link ? (
        <div className="actions">
          <Link className="button button--secondary" to={link.to}>
            {link.label}
          </Link>
        </div>
      ) : null}
    </>
  );
}
