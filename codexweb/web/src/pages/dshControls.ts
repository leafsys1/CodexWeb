export type DshControl = 'settings' | 'account';

// These are the labels of the native account launcher's commands. DSH's language
// can differ from CodexWeb's, and its menu has no public command IDs in the DOM.
const settingsLabels = new Set(['Settings', '设置', '設定', 'Configuración', 'Paramètres', 'Einstellungen', 'Настройки', 'Configurações']);
const signInLabels = new Set(['Sign in', '登录', 'ログイン', 'Iniciar sesión', 'Connectez-vous', 'Melden Sie sich an', 'Войти', 'Faça login']);
const launcher = '[class*="_triggerRow"]';
const accountTrigger = `${launcher} button[aria-haspopup="menu"][data-signed-out]`;
const settingsTrigger = `${launcher} button[aria-haspopup="dialog"][aria-expanded]`;
const settingsDialog = '[role="dialog"][data-shortcut-modal="settings"]';

function visible(element: HTMLElement) {
  return element.getClientRects().length > 0 && element.ownerDocument.defaultView?.getComputedStyle(element).visibility === 'visible';
}

function usable(button: HTMLButtonElement) {
  return !button.disabled && button.getAttribute('aria-disabled') !== 'true' && !button.closest('[inert]') && visible(button);
}

function findMenuCommand(doc: Document, labels: Set<string>) {
  return [...doc.querySelectorAll<HTMLButtonElement>('[role="menu"] button[role="menuitem"]')].find(button => {
    const label = button.querySelector('[class*="_itemLabel"]')?.textContent?.trim();
    return label && labels.has(label) && usable(button);
  });
}

/** Drive the controls in the same-origin DSH iframe, including its own sign-in flow. */
export async function openDshControl(frame: HTMLIFrameElement, control: DshControl, signal: AbortSignal): Promise<boolean> {
  const docRoot = frame.contentDocument?.documentElement;
  const wasHidden = docRoot?.dataset.codexwebHideSidebar === '1';
  if (wasHidden && docRoot) delete docRoot.dataset.codexwebHideSidebar;
  try {
  const deadline = performance.now() + 3000;
  let clicked: HTMLButtonElement | undefined;
  while (!signal.aborted && performance.now() < deadline) {
    const doc = frame.contentDocument;
    if (doc) {
      if (control === 'settings') {
        const dialog = doc.querySelector<HTMLElement>(settingsDialog);
        if (dialog && visible(dialog)) return true;
        const button = doc.querySelector<HTMLButtonElement>(settingsTrigger);
        if (button && usable(button)) {
          if (button.getAttribute('aria-expanded') !== 'true') button.click();
          return true;
        }
      }
      const trigger = doc.querySelector<HTMLButtonElement>(accountTrigger);
      if (trigger && usable(trigger)) {
        const command = control === 'settings' ? settingsLabels : signInLabels;
        if (trigger.getAttribute('aria-expanded') !== 'true' && trigger !== clicked) {
          clicked = trigger;
          trigger.click();
        }
        if (control === 'account' && trigger.dataset.signedOut === 'false') return true;
        if (trigger.getAttribute('aria-expanded') === 'true') {
          const item = findMenuCommand(doc, command);
          if (item) {
            item.click();
            return true;
          }
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  return false;
  } finally {
    if (wasHidden && docRoot) docRoot.dataset.codexwebHideSidebar = '1';
  }
}
