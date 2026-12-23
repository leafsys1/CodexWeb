import { useEffect } from 'react';

function isEditableFocused(): boolean {
  const el = document.activeElement;
  if (!el || !(el instanceof HTMLElement)) return false;
  // A DSH editor and its Send button share one focus target in the parent.
  // Keep the shell in the visible viewport while its keyboard is up, even
  // when focus briefly leaves the editor during a tap on the toolbar.
  if (el instanceof HTMLIFrameElement && el.hasAttribute("data-codexweb-dsh-frame")) return true;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type.toLowerCase();
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'range', 'color'].includes(type);
  }
  return false;
}

/**
 * Only constrain the root shell to visualViewport while an on-screen keyboard is actively open
 * for a focused text input. On blur / keyboard dismiss, immediately release back to native 100dvh
 * behind the sliding keyboard so iOS Safari never freezes at half-screen height.
 */
export function usePhoneViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const phone = matchMedia('(max-width: 860px)');
    const root = document.documentElement;
    const { style } = root;
    let frame = 0;
    let settleTimers: number[] = [];
    let lastHeight = -1;
    let lastTop = -1;
    let lastKeyboard = false;

    const clearSettle = () => {
      for (const id of settleTimers) window.clearTimeout(id);
      settleTimers = [];
    };

    const clear = () => {
      if (lastHeight !== -1) {
        style.removeProperty('--phone-viewport-height');
        lastHeight = -1;
      }
      if (lastTop !== -1) {
        style.removeProperty('--phone-viewport-top');
        lastTop = -1;
      }
      if (lastKeyboard) {
        delete root.dataset.phoneKeyboard;
        lastKeyboard = false;
      }
    };

    const update = () => {
      if (!phone.matches || Math.abs(viewport.scale - 1) > 0.01) {
        clear();
        return;
      }
      const editable = isEditableFocused();
      const keyboard = editable && (window.innerHeight - viewport.height > 100);
      if (!keyboard) {
        clear();
        if (!editable && window.scrollY !== 0) window.scrollTo(0, 0);
        return;
      }
      const height = Math.max(200, Math.floor(viewport.height));
      const top = Math.max(0, Math.floor(viewport.offsetTop));
      if (height !== lastHeight) {
        lastHeight = height;
        style.setProperty('--phone-viewport-height', `${height}px`);
      }
      if (top !== lastTop) {
        lastTop = top;
        style.setProperty('--phone-viewport-top', `${top}px`);
      }
      if (!lastKeyboard) {
        lastKeyboard = true;
        root.dataset.phoneKeyboard = 'open';
      }
    };

    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };

    const onFocusIn = () => {
      if (!phone.matches || !isEditableFocused()) return;
      clearSettle();
      schedule();
      settleTimers = [
        window.setTimeout(schedule, 80),
        window.setTimeout(schedule, 220),
        window.setTimeout(schedule, 420),
      ];
    };

    const onFocusOut = () => {
      clearSettle();
      // Immediately release root shell back to native 100dvh behind the dropping keyboard
      // once focus leaves editable inputs, avoiding any half-screen white void on iOS Safari.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!isEditableFocused()) {
          clear();
          if (window.scrollY !== 0) window.scrollTo(0, 0);
        } else {
          update();
        }
      });
    };

    update();
    viewport.addEventListener('resize', schedule);
    viewport.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    phone.addEventListener('change', schedule);
    return () => {
      cancelAnimationFrame(frame);
      clearSettle();
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      phone.removeEventListener('change', schedule);
      clear();
    };
  }, []);
}
