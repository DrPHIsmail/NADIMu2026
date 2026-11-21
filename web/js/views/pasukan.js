// Tab 4: computed results per team, bulk entry from paper forms, Bahagian D verification.
import { ctx, kpi, currentOp, opLocked, isSupervisor, isAdmin, teamCount } from '../ctx.js';
import { $, esc, uuid, toast, num, fmtDateTime, todayIso, isoToDmy } from '../util.js';

const S = ctx.state;
let activeTeam = 1;

export function init() {
  $('#teamTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-team]');
    if (!b) return;
    activeTeam = Number(b.dataset.team);
    render();
  });
  $('#btnBulkAdd').addEventListener('click', () => addBulkRow());
  $('#bulkBody').addEventListener('click', (e) => {
    if (e.target.closest('[data-remove]')) e.target.closest('tr').remove();
  });
  $('#btnBulkSave').addEventListener('click', saveBulk);
  $('#verifyContent').addEventListener('submit', verify);
  $('#verifyContent').addEventListener('click', reopen);
  for (let i = 0; i < 3; i += 1) addBulkRow();
}

function addBulkRow() {
  const tr = document.createElement('tr');
  tr.className = 'border-b border-slate-100';
  tr.innerHTML = `
    <td class="p-1"><input data-f="address" type="text" maxlength="200" class="w-full min-w-[10rem] rounded border border-slate-300 px-2 py-1" placeholder="No / alamat" /></td>
    <td class="p-1"><select data-f="status" class="rounded border border-slate-300 px-1 py-1">
      <option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="6">6</option></select></td>
    <td class="p-1"><input data-f="occ" type="number" min="0" max="60" value="0" class="w-14 rounded border border-slate-300 px-1 py-1" /></td>
    <td class="p-1"><input data-f="symp" type="number" min="0" max="60" value="0" class="w-14 rounded border border-slate-300 px-1 py-1" /></td>
    <td class="p-1"><input data-f="ref" type="number" min="0" max="60" value="0" class="w-14 rounded border border-slate-300 px-1 py-1" /></td>
    <td class="p-1"><input data-f="samp" type="number" min="0" max="60" value="0" class="w-14 rounded border border-slate-300 px-1 py-1" /></td>
    <td class="p-1 text-center"><input data-f="breeding" type="checkbox" class="w-4 h-4" /></td>
    <td class="p-1 text-center"><input data-f="abate" type="checkbox" class="w-4 h-4" /></td>
    <td class="p-1 text-center"><input data-f="pamphlet" type="checkbox" class="w-4 h-4" checked /></td>
    <td class="p-1"><button type="button" data-remove="1" class="text-rose-600 font-bold px-1" aria-label="Buang baris">✕</button></td>`;
  $('#bulkBody').appendChild(tr);
}

async function saveBulk() {
  if (opLocked()) return toast('Operasi dikunci.', 'error');
  const rows = Array.from($('#bulkBody').querySelectorAll('tr'))
    .map((tr) => ({ tr, v: (f) => tr.querySelector(`[data-f="${f}"]`) }))
    .filter(({ v }) => v('address').value.trim());
  if (!rows.length) return toast('Isi sekurang-kurangnya satu alamat.', 'warn');
  const btn = $('#btnBulkSave');
  btn.disabled = true;
  let saved = 0;
  let queued = 0;
  const problems = [];
  for (const { tr, v } of rows) {
    const status = v('status').value;
    const visited = status === '1';
    const symp = visited ? num(v('symp').value) : 0;
    const p = {
      visit_id: uuid(), premise_id: uuid(), operation_id: S.opId, team: activeTeam,
      address: v('address').value.trim(), status_code: status,
      occupants_screened: visited ? num(v('occ').value) : 0, symptomatic_count: symp,
      referred_count: visited ? num(v('ref').value) : 0, sample_count: visited ? num(v('samp').value) : 0,
      breeding: v('breeding').checked, abate: v('abate').checked, pamphlet: v('pamphlet').checked,
      field_action: visited ? (symp ? 'Rujuk Klinik Kesihatan' : 'Pendidikan Kesihatan') : 'Notis / Kad Lawatan Ditinggalkan',
      client_recorded_at: new Date().toISOString()
    };
    try {
      const res = await ctx.call('save_visit', { p }, { queue: true, meta: { label: `${p.address} (Kod ${status}, pukal)` } });
      if (res.queued) queued += 1; else saved += 1;
      tr.remove();
    } catch (e) {
      problems.push(`${p.address}: ${e.message}`);
      tr.classList.add('bg-rose-50');
    }
  }
  btn.disabled = false;
  if (!$('#bulkBody').children.length) for (let i = 0; i < 3; i += 1) addBulkRow();
  $('#bulkMsg').textContent = `${saved} disimpan${queued ? `, ${queued} dalam peranti (belum dihantar)` : ''}${problems.length ? `, ${problems.length} gagal` : ''}.`;
  if (problems.length) toast(problems.join(' | '), 'error');
  else toast('Kemasukan pukal selesai. Kiraan pasukan dikemas kini automatik.');
  ctx.refresh();
}

export function render() {
  const k = kpi();
  const n = teamCount();
  if (activeTeam > n) activeTeam = 1;
  $('#teamTabs').innerHTML = Array.from({ length: n }, (_, i) => i + 1).map((t) => `
    <button type="button" data-team="${t}" class="px-3 py-1.5 rounded-lg text-xs font-bold border ${t === activeTeam ? 'bg-purple-700 text-white border-purple-700' : 'bg-white text-slate-700 border-slate-300'}">Pasukan ${t}</button>`).join('');
  const row = (k?.teams || []).find((x) => x.team === activeTeam) || {};
  const members = (S.roster?.rows || []).filter((r) => r.team === activeTeam);
  const cell = (label, value, cls = '') => `<div class="p-3 rounded-xl bg-slate-50 border border-slate-200"><span class="text-[11px] font-bold text-slate-600 block">${label}</span><span class="text-xl font-extrabold ${cls}">${value ?? 0}</span></div>`;
  $('#teamPanel').innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
      <div><h3 class="text-sm font-extrabold">Dapatan Pasukan ${activeTeam}</h3>
      <p class="text-xs text-slate-500">Anggota: ${members.length ? members.map((m) => esc(m.full_name)).join(', ') : 'belum ditetapkan dalam senarai petugas'}</p></div>
      <span class="text-lg font-extrabold bg-purple-100 text-purple-900 px-3 py-1 rounded-xl">${row.liputan_pct == null ? '-' : `${row.liputan_pct}%`}</span>
    </div>
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
      ${cell('Premis dalam lokaliti', row.lokaliti)}${cell('Dilawati', row.dilawati, 'text-emerald-700')}
      ${cell('Tidak dilawati', row.tidak_dilawati, 'text-amber-700')}${cell('Penduduk diperiksa', row.penduduk, 'text-blue-700')}
      ${cell('Kes bergejala', row.bergejala, 'text-rose-700')}${cell('Rujukan', row.rujukan)}${cell('Sampel', row.sampel)}
      ${cell('Takungan / Abate / Risalah', `${row.takungan || 0} / ${row.abate || 0} / ${row.risalah || 0}`)}
    </div>
    <p class="text-[11px] text-slate-500 mt-2">Dikira daripada rekod premis pasukan ini (${esc(k?.calc_version || 'CALC_V1')}). Untuk membetulkan angka, betulkan rekod lawatan — bukan jumlah.</p>`;
  $('#bulkBox').classList.toggle('hidden', opLocked());
  renderVerify();
}

function renderVerify() {
  const op = currentOp();
  if (!op) return;
  if (op.status === 'DISAHKAN') {
    $('#verifyContent').innerHTML = `
      <div class="p-3 rounded-xl bg-emerald-50 border border-emerald-300 text-xs space-y-1">
        <div class="font-extrabold text-emerald-900">Disahkan oleh ${esc(op.verified_name)} (${esc(op.verified_role || '-')}) pada ${esc(op.verified_date || '')}</div>
        <div class="text-emerald-800">Direkod dalam sistem ${esc(fmtDateTime(op.verified_at))}. Angka rasmi dibekukan sebagai snapshot.</div>
      </div>
      ${isAdmin() ? '<button type="button" id="btnReopen" class="mt-2 text-xs font-bold bg-white border border-rose-300 text-rose-700 px-3 py-2 rounded-xl">Buka semula operasi (pentadbir)</button>' : ''}`;
    return;
  }
  if (!isSupervisor()) {
    $('#verifyContent').innerHTML = '<p class="text-xs text-slate-500">Belum disahkan. Pengesahan dibuat oleh penyelia atau pentadbir.</p>';
    return;
  }
  const t = kpi()?.totals || {};
  const summary = `Akan dibekukan: ${t.lokaliti || 0} premis, ${t.dilawati || 0} dilawati (${t.liputan_pct ?? '-'}%), ${t.penduduk || 0} penduduk, ${t.bergejala || 0} bergejala, ${t.rujukan || 0} rujukan.`;
  // Data refreshes every few seconds during an operation: keep what the officer
  // has entered and only update the totals, unless the operation changed.
  const form = $('#verifyForm');
  if (form && form.dataset.op === op.id) {
    $('#verifySummary').textContent = summary;
    return;
  }
  $('#verifyContent').innerHTML = `
    <form id="verifyForm" data-op="${esc(op.id)}" class="space-y-3">
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <label class="block min-w-0"><span class="block text-xs font-bold text-slate-600 mb-1">Nama pegawai pengesah</span>
          <input id="vName" type="text" required minlength="3" maxlength="120" placeholder="Nama pegawai pengesah" value="${esc(op.coordinator_name || '')}" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></label>
        <label class="block min-w-0"><span class="block text-xs font-bold text-slate-600 mb-1">Jawatan</span>
          <select id="vRole" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
            <option>Pegawai Epidemiologi (Peg Epid)</option><option>Pegawai Kesihatan Persekitaran (PKP)</option><option>Penolong Pegawai Kesihatan Persekitaran (PPKP)</option>
          </select></label>
        <label class="block min-w-0"><span class="block text-xs font-bold text-slate-600 mb-1">Tarikh pengesahan (pilih dari kalendar)</span>
          <input id="vDate" type="date" required value="${todayIso()}" max="${todayIso()}" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" /></label>
      </div>
      <p id="verifySummary" class="text-xs text-slate-600">${esc(summary)}</p>
      <button type="submit" class="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs px-4 py-2.5 rounded-xl">Sahkan Rumusan Operasi ACD</button>
    </form>`;
}

async function verify(e) {
  if (e.target.id !== 'verifyForm') return;
  e.preventDefault();
  if (!window.confirm('Sahkan operasi ini? Rekod lawatan akan dikunci dan angka dibekukan sebagai rekod rasmi.')) return;
  try {
    await ctx.call('verify_operation', {
      p_operation_id: S.opId, p_officer_name: $('#vName').value.trim(), p_officer_role: $('#vRole').value,
      p_verified_date: isoToDmy($('#vDate').value) || null
    });
    toast('Operasi disahkan. Angka rasmi telah dibekukan.');
    ctx.refresh();
  } catch (ex) {
    toast(ex.message, 'error');
  }
}

async function reopen(e) {
  if (e.target.id !== 'btnReopen') return;
  const reason = window.prompt('Sebab membuka semula operasi ini:');
  if (!reason) return;
  try {
    await ctx.call('reopen_operation', { p_operation_id: S.opId, p_reason: reason });
    toast('Operasi dibuka semula (status SELESAI).');
    ctx.refresh();
  } catch (ex) {
    toast(ex.message, 'error');
  }
}
