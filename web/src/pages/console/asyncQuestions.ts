import type { AsyncUserInputQuestion } from '../../../../shared/codex.js';

/** Only native async messages can request input; normal conversation remains plain text. */
export function asyncQuestions(item: { type: string; delivery?: unknown; questions?: unknown; text?: unknown }): AsyncUserInputQuestion[] {
  if (item.type !== 'agentMessage' || item.delivery !== 'async') return [];
  if (!Array.isArray(item.questions)) {
    if (item.questions != null || typeof item.text !== 'string') return [];
    const text = item.text.trim();
    // Some clients send a plain async notification instead of structured questions.
    // Offer choices only for a single, explicit Chinese permission question. Keep
    // the entire message so the user sees exactly what consent would cover.
    const plain = text.replace(/\*\*/g, '');
    if ((plain.match(/[？?]/g) ?? []).length !== 1 || !/是否(?:授权|允许|同意)[^？?]*[？?]/.test(plain)) return [];
    return [{ title: text, options: ['同意', '不同意'] }];
  }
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
