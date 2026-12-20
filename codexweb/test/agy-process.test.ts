import { describe, expect, it } from 'vitest';
import type { AgyMessage } from '../web/src/pages/agy/api';
import { groupAgyMessages, latestAgyLiveStatus, summarizeAgyProcessGroup } from '../web/src/pages/agy/agyProcess';

describe('agyProcess grouping & summary', () => {
  it('groups consecutive thinking/tool/plan items while keeping user and assistant phase updates outside', () => {
    const msgs: AgyMessage[] = [
      { id: 'u1', role: 'user', text: 'Check v3.2' },
      { id: 't1', role: 'thinking', text: 'Planning check' },
      { id: 'c1', role: 'tool', tool: { title: 'Read result.md', status: 'completed' } },
      { id: 'c2', role: 'tool', tool: { title: 'Run audit', status: 'failed' } },
      { id: 'a1', role: 'assistant', text: 'Phase 1 done, now checking 333 microbenchmarks.' },
      { id: 't2', role: 'thinking', text: 'Running verification' },
      { id: 'c3', role: 'tool', tool: { title: 'Verify 9/9 hits', status: 'in_progress' } },
      { id: 't_empty', role: 'thinking', text: '   ' },
    ];

    const blocks = groupAgyMessages(msgs);
    expect(blocks.map(b => b.kind)).toEqual(['message', 'process', 'message', 'process']);

    const firstProc = blocks[1]!;
    expect(firstProc.kind === 'process' && firstProc.items.map(x => x.id)).toEqual(['t1', 'c1', 'c2']);
    if (firstProc.kind === 'process') {
      expect(summarizeAgyProcessGroup(firstProc.items, false)).toEqual({ count: 3, active: 0, failures: 1 });
    }

    const secondProc = blocks[3]!;
    expect(secondProc.kind === 'process' && secondProc.items.map(x => x.id)).toEqual(['t2', 'c3']);
    if (secondProc.kind === 'process') {
      expect(summarizeAgyProcessGroup(secondProc.items, true)).toEqual({ count: 2, active: 1, failures: 0 });
    }
  });

  it('never merges process items across handoffBoundary', () => {
    const msgs: AgyMessage[] = [
      { id: 'h1', role: 'tool', tool: { title: 'Old tool', status: 'completed' } },
      { id: 'n1', role: 'tool', tool: { title: 'New tool', status: 'completed' } },
    ];
    const blocks = groupAgyMessages(msgs, 0, 1);
    expect(blocks.length).toBe(2);
    expect(blocks[0]!.showDivider).toBe(false);
    expect(blocks[1]!.showDivider).toBe(true);
  });

  it('extracts concise live status from active tool or latest thinking headline', () => {
    const runningTool: AgyMessage[] = [
      { id: 'u1', role: 'user', text: 'Go' },
      { id: 't1', role: 'thinking', text: '**Checking benchmark**' },
      { id: 'c1', role: 'tool', tool: { title: 'Run pytest suite', status: 'in_progress' } },
    ];
    expect(latestAgyLiveStatus(runningTool)).toBe('Run pytest suite');

    const thinkingOnly: AgyMessage[] = [
      { id: 'u1', role: 'user', text: 'Go' },
      { id: 'c1', role: 'tool', tool: { title: 'Read file', status: 'completed' } },
      { id: 't2', role: 'thinking', text: 'First paragraph\n\n**Auditing confidence intervals**\nDetails here' },
    ];
    expect(latestAgyLiveStatus(thinkingOnly)).toBe('Auditing confidence intervals');
  });
});
