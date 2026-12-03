import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type FormEvent, type CSSProperties } from 'react';
import type { FileEntry } from '../../../../shared/api.js';
import { fileUrl, get, post, qs, uploadFiles } from '../../api';
import { ConfirmDialog, ErrorAlert, Modal, Spinner } from '../../components/ui';
import { fmtBytes, fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon, type IconName } from '../../icons';
import { PanelResizer } from '../../components/PanelResizer';
import { usePanelWidth } from '../../components/panelSizing';
import { TextEditorDialog, canEditText } from './TextEditorDialog';
import { FilePreviewDialog } from '../../components/FilePreviewDialog';
import { isHtmlFile } from '../../components/HtmlPreviewDialog';
import { canPreviewText, InlineFilePreview } from './InlineFilePreview';


function iconFor(e: FileEntry): IconName {
  if (e.type === 'dir') return 'folder';
  if (e.media === 'image') return 'image';
  if (e.media === 'video') return 'video';
  if (e.media === 'audio') return 'audio';
  return 'file';
}

export function PreviewDialog({entry,sessionId,workspaceRoot,onClose,onAttach,onReference,onEdit}:{entry:FileEntry;sessionId?:string;workspaceRoot?:string|null;onClose:()=>void;onAttach?:(e:FileEntry)=>void;onReference?:(e:FileEntry)=>void;onEdit?:()=>void}) {
  return <FilePreviewDialog source={{path:entry.path,name:entry.name,sessionId,workspaceRoot,mime:entry.mime,size:entry.size}} onClose={onClose} onEdit={onEdit}
    onReference={onReference?()=>{onReference(entry);onClose();}:undefined} onAttach={onAttach?()=>{onAttach(entry);onClose();}:undefined}/>;
}

export function FilesPanel({ startPath, sessionId, workspaceRoot, onAttach, onReference, onClose, panelId = 'workspace-files-panel' }: { startPath: string; sessionId?: string; workspaceRoot?:string|null; onAttach?: (e: FileEntry) => void; onReference?: (e: FileEntry) => void; onClose: () => void; panelId?: string }) {
  const panel = usePanelWidth('files');
  const backButton = useRef<HTMLButtonElement>(null);
  const { t, lang } = useI18n();
  const [dir, setDir] = useState(startPath);
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ dir: string; query: string; entries: FileEntry[]; truncated: boolean; error?: unknown } | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [preview, setPreview] = useState<FileEntry | null>(null);
  const [inline, setInline] = useState<FileEntry | null>(null);
  const [inlineRevision, setInlineRevision] = useState(0);
  const [editor, setEditor] = useState<FileEntry | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [supportsTextEdit, setSupportsTextEdit] = useState(false);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<FileEntry | null>(null);
  const [context, setContext] = useState<{entry:FileEntry;x:number;y:number} | null>(null);

  const [deleting, setDeleting] = useState<FileEntry | null>(null);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const listScroll = useRef(0);
  const listRequest = useRef(0);

  useEffect(() => {
    if (matchMedia('(max-width: 600px)').matches) backButton.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => { setDir(startPath); setSelected(null); setInline(null); setQuery(''); }, [startPath, sessionId]);
  useEffect(() => { setSelected(null); setContext(null); setQuery(''); listScroll.current = 0; }, [dir]);
  useLayoutEffect(() => { if (!inline && list.current) list.current.scrollTop = listScroll.current; }, [inline]);
  useEffect(() => { if(context) document.querySelector<HTMLElement>('.file-context-menu [role=menuitem]')?.focus(); },[context]);
  useEffect(() => { if(!context)return; const close=()=>setContext(null); const key=(e:KeyboardEvent)=>{if(e.key==='Escape')close();}; window.addEventListener('click',close);window.addEventListener('keydown',key); return()=>{window.removeEventListener('click',close);window.removeEventListener('keydown',key);}; },[context]);

  const load = useCallback(async () => {
    const request = ++listRequest.current;
    setError(null);
    try {
      const res = await get<{ path: string; entries: FileEntry[]; truncated: boolean; supportsTextEdit?: boolean }>(`/api/files${qs({ path: dir })}`);
      if (request !== listRequest.current) return;
      setEntries(res.entries);
      setSupportsTextEdit(res.supportsTextEdit===true);
      setTruncated(res.truncated);
    } catch (err) {
      if (request !== listRequest.current) return;
      setError(err);
      setEntries([]);
    }
  }, [dir]);

  useEffect(() => {
    setEntries(null);
    void load();
    return () => { listRequest.current++; };
  }, [load]);

  const searchQuery = query.trim();
  useEffect(() => {
    setSearch(null);
    if (!searchQuery) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void get<{ entries: FileEntry[]; truncated: boolean }>('/api/files/search' + qs({ path: dir, q: searchQuery }), controller.signal)
        .then(result => {
          if (!controller.signal.aborted) setSearch({ dir, query: searchQuery, ...result });
        })
        .catch(error => {
          if (!controller.signal.aborted) setSearch({ dir, query: searchQuery, entries: [], truncated: false, error });
        });
    }, 225);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [dir, searchQuery, entries]);

  const activeSearch = search?.dir === dir && search.query === searchQuery ? search : null;
  const shownEntries = searchQuery ? activeSearch?.entries ?? null : entries;
  const browseError = searchQuery ? activeSearch?.error : error;
  const listTruncated = searchQuery ? activeSearch?.truncated : truncated;

  const upload = async (files: File[]) => {
    if (files.length === 0) return;
    setError(null);
    setProgress(0);
    try {
      const res = await uploadFiles(dir, files, { session: sessionId, onProgress: setProgress });
      setNotice(t('files.uploaded', { count: res.files.length }));
      setTimeout(() => setNotice(null), 3000);
    } catch (err) {
      setError(err);
    } finally {
      setProgress(null);
      void load();
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void upload(Array.from(e.dataTransfer.files));
  };

  const segments = dir ? dir.split('/') : [];
  const previewInline = (entry: FileEntry) => {
    if (list.current) listScroll.current = list.current.scrollTop;
    setInline(entry);
  };
  const open = (entry: FileEntry) => {
    setContext(null);
    if(entry.type==='dir') setDir(entry.path);
    else if(entry.type==='file') {
      if(canPreviewText(entry)) previewInline(entry);
      else setPreview(entry);
    }
  };
  const reference = (entry: FileEntry) => {
    if(!onReference)return;
    onReference(entry);setContext(null);
    setNotice(t('files.referenced',{name:entry.name}));
    setTimeout(()=>setNotice(null),2500);
  };
  const openMenu = (entry:FileEntry,x:number,y:number) => {
    setSelected(entry.path);
    setContext({entry,x:Math.max(8,Math.min(x,window.innerWidth-230)),y:Math.max(8,Math.min(y,window.innerHeight-310))});
  };


  return (
    <aside
      className={`files-panel ${dragging ? 'dragging' : ''}`}
      id={panelId}
      style={{ '--files-panel-width': `${panel.width}px` } as CSSProperties}
      aria-label={t('files.title')}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <PanelResizer edge="left" controls={panelId} label={t('layout.resizeFiles')} {...panel} onChange={panel.setWidth} onReset={panel.reset} />
      <div className="panel-head">
        <button ref={backButton} type="button" className="btn ghost icon small phone-files-back" onClick={onClose} aria-label={t('common.back')}>
          <Icon name="chevronRight" size={18} />
        </button>
        <Icon name="folder" className="files-heading-icon" />
        <h2>{t('files.title')}</h2>
        <label className="btn small" title={t('files.upload')}>
          <Icon name="upload" size={15} />
          <span className="hide-mobile">{t('files.upload')}</span>
          <input type="file" multiple hidden onChange={(e) => { void upload(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
        </label>
        {supportsTextEdit ? <button type="button" className="btn ghost icon small" onClick={()=>setCreating(true)} aria-label={t('files.newFile')} title={t('files.newFile')}><Icon name="file" size={16}/></button> : null}
        <button type="button" className="btn ghost icon small" onClick={() => setMkdirOpen(true)} aria-label={t('files.newFolder')} title={t('files.newFolder')}>
          <Icon name="plus" size={16} />
        </button>
        <button type="button" className="btn ghost icon small" onClick={() => {
          if (inline) setInlineRevision(value => value + 1);
          else void load();
        }} aria-label={t('common.refresh')} title={t('common.refresh')}>
          <Icon name="refresh" size={16} />
        </button>
        <button type="button" className="btn ghost icon small files-close" onClick={onClose} aria-label={t('common.close')}>
          <Icon name="x" size={16} />
        </button>
      </div>
      {!inline ? <nav className="crumbs" aria-label={t('files.title')}>
        <button type="button" onClick={() => setDir('')}>
          {t('files.root')}
        </button>
        {segments.map((s, i) => (
          <span key={i}>
            /
            <button type="button" onClick={() => setDir(segments.slice(0, i + 1).join('/'))}>
              {s}
            </button>
          </span>
        ))}
      </nav> : null}
      {progress !== null ? (
        <div className="progress" style={{ margin: '6px 10px' }}>
          <div style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      ) : null}
      {notice ? <div className="alert" style={{ margin: '6px 10px' }} role="status"><Icon name="check" />{notice}</div> : null}
      {inline ? <InlineFilePreview key={inline.path + ':' + inlineRevision} entry={inline} sessionId={sessionId}
        onBack={() => setInline(null)} onExpand={() => setPreview(inline)}
        onEdit={supportsTextEdit && canEditText(inline) ? () => { setEditor(inline); setInline(null); } : undefined} /> : <>
      <div className="file-panel-search">
        <Icon name="search" size={16} />
        <input type="search" aria-label={t('files.searchName')} placeholder={t('files.searchName')} value={query}
          maxLength={200} onChange={event => setQuery(event.target.value)} />
      </div>
      {browseError ? <div style={{ margin: '6px 10px' }}><ErrorAlert error={browseError} /></div> : null}
      {shownEntries === null ? (
        <div style={{ padding: 16 }}>
          <Spinner />
        </div>
      ) : shownEntries.length === 0 && !browseError ? (
        <p className="empty">{searchQuery ? t('files.searchEmpty') : dragging ? t('files.dropHere') : t('files.empty')}</p>
      ) : (
        <ul className="file-list" ref={list}>
          {shownEntries.map((e) => (
            <li key={e.path} className={'file-row'+(selected===e.path?' selected':'')} onContextMenu={event=>{event.preventDefault();openMenu(e,event.clientX,event.clientY);}}>
              <Icon name={iconFor(e)} />
              <button type="button" className="name" onClick={event => {
                setSelected(e.path);
                const touch = (event.nativeEvent as PointerEvent).pointerType === 'touch' || matchMedia('(pointer: coarse)').matches;
                if (canPreviewText(e) || touch) open(e);
              }} onDoubleClick={event => {
                if (!canPreviewText(e) && (event.nativeEvent as PointerEvent).pointerType !== 'touch' && !matchMedia('(pointer: coarse)').matches) open(e);
              }}
                aria-pressed={selected===e.path} title={e.type==='link'?t('files.link'):e.name}
                onKeyDown={event=>{
                  if(event.key==='Enter'){event.preventDefault();open(e);}
                  else if(event.key==='F2'&&supportsTextEdit&&e.type!=='link'){event.preventDefault();setRenaming(e);}
                  else if(event.key==='Delete'&&e.type!=='link'){event.preventDefault();setDeleting(e);}
                  else if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')){event.preventDefault();const r=event.currentTarget.getBoundingClientRect();openMenu(e,r.left,r.bottom);}
                }}>
                <span>{e.name}</span>
                <small title={searchQuery ? e.path : undefined}>
                  {searchQuery ? e.path : <>{e.type==='file'?fmtBytes(t,e.size)+' · ':''}{fmtRelative(lang,t,e.mtime)}</>}
                </small>
              </button>
              <span className="actions">
                {onReference && (e.type==='file'||e.type==='dir') ? <button type="button" className="btn ghost icon small" onClick={()=>reference(e)} aria-label={t('files.reference')+': '+e.name} title={t('files.reference')}><Icon name="link" size={15}/></button> : null}
                <button type="button" className="btn ghost icon small" onClick={event=>{event.stopPropagation();const r=event.currentTarget.getBoundingClientRect();openMenu(e,r.right,r.bottom);}} aria-label={t('files.actions')+': '+e.name} title={t('files.actions')}><Icon name="more" size={16}/></button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {listTruncated ? <p className="muted file-list-limit">{searchQuery ? t('files.searchTruncated') : t('files.truncated', { count: shownEntries?.length ?? 0 })}</p> : null}
      </>}
      {context ? <div className="file-context-menu" role="menu" style={{left:context.x,top:context.y}} onClick={e=>e.stopPropagation()}
        onKeyDown={event=>{if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();const items=[...event.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]')];const at=items.indexOf(document.activeElement as HTMLElement);items[(at+(event.key==='ArrowDown'?1:items.length-1))%items.length]?.focus();}}}>
        {(context.entry.type==='dir'||context.entry.type==='file') ? <button type="button" role="menuitem" onClick={()=>open(context.entry)}>{t(context.entry.type==='dir'?'files.open':'files.preview')}</button> : null}
        {context.entry.type==='file' && supportsTextEdit && canEditText(context.entry) ? <button type="button" role="menuitem" onClick={()=>{setEditor(context.entry);setContext(null);}}>{t('files.edit')}</button> : null}
        {context.entry.type==='file' && isHtmlFile(context.entry.name) ? <button type="button" role="menuitem" onClick={()=>{setPreview(context.entry);setContext(null);}}>{t('files.previewHtml')}</button> : null}
        {onReference && (context.entry.type==='dir'||context.entry.type==='file') ? <button type="button" role="menuitem" onClick={()=>reference(context.entry)}>{t('files.reference')}</button> : null}
        {onAttach && context.entry.type==='file' ? <button type="button" role="menuitem" onClick={()=>{onAttach(context.entry);setContext(null);}}>{t('files.attach')}</button> : null}
        <button type="button" role="menuitem" onClick={()=>{void navigator.clipboard?.writeText(context.entry.path);setContext(null);}}>{t('files.copyPath')}</button>
        {context.entry.type==='file' ? <a role="menuitem" href={fileUrl(context.entry.path,'download',sessionId)} download onClick={()=>setContext(null)}>{t('common.download')}</a> : null}
        {supportsTextEdit && context.entry.type!=='link' ? <button type="button" role="menuitem" onClick={()=>{setRenaming(context.entry);setContext(null);}}>{t('files.rename')}</button> : null}
        {context.entry.type!=='link' ? <button type="button" role="menuitem" className="danger" onClick={()=>{setDeleting(context.entry);setContext(null);}}>{t('common.delete')}</button> : null}
      </div> : null}
      {preview ? <PreviewDialog entry={preview} sessionId={sessionId} workspaceRoot={workspaceRoot} onClose={()=>setPreview(null)} onAttach={onAttach} onReference={onReference?reference:undefined}
        onEdit={supportsTextEdit&&canEditText(preview)?()=>{setEditor(preview);setPreview(null);}:undefined} /> : null}
      {editor ? <TextEditorDialog entry={editor} onClose={()=>setEditor(null)} onReference={onReference?reference:undefined} onSaved={()=>void load()} onPreview={()=>{setPreview(editor);setEditor(null);}}/> : null}
      {creating ? <FileNameDialog title={t('files.newFile')} initial="" onClose={()=>setCreating(false)} onSubmit={async name=>{
        const res=await post<{path:string}>('/api/files/create',{path:dir?dir+'/'+name:name});
        setCreating(false);void load();setSelected(res.path);setEditor({name,path:res.path,type:'file',size:0,mtime:null,mime:null,media:null});
      }}/> : null}
      {renaming ? <FileNameDialog title={t('files.rename')} initial={renaming.name} onClose={()=>setRenaming(null)} onSubmit={async name=>{
        const res=await post<{path:string}>('/api/files/rename',{path:renaming.path,name});
        setRenaming(null);setSelected(res.path);void load();
      }}/> : null}
      {deleting ? (
        <ConfirmDialog
          title={t('common.delete')}
          message={deleting.type === 'dir' ? t('files.deleteFolderConfirm', { name: deleting.name }) : t('files.deleteConfirm', { name: deleting.name })}
          confirmLabel={t('common.delete')}
          danger
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await post('/api/files/delete', { path: deleting.path });
            void load();
          }}
        />
      ) : null}
      {mkdirOpen ? <MkdirDialog dir={dir} onClose={() => setMkdirOpen(false)} onDone={(p) => { setMkdirOpen(false); setDir(p); }} /> : null}
    </aside>
  );
}

function MkdirDialog({ dir, onClose, onDone }: { dir: string; onClose: () => void; onDone: (path: string) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await post<{ path: string }>('/api/files/mkdir', { path: dir ? `${dir}/${name.trim()}` : name.trim() });
      onDone(res.path);
    } catch (err) {
      setError(err);
    }
  };
  return (
    <Modal title={t('files.newFolder')} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="mkdir-name">{t('files.newFolderName')}</label>
          <input id="mkdir-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus required maxLength={200} />
        </div>
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={!name.trim()}>
            {t('newSession.create')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function FileNameDialog({title,initial,onClose,onSubmit}:{title:string;initial:string;onClose:()=>void;onSubmit:(name:string)=>Promise<void>}) {
  const {t}=useI18n();const [name,setName]=useState(initial);const [error,setError]=useState<unknown>(null);const [busy,setBusy]=useState(false);
  const valid=!!name.trim()&&!/[\/\\]/.test(name)&&name.trim()!=='.'&&name.trim()!=='..';
  return <Modal title={title} onClose={onClose}><form onSubmit={async e=>{e.preventDefault();if(!valid||busy)return;setBusy(true);try{await onSubmit(name.trim());}catch(err){setError(err);}finally{setBusy(false);}}}>
    <div className="field"><label htmlFor="file-name-entry">{t('files.name')}</label><input id="file-name-entry" value={name} onChange={e=>setName(e.target.value)} autoFocus maxLength={200}/></div>
    <ErrorAlert error={error}/><div className="row" style={{justifyContent:'flex-end',marginTop:12}}><button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button><button type="submit" className="btn primary" disabled={!valid||busy}>{t('files.save')}</button></div>
  </form></Modal>;
}
