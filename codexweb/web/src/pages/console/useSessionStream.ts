import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { ActiveTurnSnapshot, ApprovalInfo, AutoReview, ContextWindowUsage, LiveItem, PendingQuestion, QueuedPrompt, ServerEvent, SessionInfo, ThreadGoal, TranscriptEntry, TranscriptPage, TurnKind } from '../../../../shared/api.js';
import type { ThreadItem, TokenUsageBreakdown, TurnPlanStep } from '../../../../shared/codex.js';
import { ApiFailure, authEvents, get, qs } from '../../api';

export interface LiveTurn {
  requestId: string;
  kind: TurnKind;
  turnId: string | null;
  prompt: string;
  startedAt: number;
  items: LiveItem[];
  plan: { explanation: string | null; steps: TurnPlanStep[] } | null;
  diff: string | null;
  usage: TokenUsageBreakdown | null;
  statusMessage: string | null;
  /** Steering messages sent from this page, shown until Codex echoes them. */
  steers: Array<{ text: string; recordedAt?: number }>;
}

interface State {
  entries: TranscriptEntry[];
  hasMore: boolean;
  hasNewer: boolean;
  loaded: boolean;
  error: unknown;
  live: LiveTurn | null;
  contextWindow: ContextWindowUsage | null;
  approvals: ApprovalInfo[];
  questions: PendingQuestion[];
  /** Automatic reviews of the running turn's approval requests. */
  reviews: AutoReview[];
  queue: { queue: QueuedPrompt[]; paused: boolean };
  /** Latest goal from the stream; undefined until Codex reports one. */
  goal: ThreadGoal | null | undefined;
  supportsGoalUpdate: boolean | undefined;
  connected: boolean;
}

type Action =
  | { type: 'reset' }
  | { type: 'history'; entries: TranscriptEntry[]; hasMore: boolean; hasNewer?: boolean; latestId?: number; preserveContext?: boolean; reconnect?: boolean; clearLive?: string }
  | { type: 'older'; entries: TranscriptEntry[]; hasMore: boolean }
  | { type: 'newer'; entries: TranscriptEntry[]; hasNewer: boolean }
  | { type: 'error'; error: unknown }
  | { type: 'connected'; value: boolean }
  | { type: 'goalRead'; goal: ThreadGoal | null | undefined; supportsGoalUpdate: boolean }
  | { type: 'events'; events: ServerEvent[] }
  | { type: 'optimistic'; requestId: string; turnId: string | null; prompt: string; kind: TurnKind }
  | { type: 'steer'; text: string; recordedAt?: number };

const initial: State = {
  entries: [],
  hasMore: false,
  hasNewer: false,
  loaded: false,
  error: null,
  live: null,
  contextWindow: null,
  approvals: [],
  questions: [],
  reviews: [],
  queue: { queue: [], paused: false },
  goal: undefined,
  supportsGoalUpdate: undefined,
  connected: false,
};

function fromSnapshot(s: ActiveTurnSnapshot): LiveTurn {
  return {
    requestId: s.requestId,
    kind: s.kind,
    turnId: s.turnId,
    prompt: s.prompt,
    startedAt: s.startedAt,
    items: s.items,
    plan: s.plan,
    diff: s.diff,
    usage: s.usage,
    statusMessage: s.statusMessage,
    steers: [],
  };
}

function emptyLive(requestId: string, turnId: string | null, prompt: string, kind: TurnKind = 'prompt', startedAt = 0): LiveTurn {
  return { requestId, kind, turnId, prompt, startedAt, items: [], plan: null, diff: null, usage: null, statusMessage: null, steers: [] };
}

function upsertItem(items: LiveItem[], next: LiveItem): LiveItem[] {
  const i = items.findIndex((x) => x.item.id === next.item.id);
  if (i === -1) return [...items, next];
  const copy = items.slice();
  copy[i] = next;
  return copy;
}

function applyDelta(item: ThreadItem & Record<string, any>, field: 'text' | 'summary' | 'output' | 'content', delta: string, index = 0): ThreadItem {
  if (field === 'text') return { ...item, text: (item.text ?? '') + delta };
  if (field === 'output') return { ...item, aggregatedOutput: (item.aggregatedOutput ?? '') + delta };
  const key = field === 'content' ? 'content' : 'summary';
  const parts: string[] = Array.isArray(item[key]) ? item[key].slice() : [];
  while (parts.length <= index) parts.push('');
  parts[index] += delta;
  return { ...item, [key]: parts };
}

function applyEvent(state: State, ev: ServerEvent): State {
  switch (ev.type) {
    case 'snapshot':
      return {
        ...state,
        live: ev.turn ? fromSnapshot(ev.turn) : null,
        contextWindow: ev.contextUsage ?? null,
        approvals: ev.turn?.approvals ?? [],
        questions: ev.turn?.questions ?? [],
        reviews: ev.turn?.reviews ?? [],
      };
    case 'turn_started': {
      const live =
        state.live && state.live.requestId === ev.requestId
          ? { ...state.live, turnId: ev.turnId, kind: ev.kind }
          : emptyLive(ev.requestId, ev.turnId, ev.prompt, ev.kind, ev.startedAt);
      return { ...state, live };
    }
    case 'item_started': {
      const live = state.live ?? emptyLive('', ev.turnId, '');
      return { ...state, live: { ...live, items: upsertItem(live.items, { item: ev.item, done: false, media: [], timing: ev.timing }) } };
    }
    case 'item_delta': {
      if (!state.live) return state;
      const existing = state.live.items.find((x) => x.item.id === ev.itemId);
      if (!existing) return state;
      const item = applyDelta(existing.item as ThreadItem & Record<string, any>, ev.field, ev.delta, ev.index);
      return { ...state, live: { ...state.live, items: upsertItem(state.live.items, { ...existing, item }) } };
    }
    case 'item_progress': {
      if (!state.live) return state;
      const existing = state.live.items.find((x) => x.item.id === ev.itemId);
      if (!existing) return state;
      return { ...state, live: { ...state.live, items: upsertItem(state.live.items, { ...existing, progress: ev.message }) } };
    }
    case 'item_completed': {
      const live = state.live ?? emptyLive('', ev.turnId, '');
      return { ...state, live: { ...live, items: upsertItem(live.items, { item: ev.item, done: true, media: ev.media,
        timing: ev.timing ?? live.items.find(l => l.item.id === ev.item.id)?.timing }) } };
    }
    case 'plan':
      return state.live ? { ...state, live: { ...state.live, plan: { explanation: ev.explanation, steps: ev.steps } } } : state;
    case 'diff':
      return state.live ? { ...state, live: { ...state.live, diff: ev.diff } } : state;
    case 'context_usage':
      return { ...state, contextWindow: ev.contextUsage };
    case 'usage':
      return state.live ? { ...state, live: { ...state.live, usage: ev.usage } } : state;
    case 'status':
      return state.live ? { ...state, live: { ...state.live, statusMessage: ev.message } } : state;
    case 'approval_requested':
      return state.approvals.some((a) => a.id === ev.approval.id) ? state : { ...state, approvals: [...state.approvals, ev.approval] };
    case 'approval_resolved':
      return { ...state, approvals: state.approvals.filter((a) => a.id !== ev.approvalId) };
    case 'question_requested':
      return state.questions.some((q) => q.id === ev.question.id) ? state : { ...state, questions: [...state.questions, ev.question] };
    case 'question_resolved':
      return { ...state, questions: state.questions.filter((q) => q.id !== ev.questionId) };
    case 'goal_updated':
      return { ...state, goal: ev.goal };
    case 'queue_updated':
      return { ...state, queue: {
        queue: ev.queue, paused: ev.paused, blocked: ev.blocked,
        waitingForCapacity: ev.waitingForCapacity, waitingForMemory: ev.waitingForMemory,
      } };
    case 'auto_review': {
      const rest = state.reviews.filter((r) => r.reviewId !== ev.review.reviewId);
      return { ...state, reviews: [...rest, ev.review] };
    }
    default:
      return state;
  }
}

function mergeEntries(a: TranscriptEntry[], b: TranscriptEntry[]): TranscriptEntry[] {
  return [...new Map([...a, ...b].map((e) => [e.id, e])).values()].sort((x, y) => x.id - y.id);
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'reset':
      return initial;
    case 'history': {
      const clear = action.clearLive !== undefined && state.live && (state.live.requestId === action.clearLive || state.live.requestId === '');
      const older = action.reconnect && action.hasMore && action.entries.length > 0
        ? state.entries.filter(entry => entry.id < action.entries[0]!.id)
        : [];
      const entries = action.preserveContext ? mergeEntries(state.entries, action.entries) : [...older, ...action.entries];
      return {
        ...state,
        entries,
        hasMore: entries.length && action.entries.length && entries[0]!.id < action.entries[0]!.id ? state.hasMore : action.hasMore,
        hasNewer: action.latestId !== undefined ? (entries.at(-1)?.id ?? 0) < action.latestId : (action.hasNewer ?? false),
        loaded: true,
        error: null,
        live: clear ? null : state.live,
        reviews: clear ? [] : state.reviews,
      };
    }
    case 'older':
      return { ...state, entries: mergeEntries(action.entries, state.entries), hasMore: action.hasMore };
    case 'newer':
      return { ...state, entries: mergeEntries(state.entries, action.entries), hasNewer: action.hasNewer };
    case 'error':
      return { ...state, error: action.error, loaded: true };
    case 'goalRead':
      return { ...state, goal: action.goal === undefined ? state.goal : action.goal, supportsGoalUpdate: action.supportsGoalUpdate };
    case 'connected':
      return { ...state, connected: action.value };
    case 'optimistic':
      return state.live ? state : { ...state, live: emptyLive(action.requestId, action.turnId, action.prompt, action.kind) };
    case 'steer':
      return state.live ? { ...state, live: { ...state.live, steers: [...state.live.steers, {text: action.text, recordedAt: action.recordedAt}] } } : state;
    case 'events':
      return action.events.reduce(applyEvent, state);
  }
}

const PAGE = 300;

const EVENT_TYPES: Array<ServerEvent['type']> = [
  'snapshot', 'turn_started', 'item_started', 'item_delta', 'item_progress', 'item_completed', 'plan', 'diff', 'usage', 'status',
  'approval_requested', 'approval_resolved', 'question_requested', 'question_resolved', 'goal_updated', 'transcript_changed',
  'queue_updated', 'auto_review', 'turn_completed', 'session_updated', 'context_usage',
];

/** History from the API plus the live SSE stream for one session. */
export function useSessionStream(sessionId: string | null, onSessionUpdated: (s: SessionInfo) => void, focusEntryId?: number, resumeEntryId?: number, subscribed = true) {
  const [state, dispatch] = useReducer(reducer, initial);
  const anchor = focusEntryId ?? resumeEntryId;
  const viewKey = `${sessionId}:${anchor ?? 'latest'}`;
  const activeView = useRef(viewKey);
  activeView.current = viewKey;
  const queue = useRef<ServerEvent[]>([]);
  const frame = useRef<number | null>(null);
  const goalRevision = useRef(0);
  const latestGoalRead = useRef(0);
  const onUpdated = useRef(onSessionUpdated);
  const connectedView = useRef<string | null>(null);
  const historyRead = useRef(0);
  onUpdated.current = onSessionUpdated;

  // A native goal notification can arrive while a snapshot read is in flight.
  const refreshGoal = useCallback(async () => {
    if (!sessionId) return;
    const revision = goalRevision.current;
    const read = ++latestGoalRead.current;
    const { goal, supportsGoalUpdate } = await get<{ goal: ThreadGoal | null; supportsGoalUpdate?: boolean }>(`/api/sessions/${sessionId}/goal`);
    if (activeView.current === viewKey && latestGoalRead.current === read) {
      dispatch({ type: 'goalRead', goal: goalRevision.current === revision ? goal : undefined, supportsGoalUpdate: supportsGoalUpdate === true });
    }
  }, [sessionId, viewKey]);

  const loadHistory = useCallback(
    async (clearLive?: string, rewritten = false, reconnect = false) => {
      if (!sessionId) return;
      const revision = ++historyRead.current;
      try {
        const url = `/api/sessions/${sessionId}/history`;
        let preserveContext = anchor !== undefined;
        let res;
        try {
          res = await get<TranscriptPage>(url + qs({ limit: PAGE, around: anchor }));
        } catch (error) {
          if (!preserveContext || focusEntryId !== undefined || !(error instanceof ApiFailure && error.code === 'not_found')) throw error;
          preserveContext = false;
          res = await get<TranscriptPage>(url + qs({ limit: PAGE }));
        }
        if (activeView.current !== viewKey || historyRead.current !== revision) return;
        dispatch({ type: 'history', ...res, preserveContext: !rewritten && (preserveContext || clearLive !== undefined), reconnect, clearLive });
      } catch (err) {
        if (activeView.current === viewKey && historyRead.current === revision) dispatch({ type: 'error', error: err });
      }
    },
    [sessionId, anchor, focusEntryId, viewKey],
  );

  const loadOlder = useCallback(async () => {
    if (!sessionId || state.entries.length === 0) return;
    try {
      const res = await get<TranscriptPage>(`/api/sessions/${sessionId}/history${qs({ limit: PAGE, before: state.entries[0]!.id })}`);
      if (activeView.current === viewKey) dispatch({ type: 'older', entries: res.entries, hasMore: res.hasMore });
    } catch (error) {
      if (activeView.current === viewKey) dispatch({ type: 'error', error });
    }
  }, [sessionId, state.entries, viewKey]);

  const loadNewer = useCallback(async () => {
    if (!sessionId || state.entries.length === 0) return;
    try {
      const res = await get<TranscriptPage>(`/api/sessions/${sessionId}/history${qs({ limit: PAGE, after: state.entries.at(-1)!.id })}`);
      if (activeView.current === viewKey) dispatch({ type: 'newer', entries: res.entries, hasNewer: res.hasNewer ?? false });
    } catch (error) {
      if (activeView.current === viewKey) dispatch({ type: 'error', error });
    }
  }, [sessionId, state.entries, viewKey]);

  useEffect(() => {
    dispatch({ type: 'reset' });
  }, [viewKey]);

  useEffect(() => {
    if (!sessionId || !subscribed) return;
    const reconnect = connectedView.current === viewKey;
    connectedView.current = viewKey;
    let closed = false;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    if (!reconnect) void loadHistory();

    const flush = () => {
      frame.current = null;
      const events = queue.current.splice(0);
      if (events.length) dispatch({ type: 'events', events });
    };
    const enqueue = (ev: ServerEvent) => {
      queue.current.push(ev);
      if (frame.current === null) frame.current = requestAnimationFrame(flush);
    };

    const connect = () => {
      source = new EventSource(`/api/sessions/${sessionId}/events`);
      const handle = (e: MessageEvent<string>) => {
        const ev = JSON.parse(e.data) as ServerEvent;
        if (ev.type === 'snapshot') {
          dispatch({ type: 'connected', value: true });
          // Cover turns that finished before the first stream connected as well as after reconnects.
          void loadHistory(undefined, false, true);
        }
        if (ev.type === 'goal_updated') {
          ++goalRevision.current;
          dispatch({ type: 'events', events: [ev] });
          return;
        }
        if (ev.type === 'session_updated') onUpdated.current(ev.session);
        if (ev.type === 'turn_completed') {
          flush();
          void loadHistory(ev.requestId);
          return;
        }
        // Undo / fork rewrote the stored transcript.
        if (ev.type === 'transcript_changed') {
          void loadHistory(undefined, true);
          return;
        }
        enqueue(ev);
      };
      for (const type of EVENT_TYPES) source.addEventListener(type, handle as EventListener);
      source.onerror = () => {
        dispatch({ type: 'connected', value: false });
        if (source?.readyState === EventSource.CLOSED && !closed) {
          // Closed for good (e.g. 401): re-check auth, then try again later.
          authEvents.dispatchEvent(new Event('lost'));
          retry = setTimeout(connect, 5000);
        }
      };
    };
    connect();
    return () => {
      closed = true;
      source?.close();
      if (retry) clearTimeout(retry);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      queue.current = [];
    };
  }, [sessionId, loadHistory, subscribed, viewKey]);

  const optimistic = useCallback(
    (requestId: string, turnId: string | null, prompt: string, kind: TurnKind = 'prompt') => dispatch({ type: 'optimistic', requestId, turnId, prompt, kind }),
    [],
  );
  const addSteer = useCallback((text: string, recordedAt?: number) => dispatch({ type: 'steer', text, recordedAt }), []);

  return { ...state, loadOlder, loadNewer, reload: loadHistory, refreshGoal, optimistic, addSteer };
}
