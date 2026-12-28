import { defineSlideLiveViews } from '../defineSlideLiveViews';
import { quizQuestion } from './quizConfig';
import { QuizAudience, QuizBigScreen, QuizPresenter, QuizRemote } from './QuizSlideViews';

export const quizLiveViews = defineSlideLiveViews({
  type: 'quiz',
  BigScreen: QuizBigScreen,
  Audience: QuizAudience,
  Presenter: QuizPresenter,
  Remote: QuizRemote,
  answerable: true,
  title: quizQuestion,
});
