import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyPreviewSource } from '../web/src/clipboard';

const source = '# 示例\n\n```sh\necho 你好\n```\n';

afterEach(() => vi.unstubAllGlobals());

describe('preview source clipboard', () => {
  it('writes the original text as one plain text item without a DOM selection', async () => {
    vi.stubGlobal('ClipboardItem', class {
      constructor(readonly data: Record<string, Blob>) {}
    });
    const write = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { write } });
    expect(await copyPreviewSource(source)).toBe(true);
    const [items] = write.mock.calls[0]!;
    expect(items).toHaveLength(1);
    expect(Object.keys(items[0].data)).toEqual(['text/plain']);
    expect(await items[0].data['text/plain'].text()).toBe(source);
  });

  it('does not leave the source bound to subsequent copy events after fallback', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('blocked')) } });
    const setData = vi.fn();
    const copy = () => Object.assign(new Event('copy', { cancelable: true }), { clipboardData: { setData } });
    const doc = Object.assign(new EventTarget(), {
      execCommand: () => {
        doc.dispatchEvent(copy());
        return true;
      },
    });
    vi.stubGlobal('document', doc);
    expect(await copyPreviewSource(source)).toBe(true);
    expect(setData).toHaveBeenCalledWith('text/plain', source);
    doc.dispatchEvent(copy());
    expect(setData).toHaveBeenCalledTimes(1);
  });

  it('reports a failed copy if the browser emits no writable event', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', Object.assign(new EventTarget(), { execCommand: () => true }));
    expect(await copyPreviewSource(source)).toBe(false);
    expect(await copyPreviewSource('')).toBe(false);
  });
});

it('cleans up the preview handler even when copy throws before dispatch', async () => {
  vi.stubGlobal('navigator', {});
  const doc = Object.assign(new EventTarget(), {
    execCommand: () => { throw new Error('unsupported'); },
  });
  vi.stubGlobal('document', doc);
  expect(await copyPreviewSource(source)).toBe(false);
  const event = new Event('copy', { cancelable: true });
  doc.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
});
