import fs from 'node:fs/promises';
import type { ContextWindowUsage } from '../../shared/api.js';

export function contextSample(used: unknown, limit: unknown): ContextWindowUsage | null {
  if (typeof used !== 'number' || !Number.isSafeInteger(used) || used < 0) return null;
  const maxTokens = typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : null;
  return { usedTokens: used, maxTokens };
}

export function storedContextUsage(raw: string | null): ContextWindowUsage | null {
  if (!raw) return null;
  try {
    const sample = JSON.parse(raw);
    return contextSample(sample?.usedTokens, sample?.maxTokens);
  } catch { return null; }
}

// undefined skips unrelated records; null stops at a rewritten context without a later measurement.
function rolloutSample(line: string): ContextWindowUsage | null | undefined {
  if (!line.includes('"token_count"') && !line.includes('"compacted"') && !line.includes('"thread_rolled_back"') && !line.includes('"context_compacted"')) return;
  try {
    const entry = JSON.parse(line);
    const p = entry.payload;
    if (entry.type === 'compacted' || (entry.type === 'event_msg' && (p?.type === 'thread_rolled_back' || p?.type === 'context_compacted'))) return null;
    if (entry.type !== 'event_msg' || p?.type !== 'token_count' || !p.info) return;
    return contextSample(p.info.last_token_usage?.total_tokens, p.info.model_context_window);
  } catch { return; }
}

/** Search native JSONL from the end. Large tool results and base64 images can span many read blocks. */
export async function readRolloutContextUsage(file: string): Promise<ContextWindowUsage | null> {
  const handle = await fs.open(file, 'r');
  try {
    let end = (await handle.stat()).size;
    const block = Buffer.alloc(64 * 1024);
    let suffix = '';
    let oversized = false;
    while (end > 0) {
      const start = Math.max(0, end - block.length);
      const { bytesRead } = await handle.read(block, 0, end - start, start);
      if (bytesRead !== end - start) return null; // File changed during the read.
      const lines = block.toString('latin1', 0, bytesRead).split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        suffix = lines[i]! + suffix;
        if (suffix.length > 256 * 1024) oversized = true;
        // Keep only the event header for large records such as compacted replacement histories.
        if (oversized) suffix = suffix.slice(0, 512);
        if (i === 0 && start > 0) break;
        if (!oversized) {
          const result = rolloutSample(suffix);
          if (result !== undefined) return result;
        } else if (/^\{\s*(?:"timestamp"\s*:\s*"[^"]*"\s*,\s*)?"type"\s*:\s*"compacted"/.test(suffix)) {
          return null;
        }
        suffix = '';
        oversized = false;
      }
      end = start;
    }
    return null;
  } finally {
    await handle.close();
  }
}
