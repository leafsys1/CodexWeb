import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

const MOBILE_QUERY = '(max-width: 860px)';

function matchesMobile(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(MOBILE_QUERY).matches
    : false;
}

export interface UseMobileComposerOptions {
  sessionKey: string;
  loaded: boolean;
  isEmpty: boolean;
  transcriptRef: RefObject<HTMLElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Increment to reveal/focus on mobile (kept for API compatibility). */
  revealSignal?: number;
}

export interface MobileComposerState {
  isMobile: boolean;
  /** Always false: composer remains stably docked in normal flow without shrinking/expanding. */
  collapsed: boolean;
  dockRef: RefObject<HTMLDivElement | null>;
  openComposer: (focus?: boolean) => void;
  collapseComposer: () => void;
  collapseAfterSend: () => void;
}

/**
 * Keeps the mobile composer stably docked (never collapses into a pill) while still
 * handling clean iOS keyboard dismissal: tapping the transcript while typing blurs the
 * textarea and swallows the synthetic click so underlying <details>/links never trigger.
 */
export function useMobileComposer({
  transcriptRef,
  textareaRef,
}: UseMobileComposerOptions): MobileComposerState {
  const [isMobile, setIsMobile] = useState(matchesMobile);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const swallowClickUntilRef = useRef(0);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const openComposer = useCallback((focus = true) => {
    if (focus) {
      const el = textareaRef.current;
      if (el) el.focus({ preventScroll: true });
    }
  }, [textareaRef]);

  const collapseComposer = useCallback(() => {
    const el = textareaRef.current;
    if (el && document.activeElement === el) el.blur();
  }, [textareaRef]);

  const collapseAfterSend = useCallback(() => {
    if (!isMobile) return;
    const el = textareaRef.current;
    if (el && document.activeElement === el) el.blur();
  }, [isMobile, textareaRef]);

  // While typing on mobile (textarea focused), tapping the transcript dismisses the
  // keyboard cleanly and swallows the synthetic click so <details>/links underneath do
  // not accidentally open.
  useEffect(() => {
    if (!isMobile) return;
    const el = transcriptRef.current;
    if (!el) return;
    let startY = 0;
    let startX = 0;
    let tracking = false;
    let wasTypingTap = false;

    const isTextareaFocused = () => {
      const input = textareaRef.current;
      return Boolean(input && document.activeElement === input);
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || !isTextareaFocused()) {
        tracking = false;
        wasTypingTap = false;
        return;
      }
      startY = event.touches[0]!.clientY;
      startX = event.touches[0]!.clientX;
      tracking = true;
      wasTypingTap = true;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking || event.touches.length !== 1) return;
      const dy = Math.abs(event.touches[0]!.clientY - startY);
      const dx = Math.abs(event.touches[0]!.clientX - startX);
      if (dy > 10 || dx > 10) wasTypingTap = false;
      if (dy > 34 && dy > dx * 1.2) {
        tracking = false;
        collapseComposer();
      }
    };

    const onTouchEnd = () => {
      if (tracking && wasTypingTap && isTextareaFocused()) {
        swallowClickUntilRef.current = Date.now() + 450;
        collapseComposer();
      }
      tracking = false;
      wasTypingTap = false;
    };

    const onTouchCancel = () => {
      tracking = false;
      wasTypingTap = false;
    };

    const onClickCapture = (event: MouseEvent) => {
      if (Date.now() < swallowClickUntilRef.current && event.target instanceof Node && el.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        swallowClickUntilRef.current = 0;
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true });
    window.addEventListener('click', onClickCapture, { capture: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
      window.removeEventListener('click', onClickCapture, true);
    };
  }, [isMobile, transcriptRef, textareaRef, collapseComposer]);

  return {
    isMobile,
    collapsed: false,
    dockRef,
    openComposer,
    collapseComposer,
    collapseAfterSend,
  };
}

export function MobileComposerPill(_props: {
  dockRef?: RefObject<HTMLDivElement | null>;
  onOpen: () => void;
  draftPreview?: string;
  attachmentCount?: number;
  running?: boolean;
  canStop?: boolean;
  stopDisabled?: boolean;
  onStop?: () => void;
}) {
  return null;
}
