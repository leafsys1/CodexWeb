import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '../shared/api.js';
import { formatMessageTime, messageStamp, storedMessageStamp, turnEndStamp } from '../web/src/pages/console/messageTimes.js';

const at = Date.UTC(2026, 10, 16, 16, 2, 3);
const entry = (patch: Partial<TranscriptEntry> = {}): TranscriptEntry => ({id: 1, requestId: 'r', turnId: 't',
  kind: 'agentMessage', data: {}, createdAt: at + 9000, ...patch});

describe('message time evidence', () => {
  it('keeps the native start across completion and later storage', () => {
    expect(messageStamp({startedAt: at, completedAt: at + 5000, recordedAt: at + 10})).toEqual({at, kind: 'started'});
    expect(messageStamp({completedAt: at + 5000}, at + 9000)).toEqual({at: at + 5000, kind: 'completed'});
  });

  it('labels a legacy server record separately from a native lifecycle time', () => {
    expect(storedMessageStamp(entry())).toEqual({at: at + 9000, kind: 'recorded'});
    expect(storedMessageStamp(entry({data: {timing: {startedAt: at, completedAt: at + 5000, recordedAt: at + 10}}})))
      .toEqual({at, kind: 'started'});
  });

  it('does not turn bulk import time or missing fields into original generation time', () => {
    expect(storedMessageStamp(entry({requestId: null}))).toBeNull();
    expect(storedMessageStamp(entry({data: {imported: true}}))).toBeNull();
    expect(messageStamp()).toBeNull();
    for (const bad of [0, -1, NaN, Infinity, 9e15]) expect(messageStamp({startedAt: bad}, bad)).toBeNull();
  });

  it('uses a turn completion time for the footer without borrowing the last message time', () => {
    expect(turnEndStamp(entry({kind: 'turnEnd', data: {completedAt: at + 20000}})))
      .toEqual({at: at + 20000, kind: 'completed'});
    expect(turnEndStamp(entry({requestId: null, kind: 'turnEnd', data: {completedAt: at + 20000}})))
      .toEqual({at: at + 20000, kind: 'completed'});
    expect(turnEndStamp(entry({requestId: null, kind: 'turnEnd'}))).toBeNull();
  });

  it('preserves explicit server-recorded steering time', () => {
    expect(storedMessageStamp(entry({kind: 'steer', data: {recordedAt: at + 12000}})))
      .toEqual({at: at + 12000, kind: 'recorded'});
  });

  it('renders minutes, midnight, local dates and different zones without seconds or AM/PM', () => {
    expect(formatMessageTime('zh-CN', at, 'Asia/Shanghai')).toBe('2026-11-17 00:02');
    expect(formatMessageTime('en', at, 'UTC')).toBe('2026-11-16 16:02');
    expect(formatMessageTime('en', at, 'America/Los_Angeles')).toBe('2026-11-16 08:02');
    expect(formatMessageTime('en', at + 1000, 'UTC')).toBe(formatMessageTime('en', at, 'UTC'));
    expect(messageStamp({startedAt: at})).toEqual({at, kind: 'started'});
  });
});
