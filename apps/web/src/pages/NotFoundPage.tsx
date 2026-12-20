import { Link } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function NotFoundPage() {
  useDocumentTitle('Page not found - Synapse');
  return (
    <>
      <h1>Page not found</h1>
      <p>We could not find that page.</p>
      <Link className="button button--secondary" to="/">
        Go to the home page
      </Link>
    </>
  );
}
