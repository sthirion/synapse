import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { IMAGE_ID, SESSION_ID } from '../test/liveFixtures';
import { contentLiveViews } from './content/contentLiveViews';
import type { LiveImage } from './defineSlideLiveViews';
import { createSlideLiveViewRegistry, slideLiveViews } from './liveRegistry';

const { Audience, BigScreen, Presenter } = contentLiveViews;

const image: LiveImage = {
  url: `/api/live/sessions/${SESSION_ID}/images/${IMAGE_ID}`,
  width: 800,
  height: 600,
  alt: 'A chart',
  decorative: false,
};

const shared = { phase: 'idle', results: null } as const;

function renderAudience(config: Record<string, unknown>) {
  return render(
    <Audience
      {...shared}
      config={config}
      image={image}
      answer={null}
      respond={() => Promise.resolve({ ok: true })}
      sending={false}
      feedback={null}
    />,
  );
}

describe('slide live view registry', () => {
  it('holds a module for every shared slide type', () => {
    expect(slideLiveViews.get('content')).toBe(contentLiveViews);
    expect(slideLiveViews.get('from-the-future')).toBeUndefined();
  });

  it.each([
    ['No slide live views for slide type: quiz', [contentLiveViews], ['content', 'quiz']],
    ['Duplicate slide live views: content', [contentLiveViews, contentLiveViews], ['content']],
    ['Slide live views for an unknown slide type: content', [contentLiveViews], []],
  ])('throws "%s"', (message, modules, types) => {
    const definitions = types.map((type) => ({ type }));

    expect(() => createSlideLiveViewRegistry(modules, definitions)).toThrow(message);
  });

  it('gives the trimmed title for announcements', () => {
    expect(contentLiveViews.title?.({ title: '  Welcome ' })).toBe('Welcome');
    expect(contentLiveViews.title?.({})).toBe('');
  });
});

describe('content Audience', () => {
  it('shows the card and the title, never the body or the image', () => {
    renderAudience({ title: 'Welcome', body: 'Secret body' });

    expect(screen.getByText('Look at the screen')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Welcome' })).toBeInTheDocument();
    expect(screen.queryByText('Secret body')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('shows only the card with an empty title', () => {
    renderAudience({ title: '   ' });

    expect(screen.getByText('Look at the screen')).toBeInTheDocument();
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});

describe('content BigScreen', () => {
  it('shows trimmed title and body with its line breaks, and the image with its alt', () => {
    const { container } = render(
      <BigScreen {...shared} config={{ title: ' Hi ', body: '\n one\ntwo \n' }} image={image} />,
    );

    expect(screen.getByRole('heading', { name: 'Hi' }).textContent).toBe('Hi');
    expect(container.querySelector('.live-body')?.textContent).toBe('one\ntwo');
    expect(screen.getByRole('img', { name: 'A chart' })).toHaveAttribute('src', image.url);
  });

  it('gives a decorative image an empty alt and leaves empty parts out', () => {
    const { container } = render(
      <BigScreen
        {...shared}
        config={{ title: '', body: ' ' }}
        image={{ ...image, decorative: true }}
      />,
    );

    expect(container.querySelector('img')).toHaveAttribute('alt', '');
    expect(container.querySelector('h2, p')).toBeNull();
  });

  it('shows nothing for a missing image and texts', () => {
    const { container } = render(<BigScreen {...shared} config={{}} image={null} />);

    expect(container).toBeEmptyDOMElement();
  });
});

describe('content Presenter', () => {
  it('shows title and body as text', () => {
    render(<Presenter {...shared} config={{ title: 'Hi', body: '<b>x</b>' }} />);

    expect(screen.getByRole('heading', { name: 'Hi' })).toBeInTheDocument();
    expect(screen.getByText('<b>x</b>')).toBeInTheDocument();
  });

  it('shows "Empty slide" with neither', () => {
    render(<Presenter {...shared} config={{ title: ' ', body: '' }} />);

    expect(screen.getByText('Empty slide')).toBeInTheDocument();
  });
});
