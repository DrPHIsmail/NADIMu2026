// NADI Muallim staff app — bootstrap, session, data loading, realtime, tabs.
import { sb, rpc } from './api.js';
import { ctx, isSupervisor, isAdmin, currentOp, myDistrict } from './ctx.js';
import * as outbox from './outbox.js';
import { $, $$, esc, toast, fmtOpDate, fmtTime, fmtClock, relTime, mapUrl, debounce, pickerFields } from './util.js';
import { openModal, closeModal, modalHeader } from './modal.js';
import * as dashboard from './views/dashboard.js';
import * as borang from './views/borang.js';
import * as susulan from './views/susulan.js';
import * as pasukan from './views/pasukan.js';
import * as petugas from './views/petugas.js';
import * as operation from './views/operation.js';
import * as admin from './views/admin.js';
import * as fasiliti from './views/fasiliti.js';

// GitHub Pages cannot send X-Frame-Options / frame-ancestors headers, so the staff
// app refuses to run inside a frame (clickjacking protection). The one exception
// is our own training view (latihan.html on this same site, itself the top
// window), which shows the app inside a phone frame. Reading another site's
// location throws, so any foreign parent is refused.
function framedByOwnTrainingView() {
  try {
    return window.parent === window.top
      && window.top.location.origin === window.location.origin
      && /\/latihan\.html$/.test(window.top.location.pathname);
  } catch (_) {
    return false;
  }
}
if (window.top !== window.self && !framedByOwnTrainingView()) {
  document.documentElement.innerHTML = '';
  throw new Error('NADIMu: app staf tidak boleh dibuka dalam frame.');
}

const S = ctx.state;
const views = [dashboard, borang, susulan, pasukan, petugas];
let channel = null;
let pollTimer = null;
let loading = false;
let pendingReload = false;
let deferredInstall = null;
const initialisedViews = new Set();

// ---------------------------------------------------------------------------
// Calls and caching
// ---------------------------------------------------------------------------
async function call(fn, args = {}, { queue = false, meta = {} } = {}) {
  try {
    return await rpc(fn, args);
  } catch (e) {
    if (e.network && queue) {
      outbox.enqueue(fn, args, meta);
      updateSyncBadge();
      return { queued: true };
    }
    if (e.code === 'SESSION_EXPIRED') {
      const { error } = await sb.auth.refreshSession();
      if (!error) return rpc(fn, args);
      await logout(true);
    }
    throw e;
  }
}

const cacheKey = (name) => `nadimu:cache:${S.session?.user?.id}:${name}`;
function cacheSet(name, value) {
  try { localStorage.setItem(cacheKey(name), JSON.stringify(value)); } catch (_) { /* ignore */ }
}
function cacheGet(name) {
  try { return JSON.parse(localStorage.getItem(cacheKey(name)) || 'null'); } catch (_) { return null; }
}
function clearUserCache(uid) {
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(`nadimu:cache:${uid}:`))
      .forEach((k) => localStorage.removeItem(k));
  } catch (_) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------
async function refresh() {
  if (!S.opId) {
    renderAll();
    return;
  }
  if (loading) {
    pendingReload = true;
    return;
  }
  loading = true;
  const opId = S.opId;
  try {
    const [dash, premises, tasks, visits, notices, roster] = await Promise.all([
      rpc('get_dashboard', { p_operation_id: opId }),
      rpc('list_premises', { p_operation_id: opId }),
      rpc('list_tasks', { p_operation_id: opId }),
      rpc('list_visits', { p_operation_id: opId }),
      rpc('list_notices', { p_operation_id: opId }),
      rpc('list_roster', { p_operation_id: opId })
    ]);
    if (opId !== S.opId) return;   // operation switched while loading
    Object.assign(S, { dash, premises, tasks, visits, notices, roster, lastLoadedAt: new Date().toISOString() });
    // Only non-personal data is cached for offline use.
    cacheSet(`op:${opId}:dash`, dash);
    cacheSet(`op:${opId}:premises`, premises);
    cacheSet(`op:${opId}:notices`, notices.filter((n) => n.status === 'UNASSIGNED'));
  } catch (e) {
    if (!e.network) toast(e.message, 'error');
  } finally {
    loading = false;
  }
  renderAll();
  if (pendingReload) {
    pendingReload = false;
    refresh();
  }
}
const scheduleRefresh = debounce(refresh, 700);

async function loadOperations() {
  try {
    S.ops = await rpc('list_operations');
    cacheSet('ops', S.ops);
  } catch (e) {
    S.ops = cacheGet('ops') || [];
  }
}

function opsForMode() {
  return S.ops.filter((o) => Boolean(o.is_demo) === S.demo);
}

async function selectOperation(opId) {
  S.opId = opId || null;
  try { localStorage.setItem(`nadimu:op:${S.demo ? 'demo' : 'prod'}`, S.opId || ''); } catch (_) { /* ignore */ }
  const cachedDash = S.opId ? cacheGet(`op:${S.opId}:dash`) : null;
  Object.assign(S, {
    dash: cachedDash,
    premises: S.opId ? (cacheGet(`op:${S.opId}:premises`) || []) : [],
    tasks: [], visits: [], roster: null,
    notices: S.opId ? (cacheGet(`op:${S.opId}:notices`) || []) : [],
    lastLoadedAt: null
  });
  subscribeRealtime();
  renderAll();
  await refresh();
}

async function pickDefaultOperation() {
  const list = opsForMode();
  let saved = null;
  try { saved = localStorage.getItem(`nadimu:op:${S.demo ? 'demo' : 'prod'}`); } catch (_) { /* ignore */ }
  const preferred = list.find((o) => o.id === saved) || list.find((o) => o.status === 'AKTIF') || list[0];
  await selectOperation(preferred ? preferred.id : null);
}

// ---------------------------------------------------------------------------
// Realtime (with polling fallback)
// ---------------------------------------------------------------------------
function subscribeRealtime() {
  if (channel) {
    sb.removeChannel(channel);
    channel = null;
  }
  S.realtime = 'connecting';
  updateSyncBadge();
  if (!S.opId) return;
  const filter = `operation_id=eq.${S.opId}`;
  channel = sb.channel(`op-${S.opId}`);
  for (const table of ['visits', 'premises', 'notices', 'responses', 'tasks', 'operation_staff']) {
    channel.on('postgres_changes', { event: '*', schema: 'app', table, filter }, scheduleRefresh);
  }
  channel.on('postgres_changes', { event: '*', schema: 'app', table: 'operations', filter: `id=eq.${S.opId}` }, scheduleRefresh);
  channel.on('postgres_changes', { event: 'INSERT', schema: 'app', table: 'alerts', filter }, (payload) => {
    const msg = payload?.new?.message;
    if (msg) toast(`⚠ ${msg}`, 'error');
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    scheduleRefresh();
  });
  channel.subscribe((status) => {
    S.realtime = status === 'SUBSCRIBED' ? 'live' : (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') ? 'polling' : 'connecting';
    updateSyncBadge();
    if (status === 'SUBSCRIBED') scheduleRefresh();
  });
}

// Realtime delivery is best-effort (a phone's websocket can stall without closing),
// so even while the channel reports 'live' the data is re-read once a minute.
const LIVE_BACKSTOP_MS = 60000;

function startTimers() {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    if (!navigator.onLine) return;
    if (outbox.pending().length) await flushOutbox();
    const stale = !S.lastLoadedAt || Date.now() - Date.parse(S.lastLoadedAt) >= LIVE_BACKSTOP_MS;
    if (document.visibilityState === 'visible' && (S.realtime !== 'live' || stale)) refresh();
    renderFreshness();
  }, 20000);
}

async function flushOutbox() {
  const { sent } = await outbox.flush(rpc);
  if (sent) {
    toast(`${sent} rekod luar talian telah dihantar.`);
    refresh();
  }
}

// The header only shows a status pill when the user must know something:
// no connection, or records still waiting on this phone. The normal live /
// periodic state is shown on the dashboard ("Dikemas kini ...") instead.
function updateSyncBadge() {
  const badge = $('#syncBadge');
  if (!badge) return;
  const n = outbox.pending().length;
  const offline = !navigator.onLine;
  const show = offline || n > 0;
  badge.className = `${show ? 'inline-flex' : 'hidden'} items-center gap-1.5 whitespace-nowrap text-[11px] font-bold px-2 py-1 rounded-full border `
    + (offline ? 'bg-rose-50 text-rose-800 border-rose-200' : 'bg-amber-50 text-amber-900 border-amber-200');
  if (!show) return;
  $('#syncDot').className = `w-2 h-2 rounded-full ${offline ? 'bg-rose-500' : 'bg-amber-500'}`;
  $('#syncText').textContent = n ? `${n} belum dihantar` : 'Luar talian';
  badge.title = offline ? 'Tiada sambungan internet. Rekod disimpan dalam peranti dan dihantar automatik.' : 'Rekod sedang menunggu untuk dihantar.';
}

function initials(name) {
  const words = String(name || '').replace(/^(dr|prof|tn|pn|en|cik)\.?\s+/i, '').split(/\s+/)
    .filter((w) => w && !/^(bin|binti|bt|bte|b\.|a\/l|a\/p)$/i.test(w));
  return (words.slice(0, 2).map((w) => w[0]).join('') || 'P').toUpperCase();
}

// "Lokaliti · DD/MM". The year is shown only for operations from another year,
// which keeps the picker short enough for a phone.
function opLabel(o) {
  if (!o.op_date) return `${o.locality} · ${o.code}`;
  const [y, m, d] = String(o.op_date).split('-');
  return `${o.locality} · ${d}/${m}/${y}`;
}

function renderFreshness() {
  const el = $('#dashFreshness');
  if (!el) return;
  if (!S.lastLoadedAt) {
    el.textContent = navigator.onLine ? 'Memuatkan data…' : 'Luar talian — memaparkan data simpanan peranti (jika ada).';
    return;
  }
  el.textContent = `Dikemas kini ${fmtTime(S.lastLoadedAt)} (${relTime(S.lastLoadedAt)})`
    + (S.realtime === 'live' ? ' · kemas kini automatik masa nyata' : ' · kemas kini setiap 20 saat');
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function renderHeader() {
  const p = S.profile;
  $('#userName').textContent = p?.full_name || 'Petugas';
  $('#userInitials').textContent = initials(p?.full_name);
  $('#userMenuName').textContent = p?.full_name || '';
  $('#userMenuRole').textContent = `${({ admin: 'Pentadbir', penyelia: 'Penyelia', petugas: 'Petugas' })[p?.role] || ''} · ${p?.email || ''}`;
  // The server shows only the operations this account may see; this says which.
  $('#userMenuAccess').textContent = myDistrict() ? `Akses: PKD ${myDistrict()}` : 'Akses: semua daerah (Perak)';
  $$('.supervisor-only').forEach((el) => el.classList.toggle('hidden', !isSupervisor()));
  $('#btnOpenAdmin').classList.toggle('hidden', !isAdmin());
  $('#btnOpenAudit').classList.toggle('hidden', !isSupervisor());
  $('#btnOpenFacilities').classList.toggle('hidden', !isSupervisor());
  $('#demoBanner').classList.toggle('hidden', !S.demo);
  $('#btnToggleDemo').textContent = S.demo ? 'Kembali ke operasi sebenar' : 'Mod Demo (latihan)';

  const sel = $('#opSelect');
  const list = opsForMode();
  // Operations from more than one district are grouped by district.
  const opt = (o) => `<option value="${esc(o.id)}" ${o.id === S.opId ? 'selected' : ''}>${esc(opLabel(o))}</option>`;
  const districts = [...new Set(list.map((o) => o.district || 'Muallim'))].sort((a, b) => a.localeCompare(b, 'ms'));
  sel.innerHTML = !list.length ? '<option value="">(tiada operasi)</option>'
    : districts.length < 2 ? list.map(opt).join('')
      : districts.map((d) => `<optgroup label="Daerah ${esc(d)}">${list.filter((o) => (o.district || 'Muallim') === d).map(opt).join('')}</optgroup>`).join('');
  // The selector shows its choice on a face of its own, which wraps instead
  // of cutting off a long locality name and its full DD/MM/YYYY date.
  $('#opSelectText').textContent = sel.options[sel.selectedIndex]?.textContent || '(tiada operasi)';

  const op = currentOp();
  const badge = $('#opStatusBadge');
  const map = $('#opMapLink');
  if (op) {
    const colours = { DRAF: 'bg-slate-200 text-slate-800', AKTIF: 'bg-emerald-100 text-emerald-800', SELESAI: 'bg-sky-100 text-sky-800', DISAHKAN: 'bg-teal-700 text-white' };
    badge.className = `shrink-0 text-[10px] font-extrabold px-2 py-0.5 rounded-full ${colours[op.status] || ''}`;
    badge.textContent = op.status;
    $('#opDateTime').textContent = [op.code, `PKD ${op.district || 'Muallim'}`, fmtOpDate(op.op_date), op.assembly_time && `Berkumpul: ${fmtClock(op.assembly_time)}`,
      (op.start_time || op.end_time) && `Operasi: ${fmtClock(op.start_time)} - ${fmtClock(op.end_time)}`].filter(Boolean).join(' | ');
    if (op.assembly_point) {
      map.classList.remove('hidden');
      map.textContent = `${op.assembly_point}${op.assembly_lat != null ? ' (Peta)' : ''}`;
      map.href = op.assembly_lat != null ? mapUrl(op.assembly_lat, op.assembly_lng) : '#';
    } else {
      map.classList.add('hidden');
    }
  } else {
    badge.textContent = '-';
    $('#opDateTime').textContent = '';
    map.classList.add('hidden');
  }
  const openTasks = S.dash?.kpi?.tasks?.aktif ?? 0;
  $$('.badge-tasks').forEach((b) => { b.textContent = openTasks; });
  $('#noOpBox').classList.toggle('hidden', Boolean(S.opId));
  $('#btnPemakluman').classList.toggle('hidden', !S.opId);
  $('#btnEditOp').classList.toggle('hidden', !S.opId || !isSupervisor());
  $('#btnNoOpSeedDemo').classList.toggle('hidden', !(S.demo && isSupervisor()));
  $('#btnNoOpCreate').classList.toggle('hidden', !isSupervisor());
}

function renderAll() {
  renderHeader();
  updateSyncBadge();
  renderFreshness();
  $$('.tab-panel').forEach((p) => p.classList.toggle('hidden', !S.opId || p.id !== `tab-${S.tab}`));
  if (!S.opId) return;
  for (const v of views) {
    try { v.render(); } catch (e) { console.error(e); }
  }
}

function switchTab(tab) {
  S.tab = tab;
  try { localStorage.setItem('nadimu:tab', tab); } catch (_) { /* ignore */ }
  $$('.tab-btn').forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle('bg-teal-700', active && b.closest('nav.md\\:hidden') === null);
    b.classList.toggle('text-white', active && b.closest('nav.md\\:hidden') === null);
    b.classList.toggle('text-teal-700', active && b.closest('nav.md\\:hidden') !== null);
    b.setAttribute('aria-current', active ? 'page' : 'false');
  });
  renderAll();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------
function showLogin(message) {
  $('#appView').classList.add('hidden');
  $('#loginView').classList.remove('hidden');
  $('#loginForm').classList.remove('hidden');
  $('#notStaffBox').classList.add('hidden');
  const err = $('#loginError');
  err.classList.toggle('hidden', !message);
  err.textContent = message || '';
}

async function startApp(session) {
  S.session = session;
  const uid = session.user.id;
  let profile = null;
  try {
    profile = await rpc('my_profile');
    cacheSet('profile', profile);
  } catch (e) {
    if (!e.network) {
      showLogin(e.message);
      return;
    }
    profile = cacheGet('profile');
  }
  if (!profile || !profile.active) {
    $('#loginForm').classList.add('hidden');
    $('#notStaffBox').classList.remove('hidden');
    $('#notStaffEmail').textContent = session.user.email || '';
    $('#loginView').classList.remove('hidden');
    return;
  }
  S.profile = profile;
  outbox.initOutbox(uid);
  try {
    S.ref = await rpc('get_reference');
    cacheSet('ref', S.ref);
  } catch (_) {
    S.ref = cacheGet('ref');
  }
  $('#loginView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
  try { S.tab = localStorage.getItem('nadimu:tab') || 'dashboard'; } catch (_) { S.tab = 'dashboard'; }
  try { S.demo = localStorage.getItem('nadimu:demo') === '1'; } catch (_) { S.demo = false; }
  for (const v of [...views, operation, admin, fasiliti]) {
    if (v.init && !initialisedViews.has(v)) {
      v.init();
      initialisedViews.add(v);
    }
  }
  await loadOperations();
  await pickDefaultOperation();
  switchTab(S.tab);
  startTimers();
  if (outbox.pending().length) flushOutbox();
}

async function logout(expired = false) {
  const uid = S.session?.user?.id;
  if (!expired && outbox.pending().length) {
    const ok = window.confirm(`${outbox.pending().length} rekod belum dihantar ke pelayan dan akan hilang jika anda log keluar. Teruskan?`);
    if (!ok) return;
  }
  if (channel) sb.removeChannel(channel);
  channel = null;
  clearInterval(pollTimer);
  if (uid) {
    outbox.clearAll();
    clearUserCache(uid);
  }
  await sb.auth.signOut().catch(() => {});
  Object.assign(S, { session: null, profile: null, ops: [], opId: null, dash: null, premises: [], visits: [], tasks: [], notices: [], roster: null });
  showLogin(expired ? 'Sesi telah tamat. Sila log masuk semula.' : '');
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
const EYE = '<svg viewBox="0 0 24 24" class="w-6 h-6" aria-hidden="true"><path fill="currentColor" d="M12 4.5c5.1 0 9 3.5 10.7 7.5-1.7 4-5.6 7.5-10.7 7.5S3 16 1.3 12C3 8 6.9 4.5 12 4.5Zm0 2A9 9 0 0 0 3.5 12a9 9 0 0 0 8.5 5.5 9 9 0 0 0 8.5-5.5A9 9 0 0 0 12 6.5Zm0 2a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Z"/></svg>';
let eyeOff = '';

// The eye beside the password shows what was typed; it hides again after sign-in.
function showPassword(show) {
  const btn = $('#btnShowPassword');
  if (!eyeOff) eyeOff = btn.innerHTML;
  $('#loginPassword').type = show ? 'text' : 'password';
  btn.setAttribute('aria-pressed', String(show));
  btn.setAttribute('aria-label', show ? 'Sorok kata laluan' : 'Tunjuk kata laluan');
  btn.innerHTML = show ? EYE : eyeOff;
}

function bindShell() {
  const version = window.NADIMU_CONFIG?.appVersion;
  if (version) $('#loginVersion').textContent = ` · Versi ${version}`;
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#loginButton');
    btn.disabled = true;
    btn.textContent = 'Mengesahkan…';
    $('#loginError').classList.add('hidden');
    const { data, error } = await sb.auth.signInWithPassword({
      email: $('#loginEmail').value.trim(), password: $('#loginPassword').value
    });
    btn.disabled = false;
    btn.textContent = 'Log Masuk';
    if (error) {
      showLogin(/invalid/i.test(error.message) ? 'E-mel atau kata laluan tidak sah.' : `Log masuk gagal: ${error.message}`);
      return;
    }
    $('#loginPassword').value = '';
    showPassword(false);
    await startApp(data.session);
  });
  $('#btnShowPassword').addEventListener('click', () => showPassword($('#loginPassword').type === 'password'));
  $('#notStaffLogout').addEventListener('click', () => logout());
  $('#btnLogout').addEventListener('click', () => logout());

  $('#btnUserMenu').addEventListener('click', (e) => {
    e.stopPropagation();
    $('#userMenu').classList.toggle('hidden');
  });
  // Choosing any item closes the menu (it must not stay open behind a dialog).
  $('#userMenu').addEventListener('click', (e) => {
    if (e.target.closest('button')) $('#userMenu').classList.add('hidden');
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#userMenu')) $('#userMenu').classList.add('hidden');
  });
  pickerFields();

  $$('.tab-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  $('#opSelect').addEventListener('change', (e) => {
    $('#opSelectText').textContent = e.target.options[e.target.selectedIndex]?.textContent || '';
    selectOperation(e.target.value);
  });
  $('#btnToggleDemo').addEventListener('click', async () => {
    S.demo = !S.demo;
    try { localStorage.setItem('nadimu:demo', S.demo ? '1' : '0'); } catch (_) { /* ignore */ }
    await pickDefaultOperation();
    toast(S.demo ? 'Mod Demo: hanya operasi simulasi dipaparkan.' : 'Kembali ke operasi sebenar.');
  });
  $('#btnExitDemo').addEventListener('click', () => $('#btnToggleDemo').click());
  $('#btnRefresh').addEventListener('click', async () => {
    await loadOperations();
    await refresh();
    toast('Data dikemas kini.');
  });
  $('#btnGoRecord').addEventListener('click', () => switchTab('borang'));
  $('#btnGoSusulan').addEventListener('click', () => switchTab('susulan'));
  $('#btnNoOpSeedDemo').addEventListener('click', seedDemo);

  $('#btnChangePassword').addEventListener('click', () => {
    const dlg = openModal(`${modalHeader('Akaun', 'Tukar kata laluan')}
      <form id="pwForm" class="p-5 space-y-3">
        <input id="pw1" type="password" minlength="10" required autocomplete="new-password" placeholder="Kata laluan baharu (min. 10 aksara)" class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        <input id="pw2" type="password" minlength="10" required autocomplete="new-password" placeholder="Ulang kata laluan baharu" class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
        <button type="submit" class="w-full bg-teal-700 text-white font-bold py-2.5 rounded-xl text-sm">Simpan</button>
      </form>`);
    dlg.querySelector('#pwForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const a = dlg.querySelector('#pw1').value;
      if (a !== dlg.querySelector('#pw2').value) {
        toast('Kata laluan tidak sepadan.', 'error');
        return;
      }
      const { error } = await sb.auth.updateUser({ password: a });
      if (error) {
        toast(`Gagal: ${error.message}`, 'error');
        return;
      }
      closeModal();
      toast('Kata laluan dikemas kini.');
    });
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
  });
  $('#btnInstallApp').addEventListener('click', async () => {
    if (deferredInstall) {
      deferredInstall.prompt();
      deferredInstall = null;
      return;
    }
    openModal(`${modalHeader('Aplikasi', 'Tambah ke skrin utama')}
      <div class="p-5 text-sm space-y-2">
        <p><strong>Android (Chrome):</strong> menu ⋮ → <em>Add to Home screen</em> / <em>Install app</em>.</p>
        <p><strong>iPhone (Safari):</strong> butang Share → <em>Add to Home Screen</em>.</p>
        <p class="text-xs text-slate-500">Selepas dipasang, aplikasi boleh dibuka walaupun tiada liputan; rekod lawatan akan dihantar apabila talian pulih.</p>
      </div>`);
  });

  window.addEventListener('online', () => {
    S.online = true;
    updateSyncBadge();
    flushOutbox();
    refresh();
  });
  window.addEventListener('offline', () => {
    S.online = false;
    updateSyncBadge();
    renderFreshness();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && S.session) scheduleRefresh();
  });
  outbox.onOutbox(() => {
    updateSyncBadge();
    if (S.opId) borang.renderOutbox();
  });
}

async function seedDemo() {
  try {
    const res = await call('seed_demo_operation');
    await loadOperations();
    S.demo = true;
    try { localStorage.setItem('nadimu:demo', '1'); } catch (_) { /* ignore */ }
    await selectOperation(res.operation_id);
    toast(`Operasi demo ${res.code} dijana.`);
  } catch (e) {
    toast(e.message, 'error');
  }
}

Object.assign(ctx, {
  call,
  refresh,
  render: renderAll,
  switchTab,
  openModal,
  closeModal,
  reloadOperations: async (selectId) => {
    await loadOperations();
    if (selectId) {
      const op = S.ops.find((o) => o.id === selectId);
      if (op) S.demo = Boolean(op.is_demo);
      await selectOperation(selectId);
    } else {
      renderAll();
    }
  },
  seedDemo
});

async function boot() {
  bindShell();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  const { data } = await sb.auth.getSession();
  if (data.session) {
    await startApp(data.session);
  } else {
    showLogin();
  }
  sb.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' && S.session) {
      S.session = null;
      showLogin();
    } else if (event === 'TOKEN_REFRESHED' && session) {
      S.session = session;
    }
  });
}

boot();
