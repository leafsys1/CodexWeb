import type { ReactNode } from 'react';

export function textMatches(text: string, query: string, limit = 400): Array<{ start: number; end: number }> {
  if (!query) return [];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const matches: Array<{ start: number; end: number }> = [];
  let match: RegExpExecArray | null;
  while (matches.length < limit && (match = pattern.exec(text))) matches.push({ start: match.index, end: match.index + match[0].length });
  return matches;
}

/** Literal matching, rendered as text so snippets never introduce HTML. */
export function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const parts: ReactNode[] = [];
  let start = 0;
  for (const match of textMatches(text, query)) {
    parts.push(text.slice(start, match.start), <mark key={match.start}>{text.slice(match.start, match.end)}</mark>);
    start = match.end;
  }
  parts.push(text.slice(start));
  return <>{parts}</>;
}
