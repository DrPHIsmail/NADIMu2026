// NADI Muallim staff app — bootstrap, session, data loading, realtime, tabs.
import { sb, rpc } from './api.js';
import { ctx, isSupervisor, isAdmin, currentOp } from './ctx.js';
import * as outbox from './outbox.js';
import { $, $$, esc, toast, fmtOpDate, fmtTime, relTime, mapUrl, debounce } from './util.js';
import { openModal, closeModal, modalHeader } from './modal.js';
import * as dashboard from './views/dashboard.js';
import * as borang from './views/borang.js';
import * as susulan from './views/susulan.js';
import * as pasukan from './views/pasukan.js';
import * as petugas from './views/petugas.js';
import * as operation from './views/operation.js';
import * as admin from './views/admin.js';

// GitHub Pages cannot send X-Frame-Options / frame-ancestors headers, so the staff
// app refuses to run inside another site's frame (clickjacking protection).
if (window.top !== window.self) {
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
let leavingSession = false;
const initialisedViews = new Set();

// ---------------------------------------------------------------------------
// Calls and caching
// ---------------------------------------------------------------------------
async function call(fn, args = {}, { queue = false, meta = {} } = {}) {
  const owner = S.session?.user?.id;
  try {
    return await rpc(fn, args);
  } catch (e) {
    if (owner !== S.session?.user?.id) throw e;
    if (e.network && queue) {
      await outbox.enqueue(fn, args, meta);
      updateSyncBadge();
      return { queued: true };
    }
    if (e.code === 'SESSION_EXPIRED') {
      const { error } = await sb.auth.refreshSession().catch((error) => ({ error }));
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
  const owner = S.session?.user?.id;
  try {
    const [dash, premises, tasks, visits, notices, roster] = await Promise.all([
      rpc('get_dashboard', { p_operation_id: opId }),
      rpc('list_premises', { p_operation_id: opId }),
      rpc('list_tasks', { p_operation_id: opId }),
      rpc('list_visits', { p_operation_id: opId }),
      rpc('list_notices', { p_operation_id: opId }),
      rpc('list_roster', { p_operation_id: opId })
    ]);
    if (opId !== S.opId || owner !== S.session?.user?.id) return;
    Object.assign(S, { dash, premises, tasks, visits, notices, roster, loadError: null, lastLoadedAt: new Date().toISOString() });
    // Only non-personal data is cached for offline use.
    cacheSet(`op:${opId}:dash`, dash);
    cacheSet(`op:${opId}:premises`, premises);
    cacheSet(`op:${opId}:notices`, notices.filter((n) => n.status === 'UNASSIGNED'));
  } catch (e) {
    if (opId !== S.opId || owner !== S.session?.user?.id) return;
    S.loadError = e.network ? 'Tiada talian. Data terakhir dipaparkan jika tersedia.' : e.message;
    if (e.code === 'SESSION_EXPIRED') await logout(true);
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
  if (S.opId && S.opId !== opId && !(await borang.preserveDraft())) {
    renderHeader();
    return;
  }
  S.opId = opId || null;
  try { localStorage.setItem(`nadimu:op:${S.demo ? 'demo' : 'prod'}`, S.opId || ''); } catch (_) { /* ignore */ }
  const cachedDash = S.opId ? cacheGet(`op:${S.opId}:dash`) : null;
  Object.assign(S, {
    dash: cachedDash,
    premises: S.opId ? (cacheGet(`op:${S.opId}:premises`) || []) : [],
    tasks: [], visits: [], roster: null,
    notices: S.opId ? (cacheGet(`op:${S.opId}:notices`) || []) : [],
    lastLoadedAt: null, loadError: null
  });
  subscribeRealtime();
  await borang.activateDraft();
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
  if (!S.session) return;
  const { sent } = await outbox.flush((fn, args) => call(fn, args));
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
  const rejected = outbox.failedItems().length;
  const storageIssue = outbox.error();
  const offline = !navigator.onLine;
  const show = true;
  badge.className = `${show ? 'inline-flex' : 'hidden'} items-center gap-1.5 whitespace-nowrap text-[11px] font-bold px-2 py-1 rounded-full border `
    + (rejected || storageIssue ? 'bg-rose-50 text-rose-800 border-rose-200' : offline || n ? 'bg-amber-50 text-amber-900 border-amber-200' : 'bg-teal-50 text-teal-800 border-teal-200');
  if (!show) return;
  $('#syncDot').className = `w-2 h-2 rounded-full ${offline || rejected || storageIssue ? 'bg-rose-500' : n ? 'bg-amber-500' : 'bg-teal-500'}`;
  $('#syncText').textContent = storageIssue ? 'Simpanan peranti perlu tindakan'
    : rejected ? `${rejected} ditolak${n ? `, ${n} belum dihantar` : ''}`
    : n ? `${n} belum dihantar` : offline ? 'Luar talian' : 'Talian aktif';
  badge.title = storageIssue?.message || (rejected ? 'Buka rekod untuk semak dan baiki rekod ditolak.' : n ? 'Rekod disimpan pada peranti, menunggu penerimaan pelayan.' : offline ? 'Data terakhir dipaparkan. Rekod baharu memerlukan simpanan peranti.' : 'Tiada rekod menunggu pada akaun peranti ini.');
  const health = $('#dataHealth');
  if (health) {
    const message = storageIssue?.message || S.referenceError || S.loadError;
    health.classList.toggle('hidden', !message);
    $('#dataHealthText').textContent = message || '';
  }
}

function initials(name) {
  const words = String(name || '').replace(/^(dr|prof|tn|pn|en|cik)\.?\s+/i, '').split(/\s+/)
    .filter((w) => w && !/^(bin|binti|bt|bte|b\.|a\/l|a\/p)$/i.test(w));
  return (words.slice(0, 2).map((w) => w[0]).join('') || 'P').toUpperCase();
}

function opLabel(o) {
  const date = o.op_date ? String(o.op_date).split('-').reverse().join('/') : '';
  return `${o.locality} · ${date || o.code}`;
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
  $$('.supervisor-only').forEach((el) => el.classList.toggle('hidden', !isSupervisor()));
  $('#btnOpenAdmin').classList.toggle('hidden', !isAdmin());
  $('#btnOpenAudit').classList.toggle('hidden', !isSupervisor());
  $('#demoBanner').classList.toggle('hidden', !S.demo);
  $('#btnToggleDemo').textContent = S.demo ? 'Kembali ke operasi sebenar' : 'Mod Demo (latihan)';

  const sel = $('#opSelect');
  const list = opsForMode();
  sel.innerHTML = list.length
    ? list.map((o) => `<option value="${esc(o.id)}" ${o.id === S.opId ? 'selected' : ''}>${esc(opLabel(o))}</option>`).join('')
    : '<option value="">(tiada operasi)</option>';

  const op = currentOp();
  const badge = $('#opStatusBadge');
  const map = $('#opMapLink');
  if (op) {
    const colours = { DRAF: 'bg-slate-200 text-slate-800', AKTIF: 'bg-emerald-100 text-emerald-800', SELESAI: 'bg-sky-100 text-sky-800', DISAHKAN: 'bg-teal-700 text-white' };
    badge.className = `shrink-0 text-[10px] font-extrabold px-2 py-0.5 rounded-full ${colours[op.status] || ''}`;
    badge.textContent = op.status;
    $('#opDateTime').textContent = [op.code, fmtOpDate(op.op_date), op.assembly_time && `Berkumpul: ${op.assembly_time}`,
      (op.start_time || op.end_time) && `Operasi: ${op.start_time || ''} - ${op.end_time || ''}`].filter(Boolean).join(' | ');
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
  document.body.dataset.tab = tab;
  try { localStorage.setItem('nadimu:tab', tab); } catch (_) { /* ignore */ }
  $$('.tab-btn').forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle('active-tab', active);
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
  await outbox.initOutbox(uid);
  await loadReference();
  $('#loginView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
  try { S.tab = localStorage.getItem('nadimu:tab') || 'dashboard'; } catch (_) { S.tab = 'dashboard'; }
  try { S.demo = localStorage.getItem('nadimu:demo') === '1'; } catch (_) { S.demo = false; }
  for (const v of [...views, operation, admin]) {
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

async function loadReference() {
  try {
    S.ref = await rpc('get_reference');
    cacheSet('ref', S.ref);
  } catch (_) { S.ref = cacheGet('ref'); }
  if (!S.ref?.symptoms?.length || !S.ref?.warning_signs?.length || !S.ref?.field_actions?.length) S.ref = null;
  S.referenceError = S.ref ? null : 'Senarai gejala, tanda amaran dan tindakan belum tersedia. Cuba semula sebelum menyimpan lawatan.';
}

async function logout(expired = false, revoke = true) {
  if (leavingSession) return;
  const uid = S.session?.user?.id;
  if (!expired && !(await borang.preserveDraft())) return;
  leavingSession = true;
  if (expired) await borang.preserveDraft();
  if (channel) sb.removeChannel(channel);
  channel = null;
  clearInterval(pollTimer);
  if (uid) {
    outbox.detachOutbox();
    clearUserCache(uid);
  }
  borang.detachDraft();
  if (revoke) await sb.auth.signOut().catch(() => {});
  Object.assign(S, { session: null, profile: null, ref: null, referenceError: null, loadError: null, ops: [], opId: null, dash: null, premises: [], visits: [], tasks: [], notices: [], roster: null });
  showLogin(expired ? 'Sesi telah tamat. Rekod peranti dikekalkan. Log masuk semula dengan akaun yang sama.' : 'Rekod peranti dikekalkan untuk akaun ini.');
  leavingSession = false;
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
function bindShell() {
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
    await startApp(data.session);
  });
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

  $$('.tab-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  $('#opSelect').addEventListener('change', (e) => selectOperation(e.target.value));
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
    if (!S.loadError) toast('Data dikemas kini.');
  });
  $('#syncBadge').addEventListener('click', () => {
    switchTab('borang');
    $('#outboxList').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('#btnRetryData')?.addEventListener('click', async () => {
    if (!S.session) return;
    await loadReference();
    await outbox.initOutbox(S.session.user.id);
    await flushOutbox();
    await refresh();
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
  flushOutbox,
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
      setTimeout(() => logout(true, false), 0);
    } else if (event === 'TOKEN_REFRESHED' && session) {
      S.session = session;
    }
  });
}

boot();
