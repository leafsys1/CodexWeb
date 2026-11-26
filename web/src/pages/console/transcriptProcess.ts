import type { TranscriptEntry } from '../../../../shared/api.js';

const PROCESS_TYPES = new Set(['reasoning', 'plan', 'commandExecution', 'fileChange', 'webSearch', 'mcpToolCall',
  'dynamicToolCall', 'collabAgentToolCall', 'subAgentActivity', 'imageView', 'contextCompaction']);

export function entryTurnKey(entry: TranscriptEntry): string {
  return entry.turnId ? `t:${entry.turnId}` : entry.requestId ? `r:${entry.requestId}` : `e:${entry.id}`;
}

export function isProcessEntry(entry: TranscriptEntry): boolean {
  return entry.kind === 'approval' || entry.kind === 'autoReview' || PROCESS_TYPES.has(entry.data?.item?.type ?? entry.kind);
}

export type ProcessBlock = { kind: 'message'; entry: TranscriptEntry } | { kind: 'process'; entries: TranscriptEntry[] };

/** Use the same visibility rule for completed reasoning and execution counts. */
export function reasoningText(item: Record<string, unknown>): string {
  const summary = Array.isArray(item.summary) ? item.summary.filter(Boolean).join('\n\n') : '';
  const content = Array.isArray(item.content) ? item.content.filter(Boolean).join('\n\n') : '';
  return summary || content;
}

/** Fold adjacent execution entries only after a confirmed turn end; keep all message boundaries. */
export function groupProcessEntries(entries: TranscriptEntry[], ended: boolean): ProcessBlock[] {
  const blocks: ProcessBlock[] = [];
  for (const entry of entries) {
    if (ended && entry.data?.item?.type === 'reasoning' && !reasoningText(entry.data.item)) continue;
    const last = blocks.at(-1);
    if (ended && isProcessEntry(entry)) {
      if (last?.kind === 'process') last.entries.push(entry);
      else blocks.push({ kind: 'process', entries: [entry] });
    } else blocks.push({ kind: 'message', entry });
  }
  return blocks;
}

export function processFailureCount(entries: TranscriptEntry[]): number {
  return entries.filter(entry => {
    const item = entry.data?.item;
    return item && (item.status === 'failed' || item.status === 'declined' || item.error
      || (typeof item.exitCode === 'number' && item.exitCode !== 0));
  }).length;
}
