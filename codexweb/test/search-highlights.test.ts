import { expect, it } from 'vitest';
import { textMatches } from '../web/src/components/HighlightedText';

it('highlights literal punctuation, case variants, and the correct offsets after Unicode text', () => {
  const text = 'İ 😀 Engram enGRAM a.*[b] aZZb';
  expect(textMatches(text, 'engram').map((m) => text.slice(m.start, m.end))).toEqual(['Engram', 'enGRAM']);
  expect(textMatches(text, 'a.*[b]').map((m) => text.slice(m.start, m.end))).toEqual(['a.*[b]']);
  expect(textMatches(text, '')).toEqual([]);
  expect(textMatches('a'.repeat(1000), 'a')).toHaveLength(400);
});
