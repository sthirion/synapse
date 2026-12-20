import { Link } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function SignInPage() {
  useDocumentTitle('Sign in - Synapse');
  return (
    <>
      <h1>Sign in</h1>
      <p>Signing in is not available yet.</p>
      <Link className="button button--secondary" to="/">
        Back to the home page
      </Link>
    </>
  );
}
