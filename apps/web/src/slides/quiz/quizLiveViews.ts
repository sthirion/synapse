import { defineSlideLiveViews } from '../defineSlideLiveViews';
import { quizQuestion } from './quizConfig';
import { QuizAudience, QuizBigScreen, QuizPresenter } from './QuizSlideViews';

export const quizLiveViews = defineSlideLiveViews({
  type: 'quiz',
  BigScreen: QuizBigScreen,
  Audience: QuizAudience,
  Presenter: QuizPresenter,
  title: quizQuestion,
});
