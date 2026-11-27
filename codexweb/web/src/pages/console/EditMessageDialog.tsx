import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n';
import { ErrorAlert, Modal } from '../../components/ui';
import { Icon } from '../../icons';
import { AttachmentChip } from './ComposerAttachments';
import type { MainDraft } from './mainChatDraft';

export function EditMessageDialog({ draft,sessionId,onClose,onSubmit,rewound=false }: {draft:MainDraft;sessionId:string;onClose:(draft:MainDraft)=>void;onSubmit:(draft:MainDraft)=>Promise<void>;rewound?:boolean}) {
  const {t}=useI18n();const [value,setValue]=useState(draft);const [busy,setBusy]=useState(false);const [error,setError]=useState<unknown>(null);
  const hasInput=!!value.text.trim()||!!(value.attachments.length+value.mentions.length+value.skills.length+value.imageUrls.length);
  const submit=async(e:FormEvent)=>{e.preventDefault();if(busy||!hasInput)return;setBusy(true);setError(null);try{await onSubmit(value);}catch(err){setError(err);setBusy(false);}};
  return <Modal title={t('turn.editMessage')} onClose={busy?()=>undefined:()=>onClose(value)} className="edit-message-dialog" closeOnBackdropClick={false} footer={<><button type="button" disabled={busy} className="btn" onClick={()=>onClose(value)}>{t('common.cancel')}</button><button type="submit" form="edit-message-form" className="btn primary" disabled={busy||!hasInput}><Icon name="arrowUp" size={16}/>{t('turn.resend')}</button></>}>
    <p className="muted edit-message-hint">{t(rewound?'turn.editRewoundHint':'turn.editCurrentHint')}</p>
    <form id="edit-message-form" onSubmit={submit}>
      <div className="field"><label htmlFor="edit-history-message">{t('turn.editMessage')}</label><textarea id="edit-history-message" rows={10} autoFocus value={value.text} readOnly={busy} onChange={e=>setValue(v=>({...v,text:e.target.value}))} onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();e.currentTarget.form?.requestSubmit();}}}/></div>
      <div className="chips">
        {value.attachments.map(file=><AttachmentChip key={file.path} file={file} sessionId={sessionId} disabled={busy} onRemove={()=>setValue(v=>({...v,attachments:v.attachments.filter(x=>x.path!==file.path)}))}/>)}
        {value.mentions.map(m=><span className="chip" key={m.path}><Icon name="at" size={14}/>{m.name}<button type="button" aria-label={t('composer.removeAttachment',{name:m.name})} disabled={busy} onClick={()=>setValue(v=>({...v,mentions:v.mentions.filter(x=>x.path!==m.path)}))}><Icon name="x" size={14}/></button></span>)}
        {value.skills.map(s=><span className="chip" key={s.name}><Icon name="sparkle" size={14}/>{s.name}<button type="button" aria-label={t('composer.removeAttachment',{name:s.name})} disabled={busy} onClick={()=>setValue(v=>({...v,skills:v.skills.filter(x=>x.name!==s.name)}))}><Icon name="x" size={14}/></button></span>)}
        {value.imageUrls.map(u=><span className="chip" key={u}><Icon name="link" size={14}/><span>{u}</span><button type="button" aria-label={t('composer.removeAttachment',{name:u})} disabled={busy} onClick={()=>setValue(v=>({...v,imageUrls:v.imageUrls.filter(x=>x!==u)}))}><Icon name="x" size={14}/></button></span>)}
      </div><ErrorAlert error={error}/>
    </form>
  </Modal>;
}
