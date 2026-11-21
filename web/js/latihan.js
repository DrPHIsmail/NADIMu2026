// Training view (latihan.html): the real app in a phone frame for projector
// sessions. "Telefon 3D" tilts the phone and straightens it under the mouse;
// "Telefon rata" keeps it flat; "Desktop" is a link to the app itself.
import { renderQr } from './util.js';

const $ = (sel) => document.querySelector(sel);
const PHONE_W = 418;        // 390 px screen + bezels
const PHONE_H = 872 + 64;   // 844 px screen + bezels, plus the shadow below
const VIEW_KEY = 'nadimu:latihan-view';

function setView(view) {
  document.body.dataset.view = view;
  document.querySelectorAll('button[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  try { localStorage.setItem(VIEW_KEY, view); } catch (_) { /* private window */ }
  fit();
}

// Scale the phone to the space available: projectors are often 1366 x 768.
function fit() {
  const stage = $('#stage');
  if (!stage || !stage.offsetParent) return;   // hidden on phones
  const frame = $('#appFrame');
  if (!frame.getAttribute('src')) frame.setAttribute('src', frame.dataset.src);
  const r = stage.getBoundingClientRect();
  const room = document.body.dataset.view === '3d' ? 1.12 : 1;   // a tilted phone needs a little more width
  const s = Math.max(0.35, Math.min(1, (r.height - 16) / PHONE_H, (r.width - 16) / (PHONE_W * room)));
  $('#phoneScale').style.setProperty('--lat-scale', s.toFixed(3));
  $('#phoneFit').style.width = `${Math.round(PHONE_W * s)}px`;
  $('#phoneFit').style.height = `${Math.round(PHONE_H * s)}px`;
}

function tick() {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: 'numeric', minute: '2-digit', hourCycle: 'h12' })
    .formatToParts(new Date());
  const h = parts.find((p) => p.type === 'hour')?.value || '9';
  const m = parts.find((p) => p.type === 'minute')?.value || '41';
  $('#latClock').textContent = `${h}:${m}`;
}

function init() {
  // Same clickjacking rule as the app: this page never runs inside another site.
  if (window.top !== window.self) {
    document.body.innerHTML = '';
    return;
  }
  let view = '3d';
  try { view = localStorage.getItem(VIEW_KEY) === 'flat' ? 'flat' : '3d'; } catch (_) { /* default */ }
  document.querySelectorAll('button[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  setView(view);

  const frame = $('#appFrame');
  $('#btnReloadFrame').addEventListener('click', () => {
    try { frame.contentWindow.location.reload(); } catch (_) { frame.setAttribute('src', frame.dataset.src); }
  });

  const appUrl = new URL('./', window.location.href).href;
  $('#appUrl').textContent = appUrl;
  renderQr($('#qrBox'), appUrl, 4);
  $('#qrBox svg')?.setAttribute('aria-label', 'Kod QR pautan app NADI Muallim');

  tick();
  setInterval(tick, 30000);
  window.addEventListener('resize', fit);
  fit();
}

init();
