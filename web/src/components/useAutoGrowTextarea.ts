import { useLayoutEffect, type RefObject } from 'react';

/** Keep long drafts visible without consuming the entire conversation viewport. */
export function useAutoGrowTextarea(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let width = -1;
    const fit = () => {
      if (!el.isConnected || el.clientWidth === 0) return;
      width = el.clientWidth;
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight + 2, window.innerHeight * .4)}px`;
    };
    fit();
    const observer = new ResizeObserver(() => { if (el.clientWidth !== width) fit(); });
    observer.observe(el);
    window.addEventListener('resize', fit);
    return () => { observer.disconnect(); window.removeEventListener('resize', fit); };
  }, [ref, value]);
}
