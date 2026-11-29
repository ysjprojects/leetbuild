import {type RefObject, useEffect, useState} from 'react';

/** Which ends of a scroller have content out of sight: left and right, or top and bottom. */
export interface ScrollEdges {
  start: boolean;
  end: boolean;
}

const NONE: ScrollEdges = {start: false, end: false};

/**
 * The hidden ends of a scroller along `axis`, kept current as it scrolls and as it or its content
 * resizes: a fade drawn at such an end says the picture goes on, where a hard cut through a box
 * would look broken. Both are false when everything fits.
 */
export function useScrollEdges(ref: RefObject<HTMLElement>, axis: 'x' | 'y' = 'x'): ScrollEdges {
  const [edges, setEdges] = useState<ScrollEdges>(NONE);
  useEffect(() => {
    const el = ref.current;
    if (el === null || typeof ResizeObserver === 'undefined') return undefined;
    const measure = (): void => {
      const [offset, view, total] =
        axis === 'x'
          ? [el.scrollLeft, el.clientWidth, el.scrollWidth]
          : [el.scrollTop, el.clientHeight, el.scrollHeight];
      const start = offset > 1;
      const end = offset + view < total - 1;
      setEdges(prev => (prev.start === start && prev.end === end ? prev : {start, end}));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.firstElementChild !== null) observer.observe(el.firstElementChild);
    el.addEventListener('scroll', measure, {passive: true});
    measure();
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', measure);
    };
  }, [ref, axis]);
  return edges;
}
