import type { AsyncUserInputQuestion } from '../../../../shared/codex.js';

/** Inspect native metadata only; never interpret ordinary Markdown as an actionable form. */
export function asyncQuestions(item: { type: string; delivery?: unknown; questions?: unknown }): AsyncUserInputQuestion[] {
  if (item.type !== 'agentMessage' || item.delivery !== 'async' || !Array.isArray(item.questions)) return [];
  return item.questions.flatMap((q: unknown) => {
    if (!q || typeof q !== 'object' || !('title' in q) || typeof q.title !== 'string' || !q.title.trim()) return [];
    const options = 'options' in q && Array.isArray(q.options) ? q.options.filter((s): s is string => typeof s === 'string' && !!s.trim()) : null;
    return [{ title: q.title, options }];
  });
}

/** Async questions are answered with ordinary conversational input, not a synchronous RPC reply. */
export function asyncAnswerText(questions: AsyncUserInputQuestion[], answers: string[]): string {
  return questions.map((q, i) => `${q.title}\n${answers[i]?.trim() ?? ''}`).join('\n\n');
}
