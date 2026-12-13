import { useSyncExternalStore } from 'react';

export interface SavedHighlight {
  id: string;
  sessionKey: string;
  app: 'codex' | 'agy';
  sessionId: string;
  sessionTitle: string;
  text: string;
  createdAt: number;
}

export interface SavedKnowledgeCard {
  id: string;
  app: 'codex' | 'agy';
  sessionId: string;
  sessionTitle: string;
  messageKey: string;
  excerpt: string;
  markdown: string;
  createdAt: number;
}

const HIGHLIGHTS_KEY = 'cc.reading.highlights.v1';
const CARDS_KEY = 'cc.reading.cards.v1';
const listeners = new Set<() => void>();

let highlightsCache: SavedHighlight[] | null = null;
let cardsCache: SavedKnowledgeCard[] | null = null;

function notify() {
  for (const fn of listeners) fn();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function loadHighlights(): SavedHighlight[] {
  if (highlightsCache) return highlightsCache;
  try {
    const raw = JSON.parse(localStorage.getItem(HIGHLIGHTS_KEY) || '[]');
    highlightsCache = Array.isArray(raw) ? raw.filter(item => item && typeof item.id === 'string' && typeof item.text === 'string') : [];
  } catch {
    highlightsCache = [];
  }
  return highlightsCache;
}

function persistHighlights(next: SavedHighlight[]) {
  highlightsCache = next;
  try { localStorage.setItem(HIGHLIGHTS_KEY, JSON.stringify(next.slice(0, 500))); } catch { /* ignore */ }
  notify();
}

function loadCards(): SavedKnowledgeCard[] {
  if (cardsCache) return cardsCache;
  try {
    const raw = JSON.parse(localStorage.getItem(CARDS_KEY) || '[]');
    cardsCache = Array.isArray(raw) ? raw.filter(item => item && typeof item.id === 'string' && typeof item.markdown === 'string') : [];
  } catch {
    cardsCache = [];
  }
  return cardsCache;
}

function persistCards(next: SavedKnowledgeCard[]) {
  cardsCache = next;
  try { localStorage.setItem(CARDS_KEY, JSON.stringify(next.slice(0, 300))); } catch { /* ignore */ }
  notify();
}

export function addHighlight(input: Omit<SavedHighlight, 'id' | 'createdAt'>): SavedHighlight | null {
  const clean = input.text.replace(/\s+/g, ' ').trim();
  if (clean.length < 2) return null;
  const list = loadHighlights();
  const existing = list.find(h => h.sessionKey === input.sessionKey && h.text === clean);
  if (existing) return existing;
  const created: SavedHighlight = {
    ...input,
    text: clean.slice(0, 1200),
    id: `hl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
  };
  persistHighlights([created, ...list]);
  return created;
}

export function removeHighlight(id: string): void {
  const list = loadHighlights();
  const next = list.filter(h => h.id !== id);
  if (next.length !== list.length) persistHighlights(next);
}

export function useAllHighlights(): SavedHighlight[] {
  return useSyncExternalStore(subscribe, loadHighlights, () => []);
}

export function useSessionHighlights(sessionKey: string): SavedHighlight[] {
  const all = useAllHighlights();
  return all.filter(h => h.sessionKey === sessionKey);
}

export function makeCardId(app: 'codex' | 'agy', sessionId: string, messageKey: string): string {
  return `${app}:${sessionId}:${messageKey}`;
}

export function isKnowledgeCardSaved(id: string): boolean {
  return loadCards().some(c => c.id === id);
}

export function toggleKnowledgeCard(input: Omit<SavedKnowledgeCard, 'id' | 'createdAt' | 'excerpt'>): boolean {
  const id = makeCardId(input.app, input.sessionId, input.messageKey);
  const list = loadCards();
  const exists = list.some(c => c.id === id);
  if (exists) {
    persistCards(list.filter(c => c.id !== id));
    return false;
  }
  const plain = input.markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`_~\-\[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const created: SavedKnowledgeCard = {
    ...input,
    id,
    excerpt: plain.slice(0, 180),
    createdAt: Date.now(),
  };
  persistCards([created, ...list]);
  return true;
}

export function removeKnowledgeCard(id: string): void {
  const list = loadCards();
  const next = list.filter(c => c.id !== id);
  if (next.length !== list.length) persistCards(next);
}

export function useKnowledgeCards(): SavedKnowledgeCard[] {
  return useSyncExternalStore(subscribe, loadCards, () => []);
}

export function useKnowledgeCardSaved(id: string): boolean {
  const cards = useKnowledgeCards();
  return cards.some(c => c.id === id);
}

/**
 * Safely wraps matching highlight quotes inside rendered markdown text nodes with
 * <mark class="reading-highlight"> without disturbing code blocks or interactive buttons.
 */
export function applyTranscriptHighlights(container: HTMLElement | null, highlights: SavedHighlight[]): void {
  if (!container) return;
  // Unwrap stale marks first so removals reflect immediately
  for (const mark of Array.from(container.querySelectorAll<HTMLElement>('mark.reading-highlight'))) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  }
  if (!highlights.length) return;
  const markdownRoots = container.querySelectorAll<HTMLElement>('.msg-agent > .markdown');
  for (const hl of highlights) {
    const needle = hl.text.trim();
    if (needle.length < 2) continue;
    let applied = false;
    for (const root of markdownRoots) {
      if (applied) break;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (parent.closest('pre, code, button, mark.reading-highlight, .mermaid-figure')) return NodeFilter.FILTER_REJECT;
          return node.textContent && node.textContent.includes(needle) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
      });
      const textNode = walker.nextNode() as Text | null;
      if (!textNode || !textNode.textContent) continue;
      const idx = textNode.textContent.indexOf(needle);
      if (idx < 0) continue;
      try {
        const range = document.createRange();
        range.setStart(textNode, idx);
        range.setEnd(textNode, idx + needle.length);
        const mark = document.createElement('mark');
        mark.className = 'reading-highlight';
        mark.dataset.highlightId = hl.id;
        range.surroundContents(mark);
        applied = true;
      } catch {
        // Ignore split-node edge cases
      }
    }
  }
}

export function flashReadingTarget(node: HTMLElement | null): void {
  if (!node) return;
  node.classList.remove('reading-jump-flash');
  void node.offsetWidth;
  node.classList.add('reading-jump-flash');
  window.setTimeout(() => node.classList.remove('reading-jump-flash'), 1400);
}
