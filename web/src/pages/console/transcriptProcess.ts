import type { LiveItem, TranscriptEntry } from '../../../../shared/api.js';

const PROCESS_TYPES = new Set(['reasoning', 'plan', 'commandExecution', 'fileChange', 'webSearch', 'mcpToolCall',
  'dynamicToolCall', 'collabAgentToolCall', 'subAgentActivity', 'imageView', 'contextCompaction', 'sleep']);

export function entryTurnKey(entry: TranscriptEntry): string {
  return entry.turnId ? `t:${entry.turnId}` : entry.requestId ? `r:${entry.requestId}` : `e:${entry.id}`;
}

export function isProcessEntry(entry: TranscriptEntry): boolean {
  return entry.kind === 'approval' || entry.kind === 'autoReview' || PROCESS_TYPES.has(entry.data?.item?.type ?? entry.kind);
}

export type ProcessBlock<T = TranscriptEntry> = { kind: 'message'; entry: T } | { kind: 'process'; entries: T[] };

/** Full native summary text, available when the execution details are opened. */
export function reasoningSummaryText(item: Record<string, unknown>): string {
  return Array.isArray(item.summary) ? item.summary.filter(part => typeof part === 'string' && part.trim()).join('\n\n') : '';
}

/** The latest nonempty summary section replaces the status line as it streams. */
export function latestReasoningSummary(items: LiveItem[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!.item;
    if (item.type !== 'reasoning' || !Array.isArray(item.summary)) continue;
    for (let j = item.summary.length - 1; j >= 0; j--) {
      const part = item.summary[j];
      if (typeof part !== 'string') continue;
      const text = part.replace(/\*\*/g, '').replace(/^\s*#{1,6}\s+/, '').replace(/\s+/g, ' ').trim();
      if (text) return text;
    }
  }
  return '';
}

/** Use the same visibility rule for completed reasoning and execution counts. */
export function reasoningText(item: Record<string, unknown>): string {
  const summary = reasoningSummaryText(item);
  const content = Array.isArray(item.content) ? item.content.filter(Boolean).join('\n\n') : '';
  return summary || content;
}

function groupAdjacent<T>(entries: T[], isProcess: (entry: T) => boolean): ProcessBlock<T>[] {
  const blocks: ProcessBlock<T>[] = [];
  for (const entry of entries) {
    const last = blocks.at(-1);
    if (isProcess(entry)) {
      if (last?.kind === 'process') last.entries.push(entry);
      else blocks.push({ kind: 'process', entries: [entry] });
    } else blocks.push({ kind: 'message', entry });
  }
  return blocks;
}

/** Keep controls on incomplete history pages visible, but never scatter summary text. */
export function groupProcessEntries(entries: TranscriptEntry[], ended: boolean): ProcessBlock[] {
  const visible = ended ? entries.filter(entry => entry.data?.item?.type !== 'reasoning' || reasoningText(entry.data.item)) : entries;
  return groupAdjacent(visible, entry => ended ? isProcessEntry(entry) :
    entry.data?.item?.type === 'reasoning' && !!reasoningSummaryText(entry.data.item));
}

/** Live tools get their own detail groups; visible outputs and messages remain outside. */
export function groupLiveProcessItems(items: LiveItem[]): ProcessBlock<LiveItem>[] {
  return groupAdjacent(items, entry => !entry.media.length && PROCESS_TYPES.has(entry.item.type));
}

function itemFailed(item: Record<string, unknown> | undefined): boolean {
  return Boolean(item && (item.status === 'failed' || item.status === 'declined' || item.error || item.success === false
    || (typeof item.exitCode === 'number' && item.exitCode !== 0)));
}

export function processFailureCount(entries: TranscriptEntry[]): number {
  return entries.filter(entry => itemFailed(entry.data?.item)).length;
}

export function liveProcessSummary(entries: LiveItem[]): { count: number; active: number; failures: number } {
  // Keep empty completed reasoning items in the group identity, but count only things shown on expansion.
  const visible = entries.filter(entry => !entry.done || entry.item.type !== 'reasoning' || reasoningText(entry.item));
  return {
    count: visible.length,
    active: visible.filter(entry => !entry.done).length,
    failures: visible.filter(entry => itemFailed(entry.item)).length,
  };
}

type LiveIdentity = {
  turnId: string | null;
  requestId: string;
  itemIds: string[];
};

/** A mid-turn reload may fetch items already represented in the live snapshot. */
export function omitLiveDuplicates(entries: TranscriptEntry[], live: LiveIdentity | null, keepId?: number): TranscriptEntry[] {
  if (!live) return entries;
  const itemIds = new Set(live.itemIds);
  return entries.filter(entry => {
    if (entry.id === keepId || !itemIds.has(entry.data?.item?.id)) return true;
    const sameTurn = live.turnId && entry.turnId ? live.turnId === entry.turnId : live.requestId === entry.requestId;
    return !sameTurn;
  });
}
