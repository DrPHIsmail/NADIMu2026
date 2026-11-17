// Tab 2: field visit form (Lampiran 1), premise registry, GPS, visit list, outbox.
import { ctx, currentOp, opLocked, isSupervisor, teamCount } from '../ctx.js';
import { $, $$, esc, uuid, toast, normalizeAddress, statusBadge, fmtDateTime, mapUrl, debounce, num } from '../util.js';
import * as outbox from '../outbox.js';
import { modalHeader } from '../modal.js';
import * as qr from './qr.js';
import * as device from '../device-store.js';

const S = ctx.state;
const form = {
  mode: 'new',            // 'new' | 'existing'
  premiseId: null,        // existing premise
  newPremiseId: uuid(),   // device-generated id for a new premise (stable across retries)
  visitId: uuid(),
  confirmNew: false,
  status: '1',
  symptoms: new Set(),
  warnings: new Set(),
  lastTeam: null
};
const GPS_WARN_M = 30;
let draftOwner = null;
let draftOperation = null;
let draftTimer = null;
let draftRevision = 0;
let draftDirty = false;
let draftWrites = Promise.resolve();
let saving = false;
let activation = 0;
const volatileDrafts = new Map();

function draftStatus(message, failed = false) {
  const el = $('#draftStatus');
  if (el) { el.textContent = message; el.classList.toggle('draft-failed', failed); }
}
function snapshotDraft() {
  return {
    saved_at: new Date().toISOString(),
    form: { ...form, symptoms: [...form.symptoms], warnings: [...form.warnings] },
    values: Object.fromEntries($$('#visitForm input[id], #visitForm select[id], #visitForm textarea[id]').map((el) => [el.id, el.type === 'checkbox' ? el.checked : el.value]))
  };
}
function restoreValue(el, value) {
  if (el.tagName === 'SELECT' && value !== '' && !Array.from(el.options).some((o) => o.value === String(value))) {
    el.add(new Option(el.id === 'inpStock' ? 'Kad dipilih - perlu semakan' : String(value), String(value)));
  }
  if (el.type === 'checkbox') el.checked = Boolean(value); else el.value = value;
}
function markDraft() {
  if (!draftOwner || !draftOperation || saving) return;
  draftDirty = true;
  draftRevision++;
  draftStatus('Menyimpan draf pada peranti...');
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => preserveDraft(), 300);
}
export async function preserveDraft() {
  if (saving) return false;
  clearTimeout(draftTimer);
  if (!draftOwner || !draftOperation || !draftDirty) { await draftWrites; return true; }
  const owner = draftOwner, operation = draftOperation, revision = draftRevision;
  const value = snapshotDraft();
  volatileDrafts.set(`${owner}:${operation}`, value);
  const write = draftWrites.then(() => device.putDraft(owner, operation, value));
  draftWrites = write.catch(() => {});
  try {
    await write;
    if (owner === draftOwner && operation === draftOperation && revision === draftRevision) {
      draftDirty = false;
      draftStatus(`Draf disimpan pada peranti ${new Date(value.saved_at).toLocaleTimeString('ms-MY', { hour: '2-digit', minute: '2-digit' })}`);
    }
    return true;
  } catch (error) {
    if (owner === draftOwner && operation === draftOperation) draftStatus('Draf belum disimpan. Kekalkan halaman ini dan cuba simpan semula.', true);
    return false;
  }
}
export function detachDraft() {
  clearTimeout(draftTimer);
  activation++;
  draftOwner = null; draftOperation = null; draftDirty = false;
  resetForm(true);
}
export async function activateDraft() {
  const owner = S.session?.user?.id, operation = S.opId;
  if (!owner || !operation || (owner === draftOwner && operation === draftOperation)) return;
  const token = ++activation;
  draftOwner = owner; draftOperation = operation; draftDirty = false;
  resetForm(true);
  render();
  draftStatus('Borang baharu');
  try {
    const draft = volatileDrafts.get(`${owner}:${operation}`) || await device.getDraft(owner, operation);
    if (token !== activation || !draft) return;
    const visitId = draft.form?.visitId;
    if (outbox.pending().some((r) => r.args?.p?.visit_id === visitId) || S.visits.some((v) => v.id === visitId)) {
      await device.deleteDraft(owner, operation);
      return;
    }
    if (!draft.form || !draft.values) throw new Error('Invalid draft');
    Object.assign(form, draft.form, { symptoms: new Set(draft.form.symptoms), warnings: new Set(draft.form.warnings) });
    setMode(form.mode);
    setStatus(form.status);
    for (const [id, value] of Object.entries(draft.values)) {
      const el = document.getElementById(id);
      if (!el || !el.closest('#visitForm')) continue;
      restoreValue(el, value);
    }
    if (form.mode === 'existing') pickPremise(form.premiseId);
    renderChips();
    draftStatus('Draf dipulihkan daripada peranti. Semak sebelum simpan.');
  } catch (error) { draftStatus('Draf tidak dapat dibuka. Simpanan asal dikekalkan.', true); }
}

export function init() {
  $('#visitForm').addEventListener('input', markDraft);
  $('#visitForm').addEventListener('change', markDraft);
  $('#visitForm').addEventListener('click', (e) => {
    if (e.target.closest('[data-status], [data-mode], [data-code], [data-pick], [data-use], [data-confirm-new]')) markDraft();
    const step = e.target.closest('[data-step]');
    if (step) {
      const input = document.getElementById(step.dataset.input);
      input.value = Math.max(0, Math.min(60, num(input.value) + Number(step.dataset.step)));
      markDraft();
    }
  });
  window.addEventListener('beforeunload', (event) => {
    if (draftDirty) { event.preventDefault(); event.returnValue = ''; }
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) preserveDraft(); });
  $$('.premise-mode').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $$('.status-btn').forEach((b) => b.addEventListener('click', () => setStatus(b.dataset.status)));
  $('#inpAddress').addEventListener('input', debounce(checkDuplicates, 450));
  $('#inpAddress').addEventListener('input', () => { form.confirmNew = false; });
  $('#inpPremiseSearch').addEventListener('input', renderPickList);
  $('#premisePickList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (b) pickPremise(b.dataset.pick);
  });
  $('#dupBox').addEventListener('click', (e) => {
    const use = e.target.closest('[data-use]');
    if (use) {
      setMode('existing');
      pickPremise(use.dataset.use);
      return;
    }
    if (e.target.closest('[data-confirm-new]')) {
      form.confirmNew = true;
      $('#dupBox').innerHTML = '<p class="font-bold">Disahkan sebagai premis berbeza. Rekod akan disimpan sebagai premis baharu.</p>';
    }
  });
  $('#symptomChips').addEventListener('click', (e) => toggleChip(e, form.symptoms));
  $('#warningChips').addEventListener('click', (e) => toggleChip(e, form.warnings));
  $('#btnGps').addEventListener('click', captureGps);
  $('#btnGpsClear').addEventListener('click', () => { clearGps(); markDraft(); });
  ['#inpLat', '#inpLng'].forEach((id) => $(id).addEventListener('input', () => {
    $('#inpLocSrc').value = $('#inpLat').value || $('#inpLng').value ? 'Input manual' : '';
    $('#inpAcc').value = '';
  }));
  $('#visitForm').addEventListener('submit', (e) => {
    e.preventDefault();
    save(false);
  });
  $('#btnSaveVisitQr').addEventListener('click', () => save(true));
  $('#btnResetForm').addEventListener('click', async () => {
    if (!window.confirm('Kosongkan draf lawatan ini? Rekod yang sudah dihantar tidak berubah.')) return;
    try {
      clearTimeout(draftTimer);
      await draftWrites;
      await device.deleteDraft(draftOwner, draftOperation);
      volatileDrafts.delete(`${draftOwner}:${draftOperation}`);
      resetForm(true); draftDirty = false; draftStatus('Borang baharu');
    } catch (error) { showFormError(error.message); }
  });
  $('#btnOpenBatch').addEventListener('click', qr.openBatchModal);
  ['#visitSearch', '#visitFilterStatus', '#visitFilterTeam'].forEach((id) => $(id).addEventListener('input', renderVisits));
  $('#visitTableBody').addEventListener('click', onTableClick);
  $('#outboxList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-discard]');
    try {
      if (b && window.confirm('Buang rekod yang gagal ini? Ia tidak akan dihantar.')) await outbox.discardFailed(b.dataset.discard);
      const retry = e.target.closest('[data-retry]');
      if (retry) { await outbox.retryFailed(retry.dataset.retry); await ctx.flushOutbox(); }
      const edit = e.target.closest('[data-correct]');
      if (edit) await correctFailed(edit.dataset.correct);
    } catch (error) { showFormError(error.message); }
  });
  setMode('new');
  setStatus('1');
}

// ---------------------------------------------------------------------------
function setMode(mode) {
  form.mode = mode;
  $$('.premise-mode').forEach((b) => {
    const on = b.dataset.mode === mode;
    b.className = `premise-mode px-3 py-2 rounded-xl text-xs font-bold border ${on ? 'bg-teal-700 text-white border-teal-700' : 'bg-white text-slate-700 border-slate-300'}`;
    b.setAttribute('aria-pressed', String(on));
  });
  $('#newPremiseBox').classList.toggle('hidden', mode !== 'new');
  $('#existingPremiseBox').classList.toggle('hidden', mode !== 'existing');
  $('#visitFormTitle').textContent = mode === 'new' ? 'Rekod Lawatan Premis Baharu' : 'Rekod Lawatan Semula';
  if (mode === 'new') {
    form.premiseId = null;
    $('#pickedPremise').classList.add('hidden');
  } else {
    renderPickList();
  }
}

function setStatus(code) {
  form.status = code;
  $$('.status-btn').forEach((b) => {
    const on = b.dataset.status === code;
    const colour = { 1: 'bg-emerald-600 border-emerald-600', 2: 'bg-amber-500 border-amber-500', 3: 'bg-slate-600 border-slate-600', 4: 'bg-rose-600 border-rose-600', 6: 'bg-stone-600 border-stone-600' }[b.dataset.status];
    b.className = `status-btn py-2 rounded-xl text-xs font-bold border ${on ? `${colour} text-white` : 'bg-white text-slate-700 border-slate-300'}`;
    b.setAttribute('aria-pressed', String(on));
  });
  const visited = code === '1';
  $('#householdBox').classList.toggle('hidden', !visited);
  $('#nonVisitedBox').classList.toggle('hidden', visited);
  const actions = (S.ref?.field_actions || []);
  const defaultAction = visited ? 'Pendidikan Kesihatan' : (code === '3' || code === '6') ? 'Tiada Tindakan (Kosong/Lot Kosong)' : 'Notis / Kad Lawatan Ditinggalkan';
  if (actions.includes(defaultAction)) $('#inpAction').value = defaultAction;
  $('#chkPamphlet').checked = visited;
  $('#btnSaveVisitQr').classList.toggle('hidden', code === '1' || code === '6');
}

function toggleChip(e, set) {
  const chip = e.target.closest('[data-code]');
  if (!chip) return;
  const code = chip.dataset.code;
  if (set.has(code)) set.delete(code); else set.add(code);
  renderChips();
  const n = form.symptoms.size + form.warnings.size;
  if (n > 0 && num($('#inpSymp').value) === 0) $('#inpSymp').value = 1;
}

function renderChips() {
  const ref = S.ref || { symptoms: [], warning_signs: [] };
  $('#symptomChips').innerHTML = ref.symptoms.map((s) => {
    const on = form.symptoms.has(s.code);
    return `<button type="button" data-code="${esc(s.code)}" aria-pressed="${on}" class="text-xs px-2.5 py-1.5 rounded-lg border font-medium ${on ? 'bg-rose-600 text-white border-rose-600' : 'bg-white text-rose-900 border-rose-300'}">${esc(s.label)}</button>`;
  }).join('');
  $('#warningChips').innerHTML = ref.warning_signs.map((s) => {
    const on = form.warnings.has(s.code);
    return `<button type="button" data-code="${esc(s.code)}" aria-pressed="${on}" class="text-xs px-2.5 py-1.5 rounded-lg border font-bold ${on ? 'bg-rose-800 text-white border-rose-800' : 'bg-white text-rose-950 border-rose-500'}">⚠ ${esc(s.label)}</button>`;
  }).join('');
  $('#staffWarningAlert').classList.toggle('hidden', form.warnings.size === 0);
}

// ---------------------------------------------------------------------------
// Premise picker and duplicate check
// ---------------------------------------------------------------------------
function allPremises() {
  // server premises + premises created offline that are still in the outbox
  const list = [...(S.premises || [])];
  const known = new Set(list.map((p) => p.id));
  for (const it of outbox.pending()) {
    if (it.fn === 'save_visit' && it.args.p.operation_id === S.opId && it.args.p.address && !known.has(it.args.p.premise_id)) {
      known.add(it.args.p.premise_id);
      list.push({ id: it.args.p.premise_id, code: '(belum disegerak)', team: it.args.p.team, address: it.args.p.address,
        address_norm: normalizeAddress(it.args.p.address, currentOp()?.locality), latest_status: it.args.p.status_code, pending: true });
    }
  }
  return list;
}

function renderPickList() {
  const q = $('#inpPremiseSearch').value.trim().toLowerCase();
  const list = allPremises().filter((p) => !q || `${p.address} ${p.code}`.toLowerCase().includes(q)).slice(0, 60);
  $('#premisePickList').innerHTML = list.length ? list.map((p) => `
    <button type="button" data-pick="${esc(p.id)}" class="w-full text-left px-3 py-2 hover:bg-indigo-50 flex items-center justify-between gap-2 ${p.id === form.premiseId ? 'bg-indigo-50' : ''}">
      <span><span class="font-bold text-xs">${esc(p.address)}</span> <span class="text-[10px] font-mono text-slate-500">${esc(p.code)} · P${esc(p.team)}</span></span>
      ${statusBadge(p.latest_status)}
    </button>`).join('') : '<div class="p-3 text-xs text-slate-500">Tiada premis sepadan.</div>';
}

function pickPremise(id) {
  const p = allPremises().find((x) => x.id === id);
  if (!p) return;
  form.premiseId = id;
  $('#inpTeam').value = String(p.team);
  const box = $('#pickedPremise');
  box.classList.remove('hidden');
  box.innerHTML = `<strong>${esc(p.address)}</strong> · ${esc(p.code)} · Pasukan ${esc(p.team)}<br>
    Status terkini: ${statusBadge(p.latest_status)} · ${p.visit_count || 0} lawatan${p.notice ? ` · Notis ${esc(p.notice.code)}` : ''}`;
  renderPickList();
}

async function checkDuplicates() {
  const owner = draftOwner, operation = draftOperation, visitId = form.visitId;
  const box = $('#dupBox');
  const address = $('#inpAddress').value.trim();
  if (address.length < 1 || form.mode !== 'new') {
    box.classList.add('hidden');
    return;
  }
  let matches;
  try {
    matches = await ctx.call('find_similar_premises', { p_operation_id: S.opId, p_address: address });
  } catch (e) {
    const norm = normalizeAddress(address, currentOp()?.locality);
    matches = allPremises().filter((p) => p.address_norm === norm);
  }
  if (address !== $('#inpAddress').value.trim() || owner !== draftOwner || operation !== draftOperation || visitId !== form.visitId || form.mode !== 'new') return;
  if (!matches.length) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = `<p class="font-bold">Alamat serupa sudah wujud — elakkan premis berganda:</p>
    ${matches.map((m) => `<div class="flex flex-wrap items-center justify-between gap-2 p-2 rounded-lg bg-white border border-amber-200">
      <span><strong>${esc(m.address)}</strong> <span class="font-mono text-[10px]">${esc(m.code)} · P${esc(m.team)}</span> ${statusBadge(m.latest_status)}</span>
      <button type="button" data-use="${esc(m.id)}" class="px-2 py-1 rounded-lg bg-indigo-600 text-white font-bold">Guna premis ini (lawatan semula)</button></div>`).join('')}
    <button type="button" data-confirm-new="1" class="px-2 py-1 rounded-lg bg-white border border-amber-400 font-bold">Ini premis berbeza</button>`;
}

// ---------------------------------------------------------------------------
// GPS
// ---------------------------------------------------------------------------
function captureGps() {
  const owner = draftOwner, operation = draftOperation, visitId = form.visitId;
  const current = () => owner === draftOwner && operation === draftOperation && visitId === form.visitId && !saving;
  const msg = $('#gpsMsg');
  if (!navigator.geolocation) {
    msg.textContent = 'Geolokasi tidak disokong pelayar ini. Masukkan koordinat secara manual.';
    return;
  }
  msg.textContent = 'Mendapatkan lokasi berketepatan tinggi…';
  navigator.geolocation.getCurrentPosition((pos) => {
    if (!current()) return;
    const { latitude, longitude, accuracy } = pos.coords;
    $('#inpLat').value = latitude.toFixed(6);
    $('#inpLng').value = longitude.toFixed(6);
    $('#inpAcc').value = accuracy ? Math.round(accuracy) : '';
    $('#inpLocSrc').value = 'Peranti';
    form.locAt = new Date(pos.timestamp || Date.now()).toISOString();
    msg.className = `text-[11px] ${accuracy > GPS_WARN_M ? 'text-amber-800 font-bold' : 'text-emerald-800 font-bold'}`;
    msg.innerHTML = accuracy > GPS_WARN_M
      ? `Ketepatan ±${Math.round(accuracy)} m (melebihi ${GPS_WARN_M} m). Cuba di kawasan terbuka atau sahkan alamat dengan teliti.`
      : `Lokasi direkod (±${Math.round(accuracy)} m). <a class="underline" target="_blank" rel="noopener noreferrer" href="${mapUrl(latitude, longitude)}">Semak di peta</a>`;
    markDraft();
  }, (err) => {
    if (!current()) return;
    msg.className = 'text-[11px] text-amber-900 font-bold';
    msg.textContent = err.code === 1 ? 'Akses lokasi ditolak. Benarkan lokasi untuk laman ini, atau isi koordinat secara manual.'
      : err.code === 3 ? 'Permintaan lokasi tamat masa. Cuba lagi.' : 'Lokasi tidak tersedia. Pastikan GPS dihidupkan.';
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
}

function clearGps() {
  ['#inpLat', '#inpLng', '#inpAcc', '#inpLocSrc'].forEach((id) => { $(id).value = ''; });
  form.locAt = null;
  $('#gpsMsg').className = 'text-[11px] text-slate-600';
  $('#gpsMsg').textContent = 'Medan lokasi dikosongkan.';
}

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------
function showFormError(message) {
  const el = $('#formError');
  el.classList.toggle('hidden', !message);
  el.textContent = message || '';
  if (message) { el.focus(); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
}

function buildPayload() {
  const status = form.status;
  const visited = status === '1';
  const lat = $('#inpLat').value.trim();
  const lng = $('#inpLng').value.trim();
  const p = {
    visit_id: form.visitId,
    operation_id: S.opId,
    team: Number($('#inpTeam').value),
    status_code: status,
    occupants_screened: visited ? num($('#inpOccupants').value) : 0,
    symptomatic_count: visited ? num($('#inpSymp').value) : 0,
    referred_count: visited ? num($('#inpRef').value) : 0,
    sample_count: visited ? num($('#inpSamp').value) : 0,
    symptoms: visited ? [...form.symptoms] : [],
    warning_signs: visited ? [...form.warnings] : [],
    breeding: $('#chkBreeding').checked,
    abate: $('#chkAbate').checked,
    pamphlet: $('#chkPamphlet').checked,
    field_action: $('#inpAction').value,
    stock_notice_id: $('#inpStock').value || null,
    client_recorded_at: new Date().toISOString(),
    contact: visited
      ? { head_name: $('#inpHeadName').value.trim(), head_phone: $('#inpHeadPhone').value.trim(), patient_note: $('#inpPatientNote').value.trim() }
      : { head_name: $('#inpRepName').value.trim(), head_phone: $('#inpRepPhone').value.trim() }
  };
  if (lat || lng) {
    Object.assign(p, { latitude: lat, longitude: lng, accuracy_m: $('#inpAcc').value || null,
      location_source: $('#inpLocSrc').value || 'Input manual', location_captured_at: form.locAt || new Date().toISOString() });
  }
  if (form.mode === 'existing') {
    p.premise_id = form.premiseId;
  } else {
    p.premise_id = form.newPremiseId;
    p.address = $('#inpAddress').value.trim();
    p.confirm_new = form.confirmNew;
  }
  return p;
}

function validate(p) {
  if (!S.ref) return 'Senarai gejala, tanda amaran dan tindakan belum tersedia. Gunakan Cuba semula sebelum menyimpan lawatan.';
  if (opLocked()) return 'Operasi telah disahkan dan dikunci.';
  if (form.mode === 'existing' && !form.premiseId) return 'Pilih premis untuk lawatan semula.';
  if (form.mode === 'new' && !p.address) return 'Sila masukkan alamat / no. rumah.';
  if (!p.team) return 'Pilih pasukan.';
  for (const name of ['inpOccupants', 'inpSymp', 'inpRef', 'inpSamp']) {
    const value = Number(document.getElementById(name).value);
    if (p.status_code === '1' && (!Number.isInteger(value) || value < 0 || value > 60)) return 'Bilangan mesti nombor bulat antara 0 hingga 60.';
  }
  if (p.status_code === '1' && p.symptomatic_count > p.occupants_screened) return 'Bilangan bergejala tidak boleh melebihi penghuni diperiksa.';
  if ((p.symptoms.length || p.warning_signs.length) && !p.symptomatic_count) return 'Isi bilangan bergejala apabila gejala atau tanda amaran dipilih.';
  if ((p.latitude !== undefined && !Number.isFinite(Number(p.latitude))) || (p.longitude !== undefined && !Number.isFinite(Number(p.longitude)))) return 'Koordinat mesti nombor yang sah.';
  if ((p.latitude && !p.longitude) || (!p.latitude && p.longitude)) return 'Latitud dan longitud mesti diisi bersama.';
  if (p.latitude && (Math.abs(Number(p.latitude)) > 90 || Math.abs(Number(p.longitude)) > 180)) return 'Julat koordinat tidak sah.';
  if (p.latitude && Math.abs(Number(p.latitude)) < 0.00001 && Math.abs(Number(p.longitude)) < 0.00001) return 'Koordinat 0,0 tidak sah.';
  if (p.symptomatic_count < p.referred_count) return 'Bilangan dirujuk tidak boleh melebihi bilangan bergejala.';
  if (p.symptomatic_count < p.sample_count) return 'Bilangan sampel tidak boleh melebihi bilangan bergejala.';
  if (p.warning_signs.length && p.referred_count === 0
      && !window.confirm('Tanda amaran direkod tetapi bilangan dirujuk ialah 0. Simpan juga?')) return 'Dibatalkan.';
  return null;
}

async function save(withQr) {
  if (saving) return;
  showFormError(null);
  const p = buildPayload();
  const problem = validate(p);
  if (problem) {
    if (problem !== 'Dibatalkan.') showFormError(problem);
    return;
  }
  const btns = [$('#btnSaveVisit'), $('#btnSaveVisitQr')];
  await preserveDraft();
  const owner = draftOwner, operation = draftOperation;
  saving = true;
  $('#visitFields').disabled = true;
  btns.forEach((b) => { b.disabled = true; });
  try {
    const res = await ctx.call('save_visit', { p }, {
      queue: true, meta: { label: `${p.address || 'Lawatan semula'} (Kod ${p.status_code})`, replaces: form.rejectedId }
    });
    if (owner !== draftOwner || operation !== draftOperation) return;
    form.lastTeam = p.team;
    if (res.queued) {
      toast('Tiada talian: rekod disimpan dalam peranti dan akan dihantar automatik.', 'warn');
      if (withQr) toast('Kod QR perlukan talian. Gunakan kad stok pra-cetak dan pautkan kemudian.', 'warn');
    } else {
      const extra = res.needs_review ? ' — ditanda untuk semakan pendua.' : '';
      toast(`${res.visit_type === 'REVISIT' ? 'Lawatan semula' : 'Lawatan'} disimpan: ${res.premise_code}${extra}`, res.needs_review ? 'warn' : 'ok');
      if ((res.warnings || []).includes('STOCK_CARD_UNAVAILABLE')) toast('Kad stok tidak dapat dipautkan (telah digunakan atau tidak sah). Rekod lawatan tetap disimpan.', 'warn');
      if (withQr) await qr.issueForPremise(res.premise_id, { markDelivered: true });
    }
    try {
      clearTimeout(draftTimer);
      await draftWrites;
      await device.deleteDraft(draftOwner, draftOperation);
      volatileDrafts.delete(`${owner}:${operation}`);
      if (form.rejectedId && !res.queued) await outbox.discardFailed(form.rejectedId);
    } catch (_) { toast('Rekod diterima. Pembersihan salinan peranti perlu dicuba semula.', 'warn'); }
    resetForm(false);
    draftDirty = false;
    draftStatus(res.queued ? 'Disimpan pada peranti, belum dihantar.' : 'Rekod diterima pelayan. Sedia untuk lawatan seterusnya.');
    ctx.refresh();
  } catch (e) {
    showFormError(e.message);
  } finally {
    saving = false;
    $('#visitFields').disabled = false;
    btns.forEach((b) => { b.disabled = false; });
  }
}

function resetForm(full) {
  form.newPremiseId = uuid();
  form.visitId = uuid();
  form.rejectedId = null;
  form.confirmNew = false;
  form.premiseId = null;
  form.symptoms.clear();
  form.warnings.clear();
  ['#inpAddress', '#inpHeadName', '#inpHeadPhone', '#inpPatientNote', '#inpRepName', '#inpRepPhone', '#inpPremiseSearch'].forEach((id) => { $(id).value = ''; });
  ['#inpOccupants', '#inpSymp', '#inpRef', '#inpSamp'].forEach((id) => { $(id).value = 0; });
  $('#chkBreeding').checked = false;
  $('#chkAbate').checked = false;
  $('#inpStock').value = '';
  $('#dupBox').classList.add('hidden');
  clearGps();
  showFormError(null);
  renderChips();
  setMode('new');
  setStatus(full ? '1' : form.status);
}

export function startRevisit(premiseId) {
  if (saving) return;
  const hasDraft = $('#inpAddress').value.trim() || form.premiseId || form.symptoms.size || form.warnings.size
    || ['inpOccupants', 'inpSymp', 'inpRef', 'inpSamp'].some((id) => num(document.getElementById(id).value))
    || ['inpHeadName', 'inpHeadPhone', 'inpPatientNote', 'inpRepName', 'inpRepPhone', 'inpLat', 'inpLng'].some((id) => document.getElementById(id).value.trim());
  if (hasDraft && !window.confirm('Mulakan lawatan semula baharu dan gantikan draf semasa?')) return;
  resetForm(true);
  ctx.switchTab('borang');
  setMode('existing');
  pickPremise(premiseId);
  markDraft();
  $('#visitForm').scrollIntoView({ behavior: 'smooth' });
}

// ---------------------------------------------------------------------------
// Visit list
// ---------------------------------------------------------------------------
async function onTableClick(e) {
  const b = e.target.closest('button[data-action]');
  if (!b) return;
  const { action, id } = b.dataset;
  if (action === 'revisit') startRevisit(id);
  if (action === 'qr') qr.openNoticeById(id);
  if (action === 'issue') {
    if (opLocked()) return toast('Operasi dikunci.', 'error');
    qr.issueForPremise(id, { markDelivered: true });
  }
  if (action === 'void') {
    const reason = window.prompt('Sebab membatalkan rekod lawatan ini (contoh: rekod berganda, salah premis):');
    if (!reason) return;
    try {
      await ctx.call('void_visit', { p_visit_id: id, p_reason: reason });
      toast('Rekod dibatalkan (masih disimpan untuk audit).');
      ctx.refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  }
  if (action === 'review') openReview(id);
}

function openReview(premiseId) {
  const p = S.premises.find((x) => x.id === premiseId);
  if (!p) return;
  const candidates = S.premises.filter((x) => x.id !== p.id && x.address_norm === p.address_norm);
  const dlg = ctx.openModal(`${modalHeader('Semakan pendua', `${esc(p.code)} · ${esc(p.address)}`)}
    <div class="p-5 space-y-3 text-xs">
      <p>${esc(p.review_note || '')}</p>
      ${candidates.map((c) => `<div class="p-3 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <span><strong>${esc(c.code)}</strong> · ${esc(c.address)} · P${esc(c.team)} ${statusBadge(c.latest_status)} · ${c.visit_count} lawatan</span>
        <button type="button" data-merge="${esc(c.id)}" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-bold">Gabung ${esc(p.code)} ke ${esc(c.code)}</button>
      </div>`).join('') || '<p>Tiada calon pendua lain.</p>'}
      <textarea id="mergeReason" rows="2" class="w-full rounded-xl border border-slate-300 px-3 py-2" placeholder="Sebab (wajib untuk gabung / sahkan berbeza)"></textarea>
      <button type="button" id="markDistinct" class="w-full py-2 rounded-xl bg-white border border-slate-300 font-bold">Sahkan bukan pendua (premis berbeza)</button>
    </div>`);
  dlg.addEventListener('click', async (e) => {
    const m = e.target.closest('[data-merge]');
    const reason = dlg.querySelector('#mergeReason').value.trim();
    try {
      if (m) {
        if (reason.length < 5) return toast('Nyatakan sebab penggabungan.', 'error');
        await ctx.call('merge_premises', { p_keep_id: m.dataset.merge, p_duplicate_id: p.id, p_reason: reason });
        toast('Premis digabungkan. Kiraan dikemas kini.');
      } else if (e.target.id === 'markDistinct') {
        if (reason.length < 5) return toast('Nyatakan sebab.', 'error');
        await ctx.call('update_premise', { p: { premise_id: p.id, revision: p.revision, needs_review: false, review_note: `Disahkan berbeza: ${reason}` } });
        toast('Ditanda sebagai premis berbeza.');
      } else {
        return;
      }
      ctx.closeModal();
      ctx.refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

export function renderOutbox() {
  const pend = outbox.pending().filter((it) => it.fn === 'save_visit' || it.meta?.label);
  const failed = outbox.failedItems();
  const box = $('#outboxList');
  if (!box) return;
  box.classList.toggle('hidden', !pend.length && !failed.length);
  box.innerHTML = `<h3>Rekod pada peranti ini</h3>${pend.map((it) => `<div class="queue-item"><strong>Belum dihantar</strong><p>${esc(it.meta?.label || it.fn)}</p><small>${esc(fmtDateTime(it.created_at))}</small></div>`).join('')}
    ${failed.map((it) => `<div class="queue-item queue-failed"><strong>Ditolak pelayan</strong><p>${esc(it.meta?.label || it.fn)}</p><p>${esc(it.error)}</p>
      <div class="queue-actions">${it.fn === 'save_visit' ? `<button type="button" data-correct="${esc(it.id)}">Semak dan baiki</button>` : ''}
      <button type="button" data-retry="${esc(it.id)}">Cuba hantar semula</button><button type="button" data-discard="${esc(it.id)}">Buang</button></div></div>`).join('')}`;
}

async function correctFailed(id) {
  const item = outbox.failedItems().find((r) => r.id === id);
  if (!item?.args?.p) return;
  if (!(await preserveDraft())) return;
  if (draftDirty || $('#inpAddress').value || form.premiseId) {
    if (!window.confirm('Buka rekod ditolak dalam borang ini? Draf semasa akan diganti.')) return;
  }
  const p = item.args.p;
  if (p.operation_id !== S.opId) await ctx.reloadOperations(p.operation_id);
  if (S.opId !== p.operation_id) return;
  resetForm(true);
  Object.assign(form, { visitId: p.visit_id, newPremiseId: p.premise_id, rejectedId: id,
    confirmNew: p.confirm_new, symptoms: new Set(p.symptoms || []), warnings: new Set(p.warning_signs || []), locAt: p.location_captured_at });
  setMode(p.address ? 'new' : 'existing');
  setStatus(p.status_code);
  if (!p.address) pickPremise(p.premise_id);
  const values = { inpAddress: p.address || '', inpTeam: p.team, inpOccupants: p.occupants_screened,
    inpSymp: p.symptomatic_count, inpRef: p.referred_count, inpSamp: p.sample_count,
    inpAction: p.field_action, inpStock: p.stock_notice_id || '', inpLat: p.latitude ?? '', inpLng: p.longitude ?? '',
    inpAcc: p.accuracy_m ?? '', inpLocSrc: p.location_source || '',
    inpHeadName: p.contact?.head_name || '', inpHeadPhone: p.contact?.head_phone || '', inpPatientNote: p.contact?.patient_note || '',
    inpRepName: p.contact?.head_name || '', inpRepPhone: p.contact?.head_phone || '' };
  for (const [name, value] of Object.entries(values)) restoreValue(document.getElementById(name), value ?? '');
  $('#chkBreeding').checked = Boolean(p.breeding); $('#chkAbate').checked = Boolean(p.abate); $('#chkPamphlet').checked = Boolean(p.pamphlet);
  renderChips(); markDraft();
  ctx.switchTab('borang');
  showFormError(`Baiki rekod ditolak: ${item.error}. ID asal dikekalkan untuk mengelakkan pendua.`);
}

function renderVisits() {
  const q = $('#visitSearch').value.trim().toLowerCase();
  const st = $('#visitFilterStatus').value;
  const tm = $('#visitFilterTeam').value;
  const reviewIds = new Set(S.premises.filter((p) => p.needs_review).map((p) => p.id));
  const noticeByPremise = new Map(S.premises.filter((p) => p.notice).map((p) => [p.id, p.notice]));
  const rows = [...S.visits].reverse().filter((v) => {
    if (tm !== 'all' && String(v.team) !== tm) return false;
    if (st === 'review') { if (!reviewIds.has(v.premise_id)) return false; } else if (st !== 'all' && v.status_code !== st) return false;
    if (q && !`${v.address} ${v.premise_code} ${v.head_name || ''} ${v.patient_note || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
  $('#visitListSubtitle').textContent = `${rows.length} daripada ${S.visits.length} rekod lawatan · ${S.premises.length} premis unik`;
  const sup = isSupervisor();
  const locked = opLocked();
  $('#visitTableBody').innerHTML = rows.length ? rows.map((v) => {
    const notice = noticeByPremise.get(v.premise_id);
    const hasLoc = v.latitude != null;
    return `<tr class="${v.voided ? 'opacity-50 line-through' : 'hover:bg-slate-50'}">
      <td class="p-2.5" data-label="Bil / Masa"><div class="font-bold">#${esc(v.bil)}</div><div class="text-[10px] text-slate-500">${esc(fmtDateTime(v.recorded_at))}</div></td>
      <td class="p-2.5" data-label="Pasukan"><span class="font-bold text-teal-800 bg-teal-50 px-2 py-0.5 rounded">P${esc(v.team)}</span></td>
      <td class="p-2.5 rt-first"><div class="font-bold">${esc(v.address)}</div><div class="text-[10px] font-mono text-teal-700">${esc(v.premise_code)}
        ${reviewIds.has(v.premise_id) ? `<button type="button" data-action="review" data-id="${esc(v.premise_id)}" class="ml-1 no-underline text-[10px] font-bold bg-amber-200 text-amber-950 px-1.5 rounded">semak pendua</button>` : ''}</div></td>
      <td class="p-2.5" data-label="Status">${statusBadge(v.status_code)}${v.visit_type === 'REVISIT' ? '<div class="mt-1 text-[10px] font-extrabold text-indigo-700">LAWATAN SEMULA</div>' : ''}${v.voided ? `<div class="text-[10px] text-rose-700 no-underline">Dibatalkan: ${esc(v.void_reason)}</div>` : ''}</td>
      <td class="p-2.5" data-label="Lokasi">${hasLoc ? `<a class="text-teal-700 underline font-bold" target="_blank" rel="noopener noreferrer" href="${mapUrl(v.latitude, v.longitude)}">Peta</a><div class="text-[10px] text-slate-500">${esc(v.location_source || '')}${v.accuracy_m ? ` ±${esc(Math.round(v.accuracy_m))}m` : ''}</div>` : '<span class="text-slate-400">-</span>'}</td>
      <td class="p-2.5" data-label="Penghuni & saringan"><div>${esc(v.head_name || '-')} <span class="text-slate-500">(${esc(v.occupants_screened)} org)</span></div>
        ${v.symptomatic_count > 0 ? `<div class="text-[11px] font-bold text-rose-600">${esc(v.symptomatic_count)} bergejala${v.warning_signs.length ? ' · ⚠ tanda amaran' : ''}</div>` : '<div class="text-[11px] text-slate-400">Tiada gejala</div>'}</td>
      <td class="p-2.5" data-label="Notis QR">${notice ? `<button type="button" data-action="qr" data-id="${esc(notice.id)}" class="text-[11px] font-bold bg-amber-100 text-amber-950 px-2 py-1 rounded-lg border border-amber-300">${esc(notice.code)}</button>`
        : (v.status_code !== '6' && !locked && !v.voided ? `<button type="button" data-action="issue" data-id="${esc(v.premise_id)}" class="text-[11px] font-bold bg-slate-100 text-teal-800 px-2 py-1 rounded-lg border border-slate-300">+ Jana QR</button>` : '-')}</td>
      <td class="p-2.5 text-right space-x-1 whitespace-nowrap rt-full">
        ${!locked && !v.voided ? `<button type="button" data-action="revisit" data-id="${esc(v.premise_id)}" class="text-[11px] font-bold bg-indigo-50 text-indigo-800 px-2 py-1 rounded border border-indigo-200">Lawatan semula</button>` : ''}
        ${sup && !locked && !v.voided ? `<button type="button" data-action="void" data-id="${esc(v.id)}" class="text-[11px] font-bold bg-white text-rose-700 px-2 py-1 rounded border border-rose-200">Batal</button>` : ''}
      </td></tr>`;
  }).join('') : '<tr><td colspan="8" class="p-6 text-center text-slate-400 rt-full">Tiada rekod sepadan.</td></tr>';
}

function teamOptions(selected, withAll) {
  const n = teamCount();
  return (withAll ? '<option value="all">Semua pasukan</option>' : '')
    + (!withAll && Number(selected) > n ? `<option value="${esc(selected)}" selected>Pasukan ${esc(selected)} - perlu semakan</option>` : '')
    + Array.from({ length: n }, (_, i) => `<option value="${i + 1}" ${String(selected) === String(i + 1) ? 'selected' : ''}>Pasukan ${i + 1}</option>`).join('');
}

export function render() {
  const myTeam = S.roster?.rows?.find((r) => r.user_id === S.profile?.user_id)?.team;
  const current = $('#inpTeam').value || form.lastTeam || myTeam || 1;
  $('#inpTeam').innerHTML = teamOptions(current, false);
  const tf = $('#visitFilterTeam').value || 'all';
  $('#visitFilterTeam').innerHTML = teamOptions(tf, true);
  const actions = S.ref?.field_actions || [];
  const curAction = $('#inpAction').value;
  $('#inpAction').innerHTML = actions.map((a) => `<option ${a === curAction ? 'selected' : ''}>${esc(a)}</option>`).join('');
  if (curAction) restoreValue($('#inpAction'), curAction);
  const stock = (S.notices || []).filter((n) => n.status === 'UNASSIGNED');
  const curStock = $('#inpStock').value;
  $('#inpStock').innerHTML = `<option value="">Tiada (${stock.length} kad stok tersedia)</option>`
    + stock.map((n) => `<option value="${esc(n.id)}" ${n.id === curStock ? 'selected' : ''}>${esc(n.code)}${n.team ? ` · P${esc(n.team)}` : ''}</option>`).join('');
  if (curStock) restoreValue($('#inpStock'), curStock);
  if (!$('#symptomChips').children.length) renderChips();
  const locked = opLocked();
  $('#lockedNotice').classList.toggle('hidden', !locked);
  $('#visitForm').classList.toggle('hidden', locked);
  $('#btnOpenBatch').classList.toggle('hidden', locked);
  if (form.mode === 'existing') renderPickList();
  renderVisits();
  renderOutbox();
}
