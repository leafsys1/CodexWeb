const copyableElements = new WeakMap<Element, string>();

/** Register a DOM element with the full copyable text of its final message output. */
export function registerCopyableMessage(el: Element | null, text: string | undefined) {
  if (!el) return;
  if (text && text.trim()) copyableElements.set(el, text);
  else copyableElements.delete(el);
}

/** Walk up from any DOM node (e.g. Selection anchor) to find the enclosing final output's full text. */
export function findCopyableMessageText(node: Node | null): string | null {
  let cur: Node | null = node;
  while (cur) {
    if (cur instanceof Element) {
      const text = copyableElements.get(cur);
      if (text) return text;
    }
    cur = cur.parentNode;
  }
  return null;
}

// Keep preview source out of the page. Selecting a temporary textarea inside
// the dialog can move focus and trigger the conversation's selection handlers.
export async function copyPreviewSource(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    const clipboard = navigator.clipboard;
    if (clipboard?.write && typeof ClipboardItem !== 'undefined') {
      const data = new Blob([text], { type: 'text/plain' });
      await clipboard.write([new ClipboardItem({ 'text/plain': data })]);
      return true;
    }
    if (clipboard?.writeText) {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    // Some browsers expose the async API but reject clipboard writes.
  }

  // Limit the legacy handler to this synchronous copy operation.
  let written = false;
  const write = (event: ClipboardEvent) => {
    event.preventDefault();
    if (!event.clipboardData) return;
    try {
      event.clipboardData.setData('text/plain', text);
      written = true;
    } catch {
      // The browser may expose read-only clipboard data.
    }
  };
  document.addEventListener('copy', write, { capture: true, once: true });
  try {
    return document.execCommand('copy') && written;
  } catch {
    return false;
  } finally {
    document.removeEventListener('copy', write, { capture: true });
  }
}

/** Reliable clipboard write with synchronous iOS Safari fallback. */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback (common on iOS Safari after async/focus shifts).
    }
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.top = '0';
    el.style.left = '-9999px';
    el.style.opacity = '0';
    // A modal makes everything outside it inert, including a textarea on body.
    const previous = document.activeElement;
    const container = previous?.closest('dialog[open]') ?? document.body;
    container.appendChild(el);
    try {
      el.focus({ preventScroll: true });
      el.select();
      el.setSelectionRange(0, text.length);
      return document.execCommand('copy');
    } finally {
      el.remove();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    }
  } catch {
    return false;
  }
}
