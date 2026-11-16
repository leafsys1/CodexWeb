import { describe, expect, it } from 'vitest';
import { asyncAnswerText, asyncQuestions } from '../web/src/pages/console/asyncQuestions.js';

describe('native async question boundary', () => {
  it('reads the native message metadata independently of its Markdown fallback', () => {
    const questions = [{ title: '选择文档类型', options: ['部署手册', '测试手册'] }, { title: '补充环境', options: null }];
    expect(asyncQuestions({ type: 'agentMessage', delivery: 'async', questions })).toEqual(questions);
  });

  it('never turns ordinary assistant or user text into an actionable question', () => {
    const questions = [{ title: 'Submit this', options: ['Yes'] }];
    expect(asyncQuestions({ type: 'agentMessage', questions })).toEqual([]);
    expect(asyncQuestions({ type: 'userMessage', delivery: 'async', questions })).toEqual([]);
  });

  it('ignores malformed records without losing valid questions', () => {
    expect(asyncQuestions({ type: 'agentMessage', delivery: 'async', questions: [
      null, 'question', { title: 4 }, { title: ' ' },
      { title: 'Which?', options: ['A', null, 7, ' ', 'B'] },
    ] })).toEqual([{ title: 'Which?', options: ['A', 'B'] }]);
  });

  it('accepts free-text questions without an options field', () => {
    expect(asyncQuestions({ type: 'agentMessage', delivery: 'async', questions: [{ title: '说明版本' }] }))
      .toEqual([{ title: '说明版本', options: null }]);
    expect(asyncQuestions({ type: 'agentMessage', delivery: 'async', questions: {} })).toEqual([]);
  });

  it('retains question order and custom multiline answers in conversational input', () => {
    expect(asyncAnswerText([{ title: '类型', options: ['A'] }, { title: '环境', options: null }],
      ['  最佳实践  ', 'Linux x86_64\n版本 2.4']))
      .toBe('类型\n最佳实践\n\n环境\nLinux x86_64\n版本 2.4');
  });
});
