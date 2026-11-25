// Excel export: the ACD results of one day by district and locality, in one
// workbook with a dashboard sheet. ExcelJS (web/vendor/exceljs.min.js, MIT) is
// about 1 MB, so it is loaded only when an export is made.
import { ctx, currentOp, myDistrict } from '../ctx.js';
import { esc, toast, downloadFile, fmtOpDate, fmtDateTime, fmtStamp, pickerField, todayIso } from '../util.js';
import { modalHeader } from '../modal.js';
import { allowedDistricts, districtOf } from './operation.js';

const S = ctx.state;
const ALL = '__semua__';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// Colours of the Lapangan theme: ink, paper, field green, alert red, marker yellow.
const C = {
  ink: 'FF121C1B', teal: 'FF2C4A46', paper: 'FFF8F6F1', line: 'FFD9D4C8', grey: 'FF5A6664',
  green: 'FF2F7D4F', greenLight: 'FFE6F2EA', red: 'FFC2261E', redLight: 'FFFBE9E7', yellow: 'FFF2C230',
  yellowLight: 'FFFDF5D9', white: 'FFFFFFFF'
};
const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const thin = (argb = C.line) => ({ style: 'thin', color: { argb } });
const box = (argb) => ({ top: thin(argb), left: thin(argb), bottom: thin(argb), right: thin(argb) });

let loading = null;
function loadExcelJs() {
  if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
  loading = loading || new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/exceljs.min.js';
    s.onload = () => (window.ExcelJS ? resolve(window.ExcelJS) : reject(new Error('Pustaka Excel tidak dapat dimulakan.')));
    s.onerror = () => { loading = null; reject(new Error('Pustaka Excel tidak dapat dimuat turun. Semak talian internet.')); };
    document.head.append(s);
  });
  return loading;
}

// Operations on that date in that district, in the same data mode as the
// screen (demo operations only in Mod Demo).
function matchingOps(district, date) {
  return (S.ops || [])
    .filter((o) => Boolean(o.is_demo) === Boolean(S.demo) && o.op_date === date
      && (district === ALL || districtOf(o) === district))
    .sort((a, b) => districtOf(a).localeCompare(districtOf(b), 'ms') || a.locality.localeCompare(b.locality, 'ms'));
}

export function openExportDialog({ onCsv } = {}) {
  const op = currentOp();
  const dlg = ctx.openModal(`${modalHeader('Eksport Excel', 'Hasil ACD mengikut daerah dan lokaliti')}
    <div class="p-5 space-y-4 text-sm">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="block min-w-0"><span class="block text-xs font-bold text-slate-700 mb-1">Daerah</span>
          <select id="xDistrict" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold">
            ${myDistrict() ? '' : `<option value="${ALL}">Semua daerah (Perak)</option>`}
            ${allowedDistricts().map((d) => `<option ${d === districtOf(op) ? 'selected' : ''}>${esc(d)}</option>`).join('')}
          </select></label>
        <label class="block min-w-0"><span class="block text-xs font-bold text-slate-700 mb-1">Tarikh operasi</span>
          ${pickerField({ id: 'xDate', type: 'date', value: op?.op_date || todayIso(), label: 'Tarikh operasi' })}</label>
      </div>
      <div>
        <p id="xCount" class="text-xs font-bold text-slate-700 mb-1"></p>
        <ul id="xList" class="max-h-48 overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-200 text-xs"></ul>
      </div>
      <p class="text-xs text-slate-600">Fail Excel mengandungi helaian <strong>Dashboard</strong> (hasil hari tersebut), <strong>Pasukan</strong>, <strong>Rekod Lawatan</strong> dan <strong>Nota</strong>.</p>
      <p class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950">Helaian Rekod Lawatan mengandungi data peribadi (nama dan no. telefon). Simpan dan kongsi fail ini dengan selamat.</p>
      <div id="xError" class="hidden p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-900"></div>
      <button id="xGo" type="button" class="w-full bg-teal-700 hover:bg-teal-800 text-white font-extrabold py-3 rounded-xl">Muat turun Excel</button>
      <button id="xCsv" type="button" class="w-full bg-white border border-slate-300 text-slate-700 font-bold py-2.5 rounded-xl text-xs">CSV operasi semasa sahaja (format lama)</button>
    </div>`, { wide: true });

  const pick = () => matchingOps(dlg.querySelector('#xDistrict').value, dlg.querySelector('#xDate').value);
  const refresh = () => {
    const ops = pick();
    dlg.querySelector('#xCount').textContent = `${ops.length} lokaliti (operasi) akan dimasukkan${S.demo ? ' · Mod Demo' : ''}`;
    dlg.querySelector('#xList').innerHTML = ops.length
      ? ops.map((o) => `<li class="px-3 py-2 flex flex-wrap justify-between gap-x-3"><span><strong>${esc(o.locality)}</strong> · PKD ${esc(districtOf(o))}</span>
          <span class="font-mono text-slate-500">${esc(o.code)} · ${esc(o.status)}</span></li>`).join('')
      : '<li class="px-3 py-3 text-slate-500">Tiada operasi pada tarikh ini bagi daerah tersebut.</li>';
    dlg.querySelector('#xGo').disabled = !ops.length;
  };
  dlg.querySelector('#xDistrict').addEventListener('change', refresh);
  dlg.querySelector('#xDate').addEventListener('change', refresh);
  dlg.querySelector('#xDate').addEventListener('input', refresh);
  dlg.querySelector('#xCsv').addEventListener('click', () => { ctx.closeModal(); onCsv?.(); });
  dlg.querySelector('#xGo').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const err = dlg.querySelector('#xError');
    err.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Menyediakan fail…';
    try {
      const district = dlg.querySelector('#xDistrict').value;
      const date = dlg.querySelector('#xDate').value;
      const name = await exportWorkbook(district, date, pick());
      ctx.closeModal();
      toast(`${name} dimuat turun. Fail ini mengandungi data peribadi — simpan dengan selamat.`, 'warn');
    } catch (ex) {
      err.textContent = ex.network ? 'Perlu talian internet untuk eksport.' : (ex.message || String(ex));
      err.classList.remove('hidden');
      btn.disabled = false;
      btn.textContent = 'Muat turun Excel';
    }
  });
  refresh();
}

async function fetchOps(ops) {
  const out = [];
  for (let i = 0; i < ops.length; i += 4) {
    out.push(...await Promise.all(ops.slice(i, i + 4).map(async (o) => {
      const [dash, visits] = await Promise.all([
        ctx.call('get_dashboard', { p_operation_id: o.id }),
        ctx.call('list_visits', { p_operation_id: o.id })
      ]);
      return { op: dash.operation, kpi: dash.kpi, visits: visits || [] };
    })));
  }
  return out;
}

// --------------------------------------------------------------------------
// Workbook
// --------------------------------------------------------------------------
const NUM_COLS = [
  ['lokaliti', 'Premis dalam lokaliti'], ['dilawati', 'Premis dilawati'], ['liputan', 'Liputan ACD'],
  ['tidak_dilawati', 'Tidak dilawati'], ['penduduk', 'Penduduk diperiksa'], ['bergejala', 'Kes bergejala'],
  ['rujukan', 'Rujukan'], ['sampel', 'Sampel'], ['takungan', 'Takungan Aedes'], ['abate', 'Abate'],
  ['risalah', 'Risalah'], ['penguatkuasaan', 'Penguatkuasaan']
];
const SUMS = ['lokaliti', 'dilawati', 'tidak_dilawati', 'penduduk', 'bergejala', 'rujukan', 'sampel', 'takungan', 'abate', 'risalah', 'penguatkuasaan'];
const ENFORCEMENT = /Notis Seksyen|Tutup \d|Kompaun/i;

const actionsOf = (v) => String(v.field_action || '').split(';').map((a) => a.trim()).filter(Boolean);

function rowFor(d) {
  const t = d.kpi?.totals || {};
  const live = d.visits.filter((v) => !v.voided);
  const r = { daerah: districtOf(d.op), lokaliti_nama: d.op.locality, kod: d.op.code, status: d.op.status };
  for (const k of SUMS) r[k] = Number(t[k] || 0);
  r.penguatkuasaan = live.filter((v) => actionsOf(v).some((a) => ENFORCEMENT.test(a))).length;
  return r;
}

function sumRows(rows) {
  const s = {};
  for (const k of SUMS) s[k] = rows.reduce((n, r) => n + r[k], 0);
  return s;
}
const coverage = (r) => (r.lokaliti > 0 ? r.dilawati / r.lokaliti : null);

// Visit times as Malaysian wall-clock time in Excel (Excel has no time zones).
function myTime(iso) {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t + 8 * 3600 * 1000);
}

async function exportWorkbook(district, date, ops) {
  if (!ops.length) throw new Error('Tiada operasi untuk dieksport.');
  const [ExcelJS, data] = await Promise.all([loadExcelJs(), fetchOps(ops)]);
  const scope = district === ALL ? 'Semua daerah, Negeri Perak' : `PKD ${district}, Negeri Perak`;
  const stamp = fmtStamp();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'NADI Muallim e-ACD';
  wb.created = new Date();

  dashboardSheet(wb, { scope, date, stamp, data, district });
  teamsSheet(wb, data);
  visitsSheet(wb, data);
  notesSheet(wb, { scope, date, stamp, data });

  const buf = await wb.xlsx.writeBuffer();
  const [y, m, dd] = date.split('-');
  const where = district === ALL ? 'Perak_semua_daerah' : `PKD_${district.replace(/[^A-Za-z0-9]+/g, '_')}`;
  const name = `Hasil_ACD_${where}_${dd}-${m}-${y}.xlsx`;
  downloadFile(name, buf, XLSX);
  return name;
}

function dashboardSheet(wb, { scope, date, stamp, data, district }) {
  const ws = wb.addWorksheet('Dashboard', {
    properties: { tabColor: { argb: C.green } },
    views: [{ showGridLines: false }],
    pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
  });
  ws.columns = [18, 30, 22, 12, ...NUM_COLS.map(([k]) => (k === 'penguatkuasaan' ? 16 : 12))].map((width) => ({ width }));
  const last = 'P';

  const band = (row, text, { size = 11, bold = false, color = C.white, bg = C.ink, height = 22, italic = false } = {}) => {
    ws.mergeCells(`A${row}:${last}${row}`);
    const c = ws.getCell(`A${row}`);
    c.value = text;
    c.font = { size, bold, italic, color: { argb: color } };
    c.fill = fill(bg);
    c.alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
    ws.getRow(row).height = height;
  };
  band(1, 'DASHBOARD HASIL ACD DENGGI', { size: 18, bold: true, height: 34 });
  band(2, scope, { size: 12, bold: true, bg: C.teal, height: 22 });
  band(3, `Tarikh operasi: ${fmtOpDate(date)}   ·   Dijana: ${stamp}   ·   ${S.demo ? 'DATA DEMO / LATIHAN' : 'Data operasi sebenar'}   ·   Pengiraan CALC_V1`,
    { size: 10, color: C.grey, bg: C.paper, height: 20 });

  // Rows grouped by district, with a subtotal for each when more than one.
  const rows = data.map(rowFor).sort((a, b) => a.daerah.localeCompare(b.daerah, 'ms') || a.lokaliti_nama.localeCompare(b.lokaliti_nama, 'ms'));
  const total = sumRows(rows);
  const districts = [...new Set(rows.map((r) => r.daerah))];

  // KPI tiles (rows 5-7)
  ws.getRow(4).height = 8;
  ws.getRow(5).height = 18;
  ws.getRow(6).height = 34;
  ws.getRow(7).height = 18;
  const tile = (from, to, label, value, sub, { color = C.ink, numFmt = '0', bg = C.white } = {}) => {
    const cells = [];
    [5, 6, 7].forEach((r) => {
      ws.mergeCells(`${from}${r}:${to}${r}`);
      cells.push(ws.getCell(`${from}${r}`));
    });
    const [l, v, s] = cells;
    l.value = label.toUpperCase();
    l.font = { size: 9, bold: true, color: { argb: C.grey } };
    v.value = value;
    v.numFmt = numFmt;
    v.font = { size: 22, bold: true, color: { argb: color } };
    s.value = sub;
    s.font = { size: 9, color: { argb: C.grey } };
    cells.forEach((c) => { c.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 }; });
    // border round the whole tile, on every cell of the merged block
    const span = (letter) => letter.charCodeAt(0);
    for (let col = span(from); col <= span(to); col += 1) {
      for (const r of [5, 6, 7]) {
        const c = ws.getCell(`${String.fromCharCode(col)}${r}`);
        c.fill = fill(bg);
        const b = {};
        if (r === 5) b.top = thin();
        if (r === 7) b.bottom = thin();
        if (col === span(from)) b.left = thin();
        if (col === span(to)) b.right = thin();
        c.border = b;
      }
    }
  };
  const cov = coverage(total);
  tile('A', 'B', 'Pencapaian ACD (liputan)', cov, `${total.dilawati} daripada ${total.lokaliti} premis dilawati`,
    { numFmt: '0%', color: C.green, bg: C.greenLight });
  tile('C', 'D', 'Lokaliti', rows.length, district === ALL ? `${districts.length} daerah` : 'operasi pada tarikh ini');
  tile('E', 'F', 'Premis dalam lokaliti', total.lokaliti, `${total.tidak_dilawati} tidak dilawati`);
  tile('G', 'H', 'Penduduk diperiksa', total.penduduk, 'orang');
  tile('I', 'J', 'Kes bergejala', total.bergejala, `${total.rujukan} dirujuk · ${total.sampel} sampel`,
    { color: total.bergejala ? C.red : C.ink, bg: total.bergejala ? C.redLight : C.white });
  tile('K', 'L', 'Takungan Aedes', total.takungan, `${total.abate} abate · ${total.risalah} risalah`);
  tile('M', 'N', 'Penguatkuasaan', total.penguatkuasaan, 'lawatan dengan notis / tutup');
  tile('O', 'P', 'Lawatan direkod', data.reduce((n, d) => n + d.visits.filter((v) => !v.voided).length, 0), 'termasuk lawatan semula');

  // Results by locality
  ws.getRow(8).height = 10;
  ws.mergeCells(`A9:${last}9`);
  const h9 = ws.getCell('A9');
  h9.value = 'HASIL MENGIKUT LOKALITI';
  h9.font = { size: 12, bold: true, color: { argb: C.ink } };
  h9.border = { bottom: thin(C.ink) };
  const head = ws.getRow(10);
  head.values = ['Daerah', 'Lokaliti', 'ID Operasi', 'Status', ...NUM_COLS.map(([, label]) => label)];
  head.height = 32;
  head.eachCell((c) => {
    c.font = { bold: true, size: 10, color: { argb: C.white } };
    c.fill = fill(C.ink);
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    c.border = box(C.ink);
  });

  let r = 11;
  const dataRows = [];
  const put = (vals, { bold = false, bg = null } = {}) => {
    const row = ws.getRow(r);
    const cov2 = coverage(vals);
    row.values = [vals.daerah, vals.lokaliti_nama, vals.kod, vals.status,
      vals.lokaliti, vals.dilawati, cov2, vals.tidak_dilawati, vals.penduduk, vals.bergejala,
      vals.rujukan, vals.sampel, vals.takungan, vals.abate, vals.risalah, vals.penguatkuasaan];
    row.eachCell({ includeEmpty: true }, (c, col) => {
      c.border = box();
      c.font = { bold, size: 10, color: { argb: C.ink } };
      if (bg) c.fill = fill(bg);
      if (col >= 5) c.alignment = { horizontal: 'center', vertical: 'middle' };
      else c.alignment = { vertical: 'middle', wrapText: col === 2 };
    });
    row.getCell(7).numFmt = '0%';
    r += 1;
  };
  for (const d of districts) {
    const mine = rows.filter((x) => x.daerah === d);
    for (const x of mine) {
      dataRows.push(r);
      put(x);
    }
    if (districts.length > 1) put({ ...sumRows(mine), daerah: d, lokaliti_nama: `Jumlah PKD ${d}`, kod: `${mine.length} lokaliti`, status: '' }, { bold: true, bg: C.greenLight });
  }
  put({ ...total, daerah: district === ALL ? 'Perak' : district,
    lokaliti_nama: district === ALL ? 'JUMLAH SEMUA DAERAH' : `JUMLAH PKD ${district.toUpperCase()}`,
    kod: `${rows.length} lokaliti`, status: '' }, { bold: true, bg: C.yellowLight });
  const lastRow = r - 1;

  // Coverage as a bar; symptomatic cases in red.
  ws.addConditionalFormatting({
    ref: `G11:G${lastRow}`,
    rules: [{ type: 'dataBar', priority: 1, minLength: 0, maxLength: 100, showValue: true, gradient: false,
      cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 1 }], color: { argb: 'FF7DBF94' } }]
  });
  ws.addConditionalFormatting({
    ref: `J11:J${lastRow}`,
    rules: [{ type: 'cellIs', priority: 2, operator: 'greaterThan', formulae: ['0'],
      style: { font: { bold: true, color: { argb: C.red } } } }]
  });

  // Field actions recorded that day
  r += 1;
  ws.mergeCells(`A${r}:D${r}`);
  const hA = ws.getCell(`A${r}`);
  hA.value = 'TINDAKAN LAPANGAN (bilangan lawatan)';
  hA.font = { size: 12, bold: true, color: { argb: C.ink } };
  hA.border = { bottom: thin(C.ink) };
  r += 1;
  const counts = new Map();
  for (const d of data) {
    for (const v of d.visits.filter((x) => !x.voided)) {
      for (const a of actionsOf(v)) counts.set(a, (counts.get(a) || 0) + 1);
    }
  }
  // Every action offered on the form (zero included), then any older labels found in the records.
  const order = [...(S.ref?.field_actions || [])];
  const names = [...order, ...[...counts.keys()].filter((a) => !order.includes(a)).sort()];
  for (const a of names) {
    ws.mergeCells(`A${r}:C${r}`);
    const name = ws.getCell(`A${r}`);
    const n = ws.getCell(`D${r}`);
    name.value = a;
    n.value = counts.get(a) || 0;
    name.font = { size: 10, color: { argb: C.ink }, bold: ENFORCEMENT.test(a) };
    n.font = { size: 10, bold: true, color: { argb: C.ink } };
    n.alignment = { horizontal: 'center' };
    ['A', 'B', 'C', 'D'].forEach((col) => { ws.getCell(`${col}${r}`).border = { bottom: thin() }; });
    r += 1;
  }

  r += 1;
  ws.mergeCells(`A${r}:${last}${r}`);
  const note = ws.getCell(`A${r}`);
  note.value = 'Angka bagi setiap lokaliti dikira oleh pelayan (CALC_V1), sama seperti dashboard app. Jumlah daerah ialah hasil tambah lokaliti; '
    + 'liputan = premis dilawati ÷ premis dalam lokaliti. Penguatkuasaan = lawatan dengan Notis Seksyen atau Tutup.';
  note.font = { size: 9, italic: true, color: { argb: C.grey } };
  note.alignment = { wrapText: true, vertical: 'top' };
  ws.getRow(r).height = 30;
  return dataRows;
}

function header(ws, labels, widths, bg = C.ink) {
  ws.columns = widths.map((width) => ({ width }));
  const row = ws.getRow(1);
  row.values = labels;
  row.height = 30;
  row.eachCell((c) => {
    c.font = { bold: true, size: 10, color: { argb: C.white } };
    c.fill = fill(bg);
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: labels.length } };
}

function teamsSheet(wb, data) {
  const ws = wb.addWorksheet('Pasukan', { properties: { tabColor: { argb: C.teal } } });
  const keys = ['lokaliti', 'dilawati', 'liputan', 'berkunci', 'kosong', 'enggan', 'belum', 'penduduk', 'bergejala', 'rujukan', 'sampel', 'takungan', 'abate', 'risalah'];
  header(ws, ['Daerah', 'Lokaliti', 'ID Operasi', 'Pasukan', 'Premis', 'Dilawati', 'Liputan', 'Berkunci', 'Kosong', 'Enggan', 'Belum',
    'Penduduk diperiksa', 'Bergejala', 'Rujukan', 'Sampel', 'Takungan', 'Abate', 'Risalah'],
  [16, 28, 22, 9, ...keys.map(() => 11)]);
  let r = 2;
  const sorted = [...data].sort((a, b) => districtOf(a.op).localeCompare(districtOf(b.op), 'ms') || a.op.locality.localeCompare(b.op.locality, 'ms'));
  for (const d of sorted) {
    for (const t of d.kpi?.teams || []) {
      const row = ws.getRow(r);
      row.values = [districtOf(d.op), d.op.locality, d.op.code, t.team,
        ...keys.map((k) => (k === 'liputan' ? (t.lokaliti > 0 ? t.dilawati / t.lokaliti : null) : Number(t[k] || 0)))];
      row.getCell(7).numFmt = '0%';
      row.eachCell({ includeEmpty: true }, (c, col) => { if (col >= 4) c.alignment = { horizontal: 'center' }; });
      r += 1;
    }
  }
  if (r > 2) {
    ws.addConditionalFormatting({
      ref: `G2:G${r - 1}`,
      rules: [{ type: 'dataBar', priority: 1, minLength: 0, maxLength: 100, showValue: true, gradient: false,
        cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 1 }], color: { argb: 'FF7DBF94' } }]
    });
  }
}

function visitsSheet(wb, data) {
  const ws = wb.addWorksheet('Rekod Lawatan', { properties: { tabColor: { argb: C.yellow } } });
  header(ws, ['Daerah', 'Lokaliti', 'ID Operasi', 'Bil', 'Masa', 'Kod Premis', 'Alamat', 'Pasukan', 'Kod Status', 'Jenis', 'Penghuni',
    'Ketua Rumah', 'No. Telefon', 'Bergejala', 'Gejala', 'Tanda Amaran', 'Dirujuk', 'Sampel', 'Takungan', 'Abate', 'Risalah',
    'Tindakan Lapangan', 'Latitud', 'Longitud', 'Ketepatan (m)', 'Sumber Lokasi', 'Notis', 'Direkod Oleh', 'Dibatalkan'],
  [16, 24, 20, 6, 17, 16, 30, 9, 10, 11, 10, 22, 15, 11, 30, 26, 9, 9, 10, 8, 9, 40, 11, 11, 11, 13, 18, 20, 24]);
  let r = 2;
  const sorted = [...data].sort((a, b) => districtOf(a.op).localeCompare(districtOf(b.op), 'ms') || a.op.locality.localeCompare(b.op.locality, 'ms'));
  for (const d of sorted) {
    for (const v of d.visits) {
      const row = ws.getRow(r);
      row.values = [districtOf(d.op), d.op.locality, d.op.code, v.bil, myTime(v.recorded_at), v.premise_code, v.address, v.team,
        v.status_code, v.visit_type, v.occupants_screened, v.head_name || '', v.head_phone || '', v.symptomatic_count,
        (v.symptoms || []).join('; '), (v.warning_signs || []).join('; '), v.referred_count, v.sample_count,
        v.breeding ? 'Ya' : 'Tidak', v.abate ? 'Ya' : 'Tidak', v.pamphlet ? 'Ya' : 'Tidak', v.field_action || '',
        v.latitude ?? '', v.longitude ?? '', v.accuracy_m ?? '', v.location_source || '', v.notice_code || '',
        v.recorded_by_name || '', v.voided ? `Ya: ${v.void_reason || ''}` : ''];
      row.getCell(5).numFmt = 'dd/mm/yyyy hh:mm';
      row.getCell(13).numFmt = '@';
      if (v.voided) row.font = { color: { argb: C.grey }, strike: true };
      r += 1;
    }
  }
}

function notesSheet(wb, { scope, date, stamp, data }) {
  const ws = wb.addWorksheet('Nota', { properties: { tabColor: { argb: C.grey } } });
  ws.columns = [{ width: 28 }, { width: 90 }];
  const lines = [
    ['Laporan', 'Hasil ACD Denggi'],
    ['Skop', scope],
    ['Tarikh operasi', fmtOpDate(date)],
    ['Dijana', stamp],
    ['Data', S.demo ? 'DEMO / LATIHAN (bukan data operasi sebenar)' : 'Data operasi sebenar'],
    ['Pengiraan', 'CALC_V1: setiap angka dikira oleh pelayan daripada rekod premis, sama seperti dashboard app.'],
    ['Liputan', 'Premis dilawati ÷ premis dalam lokaliti. Jumlah daerah ialah hasil tambah lokaliti.'],
    ['Penguatkuasaan', 'Bilangan lawatan yang merekod Notis Seksyen atau Tutup sebagai tindakan lapangan.'],
    ['Masa', 'Waktu Malaysia (DD/MM/YYYY).'],
    ['Data peribadi', 'Helaian Rekod Lawatan mengandungi nama dan nombor telefon. Simpan dan kongsi dengan selamat.'],
    ['', ''],
    ['Operasi dalam fail ini', '']
  ];
  lines.forEach(([a, b], i) => {
    const row = ws.getRow(i + 1);
    row.values = [a, b];
    row.getCell(1).font = { bold: true };
    row.getCell(2).alignment = { wrapText: true, vertical: 'top' };
  });
  let r = lines.length + 1;
  for (const d of data) {
    ws.getRow(r).values = [d.op.code, `${d.op.locality} · PKD ${districtOf(d.op)} · ${d.op.status} · data setakat ${fmtDateTime(d.kpi?.generated_at)}`];
    r += 1;
  }
}
