/** The service is gone for the lifetime of this window. Recovery needs no IPC,
 * never retries a command, and does not take a copy of an editor's input. */
export function showServiceRecovery(screen: HTMLElement): void {
  const panel = document.createElement('aside');
  panel.id = 'service-recovery';
  panel.setAttribute('aria-label', '服务中断后的恢复');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'btn secondary';
  const steps = document.createElement('div');
  steps.id = 'service-recovery-steps';
  toggle.setAttribute('aria-controls', steps.id);
  const expand = (open: boolean): void => {
    toggle.textContent = open ? '本地服务已中断 · 收起恢复说明' : '只读 · 展开恢复说明';
    toggle.setAttribute('aria-expanded', String(open));
    steps.hidden = !open;
  };
  toggle.onclick = () => expand(steps.hidden === true);
  const warn = document.createElement('p');
  warn.setAttribute('role', 'alert');
  warn.textContent = '画面是上次读到的内容，可能已过时。刚输入的文字可能尚未保存。请先选中需要保留的文字，按 Ctrl+C 复制到安全位置。';
  const next = document.createElement('p');
  next.textContent = '保留好文字后，请关闭所有 AI7 窗口，重新打开这本书。先核对正文和「待我处理」里的任务。已发出的请求可能仍会计费，结果不明时不要重复开始。';
  steps.append(warn);
  const protection = document.querySelector<HTMLButtonElement>('#editing-protection:not([hidden]) [data-protection-action="options"]');
  if (protection) {
    const rescue = document.createElement('button');
    rescue.type = 'button';
    rescue.className = 'btn primary';
    rescue.textContent = '查看并复制未保存的正文';
    rescue.onclick = () => { expand(false); protection.click(); };
    steps.append(rescue);
  }
  steps.append(next);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'btn secondary';
  close.textContent = '已保留需要的文字，关闭此窗口';
  // Follow the ordinary close path, including the editor's unsaved input guard.
  close.onclick = () => { expand(false); window.close(); };
  steps.append(close);
  expand(true);
  panel.append(toggle, steps);
  panel.onkeydown = event => {
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      expand(false);
      toggle.focus();
    }
  };
  // Leave the underlying text selectable and scrollable. The existing copy and
  // protection controls are local. A retry must never write through stale state.
  const freeze = (root: HTMLElement): void => {
    for (const control of root.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>('button, input, select')) {
      if (!control.disabled && !control.matches('[data-protection-action="copy"], [data-protection-action="options"], [data-protection-action="close"]')) {
        control.disabled = true;
      }
    }
    for (const field of root.querySelectorAll('textarea')) if (!field.readOnly) field.readOnly = true;
  };
  for (const root of [screen, ...document.querySelectorAll<HTMLElement>('#task-drawer, .context-header')]) {
    freeze(root);
    // A request already in flight can finish rendering after the interruption.
    new MutationObserver(records => {
      if (records.some(({ type, addedNodes, target }) => type === 'childList'
        ? addedNodes.length > 0 : target instanceof HTMLTextAreaElement ? !target.readOnly
          : (target instanceof HTMLButtonElement || target instanceof HTMLSelectElement || target instanceof HTMLInputElement) && !target.disabled)) {
        freeze(root);
      }
    }).observe(root, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'readonly'],
    });
  }
  // A native modal makes content outside it inert. Keep recovery reachable on
  // either side of the modal lifetime without dismissing the editor's draft.
  const modal = document.querySelector<HTMLDialogElement>('dialog:modal');
  (modal ?? document.body).append(panel);
  modal?.addEventListener('close', () => document.body.append(panel), { once: true });
}
