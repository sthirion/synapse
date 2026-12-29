import { useLayoutEffect, type RefObject } from 'react';

/** From the largest text down to the size at which the longest texts allowed still fit. */
const STEPS = [1, 0.8, 0.6, 0.4, 0.2, 0];
/** The height an image keeps before the text around it stays large, at 1920 by 1080. */
const IMAGE_SPACE = 240;
const SLACK = 1;

const cut = (element: Element) =>
  element.scrollHeight > element.clientHeight + SLACK ||
  element.scrollWidth > element.clientWidth + SLACK;

/** Grown beyond its `min-height`: podium places of one rank would then differ in size. */
const grown = (element: Element) =>
  element.getBoundingClientRect().height >
  Number.parseFloat(getComputedStyle(element).minHeight) + SLACK;

function fits(root: HTMLElement): boolean {
  const all = (selector: string) => [...root.querySelectorAll(selector)];
  const unit = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
  return (
    !all('[data-fit]').some(cut) &&
    !all('.standings--podium .standings__entry').some(grown) &&
    all('.live-slide__image').every((image) => image.clientHeight + SLACK >= IMAGE_SPACE * unit)
  );
}

/**
 * Gives the element the custom property `--fit`: 1 for the largest text of the big screen, less when
 * a part marked with `data-fit` would be cut off, 0 (and `data-tight`) for the smallest.
 */
export function useFit(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;

    function fit() {
      if (!root) return;
      for (const step of STEPS) {
        root.style.setProperty('--fit', String(step));
        root.toggleAttribute('data-tight', step === 0);
        if (fits(root)) return;
      }
    }

    fit();
    const changes = new MutationObserver(() => {
      fit();
      watch();
    });
    changes.observe(root, { childList: true, characterData: true, subtree: true });
    // A new window size, or a font that has loaded: neither changes the document.
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    function watch() {
      if (!root || !sizes) return;
      sizes.disconnect();
      sizes.observe(root);
      for (const text of root.querySelectorAll('h1, h2, p, li')) sizes.observe(text);
    }
    watch();
    return () => {
      changes.disconnect();
      sizes?.disconnect();
    };
  }, [ref]);
}
