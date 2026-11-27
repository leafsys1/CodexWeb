import DOMPurify from 'dompurify';

interface Labels {
  title: string; source: string; zoomIn: string; zoomOut: string; download: string;
  open: string; fit: string; fitWidth: string; close: string; dragHint: string;
}
const cache = new Map<string, Promise<string | null>>();
let sequence = 0;
let renderer: Promise<typeof import('mermaid')['default']> | undefined;

function loadRenderer() {
  return renderer ??= import('mermaid').then(({default: mermaid}) => mermaid);
}

function diagramAppearance() {
  const styles = getComputedStyle(document.documentElement);
  const dark = styles.colorScheme.includes('dark');
  const fontSize = Math.max(14, Math.min(32, parseFloat(styles.getPropertyValue('--reading-size')) || 16));
  return { dark, fontSize };
}

// Mermaid configuration is shared, so render each themed chart in a serialized queue.
let renderQueue: Promise<unknown> = Promise.resolve();
function render(source: string): Promise<string | null> {
  if (source.length > 24000) return Promise.resolve(null);
  const { dark, fontSize } = diagramAppearance();
  const key = JSON.stringify([dark, fontSize, source]);
  const previous = cache.get(key);
  if (previous) return previous;
  // Keep site security and rendering configuration under application control.
  const diagram = source.replace(/^\s*---\s*\n[\s\S]*?\n---\s*\n/, '').replace(/%%\{[\s\S]*?\}%%/g, '');
  const pending = renderQueue.then(async () => {
    const mermaid = await loadRenderer();
    const palette = dark
      ? { background: '#131419', primaryColor: '#222831', primaryBorderColor: '#465364', primaryTextColor: '#edf1f5',
          secondaryColor: '#263640', tertiaryColor: '#1a2029', clusterBkg: '#1b222b', clusterBorder: '#394653',
          lineColor: '#9aa9ba', edgeLabelBackground: '#131419', textColor: '#edf1f5' }
      : { background: '#ffffff', primaryColor: '#f1f4f7', primaryBorderColor: '#c7d0db', primaryTextColor: '#283443',
          secondaryColor: '#e8f0f4', tertiaryColor: '#f8fafc', clusterBkg: '#f8fafc', clusterBorder: '#dce3eb',
          lineColor: '#78899b', edgeLabelBackground: '#ffffff', textColor: '#283443' };
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', htmlLabels: false, suppressErrorRendering: true,
      maxTextSize: 24000, maxEdges: 500,
      theme: 'base', look: 'classic', layout: 'elk',
      fontFamily: "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif",
      themeVariables: { ...palette, darkMode: dark, fontSize: fontSize + 'px' },
      elk: { mergeEdges: false, straightenEdges: true, lineHops: 'gap', nodePlacementAlignment: 'BALANCED' },
      flowchart: { htmlLabels: false, curve: 'rounded', nodeSpacing: 64, rankSpacing: 60,
        padding: 16, wrappingWidth: 300, minNodeWidth: 148, useMaxWidth: false },
      themeCSS: `
        .node rect { rx: 13px; ry: 13px; }
        .cluster rect { rx: 14px; ry: 14px; }
        .node .label, .label text { font-weight: 500; }
        .flowchart-link { stroke-width: 1.35px; }
        .edgeLabel rect { opacity: 1; rx: 5px; ry: 5px; }
      `,
    });
    const { svg } = await mermaid.render('cc-diagram-' + (++sequence), diagram);
    const clean = DOMPurify.sanitize(svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'image', 'a'],
    });
    return clean.includes('<svg') ? clean : null;
  }).catch(() => null);
  renderQueue = pending;
  cache.set(key, pending);
  if (cache.size > 24) cache.delete(cache.keys().next().value!);
  return pending;
}

function control(label: string, text: string, action: () => void, primary = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn small' + (primary ? ' primary' : '');
  button.textContent = text;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', action);
  return button;
}

function downloadLink(url: string, label: string) {
  const link = document.createElement('a');
  link.className = 'btn small';
  link.textContent = label;
  link.href = url;
  link.download = 'diagram.svg';
  return link;
}

function diagramSize(svg: string): [number, number] | null {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const values = parsed.documentElement.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (values?.length === 4 && values[2]! > 0 && values[3]! > 0 && values.every(Number.isFinite)) {
    return [values[2]!, values[3]!];
  }
  return null;
}

/** A full-screen, keyboard-accessible viewer. Pan with a drag, zoom with buttons, or fit the whole chart. */
function openViewer(url: string, svg: string, labels: Labels, restoreFocus: HTMLElement): () => void {
  const dialog = document.createElement('dialog');
  dialog.className = 'mermaid-viewer';
  dialog.setAttribute('aria-label', labels.title);
  const bar = document.createElement('header');
  bar.className = 'mermaid-viewer-bar';
  const title = document.createElement('strong');
  title.textContent = labels.title;
  const viewport = document.createElement('div');
  viewport.className = 'mermaid-viewer-canvas';
  viewport.tabIndex = 0;
  viewport.setAttribute('aria-label', labels.dragHint);
  const image = document.createElement('img');
  image.src = url; image.alt = labels.title; image.draggable = false;
  viewport.append(image);
  const hint = document.createElement('div');
  hint.className = 'mermaid-viewer-help';
  hint.textContent = labels.dragHint;
  const size = diagramSize(svg);
  let width = size?.[0] ?? 0, height = size?.[1] ?? 0;
  let scale = 1, x = 0, y = 0;
  let mode: 'fit' | 'width' | 'manual' = 'width';
  let drag: { id: number; x: number; y: number; fromX: number; fromY: number } | null = null;
  let closed = false;
  const status = document.createElement('span');
  status.className = 'mermaid-zoom';
  status.setAttribute('aria-live', 'polite');
  const apply = () => {
    if (!width || !height) return;
    const maxX = Math.max(0, (width * scale - viewport.clientWidth) / 2 + 12);
    const maxY = Math.max(0, (height * scale - viewport.clientHeight) / 2 + 12);
    x = Math.max(-maxX, Math.min(maxX, x));
    y = Math.max(-maxY, Math.min(maxY, y));
    image.style.width = (width * scale) + 'px';
    image.style.height = (height * scale) + 'px';
    image.style.transform = 'translate(-50%, -50%) translate(' + x + 'px,' + y + 'px)';
    status.textContent = Math.round(scale * 100) + '%';
  };
  const fit = (kind: 'fit' | 'width') => {
    mode = kind;
    if (!width || !height) return;
    const sx = Math.max(1, viewport.clientWidth - 32) / width;
    const sy = Math.max(1, viewport.clientHeight - 32) / height;
    scale = kind === 'fit' ? Math.min(sx, sy) : sx;
    x = 0;
    y = kind === 'width' ? Math.max(0, (height * scale - viewport.clientHeight) / 2 + 16) : 0;
    apply();
  };
  const zoom = (factor: number) => {
    mode = 'manual';
    const next = Math.min(8, Math.max(.02, scale * factor));
    const ratio = next / scale;
    scale = next; x *= ratio; y *= ratio; apply();
  };
  const close = () => { if (dialog.open) dialog.close(); };
  bar.append(title, control(labels.fit, labels.fit, () => fit('fit')), control(labels.fitWidth, labels.fitWidth, () => fit('width')),
    control(labels.zoomOut, '−', () => zoom(1 / 1.25)), status, control(labels.zoomIn, '+', () => zoom(1.25)),
    downloadLink(url, labels.download), control(labels.close, '×', close));
  dialog.append(bar, viewport, hint);
  const observer = new ResizeObserver(() => mode === 'manual' ? apply() : fit(mode));
  const dispose = () => {
    if (closed) return;
    closed = true;
    observer.disconnect();
    dialog.remove();
    if (restoreFocus.isConnected) restoreFocus.focus({preventScroll: true});
  };
  dialog.addEventListener('close', dispose, {once: true});
  viewport.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !width) return;
    mode = 'manual';
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, fromX: x, fromY: y };
    viewport.setPointerCapture(e.pointerId);
    viewport.classList.add('dragging');
  });
  viewport.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    x = drag.fromX + e.clientX - drag.x; y = drag.fromY + e.clientY - drag.y; apply();
  });
  const endDrag = () => { drag = null; viewport.classList.remove('dragging'); };
  viewport.addEventListener('pointerup', endDrag);
  viewport.addEventListener('pointercancel', endDrag);
  viewport.addEventListener('lostpointercapture', endDrag);
  viewport.addEventListener('keydown', e => {
    const movement: Record<string, [number, number]> = { ArrowLeft: [-64,0], ArrowRight: [64,0], ArrowUp: [0,-64], ArrowDown: [0,64] };
    if (movement[e.key]) {
      e.preventDefault(); mode = 'manual'; x += movement[e.key]![0]; y += movement[e.key]![1]; apply();
    } else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoom(1.25); }
    else if (e.key === '-') { e.preventDefault(); zoom(1 / 1.25); }
    else if (e.key === 'Home') { e.preventDefault(); fit('fit'); }
  });
  image.addEventListener('load', () => {
    if (!width || !height) { width = image.naturalWidth; height = image.naturalHeight; }
    if (mode !== 'manual') fit(mode);
  }, {once: true});
  document.body.append(dialog);
  dialog.showModal();
  observer.observe(viewport);
  fit('width');
  viewport.focus();
  return () => { if (dialog.open) dialog.close(); dispose(); };
}

/** Enhance sanitized fenced blocks. The complete inline chart follows the main conversation scroll. */
export function attachMermaidDiagrams(root: HTMLElement, labels: Labels): () => void {
  let cancelled = false;
  const cleanups: Array<() => void> = [];
  const blocks = [...root.querySelectorAll<HTMLPreElement>('pre:has(> code.language-mermaid)')].slice(0, 12);
  const timer = window.setTimeout(() => {
    for (const pre of blocks) {
      const source = pre.querySelector('code')?.textContent ?? '';
      if (!source.trim()) continue;
      const initialAppearance = JSON.stringify(diagramAppearance());
      void render(source).then(svg => {
        if (!svg || cancelled || !pre.isConnected || !root.contains(pre)) return;
        let currentSvg = svg;
        let url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
        const figure = document.createElement('figure');
        figure.className = 'mermaid-figure';
        const toolbar = document.createElement('div');
        toolbar.className = 'mermaid-toolbar';
        let closeViewer: (() => void) | null = null;
        const open = () => {
          closeViewer?.();
          closeViewer = openViewer(url, currentSvg, labels, openButton);
        };
        const openButton = control(labels.open, labels.open, open);
        openButton.classList.add('ghost');
        const download = downloadLink(url, labels.download);
        download.classList.add('ghost');
        toolbar.append(openButton, download);
        const imageButton = document.createElement('button');
        imageButton.type = 'button';
        imageButton.className = 'mermaid-viewport';
        imageButton.setAttribute('aria-label', labels.open);
        imageButton.addEventListener('click', open);
        const image = document.createElement('img');
        image.src = url; image.alt = labels.title; imageButton.append(image);
        const sizeImage = () => {
          const size = diagramSize(currentSvg);
          image.style.width = size ? Math.ceil(size[0]) + 'px' : '100%';
        };
        sizeImage();
        let appearance = initialAppearance;
        const refreshAppearance = () => {
          const next = JSON.stringify(diagramAppearance());
          if (next === appearance) return;
          appearance = next;
          void render(source).then(updated => {
            if (!updated || cancelled || appearance !== next || !figure.isConnected) return;
            closeViewer?.();
            const oldUrl = url;
            currentSvg = updated;
            url = URL.createObjectURL(new Blob([updated], { type: 'image/svg+xml;charset=utf-8' }));
            image.src = url; download.href = url; sizeImage();
            URL.revokeObjectURL(oldUrl);
          });
        };
        const appearanceObserver = new MutationObserver(refreshAppearance);
        appearanceObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-reading-size'] });
        const media = window.matchMedia('(prefers-color-scheme: dark)');
        media.addEventListener('change', refreshAppearance);
        const details = document.createElement('details');
        const summary = document.createElement('summary'); summary.textContent = labels.source;
        details.append(summary);
        pre.before(figure);
        details.append(pre);
        figure.append(toolbar, imageButton, details);
        refreshAppearance();
        cleanups.push(() => {
          appearanceObserver.disconnect();
          media.removeEventListener('change', refreshAppearance);
          closeViewer?.();
          if (figure.isConnected) { figure.before(pre); figure.remove(); }
          URL.revokeObjectURL(url);
        });
      });
    }
  }, 220);
  return () => { cancelled = true; window.clearTimeout(timer); cleanups.forEach(cleanup => cleanup()); };
}
