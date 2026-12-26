import { escapeHTML } from '../core/format.js';

export function showToast(message, type = 'info', options = 3500) {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const opts = typeof options === 'number' ? { duration: options } : (options || {});
  const duration = opts.duration ?? (opts.actionLabel ? 6500 : 3500);

  const el = document.createElement('div');
  el.className = `toast toast-${type}`;

  const msgSpan = document.createElement('span');
  msgSpan.className = 'toast-text';
  msgSpan.textContent = message;
  el.appendChild(msgSpan);

  let timer = null;
  const dismiss = () => {
    if (timer) clearTimeout(timer);
    el.remove();
  };

  if (opts.actionLabel && typeof opts.onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = opts.actionLabel;
    btn.addEventListener('click', () => {
      dismiss();
      opts.onAction();
    });
    el.appendChild(btn);
  }

  container.appendChild(el);
  timer = window.setTimeout(dismiss, duration);
}

let activeModalCleanup = null;

export function closeModal() {
  const backdrop = document.getElementById('modalBackdrop');
  const body = document.getElementById('modalBody');
  if (!backdrop || !body) return;
  backdrop.hidden = true;
  body.innerHTML = '';
  if (typeof activeModalCleanup === 'function') {
    activeModalCleanup();
    activeModalCleanup = null;
  }
}

export function openModal({ title, contentHTML, onMount, onClose }) {
  const backdrop = document.getElementById('modalBackdrop');
  const titleEl = document.getElementById('modalTitle');
  const bodyEl = document.getElementById('modalBody');
  if (!backdrop || !titleEl || !bodyEl) return;

  titleEl.textContent = title;
  bodyEl.innerHTML = contentHTML;
  backdrop.hidden = false;
  activeModalCleanup = onClose || null;

  if (typeof onMount === 'function') {
    onMount(bodyEl, closeModal);
  }

  const firstInput = bodyEl.querySelector('[data-autofocus], input, select, textarea, button');
  if (firstInput) firstInput.focus();
}

export function openConfirmModal({ title, message, confirmLabel = 'تأكيد الحذف', danger = true, onConfirm }) {
  openModal({
    title,
    contentHTML: `
      <p class="confirm-copy">${escapeHTML(message)}</p>
      <div class="form-actions">
        <button type="button" class="btn-secondary" data-action="cancel">إلغاء</button>
        <button type="button" class="${danger ? 'btn-danger' : 'btn-primary'}" data-action="confirm">${escapeHTML(confirmLabel)}</button>
      </div>
    `,
    onMount: (root, close) => {
      root.querySelector('[data-action="cancel"]').addEventListener('click', close);
      root.querySelector('[data-action="confirm"]').addEventListener('click', () => {
        close();
        if (typeof onConfirm === 'function') onConfirm();
      });
    }
  });
}

export function renderEmptyState({ title, description, actionLabel, actionAttr }) {
  const descHTML = description ? `<p class="empty-text">${escapeHTML(description)}</p>` : '';
  const buttonHTML = actionLabel && actionAttr
    ? `<button type="button" class="text-link" style="margin-top:8px;" ${actionAttr}>${escapeHTML(actionLabel)}</button>`
    : '';
  return `
    <div class="empty-state">
      <div class="empty-title">${escapeHTML(title)}</div>
      ${descHTML}
      ${buttonHTML}
    </div>
  `;
}

export function buildOptionsHTML(items, selectedValue, getValue, getLabel) {
  return items
    .map((item) => {
      const value = getValue(item);
      const label = getLabel(item);
      const selected = String(value) === String(selectedValue) ? ' selected' : '';
      return `<option value="${escapeHTML(value)}"${selected}>${escapeHTML(label)}</option>`;
    })
    .join('');
}
