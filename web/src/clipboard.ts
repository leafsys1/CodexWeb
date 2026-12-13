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
    document.body.appendChild(el);
    el.focus();
    el.select();
    el.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  } catch {
    return false;
  }
}
