import { createRoutes } from '../routes';
import { LivePage } from '../pages/LivePage';
import { contentLiveViews } from '../slides/content/contentLiveViews';
import { defineSlideLiveViews, type AudienceProps } from '../slides/defineSlideLiveViews';
import { createSlideLiveViewRegistry } from '../slides/liveRegistry';

/** A slide type that takes answers, which `content` does not. */
function FixtureAudience({ answer, respond, sending, results, feedback }: AudienceProps) {
  return (
    <>
      <button type="button" onClick={() => void respond('A')}>
        Choose A
      </button>
      <p>{`view:${JSON.stringify({ answer, sending, results, feedback })}`}</p>
    </>
  );
}

const fixtureViews = createSlideLiveViewRegistry(
  [
    contentLiveViews,
    defineSlideLiveViews({
      type: 'fixture',
      Audience: FixtureAudience,
      BigScreen: () => null,
      Presenter: () => null,
    }),
  ],
  [{ type: 'content' }, { type: 'fixture' }],
);

export const fixtureRoutes = createRoutes([
  { path: '/live/:sessionId', element: <LivePage views={fixtureViews} /> },
]);
