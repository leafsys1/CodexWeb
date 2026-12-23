import type { AgyMessage, AgyTool } from './api';

export interface AgyAskQuestionItem {
  question: string;
  options: string[];
  isMultiSelect: boolean;
}

export interface PendingAgyQuestion {
  toolId: string;
  tool: AgyTool;
  questions: AgyAskQuestionItem[];
  fallbackAssistantId: string | null;
  fallbackText: string;
  needsDetailFetch: boolean;
}

export function isAgyAskQuestionTool(tool?: AgyTool | null): boolean {
  if (!tool) return false;
  const title = (tool.title || '').trim();
  return title === 'Run ask_question' || /\bask_question\b/i.test(title);
}

function normalizeQuestionEntry(raw: unknown): AgyAskQuestionItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const question = typeof obj.question === 'string'
    ? obj.question.trim()
    : typeof obj.title === 'string'
      ? obj.title.trim()
      : '';
  if (!question) return null;
  const rawOptions = Array.isArray(obj.options) ? obj.options : [];
  const options = rawOptions
    .map((opt) => {
      if (typeof opt === 'string') return opt.trim();
      if (opt && typeof opt === 'object' && typeof (opt as Record<string, unknown>).label === 'string') {
        return String((opt as Record<string, unknown>).label).trim();
      }
      return '';
    })
    .filter(Boolean);
  const isMultiSelect = Boolean(obj.is_multi_select ?? obj.isMultiSelect ?? obj.multiSelect);
  return { question, options, isMultiSelect };
}

export function parseAgyAskQuestions(input: unknown): AgyAskQuestionItem[] {
  if (!input || typeof input !== 'object') return [];
  const raw = (input as Record<string, unknown>).questions;
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list.map(normalizeQuestionEntry).filter((item): item is AgyAskQuestionItem => item !== null);
}

/**
 * Fallback parser for `agy acp`'s degraded plain-text ask_question emission:
 *   Question text...
 *   - [1] (Recommended) Option A
 *   - [2] Option B
 */
export function parseAgyFallbackQuestionText(text?: string | null): AgyAskQuestionItem[] {
  if (!text || !text.trim()) return [];
  const lines = text.split(/\r?\n/);
  const result: AgyAskQuestionItem[] = [];
  let currentQuestion: string[] = [];
  let currentOptions: string[] = [];
  const flush = () => {
    const q = currentQuestion.join('\n').trim();
    if (q && currentOptions.length > 0) {
      result.push({ question: q, options: currentOptions, isMultiSelect: false });
    }
    currentQuestion = [];
    currentOptions = [];
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const optMatch = /^[-*]\s*\[(\d+)\]\s*(.+)$/.exec(line);
    if (optMatch) {
      currentOptions.push(optMatch[2]!.trim());
      continue;
    }
    if (!line) {
      if (currentOptions.length > 0) flush();
      continue;
    }
    if (currentOptions.length > 0) flush();
    currentQuestion.push(line);
  }
  if (currentOptions.length > 0) flush();
  return result;
}

/**
 * Locate an unanswered `Run ask_question` tool call in the trailing assistant turn
 * (after the last user message). Works both when `tool.input` is inline and when
 * `slim=1` stripped `tool.input` (falling back to the trailing `- [1] ...` message
 * until full tool details are loaded).
 */
export function findPendingAgyQuestion(messages: AgyMessage[], busy: boolean): PendingAgyQuestion | null {
  if (busy || !messages.length) return null;
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  let askIdx = -1;
  for (let i = messages.length - 1; i > lastUserIdx; i--) {
    const m = messages[i]!;
    if (m.role === 'tool' && m.tool && isAgyAskQuestionTool(m.tool)) {
      const st = (m.tool.status ?? '').trim().toLowerCase();
      if (!st || st === 'pending' || st === 'in_progress' || st === 'running') {
        askIdx = i;
        break;
      }
      // Already completed / cancelled
      return null;
    }
  }
  if (askIdx < 0) return null;
  const toolMsg = messages[askIdx]!;
  const tool = toolMsg.tool!;
  const inlineQuestions = parseAgyAskQuestions(tool.input);

  // Look for `agy acp`'s degraded `- [1] ...` assistant message emitted right after `Run ask_question`.
  let fallbackAssistantId: string | null = null;
  let fallbackText = '';
  for (let i = askIdx + 1; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === 'assistant' && m.text?.trim()) {
      const parsed = parseAgyFallbackQuestionText(m.text);
      if (parsed.length > 0) {
        fallbackAssistantId = m.id;
        fallbackText = m.text;
        break;
      }
    }
  }

  const questions = inlineQuestions.length > 0 ? inlineQuestions : parseAgyFallbackQuestionText(fallbackText);
  const needsDetailFetch = inlineQuestions.length === 0 && Boolean(tool.hasDetails);
  if (questions.length === 0 && !needsDetailFetch) return null;

  return {
    toolId: tool.id || toolMsg.id,
    tool,
    questions,
    fallbackAssistantId,
    fallbackText,
    needsDetailFetch,
  };
}

export function hasPendingAgyQuestion(messages: AgyMessage[] | undefined, busy: boolean): boolean {
  if (!messages?.length) return false;
  return findPendingAgyQuestion(messages, busy) !== null;
}

export function stripRecommendedPrefix(option: string): { recommended: boolean; label: string } {
  const match = /^\s*\(\s*recommended\s*\)\s*/i.exec(option);
  if (!match) return { recommended: false, label: option.trim() };
  return { recommended: true, label: option.slice(match[0].length).trim() };
}

export function formatAgyQuestionAnswers(questions: AgyAskQuestionItem[], answers: string[]): string {
  if (questions.length === 1) {
    return `${questions[0]!.question}\n${answers[0]?.trim() ?? ''}`.trim();
  }
  return questions
    .map((q, i) => `${i + 1}. ${q.question}\n${answers[i]?.trim() ?? ''}`)
    .join('\n\n');
}
