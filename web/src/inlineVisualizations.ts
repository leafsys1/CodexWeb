import type { VisualizationReference } from '../../shared/inlineVisualization.js';

interface Labels { loading: string; unavailable: string; retry: string; title: string; sizing: string; open: string }
function appearance() {
  const css = getComputedStyle(document.documentElement);
  return { type: 'cc-visual-theme', dark: css.colorScheme.includes('dark'),
    font: Math.max(12, Math.min(32, parseFloat(css.getPropertyValue('--reading-size')) || 16)) };
}

/** Attach only the placeholders created by the trusted Markdown integration. */
export function attachInlineVisualizations(root: HTMLElement, nonce: string, refs: VisualizationReference[],
  sessionId: string, itemId: string, ready: boolean, labels: Labels): () => void {
  const cleanups: Array<() => void> = [];
  for (const node of root.querySelectorAll<HTMLElement>('[data-cc-visual-ref]')) {
    const raw = node.dataset.ccVisualRef ?? '';
    if (!raw.startsWith(nonce + ':')) continue;
    const index = Number(raw.slice(nonce.length + 1));
    if (!Number.isInteger(index) || index < 0 || index >= refs.length || index > 31) continue;
    const ref = refs[index]!;
    node.className = 'inline-visualization' + (ref.mode === 'wide' ? ' wide' : '');
    const status = document.createElement('div');
    status.className = 'inline-visualization-status';
    status.textContent = labels.loading;
    node.replaceChildren(status);
    if (!ready) continue;
    const frame = document.createElement('iframe');
    frame.className = 'inline-visualization-frame';
    frame.title = ref.title || labels.title;
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    // A hidden one-pixel cross-origin frame may have its animation frames suspended.
    // Only start the deadline once the visualization is actually near the viewport.
    frame.style.height = '180px';
    frame.hidden = true;
    const url = '/api/sessions/' + encodeURIComponent(sessionId) + '/visualization?' +
      new URLSearchParams({ item:itemId,index:String(index) });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let received = false, loaded = false, visible = false, disposed = false;
    const theme = () => frame.contentWindow?.postMessage(appearance(), '*');
    const retry = document.createElement('button');
    retry.type = 'button'; retry.className = 'btn small'; retry.textContent = labels.retry;
    const open = document.createElement('a');
    open.className='btn small';open.href=url;open.target='_blank';open.rel='noopener noreferrer';open.textContent=labels.open;
    const messageStatus = (text: string, allowOpen=false) => {
      status.textContent=text;status.append(' ',retry); if(allowOpen) status.append(' ',open);status.hidden=false;
    };
    const deadline = () => {
      clearTimeout(timer);
      if (!visible || !loaded || received) return;
      timer=setTimeout(()=>{
        if(received||!visible||disposed)return;
        // A successful document request with a delayed size message is not a file failure.
        frame.style.height='600px'; frame.hidden=false;
        messageStatus(labels.sizing,true);
        theme();
      },10000);
    };
    const load = () => {
      if (!frame.getAttribute('src')) return;
      loaded=true;frame.hidden=false;theme();deadline();
    };
    const prepare = async () => {
      controller?.abort();controller=new AbortController();const signal=controller.signal;
      received=false;loaded=false;clearTimeout(timer);
      status.textContent=labels.loading;status.hidden=false;frame.hidden=true;frame.style.height='180px';
      try {
        const response=await fetch(url,{method:'HEAD',credentials:'same-origin',cache:'no-store',signal});
        if(disposed||signal.aborted)return;
        if(!response.ok||!response.headers.get('content-type')?.includes('text/html')) {messageStatus(labels.unavailable);return;}
        // Keep the sandbox and its independent CSP; load only after the authenticated check.
        frame.hidden=false;frame.src=url;
      }catch{if(!disposed&&!signal.aborted)messageStatus(labels.unavailable);}
    };
    retry.addEventListener('click',()=>void prepare());
    const message = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.origin !== 'null' || event.data?.type !== 'cc-visual-size') return;
      const height = event.data.height;
      if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0 || height > 20000) return;
      received = true; clearTimeout(timer);
      frame.style.height = Math.ceil(height) + 'px';frame.hidden=false;
      status.hidden = true;
    };
    const intersection = new IntersectionObserver(entries=>{
      visible=entries.some(entry=>entry.isIntersecting);
      if(visible)theme();deadline();
    },{rootMargin:'160px'});
    intersection.observe(node);
    const observer = new MutationObserver(theme);
    observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','data-reading-size']});
    const media = matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change',theme);
    window.addEventListener('message',message);
    frame.addEventListener('load',load);
    node.append(frame);
    void prepare();
    cleanups.push(() => {
      disposed=true;controller?.abort();clearTimeout(timer);intersection.disconnect();
      observer.disconnect();
      media.removeEventListener('change',theme);
      window.removeEventListener('message',message);
      frame.removeEventListener('load',load);
      frame.remove();status.remove();
    });
  }
  return () => cleanups.forEach(cleanup=>cleanup());
}
