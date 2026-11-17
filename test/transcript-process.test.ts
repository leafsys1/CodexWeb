import { expect, it } from 'vitest';
import type { TranscriptEntry } from '../shared/api.js';
import { entryTurnKey, groupProcessEntries, isProcessEntry, processFailureCount, reasoningText } from '../web/src/pages/console/transcriptProcess.js';
const e = (id: number, kind: string, item: object = {}): TranscriptEntry => ({ id, kind, requestId: 'r', turnId: 't', createdAt: id, data: { item: { type: kind, ...(kind === 'reasoning' ? { summary: ['Thinking summary'] } : {}), ...item } } });
it('folds adjacent execution entries while retaining user, commentary and final messages in order', () => {
  const entries = [e(1,'userMessage'),e(2,'reasoning'),e(3,'commandExecution'),e(4,'agentMessage',{phase:'commentary'}),e(5,'mcpToolCall'),e(6,'agentMessage',{phase:'final_answer'}),e(7,'turnEnd')];
  expect(groupProcessEntries(entries,true).map(block => block.kind === 'message' ? block.entry.id : block.entries.map(entry=>entry.id)))
    .toEqual([1,[2,3],4,[5],6,7]);
});
it('does not fold any entries without a confirmed turn end, even when individual tools are done', () => {
  const entries = [e(1,'commandExecution',{status:'completed'}),e(2,'reasoning')];
  expect(groupProcessEntries(entries,false)).toEqual(entries.map(entry=>({kind:'message',entry})));
});
it('keeps questions, generated output and unknown message types available outside execution groups', () => {
  for (const kind of ['agentMessage','userMessage','steer','question','media','imageGeneration','futureMessage']) expect(isProcessEntry(e(1,kind))).toBe(false);
  for (const kind of ['reasoning','plan','commandExecution','fileChange','webSearch','mcpToolCall','imageView','contextCompaction','approval','autoReview']) expect(isProcessEntry(e(1,kind))).toBe(true);
});
it('surfaces execution errors on the collapsed summary without double counting one item', () => {
  expect(processFailureCount([e(1,'commandExecution',{exitCode:0}),e(2,'commandExecution',{exitCode:2,status:'failed'}),e(3,'mcpToolCall',{error:{message:'failed'}}),e(4,'fileChange',{status:'declined'})])).toBe(3);
});
it('uses distinct native turn/request identities, including legacy entries', () => {
  expect(entryTurnKey(e(1,'agentMessage'))).toBe('t:t');
  expect(entryTurnKey({...e(1,'agentMessage'),turnId:null,requestId:'t'})).toBe('r:t');
  expect(entryTurnKey({...e(1,'agentMessage'),turnId:null,requestId:null})).toBe('e:1');
});
it('counts three visible commands rather than five records with two empty reasoning items', () => {
  const entries = [e(1,'commandExecution'), e(2,'commandExecution'), e(3,'reasoning',{summary:[],content:[]}), e(4,'commandExecution'), e(5,'reasoning',{summary:[],content:[]})];
  const blocks = groupProcessEntries(entries,true);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]).toMatchObject({kind:'process',entries:[{id:1},{id:2},{id:4}]});
  expect(groupProcessEntries(entries,false)).toHaveLength(5);
  expect(groupProcessEntries([entries[2]!,entries[4]!],true)).toEqual([]);
});
it('keeps nonempty reasoning summaries and raw content visible and counted', () => {
  expect(reasoningText({summary:['Summary'],content:['Raw']})).toBe('Summary');
  expect(reasoningText({summary:[],content:['Raw']})).toBe('Raw');
  const entries = [e(1,'reasoning'),e(2,'reasoning',{summary:[],content:['Raw']})];
  expect(groupProcessEntries(entries,true)).toEqual([{kind:'process',entries}]);
});
