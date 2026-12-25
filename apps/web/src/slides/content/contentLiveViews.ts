import { defineSlideLiveViews } from '../defineSlideLiveViews';
import { ContentAudience, ContentBigScreen, ContentPresenter } from './ContentSlideViews';
import { contentText } from './contentText';

export const contentLiveViews = defineSlideLiveViews({
  type: 'content',
  BigScreen: ContentBigScreen,
  Audience: ContentAudience,
  Presenter: ContentPresenter,
  title: (config) => contentText(config, 'title'),
});
