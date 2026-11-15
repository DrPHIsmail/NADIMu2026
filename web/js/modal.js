// Minimal accessible modal dialog.
import { $ } from './util.js';

let onCloseCb = null;
let lastFocus = null;

function escHandler(e) {
  if (e.key === 'Escape') closeModal();
}

export function openModal(html, { wide = false, onClose = null } = {}) {
  closeModal();
  lastFocus = document.activeElement;
  onCloseCb = onClose;
  const root = $('#modalRoot');
  root.innerHTML = `
    <div class="fixed inset-0 z-[70] bg-slate-950/60 flex items-start sm:items-center justify-center p-3 overflow-y-auto no-print" data-backdrop="1">
      <div class="bg-white rounded-2xl shadow-2xl w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} my-4 max-h-[92vh] overflow-y-auto" role="dialog" aria-modal="true">
        ${html}
      </div>
    </div>`;
  const backdrop = root.firstElementChild;
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) closeModal();
  });
  root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  document.addEventListener('keydown', escHandler);
  const dialog = backdrop.firstElementChild;
  const focusable = dialog.querySelector('input, select, textarea, button');
  if (focusable) setTimeout(() => focusable.focus(), 30);
  return dialog;
}

export function closeModal() {
  const root = $('#modalRoot');
  if (!root || !root.firstElementChild) return;
  root.innerHTML = '';
  document.removeEventListener('keydown', escHandler);
  const cb = onCloseCb;
  onCloseCb = null;
  if (cb) cb();
  if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
}

export function modalHeader(kicker, title) {
  return `
    <div class="sticky top-0 bg-white px-5 pt-4 pb-3 border-b border-slate-200 flex items-start justify-between gap-3 z-10">
      <div>
        <span class="text-[11px] font-extrabold uppercase tracking-wider text-teal-800">${kicker}</span>
        <h3 class="text-base font-extrabold text-slate-900 leading-snug">${title}</h3>
      </div>
      <button type="button" data-close class="shrink-0 text-xs font-bold bg-slate-100 hover:bg-slate-200 px-3 py-1.5 rounded-lg">Tutup ✕</button>
    </div>`;
}
