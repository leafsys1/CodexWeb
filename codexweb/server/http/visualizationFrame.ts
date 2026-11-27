/** An opaque-origin interactive document. It has no network, storage, or host privileges. */
export const VISUALIZATION_CSP = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
  "img-src data: blob:", "font-src data:", "media-src data: blob:", "connect-src 'none'",
  "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'none'",
  "frame-ancestors 'self'", "sandbox allow-scripts",
].join('; ');

export function isVisualizationFrame(route?: string) {
  return route === '/api/sessions/:id/visualization' || route === '/api/files/html-preview';
}

const STYLE = `
:root{color-scheme:light;--background:#fff;--foreground:#20232a;--card:#f5f6f8;--card-foreground:var(--foreground);--primary:#22252b;--primary-foreground:#fff;--secondary:#eff1f4;--secondary-foreground:#262a33;--muted:#f3f4f6;--muted-foreground:#59626f;--accent:#e8edf3;--accent-foreground:#20232a;--border:#d9dee5;--input:#c8ced7;--ring:#526ba8;--blue:#376cbe;--orange:#c96b35;--green:#23835b;--red:#c63c48;--purple:#795ac1;--yellow:#9a751b;--viz-series-1:var(--blue);--viz-series-2:var(--orange);--viz-series-3:var(--green);--viz-series-4:var(--purple);--viz-series-5:var(--red);--viz-series-6:var(--yellow);--font-size-base:16px}
:root[data-theme=dark]{color-scheme:dark;--background:#131419;--foreground:#ececf1;--card:#1c222a;--card-foreground:var(--foreground);--primary:#e6eaf0;--primary-foreground:#111216;--secondary:#242a34;--secondary-foreground:#edf1f5;--muted:#222630;--muted-foreground:#a1adba;--accent:#293444;--accent-foreground:#edf1f5;--border:#39444e;--input:#536170;--ring:#91a7e2;--blue:#84a9e7;--orange:#edaa78;--green:#76c89e;--red:#ef8792;--purple:#bcaceb;--yellow:#e2c46d}
*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0;background:transparent;color:var(--foreground);font:var(--font-size-base)/1.55 system-ui,-apple-system,'Segoe UI','Microsoft YaHei','Noto Sans CJK SC',sans-serif}body{overflow-wrap:anywhere}svg,canvas,img{max-width:100%;height:auto}h1,h2,h3{line-height:1.35;margin:.5em 0;font-weight:650}h1{font-size:1.4em}h2{font-size:1.25em}h3{font-size:1.12em}p{margin:.4em 0 .85em}button,input,select,textarea{font:inherit;color:inherit}button,.btn{cursor:pointer;border:1px solid var(--border);border-radius:8px;padding:6px 10px;background:var(--background);color:var(--foreground)}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--ring);outline-offset:2px}.btn-primary{background:var(--primary);color:var(--primary-foreground)}button[aria-pressed=true],.nav-link.active{background:var(--primary);color:var(--primary-foreground)}button:disabled{opacity:.5;cursor:default}input:not([type=range]),select,textarea{max-width:100%;border:1px solid var(--input);border-radius:7px;background:var(--background);padding:6px 8px}input[type=range]{max-width:100%;width:100%;accent-color:var(--blue)}label,.form-label{display:block}.card{background:var(--card);color:var(--card-foreground);border:1px solid var(--border);border-radius:12px;padding:12px}.viz-row,.viz-controls,.nav{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.viz-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));gap:10px}.viz-stat-value{font-size:1.4em;font-weight:600}.text-small,.viz-badge{font-size:.85em}.muted,.text-muted{color:var(--muted-foreground)}.table-responsive{overflow:auto;max-width:100%}table{border-collapse:collapse;max-width:100%}td,th{padding:6px 8px;border-bottom:1px solid var(--border);text-align:start}th{font-weight:600}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}hr{border:0;border-top:1px solid var(--border)}.progress{height:8px;border-radius:8px;background:var(--muted);overflow:hidden}.progress-bar{height:100%;background:var(--blue)}
`;

const BOOT = `
(() => {
  let queued=false,lastHeight=0;
  function size(force=false){queued=false;const height=Math.ceil(Math.max(document.body?.getBoundingClientRect().height||0,document.body?.scrollHeight||0));if(height>0&&(force||height!==lastHeight)){lastHeight=height;parent.postMessage({type:'cc-visual-size',height},'*');}}
  function schedule(){if(!queued){queued=true;setTimeout(size,0);}}
  addEventListener('message', event => {
    if(event.source!==parent||event.data?.type!=='cc-visual-theme')return;
    document.documentElement.dataset.theme=event.data.dark===true?'dark':'light';
    const font=Number(event.data.font);
    if(Number.isFinite(font)&&font>=12&&font<=32)document.documentElement.style.setProperty('--font-size-base',font+'px');
    size(true);
  });
  addEventListener('DOMContentLoaded',()=>{new ResizeObserver(schedule).observe(document.body);new MutationObserver(schedule).observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});document.querySelectorAll('[data-tooltip]').forEach(el=>{if(!el.hasAttribute('title'))el.setAttribute('title',el.getAttribute('data-tooltip')||'');});schedule();});
  addEventListener('load',schedule);
})();
`;

/** The fragment remains untrusted; CSP and the iframe sandbox are the isolation boundary. */
export function visualizationDocument(fragment: string) {
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+STYLE+'</style><script>'+BOOT+'</script></head><body>'+fragment+'</body></html>';
}

/** Preserve a complete generated document and give standalone fragments the same safe base styles. */
export function htmlPreviewDocument(text: string): string {
  return /^(?:\s|\ufeff|<!--[\s\S]*?-->)*(?:<!doctype\s+html\b|<html[\s>])/i.test(text) ? text : visualizationDocument(text);
}
