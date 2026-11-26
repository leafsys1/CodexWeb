import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SessionInfo } from '../shared/api.js';
import * as api from '../web/src/api';
import { attachSideFiles, discardSideDraft, emptyDraft, sideComposer, updateSideComposer } from '../web/src/pages/console/sideChatDraft';

const child = { id: 'ses_side', workspacePath: 'workspace' } as SessionInfo;
const sibling = { id: 'ses_sibling', workspacePath: 'workspace' } as SessionInfo;
const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});

afterEach(() => {
  discardSideDraft(child.id);
  discardSideDraft(sibling.id);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function saved(name: string, id = child.id) {
  return { files: [{ path: `workspace/uploads/.side-chats/${id}/${name}`, name, size: 1 }] };
}

it('appends a second file selection while the first upload is still running', async () => {
  const first = Promise.withResolvers<Awaited<ReturnType<typeof api.uploadFiles>>>();
  const request = vi.spyOn(api, 'uploadFiles').mockReturnValueOnce(first.promise).mockResolvedValueOnce(saved('second.png'));
  const uploading = attachSideFiles(child, [new File(['1'], 'first.txt')]);
  await attachSideFiles(child, [new File(['2'], 'second.png')]);
  expect(request).toHaveBeenCalledTimes(1);
  updateSideComposer(child.id, { draft: { ...emptyDraft, text: 'edited during upload' } });

  first.resolve(saved('first.txt'));
  await uploading;
  expect(request.mock.calls.map(([dir, files, options]) => [dir, files[0]!.name, options?.session])).toEqual([
    ['workspace/uploads/.side-chats/ses_side', 'first.txt', child.id],
    ['workspace/uploads/.side-chats/ses_side', 'second.png', child.id],
  ]);
  expect(sideComposer(child.id).draft).toEqual({
    text: 'edited during upload', quote: '', attachments: [...saved('first.txt').files, ...saved('second.png').files],
  });
  expect(sideComposer(child.id).upload).toBeNull();
});

it('deleting a tab aborts its batch and ignores late success without changing its sibling', async () => {
  const late = Promise.withResolvers<Awaited<ReturnType<typeof api.uploadFiles>>>();
  const request = vi.spyOn(api, 'uploadFiles').mockReturnValueOnce(late.promise).mockResolvedValueOnce(saved('sibling.txt', sibling.id));
  const uploading = attachSideFiles(child, [new File(['1'], 'deleted.png'), new File(['2'], 'also-deleted.txt')]);
  await attachSideFiles(sibling, [new File(['3'], 'sibling.txt')]);
  const signal = request.mock.calls[0]![2]!.signal!;
  const siblingDraft = sideComposer(sibling.id).draft;
  expect(siblingDraft.attachments).toEqual(saved('sibling.txt', sibling.id).files);

  discardSideDraft(child.id);
  expect(signal.aborted).toBe(true);
  late.resolve(saved('deleted.png'));
  await uploading;

  expect(request).toHaveBeenCalledTimes(2);
  expect(sideComposer(child.id)).toMatchObject({ upload: null, draft: emptyDraft, error: null });
  expect(storage.has('cc.side-draft.' + child.id)).toBe(false);
  expect(sideComposer(sibling.id).draft).toEqual(siblingDraft);
});
