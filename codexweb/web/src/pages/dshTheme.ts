const STYLE_ID = 'codexweb-dsh-theme';

const DSH_PAPER_CSS = `
html[data-codexweb-theme='paper']:root,
html[data-codexweb-theme='paper']:root body,
html[data-codexweb-theme='paper']:root body[data-ds-dark-theme] {
  color-scheme: light !important;
  background-color: #f9f6ef !important;
  color: #27221c !important;
  --dsw-alias-bg-base: #f9f6ef;
  --dsw-alias-bg-layer-1: #f9f6ef;
  --dsw-alias-bg-layer-2: #f5f0e5;
  --dsw-alias-bg-layer-3: #efe9dc;
  --dsw-alias-bg-module-platform: #f1ece1;
  --dsw-alias-bg-multi-select: #efe9dc;
  --dsw-alias-bg-overlay: #e5ded0;
  --dsw-alias-bg-document-preview: #efe9dc;
  --dsw-alias-bg-mask-drop: rgba(249, 246, 239, 0.8);
  --dsw-alias-bg-skeleton: rgba(62, 48, 30, 0.06);
  --dsw-alias-border-l1: rgba(62, 48, 30, 0.08);
  --dsw-alias-border-l2: rgba(62, 48, 30, 0.14);
  --dsw-alias-border-l2-darkmode-thin: rgba(62, 48, 30, 0.14);
  --dsw-alias-border-l3: rgba(62, 48, 30, 0.18);
  --dsw-alias-border-l4: rgba(62, 48, 30, 0.24);
  --dsw-alias-brand-primary: #312920;
  --dsw-alias-brand-primary-invert: #312920;
  --dsw-alias-brand-text: #27221c;
  --dsw-alias-button-contrast-fill: #544c42;
  --dsw-alias-button-elevated-fill: #f9f6ef;
  --dsw-alias-button-floating-fill: #f9f6ef;
  --dsw-alias-button-floating-hover: #efe9dc;
  --dsw-alias-button-ghost-active-border: #8a7f70;
  --dsw-alias-button-ghost-active-fill: #ece5d7;
  --dsw-alias-button-ghost-active-hover: #e5ded0;
  --dsw-alias-button-primary-dimmed: #ebe4d5;
  --dsw-alias-button-primary-fill: #312920;
  --dsw-alias-button-primary-hover: #493e31;
  --dsw-alias-illustration-background: #f5f0e5;
  --dsw-alias-illustration-backing: #dcd4c3;
  --dsw-alias-illustration-detail: #c4bba8;
  --dsw-alias-illustration-surface: #ece5d7;
  --dsw-alias-interactive-bg-hover: rgba(62, 48, 30, 0.06);
  --dsw-alias-interactive-bg-active: rgba(62, 48, 30, 0.11);
  --dsw-alias-interactive-bg-hover-accent: rgba(62, 48, 30, 0.14);
  --dsw-alias-interactive-bg-hover-solid: #efe9dc;
  --dsw-alias-label-primary: #27221c;
  --dsw-alias-label-primary-dimmed: #382f24;
  --dsw-alias-label-primary-bluish: #312920;
  --dsw-alias-label-primary-foreground: #faf7f0;
  --dsw-alias-label-primary-inverted: #faf7f0;
  --dsw-alias-label-secondary: #544c42;
  --dsw-alias-label-tertiary: #7e7467;
  --dsw-alias-label-caption: #8a7f70;
  --dsw-alias-label-dimmed: #b5aa99;
  --dsw-alias-label-document-preview: #544c42;
  --dsw-alias-menu-icon: #544c42;
  --dsw-alias-markdown-citation: #e8e0d0;
  --dsw-alias-markdown-code-block-banner: #ebe4d5;
  --dsw-alias-markdown-code-block: #f1ece1;
  --dsw-alias-markdown-code-segment-selected: #f9f6ef;
  --dsw-alias-markdown-code-segment-unselected: #ece5d7;
  --dsw-alias-markdown-inline-code: #ebe4d5;
  --dsw-alias-markdown-placeholder: #efe9dc;
  --dsw-alias-markdown-tag: #ebe4d5;
  --dsw-alias-scrollbar-bg-l1: #dcd4c3;
  --dsw-alias-scrollbar-bg-l2: #dcd4c3;
  --dsw-alias-scrollbar-hover-l1: #c4bba8;
  --dsw-alias-scrollbar-hover-l2: #c4bba8;
  --dsw-alias-switch-thumb: #faf7f0;
  --dsw-alias-toast-bg: #312920;
  --dsw-alias-toast-label: #faf7f0;
  --dsw-alias-tooltip-bg: #312920;
  --dsw-alias-turn-trigger-bg: #efe9dc;
  --dsw-alias-turn-trigger-bg-hover: #e5ded0;
  --dsw-specific-bubble: #ece5d7;
  --dsw-specific-bubble-highlight: #e2d9c5;
  --dsw-specific-input-major: #faf7f0;
  --dsw-specific-login-input: #f1ece1;
  --dsw-menu-surface-fill: rgba(249, 246, 239, 0.94);
  --dsw-alias-menu-group-header-fill: rgba(241, 236, 225, 0.96);
  --dsw-specific-menu: rgba(249, 246, 239, 0.94);
  --dsw-specific-selector: #efe9dc;
  --dsw-specific-sidebar-fill: #f1ece1;
  --dsw-specific-sidebar-nav-item-active: #e5ded0;
  --dsw-specific-sidebar-nav-item-active-accent: #e5ded0;
  --dsw-specific-tip: #efe9dc;
}
html[data-platform='darwin'][data-codexweb-theme='paper']:root body,
html[data-platform='darwin'][data-codexweb-theme='paper']:root body[data-ds-dark-theme] {
  --dsw-specific-menu: rgba(249, 246, 239, 0.96);
}
`;

export function syncDshIframeTheme(iframe: HTMLIFrameElement | null): void {
  if (!iframe) return;
  try {
    const doc = iframe.contentDocument;
    if (!doc || !doc.documentElement) return;
    const hostTheme = document.documentElement.dataset.theme;
    let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
    if (hostTheme === 'paper') {
      if (!style) {
        style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = DSH_PAPER_CSS;
        (doc.head || doc.documentElement).appendChild(style);
      }
      doc.documentElement.dataset.codexwebTheme = 'paper';
    } else {
      delete doc.documentElement.dataset.codexwebTheme;
      if (style) style.remove();
    }
  } catch {
    // Ignore transient cross-origin or detached iframe errors while navigating
  }
}
