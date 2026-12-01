// Tab 1: real-time dashboard, alerts, charts, results table, reports.
import { ctx, kpi, currentOp } from '../ctx.js';
import { $, esc, toast, copyText, downloadFile, csvCell, fmtOpDate, fmtDateTime, statusBadge, fmtClock, fmtStamp, STATUS, mapUrl } from '../util.js';
import { modalHeader } from '../modal.js';
import { openExportDialog } from './excel.js';

const S = ctx.state;
let teamChart = null;
let statusChart = null;

export function init() {
  // The same report can be shared or copied from the top of the dashboard, and
  // copied from the results table.
  $('#btnShareWhatsapp').addEventListener('click', shareWhatsapp);
  $('#btnCopyWhatsappTop').addEventListener('click', copyWhatsapp);
  $('#btnCopyWhatsapp').addEventListener('click', copyWhatsapp);
  $('#btnExportExcel').addEventListener('click', () => openExportDialog({ onCsv: exportCsv }));
  $('#btnPrintReport').addEventListener('click', () => window.print());
  $('#briefInWa').addEventListener('change', (e) => {
    try { localStorage.setItem(BRIEF_KEY, e.target.checked ? '1' : '0'); } catch (_) { /* ignore */ }
  });
  const mapCard = $('#mapCard');
  mapCard.open = mapOpenByDefault();
  mapCard.addEventListener('toggle', () => {
    try { localStorage.setItem(MAP_KEY, mapCard.open ? '1' : '0'); } catch (_) { /* ignore */ }
    if (mapCard.open) drawMap();
  });
  $('#btnMapFit').addEventListener('click', () => {
    mapUserMoved = false;
    drawMap({ refit: true });
  });
  $('#alertsBox').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-ack]');
    if (!btn) return;
    btn.disabled = true;
    try {
      await ctx.call('ack_alert', { p_alert_id: btn.dataset.ack });
      toast('Amaran diakui.');
      ctx.refresh();
    } catch (err) {
      btn.disabled = false;
      toast(err.message, 'error');
    }
  });
}

// Score card: soft-coloured title band, large number with its unit on the
// right, and a short explanation underneath. Class names are written out in
// full so Tailwind keeps them in the compiled CSS.
const TONES = {
  slate: { box: 'border-slate-200', head: 'bg-slate-100 text-slate-800 border-slate-200', num: 'text-slate-900', unit: 'text-slate-400', sub: 'text-slate-500' },
  emerald: { box: 'border-emerald-200', head: 'bg-emerald-50 text-emerald-900 border-emerald-200', num: 'text-emerald-700', unit: 'text-emerald-600', sub: 'text-emerald-700' },
  amber: { box: 'border-amber-200', head: 'bg-amber-50 text-amber-950 border-amber-200', num: 'text-amber-700', unit: 'text-amber-700', sub: 'text-amber-800' },
  blue: { box: 'border-blue-200', head: 'bg-blue-50 text-blue-950 border-blue-200', num: 'text-blue-700', unit: 'text-blue-600', sub: 'text-blue-800' },
  rose: { box: 'border-rose-200', head: 'bg-rose-50 text-rose-950 border-rose-200', num: 'text-rose-600', unit: 'text-rose-600', sub: 'text-rose-800' },
  purple: { box: 'border-purple-200', head: 'bg-purple-50 text-purple-950 border-purple-200', num: 'text-purple-700', unit: 'text-purple-600', sub: 'text-purple-800' },
  teal: { box: 'border-teal-200', head: 'bg-teal-50 text-teal-900 border-teal-200', num: 'text-teal-800', unit: 'text-slate-400', sub: 'text-slate-500' },
  sky: { box: 'border-sky-200', head: 'bg-sky-50 text-sky-950 border-sky-200', num: 'text-sky-800', unit: 'text-slate-500', sub: 'text-slate-500' }
};

// `aside` is trusted HTML built here (values passed through esc()).
function card(label, value, { unit = '', aside = '', sub = '', tone = 'slate' } = {}) {
  const c = TONES[tone] || TONES.slate;
  const right = aside || (unit ? `<span class="ml-auto text-right text-sm sm:text-base font-medium ${c.unit}">${esc(unit)}</span>` : '');
  return `<div class="score-card h-full flex flex-col bg-white rounded-2xl border ${c.box} shadow-sm overflow-hidden" data-tone="${esc(tone)}">
    <div class="score-head min-h-12 px-4 py-2 flex items-center border-b ${c.head}">
      <p class="text-xs sm:text-[13px] font-extrabold uppercase tracking-wide leading-tight">${esc(label)}</p>
    </div>
    <div class="flex-1 px-4 pt-3 pb-4">
      <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span class="score-num text-4xl lg:text-5xl font-extrabold tracking-tight leading-none ${c.num}">${esc(value)}</span>
        ${right}
      </div>
      ${sub ? `<p class="mt-2.5 text-xs sm:text-sm leading-snug ${c.sub}">${sub}</p>` : ''}
    </div>
  </div>`;
}

// Secondary figure: beside the number on wide screens (as in the reference
// design); on narrower cards it takes its own line instead of wrapping right.
const asideText = (text, cls) => `<span class="basis-full lg:basis-auto lg:ml-auto lg:text-right text-sm sm:text-base ${cls}">${esc(text)}</span>`;

export function render() {
  const k = kpi();
  const op = currentOp();
  if (!k || !op) return;
  const t = k.totals || {};
  const q = k.qr || {};
  const tk = k.tasks || {};
  $('#dashTitle').textContent = `Ringkasan Operasi · ${op.locality}`;

  const alerts = S.dash?.alerts || [];
  const box = $('#alertsBox');
  box.classList.toggle('hidden', alerts.length === 0);
  box.innerHTML = alerts.map((a) => `
    <div class="alert-card p-3 rounded-2xl bg-rose-600 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-lg">
      <div class="text-xs"><strong class="uppercase tracking-wide">${a.kind === 'P1_QR' ? 'Respons QR — tanda amaran' : 'Tanda amaran dikesan petugas'}</strong><br>${esc(a.message)}
      <span class="opacity-80">· ${esc(fmtDateTime(a.created_at))}</span></div>
      <button type="button" data-ack="${esc(a.id)}" class="shrink-0 bg-white text-rose-700 font-extrabold text-xs px-3 py-1.5 rounded-lg">Akui</button>
    </div>`).join('');

  $('#metricCards').innerHTML = [
    card('Premis didaftar', t.premis_unik ?? 0, {
      unit: 'premis', tone: 'teal',
      sub: t.perlu_semakan ? `<span class="font-bold text-amber-700">${esc(t.perlu_semakan)} perlu semakan pendua</span>` : ''
    }),
    card('Lawatan fizikal', t.lawatan_fizikal ?? 0, {
      aside: asideText(`${t.lawatan_semula || 0} lawatan semula`, 'font-medium text-slate-500'), tone: 'sky'
    }),
    card('Respons QR', q.premis_respons ?? 0, {
      aside: asideText(`${q.respons || 0} borang dihantar`, 'font-medium text-slate-500'),
      sub: `${esc(q.notis_aktif || 0)}\u00a0notis QR aktif`, tone: 'purple'
    }),
    card('Tugasan susulan', tk.aktif ?? 0, {
      aside: asideText(`${(tk.segera || 0) + (tk.gejala || 0)} segera/gejala`, 'font-bold text-rose-600'), tone: 'rose'
    })
  ].join('');

  const pct = t.liputan_pct ?? 0;
  $('#kpiPercent').textContent = t.lokaliti ? `${pct}%` : '-';
  $('#kpiRatio').textContent = `(${t.dilawati || 0} / ${t.lokaliti || 0} premis)`;
  $('#kpiBar').style.width = `${Math.min(100, pct)}%`;
  $('#kpiBar').className = `${pct >= 80 ? 'bg-emerald-400' : 'bg-amber-400'} h-full rounded-full transition-all duration-500`;
  const badge = $('#kpiTargetBadge');
  badge.textContent = !t.lokaliti ? 'Sasaran ≥ 80%' : pct >= 80 ? 'Capai sasaran (≥80%)' : 'Sedang berjalan (<80%)';
  badge.className = `shrink-0 whitespace-nowrap text-[11px] font-bold px-2.5 py-0.5 rounded-full ${pct >= 80 ? 'bg-emerald-400 text-slate-950' : 'bg-amber-400 text-slate-950'}`;
  $('#kpiTeams').textContent = `${t.pasukan_aktif || 0}/${k.team_count} pasukan`;

  $('#kpiCards').innerHTML = [
    card('Premis dalam lokaliti', t.lokaliti ?? 0, {
      unit: 'premis', tone: 'slate',
      sub: t.lot_kosong ? `Sasaran operasi · tanpa ${esc(t.lot_kosong)}\u00a0lot\u00a0kosong` : 'Sasaran keseluruhan operasi'
    }),
    card('Premis dilawati', t.dilawati ?? 0, { unit: 'premis', tone: 'emerald', sub: 'Berjaya diperiksa petugas' }),
    card('Tidak dilawati', t.tidak_dilawati ?? 0, {
      unit: 'premis', tone: 'amber',
      sub: `${esc(t.berkunci || 0)}\u00a0berkunci · ${esc(t.kosong || 0)}\u00a0kosong · ${esc(t.enggan || 0)}\u00a0enggan${t.belum ? ` · ${esc(t.belum)}\u00a0belum` : ''}`
    }),
    card('Penduduk diperiksa', t.penduduk ?? 0, { unit: 'orang', tone: 'blue', sub: 'Jumlah disaring gejala ACD' }),
    card('Kes bergejala dikesan', t.bergejala ?? 0, { unit: 'orang', tone: 'rose', sub: 'Demam / tanda klinikal denggi' }),
    card('Rujukan & sampel', t.rujukan || 0, {
      tone: 'purple', sub: 'Dirujuk ke KK / Hospital',
      aside: `<span class="text-sm sm:text-base font-medium text-purple-600">rujukan</span>`
        + `<span class="lg:ml-auto shrink-0 whitespace-nowrap rounded-full bg-purple-100 text-purple-800 text-xs sm:text-sm font-extrabold px-3 py-1">${esc(t.sampel || 0)} sampel</span>`
    })
  ].join('');

  $('#envCards').innerHTML = [
    ['Takungan berpotensi Aedes', t.takungan, 'bg-rose-50/60 border-rose-200 text-rose-800'],
    ['Tindakan Abate diberi', t.abate, 'bg-teal-50/60 border-teal-200 text-teal-800'],
    ['Risalah kesihatan diedar', t.risalah, 'bg-indigo-50/60 border-indigo-200 text-indigo-800']
  ].map(([l, v, c]) => `<div class="p-3 rounded-xl border flex items-center justify-between ${c}"><span class="text-xs font-bold">${l}</span><span class="text-xl font-extrabold">${v || 0}</span></div>`).join('');

  renderBrief();
  drawMap();
  renderCharts(k);
  renderTable(k);
  renderSymptomatic();
}

// ---------------------------------------------------------------------------
// Tactical brief: three recommendations from the operation figures. Fixed
// rules, each with a weight; the three heaviest are shown (stable order on ties).
// ---------------------------------------------------------------------------
const COVERAGE_TARGET = 80; // %, the same target as the coverage badge above
const BRIEF_KEY = 'nadimu:brief-wa';
const BRIEF_CLS = {
  crit: 'bg-rose-50 border-rose-200 text-rose-950',
  warn: 'bg-amber-50 border-amber-200 text-amber-950',
  ok: 'bg-emerald-50 border-emerald-200 text-emerald-950'
};
const BRIEF_NUM = { crit: 'bg-rose-600 text-white', warn: 'bg-amber-500 text-slate-950', ok: 'bg-emerald-600 text-white' };

function briefInWa() {
  try { return localStorage.getItem(BRIEF_KEY) !== '0'; } catch (_) { return true; }
}

export function briefItems() {
  const k = kpi();
  const op = currentOp();
  if (!k || !op) return [];
  const t = k.totals || {};
  const tk = k.tasks || {};
  const items = [];
  const add = (weight, level, text) => items.push({ weight, level, text });

  if (tk.segera > 0) {
    add(100, 'crit', `${tk.segera} tugasan P1 (tanda amaran) masih terbuka — hubungi isi rumah sekarang dan pastikan rujukan segera ke Jabatan Kecemasan.`);
  }
  if (tk.gejala > 0) {
    add(90, 'crit', `${tk.gejala} premis bergejala (P2) belum selesai — pastikan pemeriksaan dan ujian denggi di klinik kesihatan hari ini.`);
  }
  const overdue = (S.tasks || []).filter((x) => x.is_open && x.overdue).length;
  if (overdue > 0) {
    add(85, 'warn', `${overdue} rumah melebihi ambang ${op.unresponded_hours || 24} jam tanpa respons QR — jadualkan lawatan semula (cuba waktu petang atau hujung minggu).`);
  }
  if (t.lokaliti > 0) {
    const pct = t.liputan_pct ?? 0;
    if (pct < COVERAGE_TARGET) {
      const need = Math.max(0, Math.ceil((t.lokaliti * COVERAGE_TARGET) / 100) - (t.dilawati || 0));
      const low = (k.teams || []).filter((x) => x.lokaliti > 0)
        .sort((a, b) => (a.liputan_pct ?? 0) - (b.liputan_pct ?? 0) || a.team - b.team)[0];
      add(80, 'warn', `Liputan ${pct}% (sasaran ${COVERAGE_TARGET}%): ${need} premis lagi perlu dilawati${low ? ` — utamakan Pasukan ${low.team} (${low.liputan_pct ?? 0}%)` : ''}.`);
    } else {
      add(20, 'ok', `Liputan ${pct}% mencapai sasaran ${COVERAGE_TARGET}% — teruskan susulan rumah berkunci untuk liputan penuh.`);
    }
  }
  // QR answers from houses that are still locked (Kod 2, never screened).
  const byPremise = new Map((S.tasks || []).map((x) => [x.premise_id, x]));
  const locked = (S.premises || []).filter((p) => !p.ever_visited && p.latest_status === '2');
  if (locked.length) {
    const answered = locked.filter((p) => (byPremise.get(p.id)?.response_count || 0) > 0).length;
    const noNotice = locked.filter((p) => !p.notice && !((byPremise.get(p.id)?.response_count || 0) > 0)).length;
    const rate = Math.round((100 * answered) / locked.length);
    if (noNotice > 0) {
      add(75, 'warn', `${noNotice} rumah berkunci belum diberi notis QR — jana dan tinggalkan kad QR (Cetak Kad QR A4).`);
    } else if (rate < 50) {
      add(70, 'warn', `Respons QR rumah berkunci ${rate}% (${answered}/${locked.length}) — kongsi pautan melalui WhatsApp ketua komuniti dan buat lawatan semula.`);
    } else {
      add(30, 'ok', `Respons QR rumah berkunci ${rate}% (${answered}/${locked.length}) — semak setiap respons dalam tab Susulan.`);
    }
  }
  if (t.takungan > 0) {
    add(65 + Math.min(t.takungan, 10), 'warn', `${t.takungan} premis ada takungan/pembiakan Aedes — pastikan dimusnahkan hari ini; pertimbangkan notis penguatkuasaan dan maklumkan unit kawalan vektor.`);
  } else if (t.dilawati > 0) {
    add(15, 'ok', 'Tiada takungan Aedes direkodkan setakat ini — teruskan pemeriksaan Bahagian C di setiap premis.');
  }
  if (!tk.segera && !tk.gejala && !t.bergejala) {
    add(10, 'ok', 'Tiada kes bergejala terbuka — teruskan pendidikan kesihatan dan pemantauan gejala penduduk.');
  }
  if (!items.length) add(0, 'ok', 'Belum ada data lawatan — mulakan rekod lawatan untuk menjana syor.');
  return items.sort((a, b) => b.weight - a.weight).slice(0, 3);
}

function renderBrief() {
  $('#briefInWa').checked = briefInWa();
  $('#briefList').innerHTML = briefItems().map((x, i) => `
    <li class="flex items-start gap-3 p-3 rounded-xl border ${BRIEF_CLS[x.level]}" data-level="${x.level}">
      <span class="shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-xs font-extrabold ${BRIEF_NUM[x.level]}">${i + 1}</span>
      <span class="min-w-0 text-xs sm:text-sm leading-snug">${esc(x.text)}</span>
    </li>`).join('');
}

// ---------------------------------------------------------------------------
// Live operation map. Leaflet (web/vendor/leaflet, BSD-2-Clause) is loaded the
// first time the card is opened. Markers are kept per premise and updated in
// place, so a live refresh does not close a popup that is being read.
// ---------------------------------------------------------------------------
const MAP_KEY = 'nadimu:map-open';
const MAP_TONES = {
  red: { color: '#dc2626', label: 'P1 / bergejala' },
  orange: { color: '#ea580c', label: 'Pembiakan Aedes' },
  amber: { color: '#f59e0b', label: 'Berkunci / menunggu susulan QR' },
  green: { color: '#059669', label: 'Dilawati & bersih' },
  grey: { color: '#78716c', label: 'Lain-lain (kosong / lot kosong)' }
};
const P_TIER = { 'Segera': 'P1', 'Perlu semakan gejala': 'P2', 'Perlu pengesahan': 'P3', 'Susulan belum respons': 'P4', 'Tiada gejala dilaporkan': 'P5' };
let leafletLoading = null;
let map = null;
let markerLayer = null;
const markers = new Map();
let assemblyMarker = null;
let mapOpId = null;
let mapUserMoved = false;

function mapOpenByDefault() {
  try {
    const saved = localStorage.getItem(MAP_KEY);
    if (saved !== null) return saved === '1';
  } catch (_) { /* ignore */ }
  return window.innerWidth >= 1024;
}

function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  leafletLoading = leafletLoading || new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'vendor/leaflet/leaflet.css';
    document.head.append(css);
    const s = document.createElement('script');
    s.src = 'vendor/leaflet/leaflet.js';
    s.onload = () => (window.L ? resolve(window.L) : reject(new Error('Pustaka peta tidak dapat dimulakan.')));
    s.onerror = () => { leafletLoading = null; reject(new Error('Pustaka peta tidak dapat dimuat turun. Semak talian internet.')); };
    document.head.append(s);
  });
  return leafletLoading;
}

// Colour of a premise: red (warning sign / symptomatic / P1-P2), orange (Aedes
// breeding found), amber (locked or refused and not yet screened, or waiting
// for a QR follow-up), green (visited, nothing found), grey (other).
export function mapPoints() {
  const tasks = new Map((S.tasks || []).map((t) => [t.premise_id, t]));
  const breeding = new Set();
  const warned = new Set();
  for (const v of S.visits || []) {
    if (v.voided) continue;
    if (v.breeding) { breeding.add(v.premise_id); breeding.add(v.premise_code); }
    if ((v.warning_signs || []).length) { warned.add(v.premise_id); warned.add(v.premise_code); }
  }
  const has = (set, p) => set.has(p.id) || set.has(p.code);
  return (S.premises || [])
    .filter((p) => typeof p.latitude === 'number' && typeof p.longitude === 'number')
    .map((p) => {
      const task = tasks.get(p.id);
      const prio = task?.priority || p.task?.priority || null;
      let tone = 'grey';
      if (prio === 'Segera' || prio === 'Perlu semakan gejala' || p.max_symptomatic > 0 || has(warned, p)) tone = 'red';
      else if (has(breeding, p)) tone = 'orange';
      else if ((!p.ever_visited && ['2', '4'].includes(p.latest_status))
        || (task?.is_open && ['Perlu pengesahan', 'Susulan belum respons'].includes(prio))) tone = 'amber';
      else if (p.ever_visited) tone = 'green';
      return { p, tone, prio, taskOpen: task ? task.is_open : null };
    });
}

// PDPA: code, visit status and priority only — no names, telephone numbers or addresses.
function popupHtml({ p, prio, taskOpen }) {
  const status = p.latest_status ? `${p.latest_status} - ${STATUS[p.latest_status]?.label || ''}` : 'Belum dilawati';
  const tier = prio ? `${P_TIER[prio] || '-'} · ${prio}${taskOpen === false ? ' (ditutup)' : ''}` : 'Tiada tugasan susulan';
  return `<div class="map-pop">
    <div class="map-pop-code">${esc(p.code)}</div>
    <div><strong>Status:</strong> ${esc(status)}</div>
    <div><strong>Keutamaan:</strong> ${esc(tier)}</div>
    <a class="map-pop-btn" href="${esc(mapUrl(p.latitude, p.longitude))}" target="_blank" rel="noopener noreferrer">Buka di Google Maps</a>
  </div>`;
}

function renderLegend(points) {
  const count = (tone) => points.filter((x) => x.tone === tone).length;
  $('#mapLegend').innerHTML = Object.entries(MAP_TONES)
    .filter(([tone]) => tone !== 'grey' || count('grey') > 0)
    .map(([tone, t]) => `<span class="inline-flex items-center gap-1.5"><span class="map-dot map-dot-${tone}"></span>${esc(t.label)} <strong>${count(tone)}</strong></span>`)
    .join('');
}

// The map never stops the rest of the dashboard: its errors are only logged.
function drawMap(opts) {
  renderMap(opts).catch((e) => console.warn('Peta operasi:', e));
}

async function renderMap({ refit = false } = {}) {
  const points = mapPoints();
  const total = (S.premises || []).length;
  $('#mapSummary').textContent = `${points.length} daripada ${total} premis berkoordinat GPS · dikemas kini secara langsung`;
  renderLegend(points);
  const empty = $('#mapEmpty');
  if (!points.length) {
    empty.textContent = total
      ? 'Belum ada premis dengan koordinat GPS. Koordinat direkod semasa lawatan (butang GPS dalam borang) dan akan dipaparkan di sini.'
      : 'Belum ada premis direkodkan bagi operasi ini.';
    empty.classList.remove('hidden');
    $('#mapWrap').classList.add('hidden');
    return;
  }
  empty.classList.add('hidden');
  $('#mapWrap').classList.remove('hidden');
  if (!$('#mapCard').open || S.tab !== 'dashboard') return;

  let L;
  try {
    L = await loadLeaflet();
  } catch (e) {
    empty.textContent = `${e.message} Senarai premis masih tersedia dalam tab Borang dan Susulan.`;
    empty.classList.remove('hidden');
    $('#mapWrap').classList.add('hidden');
    return;
  }
  if (!map) {
    map = L.map('opMap', { scrollWheelZoom: false, attributionControl: true });
    map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
    // The tile service asks for a Referer from web pages; the page itself sends
    // none (meta referrer), so the tiles send only the site origin.
    L.tileLayer(window.NADIMU_CONFIG?.mapTileUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      referrerPolicy: 'strict-origin-when-cross-origin',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
    }).addTo(map);
    markerLayer = L.layerGroup().addTo(map);
    map.on('dragstart', () => { mapUserMoved = true; });
  }
  if (mapOpId !== S.opId) {
    markerLayer.clearLayers();
    markers.clear();
    assemblyMarker = null;
    mapOpId = S.opId;
    mapUserMoved = false;
    refit = true;
  }
  const seen = new Set();
  for (const pt of points) {
    seen.add(pt.p.id);
    const style = { radius: 8, color: '#ffffff', weight: 2, fillColor: MAP_TONES[pt.tone].color, fillOpacity: 0.95 };
    let m = markers.get(pt.p.id);
    if (!m) {
      m = L.circleMarker([pt.p.latitude, pt.p.longitude], style).bindPopup(popupHtml(pt), { maxWidth: 240 });
      m.addTo(markerLayer);
      markers.set(pt.p.id, m);
    } else {
      m.setLatLng([pt.p.latitude, pt.p.longitude]);
      m.setStyle(style);
      m.setPopupContent(popupHtml(pt));
    }
    if (pt.tone === 'red') m.bringToFront();
  }
  for (const [id, m] of markers) {
    if (!seen.has(id)) {
      markerLayer.removeLayer(m);
      markers.delete(id);
    }
  }
  const op = currentOp();
  if (op?.assembly_lat != null && op?.assembly_lng != null) {
    if (!assemblyMarker) {
      assemblyMarker = L.circleMarker([op.assembly_lat, op.assembly_lng], { radius: 6, color: '#134e4a', weight: 3, fillColor: '#ffffff', fillOpacity: 1 })
        .bindPopup('<div class="map-pop"><div class="map-pop-code">Titik berkumpul</div></div>')
        .addTo(markerLayer);
    } else {
      assemblyMarker.setLatLng([op.assembly_lat, op.assembly_lng]);
    }
  }
  map.invalidateSize();
  if (refit || !mapUserMoved) {
    const bounds = L.latLngBounds(points.map((x) => [x.p.latitude, x.p.longitude]));
    map.fitBounds(bounds, { padding: [28, 28], maxZoom: 17 });
  }
}

// Chart colours and font come from the active theme (src/themes.generated.css).
const themeVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

function renderCharts(k) {
  if (typeof window.Chart === 'undefined') return;
  window.Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  window.Chart.defaults.color = themeVar('--chart-text', '#666666');
  window.Chart.defaults.borderColor = themeVar('--chart-grid', 'rgba(0, 0, 0, 0.1)');
  const teams = k.teams || [];
  const labels = teams.map((x) => `Pasukan ${x.team}`);
  const data = {
    labels,
    datasets: [
      { label: 'Dalam lokaliti', data: teams.map((x) => x.lokaliti), backgroundColor: themeVar('--chart-lokaliti', '#94a3b8') },
      { label: 'Dilawati', data: teams.map((x) => x.dilawati), backgroundColor: themeVar('--chart-dilawati', '#0f766e') },
      { label: 'Tidak dilawati', data: teams.map((x) => x.tidak_dilawati), backgroundColor: themeVar('--chart-tidak', '#f59e0b') }
    ]
  };
  if (teamChart) {
    teamChart.data = data;
    teamChart.update();
  } else {
    teamChart = new window.Chart($('#teamChart'), {
      type: 'bar', data,
      options: { responsive: true, maintainAspectRatio: false, animation: false, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
    });
  }
  const t = k.totals || {};
  const sdata = {
    labels: ['Dilawati', 'Berkunci', 'Kosong', 'Enggan', 'Belum', 'Lot kosong'],
    datasets: [{ data: [t.dilawati, t.berkunci, t.kosong, t.enggan, t.belum, t.lot_kosong].map((v) => v || 0),
      backgroundColor: [['--chart-s-dilawati', '#10b981'], ['--chart-s-berkunci', '#f59e0b'], ['--chart-s-kosong', '#94a3b8'],
        ['--chart-s-enggan', '#e11d48'], ['--chart-s-belum', '#cbd5e1'], ['--chart-s-lot', '#78716c']].map(([v, f]) => themeVar(v, f)) }]
  };
  if (statusChart) {
    statusChart.data = sdata;
    statusChart.update();
  } else {
    statusChart = new window.Chart($('#statusChart'), {
      type: 'doughnut', data: sdata,
      options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { position: 'bottom' } } }
    });
  }
}

const ROWS = [
  ['lokaliti', 'Jumlah Rumah/Premis dalam Lokaliti'],
  ['dilawati', 'Jumlah Rumah/Premis Dilawati'],
  ['tidak_dilawati', 'Jumlah Rumah/Premis Tidak Dilawati (Berkunci/Kosong/Enggan)'],
  ['penduduk', 'Jumlah Penduduk Diperiksa (ACD)'],
  ['bergejala', 'Jumlah Kes Bergejala Dikesan', true],
  ['rujukan', 'Jumlah Rujukan Ke Fasiliti Kesihatan'],
  ['sampel', 'Jumlah Sampel Diambil di Lapangan'],
  ['liputan_pct', 'Pencapaian ACD (%)']
];

function renderTable(k) {
  const teams = k.teams || [];
  const t = k.totals || {};
  const head = `<thead><tr class="bg-teal-900 text-white font-bold text-center"><th class="p-3 text-left min-w-[220px]">PERKARA</th>${teams.map((x) => `<th class="p-2.5">Pasukan ${x.team}</th>`).join('')}<th class="p-2.5 bg-amber-500 text-slate-950">Jumlah</th></tr></thead>`;
  const body = ROWS.map(([key, label, rose]) => {
    const pct = key === 'liputan_pct';
    const cells = teams.map((x) => `<td class="p-2.5 text-center">${pct ? (x.liputan_pct == null ? '-' : `${x.liputan_pct}%`) : (x[key] ?? 0)}</td>`).join('');
    const total = pct ? (t.liputan_pct == null ? '-' : `${t.liputan_pct}%`) : (t[key] ?? 0);
    return `<tr class="${pct ? 'bg-teal-50 font-bold' : 'hover:bg-slate-50'}"><td class="p-3 font-semibold ${rose ? 'text-rose-700' : ''}">${label}</td>${cells}<td class="p-2.5 text-center font-extrabold bg-amber-50">${total}</td></tr>`;
  }).join('');
  $('#hasilTable').innerHTML = head + `<tbody class="divide-y divide-slate-200">${body}</tbody>`;
}

function renderSymptomatic() {
  const rows = (S.visits || []).filter((v) => !v.voided && v.symptomatic_count > 0);
  $('#sympCountBadge').textContent = `${kpi()?.totals?.bergejala || 0} kes (${rows.length} rekod)`;
  $('#sympList').innerHTML = rows.length ? rows.map((v) => `
    <div class="p-3 rounded-xl ${v.warning_signs.length ? 'bg-rose-100 border-rose-400' : 'bg-rose-50/70 border-rose-200'} border flex flex-col sm:flex-row sm:items-center justify-between gap-2">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-[11px] font-bold bg-rose-600 text-white px-2 py-0.5 rounded-md">Pasukan ${esc(v.team)}</span>
          <span class="text-xs font-bold">${esc(v.address)}</span><span class="text-[11px] font-mono text-slate-500">(${esc(v.premise_code)})</span>
          ${statusBadge(v.status_code)}
        </div>
        <p class="text-xs text-rose-900 mt-1">${v.symptomatic_count} bergejala · ${v.referred_count} dirujuk · ${v.sample_count} sampel
          ${v.head_name || v.patient_note ? ` · ${esc(v.patient_note || v.head_name)}${v.head_phone ? ` (${esc(v.head_phone)})` : ''}` : ''}</p>
        <div class="flex flex-wrap gap-1 mt-1">${[...v.symptoms, ...v.warning_signs].map((s) => `<span class="text-[10px] bg-white border border-rose-200 text-rose-800 px-2 py-0.5 rounded-md">${esc(s)}</span>`).join('')}</div>
      </div>
      <div class="flex flex-wrap gap-1 sm:justify-end sm:max-w-[45%]">${actionTags(v.field_action)}</div>
    </div>`).join('') : '<div class="p-4 rounded-xl bg-slate-50 text-xs text-slate-500 text-center">Tiada kes bergejala direkodkan.</div>';
}

// A visit can carry several field actions, stored as one text separated by "; ".
function actionTags(text) {
  const list = String(text || '').split(';').map((a) => a.trim()).filter(Boolean);
  return (list.length ? list : ['-']).map((a) => `<span class="text-xs font-bold text-purple-800 bg-purple-100 px-2.5 py-1 rounded-lg">${esc(a)}</span>`).join('');
}

// WhatsApp summary report. It holds only operation totals (no names, phone
// numbers or addresses), so it is safe to place in a share link.
function reportText() {
  const k = kpi();
  const op = currentOp();
  if (!k || !op) {
    toast('Data operasi belum dimuatkan. Tunggu sebentar, kemudian cuba lagi.', 'warn');
    return null;
  }
  const t = k.totals;
  return [
    `*LAPORAN RINGKASAN ACD DENGGI - PKD ${(op.district || 'Muallim').toUpperCase()}*`,
    op.is_demo ? '[MOD DEMO — DATA SIMULASI]' : '[DATA OPERASI SEBENAR]',
    `ID Operasi: ${op.code}`,
    `Lokaliti: ${op.locality}`,
    `Tarikh: ${fmtOpDate(op.op_date)} | Masa operasi: ${fmtClock(op.start_time) || '-'} - ${fmtClock(op.end_time) || '-'}`,
    `Laporan dijana: ${fmtStamp()}`,
    `Data setakat: ${k.generated_at ? fmtStamp(k.generated_at) : '-'}`,
    '',
    '*RINGKASAN DAPATAN:*',
    `1. Premis dalam lokaliti: ${t.lokaliti}`,
    `2. Premis dilawati: ${t.dilawati}`,
    `3. Tidak dilawati: ${t.tidak_dilawati} (berkunci ${t.berkunci}, kosong ${t.kosong}, enggan ${t.enggan}, belum ${t.belum})`,
    `4. Penduduk diperiksa: ${t.penduduk} orang`,
    `5. Kes bergejala dikesan: ${t.bergejala} orang`,
    `6. Rujukan fasiliti kesihatan: ${t.rujukan} orang`,
    `7. Sampel diambil: ${t.sampel}`,
    `*Pencapaian ACD: ${t.liputan_pct ?? '-'}%*`,
    '',
    '*Susulan & QR:*',
    `- Premis respons QR: ${k.qr.premis_respons} (${k.qr.respons} borang)`,
    `- Tugasan susulan aktif: ${k.tasks.aktif} (segera ${k.tasks.segera}, gejala ${k.tasks.gejala})`,
    '',
    '*Persekitaran (Bahagian C):*',
    `- Takungan berpotensi Aedes: ${t.takungan} premis`,
    `- Abate: ${t.abate} premis`,
    `- Risalah: ${t.risalah} premis`,
    ...(briefInWa() ? ['', '*SYOR TINDAKAN (automatik):*', ...briefItems().map((x, i) => `${i + 1}. ${x.text}`)] : [])
  ].join('\n');
}

function copyWhatsapp() {
  const text = reportText();
  if (!text) return;
  copyText(text).then((ok) => {
    if (ok) toast('Laporan disalin. Tampal dalam WhatsApp.', 'ok');
    else showManualCopy(text);
  });
}

// One tap: WhatsApp opens with the report already typed in; the user picks the
// chat or group and presses send. wa.me without a number lets the user choose.
function shareWhatsapp() {
  const text = reportText();
  if (!text) return;
  const a = document.createElement('a');
  a.href = `https://wa.me/?text=${encodeURIComponent(text)}`;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// Some browsers block the clipboard, for example a page opened inside the
// WhatsApp in-app browser. Show the report so it can still be copied by hand.
function showManualCopy(text) {
  const dlg = ctx.openModal(`${modalHeader('Laporan WhatsApp', 'Salin secara manual')}
    <div class="p-5 space-y-3">
      <p class="text-sm text-slate-700">Pelayar ini tidak membenarkan salinan automatik. Tekan lama pada teks di bawah, pilih <strong>Pilih semua</strong>, kemudian <strong>Salin</strong>.</p>
      <textarea id="waManualText" rows="14" readonly class="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-base"></textarea>
    </div>`, { wide: true });
  const ta = dlg.querySelector('#waManualText');
  ta.value = text;
  ta.focus();
  ta.select();
}

function exportCsv() {
  const k = kpi();
  const op = currentOp();
  if (!k || !op) return;
  const teams = k.teams;
  const lines = [
    csvCell(`HASIL DAPATAN ACD DENGGI - ${op.locality.toUpperCase()}`),
    [csvCell(`ID Operasi: ${op.code}`), csvCell(`Tarikh: ${fmtOpDate(op.op_date)}`), csvCell(`Data setakat: ${fmtDateTime(k.generated_at)}`), csvCell(`Fail dijana: ${fmtStamp()}`), csvCell(k.calc_version)].join(','),
    ['"PERKARA"', ...teams.map((x) => `"Pasukan ${x.team}"`), '"Jumlah"'].join(',')
  ];
  for (const [key, label] of ROWS) {
    lines.push([csvCell(label), ...teams.map((x) => x[key] ?? ''), k.totals[key] ?? ''].join(','));
  }
  lines.push('', '"LAMPIRAN 1 (REKOD LAWATAN)"');
  lines.push(['Bil', 'Masa', 'Kod Premis', 'Alamat', 'Pasukan', 'Kod Status', 'Jenis', 'Penghuni', 'Ketua Rumah', 'No. Telefon',
    'Bergejala', 'Gejala', 'Tanda Amaran', 'Dirujuk', 'Sampel', 'Takungan', 'Abate', 'Risalah', 'Tindakan', 'Latitud', 'Longitud',
    'Ketepatan (m)', 'Sumber Lokasi', 'Notis', 'Direkod Oleh', 'Dibatalkan'].map(csvCell).join(','));
  for (const v of S.visits) {
    lines.push([v.bil, fmtDateTime(v.recorded_at), v.premise_code, v.address, v.team, v.status_code, v.visit_type,
      v.occupants_screened, v.head_name || '', v.head_phone || '', v.symptomatic_count, v.symptoms.join('; '),
      v.warning_signs.join('; '), v.referred_count, v.sample_count, v.breeding ? 'Ya' : 'Tidak', v.abate ? 'Ya' : 'Tidak',
      v.pamphlet ? 'Ya' : 'Tidak', v.field_action || '', v.latitude ?? '', v.longitude ?? '', v.accuracy_m ?? '',
      v.location_source || '', v.notice_code || '', v.recorded_by_name || '', v.voided ? `Ya: ${v.void_reason}` : ''].map(csvCell).join(','));
  }
  downloadFile(`Hasil_eACD_${op.code}.csv`, `﻿${lines.join('\n')}`, 'text/csv;charset=utf-8');
  toast('Fail CSV dimuat turun. Fail ini mengandungi data peribadi — simpan dengan selamat.', 'warn');
}

