// Small shared helpers (no dependencies).

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function uuid() {
  if (globalThis.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const TZ = 'Asia/Kuala_Lumpur';
const DAYS = ['Ahad', 'Isnin', 'Selasa', 'Rabu', 'Khamis', 'Jumaat', 'Sabtu'];

export function fmtDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat('ms-MY', {
    timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(d);
}

export function fmtTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat('ms-MY', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(d);
}

// '2026-11-04' -> '04/11/2026 (Rabu)'
export function fmtOpDate(dateStr) {
  if (!dateStr) return '';
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return String(dateStr);
  const day = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y} (${day})`;
}

// Today's date on this device as YYYY-MM-DD (the value of a date field).
export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// YYYY-MM-DD from a date field -> DD/MM/YYYY as shown on forms and reports.
export function isoToDmy(iso) {
  const [y, m, d] = String(iso || '').split('-');
  return y && m && d ? `${d}/${m}/${y}` : '';
}

// Dates are picked from the calendar, never typed: a click anywhere on a date
// field opens the calendar, and a typed key opens it instead of changing the
// date. On phones, tapping a date field always opens the calendar.
export function calendarDates() {
  const open = (el) => {
    try { el.showPicker?.(); } catch (_) { /* some browsers refuse outside a user gesture */ }
  };
  const dateField = (el) => el instanceof HTMLInputElement && el.type === 'date' && !el.disabled && !el.readOnly;
  document.addEventListener('click', (e) => {
    if (dateField(e.target)) open(e.target);
  });
  document.addEventListener('keydown', (e) => {
    if (!dateField(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      open(e.target);
    }
  });
}

export function relTime(iso) {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s} saat lalu`;
  if (s < 3600) return `${Math.floor(s / 60)} min lalu`;
  if (s < 86400) return `${Math.floor(s / 3600)} jam lalu`;
  return `${Math.floor(s / 86400)} hari lalu`;
}

export const STATUS = {
  1: { label: 'Dilawati', cls: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
  2: { label: 'Berkunci', cls: 'bg-amber-100 text-amber-800 border-amber-300' },
  3: { label: 'Kosong', cls: 'bg-slate-100 text-slate-700 border-slate-300' },
  4: { label: 'Enggan', cls: 'bg-rose-100 text-rose-800 border-rose-300' },
  6: { label: 'Lot Kosong', cls: 'bg-stone-200 text-stone-700 border-stone-300' }
};

export function statusBadge(code) {
  if (!code) return '<span class="inline-block whitespace-nowrap text-[10px] font-bold px-2 py-0.5 rounded border bg-white text-slate-500 border-slate-300">Belum dilawati</span>';
  const s = STATUS[code] || { label: code, cls: 'bg-slate-100 text-slate-700 border-slate-300' };
  return `<span class="inline-block whitespace-nowrap text-[10px] font-bold px-2 py-0.5 rounded border ${s.cls}">${esc(code)} - ${esc(s.label)}</span>`;
}

export const PRIORITY_CLS = {
  'Segera': 'bg-rose-600 text-white',
  'Perlu semakan gejala': 'bg-amber-500 text-slate-950',
  'Perlu pengesahan': 'bg-purple-600 text-white',
  'Susulan belum respons': 'bg-blue-600 text-white',
  'Tiada gejala dilaporkan': 'bg-emerald-600 text-white'
};

export function priorityBadge(p) {
  return `<span class="inline-block whitespace-nowrap text-xs font-extrabold px-2.5 py-1 rounded-full ${PRIORITY_CLS[p] || 'bg-slate-600 text-white'}">${esc(p)}</span>`;
}

// Mirror of app.normalize_address (used offline to warn about duplicates).
const STOP = /\b(kampung|kampong|kg|jalan|jln|lorong|lrg|taman|tmn|no|nombor|num|lot|rumah|blok|blk|persiaran|psn|lebuh)\b/g;
export function normalizeAddress(address, locality) {
  let s = String(address || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  s = s.replace(STOP, ' ');
  if (locality) {
    for (const w of String(locality).toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ')) {
      if (w.length >= 3) s = s.replace(new RegExp(`\\b${w}\\b`, 'g'), ' ');
    }
  }
  const out = s.replace(/\s+/g, '');
  return out || String(address || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

let toastTimer;
export function toast(message, kind = 'ok') {
  const box = $('#toast');
  if (!box) return;
  $('#toastText').textContent = message;
  const colours = { ok: 'bg-slate-900 text-white', error: 'bg-rose-700 text-white', warn: 'bg-amber-400 text-slate-950' };
  box.className = `fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-[80] max-w-md w-[92%] px-4 py-3 rounded-xl shadow-2xl text-sm font-semibold flex items-center gap-2 no-print ${colours[kind] || colours.ok}`;
  $('#toastDot').className = `w-2 h-2 rounded-full shrink-0 ${kind === 'error' ? 'bg-rose-200' : kind === 'warn' ? 'bg-slate-900' : 'bg-emerald-400'}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.add('hidden'), kind === 'error' ? 6000 : 3800);
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) { /* fall back below */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px;';
  document.body.appendChild(ta);
  // iOS Safari selects text only in an editable field, so readonly is lifted
  // just while selecting (readonly keeps the on-screen keyboard closed).
  ta.removeAttribute('readonly');
  ta.select();
  ta.setSelectionRange(0, text.length);
  ta.setAttribute('readonly', '');
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
  document.body.removeChild(ta);
  window.getSelection()?.removeAllRanges();
  return ok;
}

export function downloadFile(name, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function mapUrl(lat, lng) {
  return `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lng}`)}`;
}

export function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@]/.test(s.trim())) s = `'${s}`;   // spreadsheet formula injection guard
  return `"${s.replace(/"/g, '""')}"`;
}

export function portalUrl(token) {
  const cfg = window.NADIMU_CONFIG || {};
  const base = cfg.portalBaseUrl || new URL('portal.html', window.location.href).toString().split('?')[0];
  return `${base}?t=${encodeURIComponent(token)}`;
}

// Renders a QR code (SVG) for text into an element.
export function renderQr(el, text, cellSize = 4) {
  if (!el) return;
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    el.innerHTML = qr.createSvgTag({ cellSize, margin: 2, scalable: true });
    const svg = el.querySelector('svg');
    if (svg) {
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', '100%');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'Kod QR notis susulan');
    }
  } catch (e) {
    el.innerHTML = `<div class="p-2 text-[10px] font-mono break-all">${esc(text)}</div>`;
  }
}
