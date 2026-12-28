import { defineSlideLiveViews } from '../defineSlideLiveViews';
import { quizQuestion } from '../quiz/quizConfig';
import { PollAudience } from './PollPhone';
import { PollBigScreen, PollPresenter } from './PollSlideViews';

/** Without `Remote`, so the remote shows the question as its title only. */
export const pollLiveViews = defineSlideLiveViews({
  type: 'poll',
  BigScreen: PollBigScreen,
  Audience: PollAudience,
  Presenter: PollPresenter,
  answerable: true,
  title: quizQuestion,
  texts: {
    open: 'live.poll.open',
    closed: 'live.poll.closed',
    received: 'live.poll.received',
  },
});
