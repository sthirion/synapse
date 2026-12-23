import { PRESENTATION_TITLE_MAX_LENGTH, codePointLength, presentationSorts } from '@synapse/shared';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { PresentationSort } from '../services/presentations';

const DEFAULT_SORT: PresentationSort = 'updated';
export const SEARCH_DELAY_MS = 300;

function isSort(value: string | null): value is PresentationSort {
  return (presentationSorts as readonly (string | null)[]).includes(value);
}

function isTooLong(value: string): boolean {
  return codePointLength(value) > PRESENTATION_TITLE_MAX_LENGTH;
}

function toParams(q: string, sort: PresentationSort): URLSearchParams {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (sort !== DEFAULT_SORT) params.set('sort', sort);
  return params;
}

/** Search and sort of a list, kept in the page URL; typing is applied after a pause. */
export function useListParams(onSearch: () => void) {
  const [params, setParams] = useSearchParams();
  const rawSort = params.get('sort');
  const sort = isSort(rawSort) ? rawSort : DEFAULT_SORT;
  const rawQ = (params.get('q') ?? '').trim();
  const q = isTooLong(rawQ) ? '' : rawQ;

  const [text, setText] = useState(q);
  const [seenQ, setSeenQ] = useState(q);
  // The last search this hook wrote to the URL: its arrival must not overwrite newer typing.
  const [appliedQ, setAppliedQ] = useState(q);
  if (seenQ !== q) {
    setSeenQ(q);
    if (q !== appliedQ) {
      // The URL changed from outside (navigation, Back): the box follows.
      setAppliedQ(q);
      setText(q);
    }
  }
  const tooLong = isTooLong(text.trim());

  const current = params.toString();
  const canonical = toParams(q, sort).toString();
  useEffect(() => {
    if (current !== canonical) setParams(new URLSearchParams(canonical), { replace: true });
  }, [current, canonical, setParams]);

  const apply = useCallback(
    (nextQ: string, nextSort: PresentationSort) => {
      setAppliedQ(nextQ);
      setParams(toParams(nextQ, nextSort), { replace: true });
    },
    [setParams],
  );

  useEffect(() => {
    const next = text.trim();
    if (tooLong || next === q) return;
    const timer = setTimeout(() => {
      onSearch();
      apply(next, sort);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, tooLong, q, sort, apply, onSearch]);

  return {
    q,
    sort,
    text,
    setText,
    tooLong,
    changeSort: (next: PresentationSort) => apply(q, next),
    clearSearch: () => {
      setText('');
      onSearch();
      apply('', sort);
    },
  };
}
