import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SessionInfo } from '../shared/api.js';
import * as api from '../web/src/api';
import { attachMainFiles, clearSentDraft, discardMainDraft, mainComposer, setMainDraftField } from '../web/src/pages/console/mainChatDraft';
const a={id:'ses_a',workspacePath:'a'} as SessionInfo;
const b={id:'ses_b',workspacePath:'b'} as SessionInfo;
const store=new Map<string,string>();
beforeEach(()=>{store.clear();vi.stubGlobal('sessionStorage',{getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>store.set(k,v),removeItem:(k:string)=>store.delete(k)});});
afterEach(()=>{discardMainDraft(a.id);discardMainDraft(b.id);vi.restoreAllMocks();vi.unstubAllGlobals();});
const saved=(name:string)=>({files:[{path:`a/uploads/${name}`,name,size:1}]});
it('serializes multiple pastes and persists their results to the originating conversation',async()=>{
  const first=Promise.withResolvers<Awaited<ReturnType<typeof api.uploadFiles>>>();
  const upload=vi.spyOn(api,'uploadFiles').mockReturnValueOnce(first.promise).mockResolvedValueOnce(saved('two.png'));
  const pending=attachMainFiles(a,[new File(['1'],'one.png')]);await attachMainFiles(a,[new File(['2'],'two.png')]);
  setMainDraftField(b.id,'text','another conversation');setMainDraftField(a.id,'text','keep this');
  first.resolve(saved('one.png'));await pending;
  expect(upload).toHaveBeenCalledTimes(2);expect(mainComposer(a.id).draft.attachments).toEqual([...saved('one.png').files,...saved('two.png').files]);
  expect(JSON.parse(store.get('cc.main-draft.'+a.id)!).text).toBe('keep this');expect(mainComposer(b.id).draft.attachments).toEqual([]);
});
it('removes only sent data, preserving text drafted during a send',()=>{
  setMainDraftField(a.id,'text','before');setMainDraftField(a.id,'attachments',saved('one.png').files);const sent=mainComposer(a.id).draft;
  setMainDraftField(a.id,'text','after');setMainDraftField(a.id,'attachments',old=>[...old,...saved('two.png').files]);clearSentDraft(a.id,sent);
  expect(mainComposer(a.id).draft.text).toBe('after');expect(mainComposer(a.id).draft.attachments).toEqual(saved('two.png').files);
});
it('retains successful uploads if later uploads fail and enforces the limit',async()=>{
  vi.spyOn(api,'uploadFiles').mockResolvedValueOnce(saved('one.png')).mockRejectedValueOnce(new Error('failure'));
  await attachMainFiles(a,[new File(['1'],'one.png'),new File(['2'],'two.png')]);expect(mainComposer(a.id).draft.attachments).toEqual(saved('one.png').files);expect(mainComposer(a.id).error).toBeTruthy();
  await attachMainFiles(a,Array.from({length:20},(_,i)=>new File(['x'],`x${i}.png`)));expect(mainComposer(a.id).draft.attachments).toHaveLength(1);
});
