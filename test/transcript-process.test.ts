import { expect, it } from 'vitest';
import type { LiveItem, TranscriptEntry } from '../shared/api.js';
import { entryTurnKey, groupLiveProcessItems, groupProcessEntries, isProcessEntry, latestReasoningSummary, liveProcessSummary, omitLiveDuplicates, processFailureCount, reasoningSummaryText, reasoningText } from '../web/src/pages/console/transcriptProcess.js';
const e = (id: number, kind: string, item: object = {}): TranscriptEntry => ({ id, kind, requestId: 'r', turnId: 't', createdAt: id, data: { item: { type: kind, ...(kind === 'reasoning' ? { summary: ['Thinking summary'] } : {}), ...item } } });
it('folds adjacent execution entries and reasoning summaries while retaining messages in order', () => {
  const entries = [e(1,'userMessage'),e(2,'reasoning'),e(3,'commandExecution'),e(4,'agentMessage',{phase:'commentary'}),e(5,'mcpToolCall'),e(6,'agentMessage',{phase:'final_answer'}),e(7,'turnEnd')];
  expect(groupProcessEntries(entries,true).map(block => block.kind === 'message' ? block.entry.id : block.entries.map(entry=>entry.id)))
    .toEqual([1,[2,3],4,[5],6,7]);
});
it('keeps tools on an incomplete history page visible and retains summaries under execution details', () => {
  const entries = [e(1,'commandExecution',{status:'completed'}),e(2,'reasoning')];
  expect(groupProcessEntries(entries,false)).toEqual([{kind:'message',entry:entries[0]},{kind:'process',entries:[entries[1]]}]);
});
it('keeps questions, generated output and unknown message types available outside execution groups', () => {
  for (const kind of ['agentMessage','userMessage','steer','question','media','imageGeneration','futureMessage']) expect(isProcessEntry(e(1,kind))).toBe(false);
  for (const kind of ['reasoning','plan','commandExecution','fileChange','webSearch','mcpToolCall','subAgentActivity','imageView','contextCompaction','approval','autoReview']) expect(isProcessEntry(e(1,kind))).toBe(true);
  expect(isProcessEntry(e(1,'reasoning',{summary:[]}))).toBe(true);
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
it('keeps complete native reasoning text inside execution groups', () => {
  expect(reasoningText({summary:['Summary'],content:['Raw']})).toBe('Summary');
  expect(reasoningText({summary:[],content:['Raw']})).toBe('Raw');
  const entries = [e(1,'reasoning'),e(2,'reasoning',{summary:[],content:['Raw']})];
  expect(groupProcessEntries(entries,true)).toEqual([{kind:'process',entries}]);
  expect(reasoningSummaryText({summary:['','   ','**summary**'],content:['Other']})).toBe('**summary**');
});

it('groups native wait events with neighboring execution items in live and historical views', () => {
  const stored = [e(1,'commandExecution'), e(2,'sleep',{durationMs:15000}), e(3,'fileChange')];
  expect(groupProcessEntries(stored,true)).toEqual([{kind:'process',entries:stored}]);
  expect(processFailureCount(stored)).toBe(0);
  const live = [l('command','commandExecution'), l('wait','sleep',false,{durationMs:15000}), l('file','fileChange')];
  expect(groupLiveProcessItems(live)).toEqual([{kind:'process',entries:live}]);
  expect(liveProcessSummary(live)).toEqual({count:3,active:1,failures:0});
});


const l = (id: string, type: string, done = true, fields: object = {}): LiveItem => ({ item: { id, type, ...fields }, media: [], done });

it('updates a single status summary while leaving all live reasoning in its execution group', () => {
  const first = l('first','commandExecution');
  const waiting = l('reason','reasoning',false,{summary:[]});
  const last = l('last','fileChange');
  expect(groupLiveProcessItems([first,waiting,last])).toEqual([{kind:'process',entries:[first,waiting,last]}]);
  const described = l('reason','reasoning',false,{summary:['Checking results']});
  expect(groupLiveProcessItems([first,described,last])).toEqual([{kind:'process',entries:[first,described,last]}]);
  expect(latestReasoningSummary([first,waiting,last])).toBe('');
  expect(latestReasoningSummary([first,described,last])).toBe('Checking results');
  const updated = l('reason','reasoning',false,{summary:['Checking results','**Comparing\n thresholds**','   ']});
  expect(latestReasoningSummary([first,updated,last])).toBe('Comparing thresholds');
  expect(latestReasoningSummary([first,updated,l('next','reasoning',false,{summary:[]})])).toBe('Comparing thresholds');
  expect(latestReasoningSummary([updated,l('next','reasoning',true,{summary:['Newest']})])).toBe('Newest');
});

it('groups consecutive live tools while preserving commentary, questions, and generated media', () => {
  const items = [
    l('a', 'commandExecution'),
    l('b', 'fileChange'),
    l('c', 'subAgentActivity', true, { kind: 'completed' }),
    l('d', 'mcpToolCall', false),
    l('explain', 'agentMessage', false, { phase: 'commentary' }),
    l('e', 'dynamicToolCall'),
    l('question', 'agentMessage', true, { delivery: 'async', questions: [{ title: 'Question' }] }),
    l('f', 'collabAgentToolCall'),
    l('image', 'imageGeneration', false),
    { ...l('view', 'imageView'), media: [{ kind: 'image' }] as LiveItem['media'] },
    l('g', 'webSearch'),
    l('answer', 'agentMessage', true, { phase: 'final_answer' }),
  ];
  expect(groupLiveProcessItems(items).map(block => block.kind === 'message' ? block.entry.item.id : block.entries.map(entry => entry.item.id)))
    .toEqual([['a', 'b', 'c', 'd'], 'explain', ['e'], 'question', ['f'], 'image', 'view', ['g'], 'answer']);
});

it('maintains the same live group identity as tools stream, finish, and append', () => {
  const reasoning = l('reason', 'reasoning', false, { summary: [], content: [] });
  const command = l('cmd', 'commandExecution', false);
  const before = groupLiveProcessItems([reasoning, command]);
  const afterItems = [
    { ...reasoning, done: true },
    l('cmd', 'commandExecution', true, { status: 'failed', exitCode: 1 }),
    l('tool', 'dynamicToolCall', true, { success: false }),
    l('next', 'mcpToolCall', false),
  ];
  const after = groupLiveProcessItems(afterItems);
  expect(before[0]).toMatchObject({ kind: 'process', entries: [{ item: { id: 'reason' } }, { item: { id: 'cmd' } }] });
  expect(after[0]).toMatchObject({ kind: 'process', entries: [{ item: { id: 'reason' } }, { item: { id: 'cmd' } }, { item: { id: 'tool' } }, { item: { id: 'next' } }] });
  expect(liveProcessSummary(afterItems)).toEqual({ count: 3, active: 1, failures: 2 });
});

it('hides only exact live item duplicates, retains controls and the highlighted historical entry', () => {
  const entries = [
    e(1, 'userMessage', { id: 'prompt' }),
    e(2, 'commandExecution', { id: 'command' }),
    e(3, 'question'),
    e(4, 'approval'),
    e(5, 'steer'),
    { ...e(6, 'commandExecution', { id: 'command' }), turnId: 'old', requestId: 'old' },
    e(7, 'fileChange', { id: 'other' }),
    { ...e(8, 'commandExecution', { id: 'command' }), turnId: null },
  ];
  const active = { turnId: 't', requestId: 'r', itemIds: ['prompt', 'command'] };
  expect(omitLiveDuplicates(entries, active).map(entry => entry.id)).toEqual([3, 4, 5, 6, 7]);
  expect(omitLiveDuplicates(entries, active, 1).map(entry => entry.id)).toEqual([1, 3, 4, 5, 6, 7]);
  expect(omitLiveDuplicates(entries, null)).toEqual(entries);
});
