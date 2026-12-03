import { useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { PromptHistoryPage } from '../../../../shared/api.js';
import { get, qs } from '../../api';

interface HistoryCursor {
  sessionId: string;
  draft: string;
  rendered: string;
  prompts: string[];
  target: number;
  nextBefore: number | null;
  loading: boolean;
}

/** Open a text-only, newest-first view of the current session's submitted prompts. */
export function usePromptHistory(
  sessionId: string,
  textarea: RefObject<HTMLTextAreaElement | null>,
  recall: (text: string) => void,
  onError: (error: unknown) => void,
) {
  const cursor = useRef<HistoryCursor | null>(null);
  const [browsing, setBrowsing] = useState(false);

  function reset() {
    cursor.current = null;
    setBrowsing(false);
  }

  function show(view: HistoryCursor, index: number) {
    const value = index < 0 ? view.draft : view.prompts[index]!;
    if (index < 0) reset();
    view.target = index;
    if (view.rendered !== value) {
      view.rendered = value;
      recall(value);
    }
  }

  function move(view: HistoryCursor) {
    if (view.target < view.prompts.length) show(view, view.target);
    else if (!view.loading) {
      if (view.nextBefore === null) show(view, view.prompts.length - 1);
      else void loadOlder(view, view.nextBefore);
    }
  }

  async function loadOlder(view: HistoryCursor, before?: number) {
    view.loading = true;
    let page: PromptHistoryPage;
    try {
      page = await get<PromptHistoryPage>(`/api/sessions/${view.sessionId}/prompt-history${qs({ before })}`);
    } catch (error) {
      if (cursor.current === view) {
        if (view.prompts.length === 0) reset();
        else view.target = Math.min(view.target, view.prompts.length - 1);
        onError(error);
      }
      return;
    } finally {
      view.loading = false;
    }
    if (cursor.current !== view) return;
    if (textarea.current?.value !== view.rendered) {
      reset();
      return;
    }
    view.prompts.push(...page.prompts);
    view.nextBefore = page.nextBefore;
    move(view);
  }

  function onKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    const up = event.key === 'ArrowUp';
    const down = event.key === 'ArrowDown';
    if ((!up && !down) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      if (cursor.current) reset();
      return false;
    }

    const element = event.currentTarget;
    const view = cursor.current;
    // Ordinary cursor movement is kept for any manual edit or selection.
    if (element.selectionStart !== element.value.length || element.selectionStart !== element.selectionEnd ||
        (view && (view.sessionId !== sessionId || view.rendered !== element.value))) {
      if (view) reset();
      return false;
    }
    if (!view) {
      if (!up || element.value !== '') return false;
      event.preventDefault();
      const next: HistoryCursor = {
        sessionId, draft: element.value, rendered: element.value, prompts: [],
        target: 0, nextBefore: null, loading: false,
      };
      cursor.current = next;
      setBrowsing(true);
      void loadOlder(next);
      return true;
    }
    event.preventDefault();
    view.target += up ? 1 : -1;
    move(view);
    return true;
  }

  return { browsing, onKey, reset };
}
