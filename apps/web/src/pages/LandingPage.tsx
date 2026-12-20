import { Link } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function LandingPage() {
  useDocumentTitle('Synapse');
  return (
    <>
      <h1>Interactive presentations, live</h1>
      <p>Join a session from your phone with a code, or sign in to host your own.</p>
      <div className="actions">
        <Link className="button button--primary" to="/join">
          Join a session
        </Link>
        <Link className="button button--secondary" to="/signin">
          Sign in
        </Link>
      </div>
    </>
  );
}
