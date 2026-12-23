import { describe, it, expect } from 'vitest';
import { findPendingAgyQuestion, formatAgyQuestionAnswers, parseAgyAskQuestions, stripRecommendedPrefix } from '../web/src/pages/agy/agyQuestions';
import { isAgyToolActive } from '../web/src/pages/agy/agyProcess';

describe('AGY ask_question', () => {
  const tool = {title: 'Run ask_question', status:'pending'};
  const msg = {id:'q1',role:'tool' as const,tool};
  it('recognizes structured single and multiple choice questions and custom answers', () => {
    const questions = parseAgyAskQuestions({questions: JSON.stringify([
      {question:'First?', options:['(Recommended) A', 'B']},
      {title:'Second?', options:[{label:'C'},{label:'D'}], is_multi_select:true},
    ])});
    expect(questions[1]?.isMultiSelect).toBe(true);
    expect(stripRecommendedPrefix(questions[0]!.options[0]!)).toEqual({recommended:true,label:'A'});
    expect(formatAgyQuestionAnswers(questions,['custom','C, D'])).toContain('2. Second?\nC, D');
  });
  it('stops showing the pending tool as running and can read plain text options', () => {
    const messages = [msg,{role:'assistant' as const,id:'a1',text:'Pick one\n- [1] A\n- [2] B'}];
    expect(findPendingAgyQuestion(messages,false)?.questions[0]?.options).toEqual(['A','B']);
    expect(findPendingAgyQuestion(messages,true)).toBeNull();
    expect(isAgyToolActive(tool,false)).toBe(false);
    expect(findPendingAgyQuestion([...messages,{role:'user',id:'u1',text:'A'}],false)).toBeNull();
  });
  it('fetches trimmed tool details and ignores completed calls', () => {
    expect(findPendingAgyQuestion([{...msg,tool:{...tool,hasDetails:true}}],false)?.needsDetailFetch).toBe(true);
    expect(findPendingAgyQuestion([{...msg,tool:{...tool,hasDetails:true,status:'completed'}}],false)).toBeNull();
  });
});
