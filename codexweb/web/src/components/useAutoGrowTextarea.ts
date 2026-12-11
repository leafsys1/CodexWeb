import { useEffect, useLayoutEffect, type RefObject } from 'react';

function fitTextarea(el: HTMLTextAreaElement) {
  if (!el.isConnected || el.clientWidth === 0) return;
  if (!el.value) {
    if (el.style.height) el.style.height = '';
    return;
  }
  el.style.height = 'auto';
  const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
  el.style.height = `${Math.min(el.scrollHeight + 2, viewportHeight * 0.4)}px`;
}

/** Keep long drafts visible without consuming the entire conversation viewport. */
export function useAutoGrowTextarea(ref: RefObject<HTMLTextAreaElement | null>, value: string, mounted = true) {
  useLayoutEffect(() => {
    if (!mounted) return;
    const el = ref.current;
    if (!el) return;
    fitTextarea(el);
  }, [ref, value, mounted]);

  useEffect(() => {
    if (!mounted) return;
    const el = ref.current;
    if (!el) return;
    let width = el.clientWidth;
    let frame = 0;
    const schedule = () => {
      if (!el.value || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        width = el.clientWidth;
        fitTextarea(el);
      });
    };
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== width) schedule();
    });
    observer.observe(el);
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }, [ref, mounted]);
}
