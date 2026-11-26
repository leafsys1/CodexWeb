import type { MessageTiming, TranscriptEntry } from '../../../../shared/api.js';
import type { Lang } from '../../../../shared/i18n/index.js';

export interface MessageStamp { at: number; kind: 'started' | 'completed' | 'recorded' }

export function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 8.64e15;
}

export function messageStamp(timing?: Partial<MessageTiming> | null, recordedAt?: unknown): MessageStamp | null {
  if (validTime(timing?.startedAt)) return { at: timing.startedAt, kind: 'started' };
  if (validTime(timing?.completedAt)) return { at: timing.completedAt, kind: 'completed' };
  if (validTime(timing?.recordedAt)) return { at: timing.recordedAt, kind: 'recorded' };
  return validTime(recordedAt) ? { at: recordedAt, kind: 'recorded' } : null;
}

/** Import time is not the original message time. Never use the browser's current time as a fallback. */
export function storedMessageStamp(entry: TranscriptEntry): MessageStamp | null {
  return messageStamp(entry.data?.timing,
    entry.data?.recordedAt ?? (entry.requestId !== null && !entry.data?.imported ? entry.createdAt : undefined));
}

export function turnEndStamp(entry: TranscriptEntry): MessageStamp | null {
  return validTime(entry.data?.completedAt) ? { at: entry.data.completedAt, kind: 'completed' } : storedMessageStamp(entry);
}

/** Minute-resolution display only; stored lifecycle timestamps retain their full precision. */
export function formatMessageTime(lang: Lang, at: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat(lang, { year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone ? {timeZone} : {}) }).formatToParts(at);
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day} ${fields.hour}:${fields.minute}`;
}
