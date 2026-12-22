import type { AgyMessage, AgyTool } from './api';
import { isAgyAskQuestionTool } from './agyQuestions';

export type AgyTranscriptBlock =
  | { kind: 'message'; item: AgyMessage; index: number; showDivider: boolean }
  | { kind: 'process'; items: AgyMessage[]; startIndex: number; showDivider: boolean };

const ACTIVE_TOOL_STATUSES = new Set(['pending', 'in_progress', 'inprogress', 'running', 'queued', 'started']);
const FAILED_TOOL_STATUSES = new Set(['failed', 'error', 'declined', 'cancelled', 'canceled', 'rejected']);

export function isAgyProcessMessage(item: AgyMessage): boolean {
  return item.role === 'tool' || item.role === 'thinking' || item.role === 'plan';
}

export function isAgyToolActive(tool?: AgyTool, sessionBusy = false): boolean {
  if (!tool) return false;
  if (isAgyAskQuestionTool(tool) && !sessionBusy) return false;
  const status = (tool.status ?? '').trim().toLowerCase();
  if (!status) return sessionBusy;
  return ACTIVE_TOOL_STATUSES.has(status);
}

export function isAgyToolFailed(tool?: AgyTool): boolean {
  if (!tool) return false;
  const status = (tool.status ?? '').trim().toLowerCase();
  return FAILED_TOOL_STATUSES.has(status);
}

/**
 * Group consecutive tool / thinking / plan items into compact collapsible process blocks,
 * leaving user prompts and assistant phase/final messages prominently outside the fold.
 */
export function groupAgyMessages(
  messages: AgyMessage[],
  startOffset = 0,
  handoffBoundary = 0,
): AgyTranscriptBlock[] {
  const blocks: AgyTranscriptBlock[] = [];
  for (let offset = 0; offset < messages.length; offset++) {
    const item = messages[offset]!;
    const index = startOffset + offset;
    const showDivider = handoffBoundary > 0 && index === handoffBoundary;
    if (isAgyProcessMessage(item)) {
      // Skip empty completed thinking placeholders that have nothing to show on expansion.
      if (item.role === 'thinking' && !item.text?.trim()) continue;
      const last = blocks.at(-1);
      if (last?.kind === 'process' && !showDivider) {
        last.items.push(item);
      } else {
        blocks.push({ kind: 'process', items: [item], startIndex: index, showDivider });
      }
    } else {
      blocks.push({ kind: 'message', item, index, showDivider });
    }
  }
  return blocks;
}

export function summarizeAgyProcessGroup(
  items: AgyMessage[],
  isLiveTail: boolean,
): { count: number; active: number; failures: number } {
  let active = 0;
  let failures = 0;
  for (const item of items) {
    if (item.role === 'tool' && item.tool) {
      if (isAgyToolActive(item.tool, isLiveTail)) active++;
      else if (isAgyToolFailed(item.tool)) failures++;
    }
  }
  // If the session is currently busy and the tail item is a live thinking block with no running tools yet, reflect 1 active step.
  if (isLiveTail && active === 0 && items.at(-1)?.role === 'thinking') {
    active = 1;
  }
  return { count: items.length, active, failures };
}

function cleanSnippet(raw: string): string {
  return raw
    .replace(/\*\*/g, '')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract a concise one-line live progress headline from the active turn's latest
 * running tool or reasoning summary, matching Codex's live-reasoning-status bar.
 */
export function latestAgyLiveStatus(messages: AgyMessage[]): string {
  let turnStart = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'user') {
      turnStart = i + 1;
      break;
    }
  }
  for (let i = messages.length - 1; i >= turnStart; i--) {
    const item = messages[i]!;
    if (item.role === 'tool' && item.tool && isAgyToolActive(item.tool, true)) {
      const title = cleanSnippet(item.tool.title || '');
      if (title) return title;
    }
    if (item.role === 'thinking' && item.text) {
      const paragraphs = item.text.split(/\n{2,}/);
      for (let j = paragraphs.length - 1; j >= 0; j--) {
        const line = cleanSnippet(paragraphs[j]!.split('\n')[0] ?? '');
        if (line) return line.slice(0, 140);
      }
    }
  }
  return '';
}
