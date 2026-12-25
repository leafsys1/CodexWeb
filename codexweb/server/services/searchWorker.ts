import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import {
  querySearchMessages,
  querySearchSessionIds,
  scanTranscriptChunk,
  type SearchMessagesOpts,
  type SearchSessionsOpts,
} from './messageSearch.js';

interface WorkerInit {
  dbFile: string;
}

type WorkerRequest =
  | { id: number; op: 'searchMessages'; opts: SearchMessagesOpts }
  | { id: number; op: 'searchSessionIds'; opts: SearchSessionsOpts }
  | { id: number; op: 'scanTranscriptChunk'; highId: number; chunkSize: number }
  | { id: number; op: 'close' };

const port = parentPort;
if (!port) {
  throw new Error('searchWorker must run inside a worker thread');
}

const { dbFile } = workerData as WorkerInit;
const raw = new DatabaseSync(dbFile, { readOnly: true });
raw.exec('PRAGMA query_only = ON');
raw.exec('PRAGMA busy_timeout = 3000');
raw.exec('PRAGMA cache_size = -32768');
raw.exec('PRAGMA temp_store = MEMORY');

port.on('message', (msg: WorkerRequest) => {
  if (msg.op === 'close') {
    try {
      raw.close();
    } catch {
      // ignore close errors during shutdown
    }
    port.postMessage({ id: msg.id, ok: true, result: null });
    process.exit(0);
  }
  try {
    let result: unknown;
    if (msg.op === 'searchMessages') {
      result = querySearchMessages(raw, msg.opts);
    } else if (msg.op === 'searchSessionIds') {
      result = querySearchSessionIds(raw, msg.opts);
    } else if (msg.op === 'scanTranscriptChunk') {
      result = scanTranscriptChunk(raw, msg.highId, msg.chunkSize);
    } else {
      throw new Error(`Unknown worker op: ${String((msg as { op?: unknown }).op)}`);
    }
    port.postMessage({ id: msg.id, ok: true, result });
  } catch (err) {
    port.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
