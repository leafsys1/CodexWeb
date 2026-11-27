import { useCallback, useSyncExternalStore } from 'react';
import type { SessionInfo, SkillInfo } from '../../../../shared/api.js';
import { ApiFailure } from '../../api';
import { uploadAttachments, type Attachment, type UploadProgress } from './ComposerAttachments';

type Mention = {path:string;name:string};
export interface MainDraft { text:string;attachments:Attachment[];mentions:Mention[];skills:SkillInfo[];imageUrls:string[] }
interface Batch { controller:AbortController; files:File[]; completed:number }
interface MainState { draft:MainDraft; upload:(UploadProgress&{batch:Batch})|null; sending:boolean; error:unknown }
export const emptyMainDraft:MainDraft={text:'',attachments:[],mentions:[],skills:[],imageUrls:[]};
const emptyState:MainState={draft:emptyMainDraft,upload:null,sending:false,error:null};
const states=new Map<string,MainState>();const changes=new EventTarget();
const key=(id:string)=>`cc.main-draft.${id}`;
const legacy=(id:string)=>`cc.draft.${id}`;
const nonempty=(d:MainDraft)=>Boolean(d.text||d.attachments.length||d.mentions.length||d.skills.length||d.imageUrls.length);
export function mainComposer(id:string):MainState {
  const cached=states.get(id);if(cached)return cached;
  try {
    const data=JSON.parse(sessionStorage.getItem(key(id))??'null');
    const text=typeof data?.text==='string'?data.text:sessionStorage.getItem(legacy(id))??'';
    const attachments:Attachment[]=Array.isArray(data?.attachments)?data.attachments.filter((x:Attachment)=>x&&typeof x.path==='string'&&typeof x.name==='string'&&typeof x.size==='number').slice(0,20):[];
    const mentions:Mention[]=Array.isArray(data?.mentions)?data.mentions.filter((x:Mention)=>x&&typeof x.path==='string'&&typeof x.name==='string').slice(0,20):[];
    const skills:SkillInfo[]=Array.isArray(data?.skills)?data.skills.filter((x:SkillInfo)=>x&&typeof x.name==='string').slice(0,10):[];
    const imageUrls:string[]=Array.isArray(data?.imageUrls)?data.imageUrls.filter((x:unknown)=>typeof x==='string').slice(0,10):[];
    const draft={text,attachments,mentions,skills,imageUrls};if(nonempty(draft)){const state={...emptyState,draft};states.set(id,state);return state;}
  }catch{/* storage unavailable */}
  return emptyState;
}
export function useMainComposer(id:string):MainState {
  const subscribe=useCallback((notify:()=>void)=>{changes.addEventListener(id,notify);return()=>changes.removeEventListener(id,notify);},[id]);
  return useSyncExternalStore(subscribe,()=>mainComposer(id));
}
export function useMainDraftField<K extends keyof MainDraft>(id:string,field:K):MainDraft[K] {
  const subscribe=useCallback((notify:()=>void)=>{changes.addEventListener(id,notify);return()=>changes.removeEventListener(id,notify);},[id]);
  return useSyncExternalStore(subscribe,()=>mainComposer(id).draft[field]);
}
export function updateMainComposer(id:string,patch:Partial<MainState>) {
  const state={...mainComposer(id),...patch};
  if(patch.draft)try{if(nonempty(state.draft))sessionStorage.setItem(key(id),JSON.stringify(state.draft));else sessionStorage.removeItem(key(id));sessionStorage.removeItem(legacy(id));}catch{/* memory fallback */}
  if(nonempty(state.draft)||state.upload||state.sending||state.error)states.set(id,state);else states.delete(id);
  changes.dispatchEvent(new Event(id));
}
export function setMainDraftField<K extends keyof MainDraft>(id:string,field:K,value:MainDraft[K]|((old:MainDraft[K])=>MainDraft[K])) {
  const draft=mainComposer(id).draft;const next=typeof value==='function'?(value as (old:MainDraft[K])=>MainDraft[K])(draft[field]):value;
  updateMainComposer(id,{draft:{...draft,[field]:next}});
}
export function clearSentDraft(id:string,sent:MainDraft) {
  const current=mainComposer(id).draft;
  // New input during an in-flight submission stays in the next draft.
  const next:MainDraft={text:current.text===sent.text?'':current.text,attachments:current.attachments.filter(a=>!sent.attachments.some(s=>s.path===a.path)),mentions:current.mentions.filter(a=>!sent.mentions.some(s=>s.path===a.path)),skills:current.skills.filter(a=>!sent.skills.some(s=>s.name===a.name)),imageUrls:current.imageUrls.filter(a=>!sent.imageUrls.includes(a))};
  updateMainComposer(id,{draft:next});
}
export function discardMainDraft(id:string){mainComposer(id).upload?.batch.controller.abort();updateMainComposer(id,emptyState);}
export function addMainAttachment(id:string,file:Attachment){
  const state=mainComposer(id);if(state.sending||state.draft.attachments.some(a=>a.path===file.path))return;
  const outstanding=state.upload?state.upload.batch.files.length-state.upload.batch.completed:0;
  if(state.draft.attachments.length+outstanding>=20){updateMainComposer(id,{error:new ApiFailure(400,'too_many_attachments')});return;}
  setMainDraftField(id,'attachments',old=>[...old,file]);
}
export async function attachMainFiles(session:SessionInfo,files:File[]) {
  const id=session.id;const {draft,upload,sending}=mainComposer(id);
  if(!files.length||session.workspacePath===null||sending)return;
  const outstanding=upload?upload.batch.files.length-upload.batch.completed:0;
  if(draft.attachments.length+outstanding+files.length>20){updateMainComposer(id,{error:new ApiFailure(400,'too_many_attachments')});return;}
  if(upload){upload.batch.files.push(...files);updateMainComposer(id,{error:null});return;}
  const batch:Batch={controller:new AbortController(),files:[...files],completed:0};const signal=batch.controller.signal;
  const dir=[session.workspacePath,'uploads'].filter(Boolean).join('/');
  updateMainComposer(id,{upload:{name:files[0]!.name,progress:0,batch},error:null});
  try {
    await uploadAttachments(id,dir,batch.files,progress=>{if(!signal.aborted)updateMainComposer(id,{upload:{...progress,batch}});},saved=>{
      batch.completed++;setMainDraftField(id,'attachments',old=>[...old,...saved]);
    },signal);
  }catch(error){if(!signal.aborted)updateMainComposer(id,{error});}
  finally{if(!signal.aborted)updateMainComposer(id,{upload:null});}
}
