import { defineSlideLiveViews } from '../defineSlideLiveViews';
import { quizQuestion } from '../quiz/quizConfig';
import { PollBigScreen, PollTextView } from './PollSlideViews';

/** Without `Remote`, so the remote shows the question as its title only. */
export const pollLiveViews = defineSlideLiveViews({
  type: 'poll',
  BigScreen: PollBigScreen,
  Audience: PollTextView,
  Presenter: PollTextView,
  title: quizQuestion,
});
