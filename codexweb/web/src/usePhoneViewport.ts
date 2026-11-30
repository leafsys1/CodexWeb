import { useEffect } from 'react';

/** The visual viewport shrinks for the on-screen keyboard even when the layout viewport does not. */
export function usePhoneViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const phone = matchMedia('(max-width: 600px)');
    const root = document.documentElement;
    const { style } = root;
    let frame = 0;
    const clear = () => {
      style.removeProperty('--phone-viewport-height');
      style.removeProperty('--phone-viewport-top');
      delete root.dataset.phoneKeyboard;
    };
    const update = () => {
      if (!phone.matches || Math.abs(viewport.scale - 1) > 0.01) {
        clear();
        return;
      }
      style.setProperty('--phone-viewport-height', `${Math.floor(viewport.height)}px`);
      style.setProperty('--phone-viewport-top', `${Math.max(0, viewport.offsetTop)}px`);
      if (window.innerHeight - viewport.height > 100) root.dataset.phoneKeyboard = 'open';
      else delete root.dataset.phoneKeyboard;
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    update();
    viewport.addEventListener('resize', schedule);
    viewport.addEventListener('scroll', schedule);
    phone.addEventListener('change', schedule);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
      phone.removeEventListener('change', schedule);
      clear();
    };
  }, []);
}
