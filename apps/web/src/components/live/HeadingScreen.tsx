import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';

interface HeadingScreenProps {
  readonly heading: string;
  readonly link?: { readonly to: string; readonly label: string };
  /** For a screen that replaces what the person was looking at. */
  readonly focus?: boolean;
  /** For a problem the person has to be told about at once. */
  readonly alert?: boolean;
  /** Shown between the heading and the link. */
  readonly children?: ReactNode;
}

/** A screen that is a heading, at most a few words, and one way on. */
export function HeadingScreen({
  heading,
  link,
  focus = false,
  alert = false,
  children,
}: HeadingScreenProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLHeadingElement>(null);
  useDocumentTitle(t('live.documentTitle', { title: heading }));

  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus, heading]);

  return (
    <>
      <h1 ref={ref} tabIndex={-1}>
        {alert ? <span role="alert">{heading}</span> : heading}
      </h1>
      {children}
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
