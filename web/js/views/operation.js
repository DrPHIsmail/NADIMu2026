// Operation details (create / edit / status), community notification (Fungsi A), audit trail.
import { ctx, currentOp, isSupervisor, myDistrict } from '../ctx.js';
import { $, esc, toast, copyText, fmtOpDate, fmtDateTime, fmtClock, fmtStamp, parseClock, pickerField } from '../util.js';

// Districts of Perak: the server list (get_reference) is used when loaded.
export const DISTRICTS = ['Bagan Datuk', 'Batang Padang', 'Hilir Perak', 'Hulu Perak', 'Kampar', 'Kerian', 'Kinta',
  'Kuala Kangsar', 'Larut, Matang dan Selama', 'Manjung', 'Muallim', 'Perak Tengah'];
const DISTRICT_KEY = 'nadimu:daerah';
export const districtList = () => (S.ref?.districts?.length ? S.ref.districts : DISTRICTS);
export const districtOf = (op) => op?.district || 'Muallim';
// Districts this account may work in: its own, or all for an all-district account.
export const allowedDistricts = () => (myDistrict() ? [myDistrict()] : districtList());
function lastDistrict() {
  try { return localStorage.getItem(DISTRICT_KEY) || ''; } catch (_) { return ''; }
}
// Last line of every notice: when it was generated (refreshed when copied).
const STAMP_LABEL = 'Makluman dijana:';
import { modalHeader } from '../modal.js';

const S = ctx.state;
let template = 'leader';

export function init() {
  $('#btnEditOp').addEventListener('click', () => openOpModal(currentOp()));
  $('#btnNewOp').addEventListener('click', () => openOpModal(null));
  $('#btnNoOpCreate').addEventListener('click', () => openOpModal(null));
  $('#btnPemakluman').addEventListener('click', openPemakluman);
  $('#btnOpenAudit').addEventListener('click', openAudit);
}

const FIELDS = [
  ['district', 'Daerah (Perak) *', 'district'],
  ['locality', 'Nama lokaliti / taman / kampung *', 'text', 120],
  ['op_date', 'Tarikh operasi', 'date'],
  ['assembly_time', 'Masa berkumpul petugas', 'time'],
  ['start_time', 'Masa mula operasi', 'time'],
  ['end_time', 'Masa tamat operasi', 'time'],
  ['assembly_point', 'Tempat berkumpul', 'text', 160],
  ['assembly_lat', 'Latitud titik berkumpul', 'number'],
  ['assembly_lng', 'Longitud titik berkumpul', 'number'],
  ['coordinator_name', 'Nama penyelaras PKD', 'text', 120],
  ['official_phone', 'Nombor telefon rasmi', 'text', 80],
  ['recipient_type', 'Kategori penerima pemakluman', 'text', 120, 'Pengerusi JPKK / Ketua Kampung'],
  ['recipient_name', 'Nama penerima / wakil komuniti', 'text', 160],
  ['access_notes', 'Makluman tambahan', 'text', 400, 'Dipaparkan dalam pemakluman komuniti (pilihan)'],
  ['referral_facilities', 'Fasiliti rujukan (teks, jika senarai fasiliti daerah kosong)', 'text', 300, 'Senarai utama: menu akaun → Fasiliti rujukan penduduk'],
  ['team_count', 'Bilangan pasukan', 'number'],
  ['required_staff', 'Sasaran petugas', 'number'],
  ['unresponded_hours', 'Ambang belum respons (jam)', 'number'],
  ['token_ttl_hours', 'Tempoh sah notis QR (jam)', 'number'],
  ['monitor_days', 'Tempoh pemantauan kendiri (hari)', 'number']
];

function openOpModal(op) {
  if (!isSupervisor()) return;
  const isNew = !op;
  // A new operation starts in the district last chosen on this device, else that of the operation on screen.
  const v = op || { team_count: 6, required_staff: 16, unresponded_hours: 24, token_ttl_hours: 72, monitor_days: 14, is_demo: S.demo,
    district: [lastDistrict(), districtOf(currentOp())].find((d) => allowedDistricts().includes(d)) || allowedDistricts()[0] };
  const dlg = ctx.openModal(`${modalHeader('Pengurusan operasi', isNew ? 'Mulakan Operasi ACD Baharu' : `Kemas kini ${esc(op.code)}`)}
    <form id="opForm" class="p-5 space-y-3 text-xs">
      ${isNew ? `<div><label for="f_code" class="block font-bold mb-1">ID operasi (kosongkan untuk auto, cth. OP-KETO-20261120)</label>
        <input id="f_code" type="text" maxlength="40" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm uppercase" /></div>` : ''}
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        ${FIELDS.map(([k, label, type, max, ph]) => `<div class="${['locality', 'access_notes', 'referral_facilities'].includes(k) ? 'sm:col-span-2' : ''}">
          <label for="f_${k}" class="block font-bold mb-1">${label}</label>
          ${type === 'district' ? `<select id="f_district" required class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold">
            ${allowedDistricts().map((d) => `<option ${d === districtOf(v) ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select>`
            : type === 'date' || type === 'time' ? pickerFieldFor(k, label, type, v[k]) : `<input id="f_${k}" type="${type}" ${type === 'number' ? 'step="any"' : ''} ${max ? `maxlength="${max}"` : ''} ${ph ? `placeholder="${esc(ph)}"` : ''}
            value="${esc(v[k] ?? '')}" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" ${k === 'locality' ? 'required' : ''} />`}</div>`).join('')}
      </div>
      ${isNew ? `<label class="flex items-center gap-2 font-bold"><input id="f_is_demo" type="checkbox" ${v.is_demo ? 'checked' : ''} class="w-4 h-4" /> Operasi demo / latihan (dipisahkan daripada data sebenar)</label>` : `
      <div><label for="f_status" class="block font-bold mb-1">Status operasi</label>
        <select id="f_status" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" ${op.status === 'DISAHKAN' ? 'disabled' : ''}>
          ${['DRAF', 'AKTIF', 'SELESAI'].map((s) => `<option ${s === op.status ? 'selected' : ''}>${s}</option>`).join('')}
          ${op.status === 'DISAHKAN' ? '<option selected>DISAHKAN</option>' : ''}
        </select></div>`}
      <div id="opError" class="hidden p-2 rounded-lg bg-rose-50 border border-rose-200 font-bold text-rose-900"></div>
      <div class="flex flex-col sm:flex-row gap-2">
        <button type="submit" class="flex-1 bg-teal-700 text-white font-bold py-2.5 rounded-xl text-sm">${isNew ? 'Cipta operasi' : 'Simpan'}</button>
        ${isNew && S.demo ? '<button type="button" id="btnSeedDemo" class="flex-1 bg-amber-500 font-bold py-2.5 rounded-xl text-sm">Jana operasi demo lengkap</button>' : ''}
      </div>
    </form>`, { wide: true });
  const seedBtn = dlg.querySelector('#btnSeedDemo');
  if (seedBtn) seedBtn.addEventListener('click', async () => { ctx.closeModal(); await ctx.seedDemo(); });
  dlg.querySelector('#opForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const p = {};
    for (const [k] of FIELDS) p[k] = dlg.querySelector(`#f_${k}`).value;
    try { localStorage.setItem(DISTRICT_KEY, p.district); } catch (_) { /* private window */ }
    if (isNew) {
      p.code = dlg.querySelector('#f_code').value.trim().toUpperCase();
      p.is_demo = dlg.querySelector('#f_is_demo').checked;
    } else {
      p.id = op.id;
      p.revision = op.revision;
    }
    try {
      const saved = await ctx.call('save_operation', { p });
      const status = !isNew && dlg.querySelector('#f_status');
      if (status && !status.disabled && status.value !== op.status) {
        await ctx.call('set_operation_status', { p_operation_id: op.id, p_status: status.value });
      }
      ctx.closeModal();
      toast(isNew ? `Operasi ${saved.code} dicipta.` : 'Maklumat operasi dikemas kini.');
      await ctx.reloadOperations(saved.id);
    } catch (ex) {
      const err = dlg.querySelector('#opError');
      err.classList.remove('hidden');
      err.textContent = ex.message;
    }
  });
}

// Times typed before the time picker existed are converted when they can be
// read; otherwise the old text is shown so it can be picked again.
function pickerFieldFor(k, label, type, value) {
  const v = type === 'time' ? (parseClock(value) || '') : (value || '');
  const lost = type === 'time' && value && !v;
  return `${pickerField({ id: `f_${k}`, type, value: v, label })}${lost ? `<p class="mt-1 text-[11px] text-amber-800">Nilai lama "${esc(value)}" tidak dapat dibaca. Sila pilih masa semula.</p>` : ''}`;
}

function timeRange(start, end) {
  if (!start && !end) return '-';
  return `${fmtClock(start) || '-'} hingga ${fmtClock(end) || '-'}`;
}

function pemaklumanText(f) {
  const recipient = f.recName ? `${f.recType} (${f.recName})` : f.recType;
  if (template === 'leader') {
    return [
      'Assalamualaikum dan salam sejahtera.', '', 'PEMAKLUMAN AKTIVITI ACD DENGGI', '',
      `Lokaliti: ${f.loc}`, `Tarikh: ${f.date}`, `Masa operasi: ${f.time}`, '',
      `Pasukan PKD ${f.district} akan menjalankan lawatan dan saringan kesihatan berkaitan aktiviti kawalan denggi di lokaliti ini.`, '',
      `Mohon bantuan pihak ${recipient} memaklumkan penduduk dan menyelaraskan akses pasukan, jika berkaitan. Penduduk boleh mendapatkan pengesahan melalui penyelaras yang dinyatakan.`,
      ...(f.note ? ['', `Makluman tambahan: ${f.note}`] : []),
      '', `Penyelaras: ${f.coord}`, `No. rasmi: ${f.phone}`, '', 'Terima kasih atas kerjasama.',
      '', `${STAMP_LABEL} ${f.stamp}`
    ].join('\n');
  }
  // Edaran penduduk: PKD outbreak-locality announcement (template from PKD, 21/11/2026).
  return [
    `🚨 HEBAHAN KOMUNITI: PENGISYTIHARAN WABAK & SARINGAN KESIHATAN DENGGI (ACD) PKD ${f.district.toUpperCase()} 🚨`, '',
    `Untuk makluman semua penduduk, ${f.loc} kini telah diisytiharkan sebagai KAWASAN WABAK DENGGI.`, '',
    `Susulan daripada pengisytiharan ini, pasukan kesihatan dari Pejabat Kesihatan Daerah (PKD) ${f.district} akan menjalankan lawatan dari rumah ke rumah bagi Saringan Demam Denggi (ACD) dan pemeriksaan persekitaran mengikut ketetapan berikut:`,
    `📍 Lokaliti: ${f.loc}`,
    `📅 Tarikh: ${f.date}`,
    `⏰ Masa Operasi: ${f.time}`, '',
    'Tindakan & Kerjasama Penduduk:', '',
    '1. Mohon jasa baik penduduk untuk memberikan laluan pemeriksaan kepada petugas kesihatan (yang memakai pas pengenalan rasmi KKM) di premis anda.',
    '2. Jika anda tiada di rumah semasa lawatan, Kad Notis Susulan berimbas kod QR rasmi akan ditinggalkan di premis untuk tindakan anda selanjutnya.',
    '3. Sila luangkan masa 10 minit untuk mencari dan memusnahkan tempat pembiakan nyamuk Aedes di sekitar rumah anda.', '',
    ...(f.note ? [`Makluman tambahan: ${f.note}`, ''] : []),
    `Sebarang pengesahan atau pertanyaan lanjut boleh hubungi Penyelaras PKD ${f.district}${f.coord ? ` (${f.coord})` : ''}${f.phone ? ` di talian ${f.phone}` : ''}.`, '',
    `Kerjasama erat komuniti ${f.loc} amat dihargai bagi memutuskan rantaian jangkitan denggi di kawasan kita. Tiada Aedes, Tiada Denggi!`,
    '', `${STAMP_LABEL} ${f.stamp}`
  ].join('\n');
}

function openPemakluman() {
  const op = currentOp();
  if (!op) return;
  const dlg = ctx.openModal(`${modalHeader('Fungsi A: hebahan komuniti tanpa data peribadi', 'Jana & Salin Pemakluman Awal ACD')}
    <div class="p-5 space-y-3 text-xs">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input id="n_loc" value="${esc(op.locality)}" class="rounded-xl border border-slate-300 px-3 py-2" aria-label="Lokaliti" />
        ${pickerField({ id: 'n_date', type: 'date', value: op.op_date || '', label: 'Tarikh operasi', prefix: 'Tarikh:' })}
        <div class="grid grid-cols-2 gap-2">
          ${pickerField({ id: 'n_start', type: 'time', value: parseClock(op.start_time) || '', label: 'Masa mula operasi', prefix: 'Mula:' })}
          ${pickerField({ id: 'n_end', type: 'time', value: parseClock(op.end_time) || '', label: 'Masa tamat operasi', prefix: 'Tamat:' })}
        </div>
        <input id="n_recType" value="${esc(op.recipient_type || 'Pengerusi JPKK / Ketua Kampung')}" class="rounded-xl border border-slate-300 px-3 py-2" aria-label="Kategori penerima" />
        <input id="n_recName" value="${esc(op.recipient_name || '')}" placeholder="Nama penerima (pilihan)" class="rounded-xl border border-slate-300 px-3 py-2" aria-label="Nama penerima" />
        <input id="n_coord" value="${esc(op.coordinator_name || '')}" placeholder="Penyelaras" class="rounded-xl border border-slate-300 px-3 py-2" aria-label="Penyelaras" />
        <input id="n_phone" value="${esc(op.official_phone || '')}" placeholder="No. rasmi" class="rounded-xl border border-slate-300 px-3 py-2" aria-label="No. telefon rasmi" />
        <input id="n_note" value="${esc(op.access_notes || '')}" placeholder="Makluman tambahan (pilihan)" class="rounded-xl border border-slate-300 px-3 py-2" aria-label="Makluman tambahan" />
      </div>
      <div class="flex gap-2">
        <button type="button" data-tpl="leader" class="tpl px-3 py-1.5 rounded-lg font-bold">1. Pemimpin komuniti / JPKK / JMB</button>
        <button type="button" data-tpl="resident" class="tpl px-3 py-1.5 rounded-lg font-bold">2. Edaran penduduk</button>
      </div>
      <textarea id="n_preview" rows="12" class="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-[11px]"></textarea>
      <p class="text-[11px] text-slate-500">Tiada nama pesakit, no. KP, gejala individu, koordinat rumah atau pautan QR premis. Ini pemakluman pentadbiran, bukan notis statutori Akta 342.</p>
      <button type="button" id="n_copy" class="w-full bg-emerald-600 text-white font-bold py-2.5 rounded-xl text-sm">Salin Mesej</button>
    </div>`, { wide: true });
  const gen = () => {
    const f = Object.fromEntries(['loc', 'date', 'start', 'end', 'recType', 'recName', 'coord', 'phone', 'note'].map((k) => [k, dlg.querySelector(`#n_${k}`).value.trim()]));
    f.date = fmtOpDate(f.date);   // 21/11/2026 (Sabtu): the day name always matches the date
    f.time = timeRange(f.start, f.end);
    f.district = districtOf(op);
    f.stamp = fmtStamp();
    dlg.querySelector('#n_preview').value = pemaklumanText(f);
    dlg.querySelectorAll('.tpl').forEach((b) => {
      b.className = `tpl px-3 py-1.5 rounded-lg font-bold ${b.dataset.tpl === template ? 'bg-teal-700 text-white' : 'bg-slate-100 text-slate-700'}`;
    });
  };
  dlg.querySelectorAll('input').forEach((i) => i.addEventListener('input', gen));
  dlg.querySelectorAll('.tpl').forEach((b) => b.addEventListener('click', () => { template = b.dataset.tpl; gen(); }));
  dlg.querySelector('#n_copy').addEventListener('click', async () => {
    // The message may have been edited by hand: only its "generated" line is
    // brought up to the time of copying.
    const box = dlg.querySelector('#n_preview');
    box.value = box.value.replace(new RegExp(`^${STAMP_LABEL} .*$`, 'm'), `${STAMP_LABEL} ${fmtStamp()}`);
    toast((await copyText(box.value)) ? 'Mesej disalin.' : 'Gagal menyalin; salin secara manual.');
  });
  gen();
}

async function openAudit() {
  try {
    const rows = await ctx.call('list_audit', { p_operation_id: S.opId, p_limit: 300 });
    ctx.openModal(`${modalHeader('Jejak audit', `Operasi ${esc(currentOp()?.code || '')}`)}
      <div class="p-4 overflow-x-auto"><table class="w-full text-[11px]">
        <thead><tr class="bg-slate-100 font-bold"><th class="p-2 text-left">Masa</th><th class="p-2 text-left">Pengguna</th><th class="p-2 text-left">Tindakan</th><th class="p-2 text-left">Butiran</th></tr></thead>
        <tbody>${rows.map((a) => `<tr class="border-b border-slate-100"><td class="p-2 whitespace-nowrap">${esc(fmtDateTime(a.at))}</td><td class="p-2">${esc(a.actor_name)}</td>
          <td class="p-2 font-mono">${esc(a.action)}</td><td class="p-2 font-mono break-all">${esc(JSON.stringify(a.details))}</td></tr>`).join('') || '<tr><td colspan="4" class="p-4 text-center">Tiada rekod.</td></tr>'}</tbody>
      </table></div>`, { wide: true });
  } catch (e) {
    toast(e.message, 'error');
  }
}
