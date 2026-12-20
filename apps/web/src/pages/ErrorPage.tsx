import { Link } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/** Generic on purpose: never shows the error message, stack or component name. */
export function ErrorPage() {
  useDocumentTitle('Something went wrong - Synapse');
  return (
    <>
      <h1>Something went wrong</h1>
      <p>Something unexpected happened.</p>
      <Link className="button button--secondary" to="/">
        Go to the home page
      </Link>
    </>
  );
}
