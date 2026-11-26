import fs from 'node:fs/promises';

const MAX_CONTEXT_BYTES = 8 * 1024 * 1024;

/** Read only a bounded rollout tail, accepting evidence for the exact turn ID. */
export async function readTurnModel(file: string, turnId: string): Promise<{ model: string; effort: string | null } | null> {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - MAX_CONTEXT_BYTES);
    const buffer = Buffer.alloc(Math.min(size, MAX_CONTEXT_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    const lines = text.split('\n');
    // The first line may be a partial JSON record, the last one may still be flushing.
    if (start > 0) lines.shift();
    if (!text.endsWith('\n')) lines.pop();
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!;
      if (!line.includes('turn_context')) continue;
      try {
        const event = JSON.parse(line);
        const context = event.payload;
        if (event.type === 'turn_context' && context?.turn_id === turnId && typeof context.model === 'string' && context.model) {
          return { model: context.model, effort: typeof context.effort === 'string' ? context.effort : null };
        }
      } catch { /* An incomplete or malformed record is not execution evidence. */ }
    }
    return null;
  } finally {
    await handle.close();
  }
}
