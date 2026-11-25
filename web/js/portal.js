// Resident portal: anonymous, token from the QR code (?t=...). Only notice-level
// information is shown; the submission is idempotent per request_id.
import { esc, uuid, fmtDateTime } from './util.js';

const cfg = window.NADIMU_CONFIG;
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
});
const $ = (s) => document.querySelector(s);
const token = new URLSearchParams(window.location.search).get('t') || '';
let requestId = uuid();

const SYMPTOMS = [
  ['Demam panas mengejut', 'Demam panas mengejut'],
  ['Sakit kepala teruk', 'Sakit kepala teruk'],
  ['Sakit di belakang mata', 'Sakit di belakang mata'],
  ['Sakit sendi/tulang/otot', 'Sakit sendi / tulang / otot'],
  ['Ruam bintik merah', 'Ruam bintik merah'],
  ['Loya/muntah', 'Loya / kurang selera makan']
];
const WARNINGS = [
  ['Sakit perut teruk', 'Sakit perut teruk atau pedih ulu hati berterusan'],
  ['Pendarahan gusi/hidung', 'Pendarahan gusi, hidung, muntah darah atau najis hitam'],
  ['Muntah berterusan / tidak boleh minum', 'Muntah berterusan (3 kali atau lebih) / tidak boleh minum'],
  ['Lesu melampau / sukar dikejutkan', 'Badan terlalu lemah, lesu melampau, gelisah atau pening']
];

function boxes(list, cls) {
  return list.map(([code, label]) => `
    <label class="flex items-center gap-3 p-3 rounded-xl border ${cls} cursor-pointer">
      <input type="checkbox" value="${esc(code)}" class="w-5 h-5 shrink-0" />
      <span class="text-sm font-semibold">${esc(label)}</span>
    </label>`).join('');
}

// The notice names the district (PKD) of its operation.
let pkd = 'PKD';
function setDistrict(district) {
  if (!district) return;
  pkd = `PKD ${district}`;
  $('#pPkdName').textContent = `Pejabat Kesihatan Daerah ${district}`;
  $('#pPkdShort').textContent = pkd;
  document.title = `Maklum Balas Saringan Kesihatan ACD — ${pkd}`;
}

function showError(message, phone) {
  $('#residentForm').classList.add('hidden');
  $('#errorBox').classList.remove('hidden');
  $('#errorText').textContent = `${message} ${phone ? `Sila hubungi talian rasmi ${pkd} di ${phone}.` : `Sila hubungi Pejabat Kesihatan Daerah (${pkd}) yang mengeluarkan notis ini.`}`;
  $('#pBadge').textContent = 'Tidak sah';
  $('#pBadge').className = 'text-xs font-bold px-2 py-0.5 rounded-md bg-rose-100 text-rose-800';
}

function checked(sel) {
  return Array.from(document.querySelectorAll(`${sel} input:checked`)).map((c) => c.value);
}

function updateSymptomUi() {
  const s = checked('#symptomBoxes');
  const w = checked('#warningBoxes');
  $('#urgentBanner').classList.toggle('hidden', w.length === 0);
  $('#feverAdvice').classList.toggle('hidden', !(s.length > 0 && w.length === 0));
  $('#sympCountBox').classList.toggle('hidden', s.length + w.length === 0);
  if (s.length + w.length > 0 && !$('#fSympCount').value) $('#fSympCount').value = 1;
  if (w.length) $('#urgentBanner').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function status(message, kind) {
  const el = $('#submitStatus');
  el.classList.remove('hidden');
  el.className = `p-3 rounded-xl text-sm font-semibold ${kind === 'error' ? 'bg-rose-50 text-rose-900 border border-rose-200' : 'bg-amber-50 text-amber-900 border border-amber-200'}`;
  el.textContent = message;
}

async function submit(e) {
  e.preventDefault();
  const household = Number($('#fHousehold').value);
  const screened = Number($('#fScreened').value);
  if (!$('#fConfirm').checked) return status('Sila sahkan bahawa maklum balas ini bagi premis pada notis.', 'error');
  if (!household || !screened) return status('Sila isi jumlah penghuni dan bilangan penghuni dalam borang ini.', 'error');
  if (screened > household) return status('Bilangan dalam borang tidak boleh melebihi jumlah penghuni.', 'error');
  const btn = $('#btnSubmit');
  btn.disabled = true;
  btn.textContent = 'Sedang menghantar…';
  status(`Menghantar maklum balas ke pelayan ${pkd}…`);
  try {
    const { data, error } = await sb.rpc('portal_submit', {
      p_token: token,
      p: {
        request_id: requestId, submitted_at: new Date().toISOString(), confirmed_premise: true,
        household_size: household, screened_count: screened,
        symptomatic_count: Number($('#fSympCount').value) || 0,
        symptoms: checked('#symptomBoxes'), warning_signs: checked('#warningBoxes'),
        resident_note: $('#fNote').value.trim(), contact_phone: $('#fPhone').value.trim(), requested_slot: $('#fSlot').value
      }
    });
    if (error) throw error;
    if (!data.ok) {
      status(data.message || 'Maklum balas tidak dapat disimpan.', 'error');
      return;
    }
    $('#submitStatus').classList.add('hidden');
    $('#residentForm').classList.add('hidden');
    $('#successCard').classList.remove('hidden');
    $('#successLabel').textContent = data.status_label;
    $('#ackId').textContent = data.response_id;
    $('#ackAt').textContent = fmtDateTime(data.received_at);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    status('Gagal berhubung dengan pelayan. Semak liputan internet dan tekan "Cuba hantar semula" — maklum balas tidak akan berganda.', 'error');
    btn.textContent = 'Cuba hantar semula';
  } finally {
    btn.disabled = false;
    if (btn.textContent === 'Sedang menghantar…') btn.textContent = 'Hantar Maklum Balas';
  }
}

function another() {
  requestId = uuid();
  document.querySelectorAll('#symptomBoxes input, #warningBoxes input').forEach((c) => { c.checked = false; });
  ['#fScreened', '#fSympCount', '#fNote'].forEach((s) => { $(s).value = ''; });
  updateSymptomUi();
  $('#successCard').classList.add('hidden');
  $('#residentForm').classList.remove('hidden');
  $('#btnSubmit').textContent = 'Hantar Maklum Balas';
}

async function boot() {
  $('#symptomBoxes').innerHTML = boxes(SYMPTOMS, 'border-slate-200 bg-slate-50');
  $('#warningBoxes').innerHTML = boxes(WARNINGS, 'border-rose-200 bg-white text-rose-950');
  document.querySelectorAll('#symptomBoxes input, #warningBoxes input').forEach((c) => c.addEventListener('change', updateSymptomUi));
  $('#residentForm').addEventListener('submit', submit);
  $('#btnAnother').addEventListener('click', another);
  if (!token) {
    showError('Pautan notis tidak lengkap.');
    $('#pLocality').textContent = 'Notis tidak sah';
    return;
  }
  try {
    const { data, error } = await sb.rpc('portal_verify', { p_token: token });
    if (error) throw error;
    if (!data.valid) {
      $('#pLocality').textContent = 'Notis tidak sah';
      $('#pPhone').textContent = data.official_phone || '-';
      setDistrict(data.district);
      showError(data.message, data.official_phone);
      return;
    }
    setDistrict(data.district);
    $('#pLocality').textContent = `Lokaliti: ${data.locality}`;
    $('#pNotice').textContent = data.notice_code;
    $('#pPremise').textContent = data.premise_code;
    $('#pPhone').textContent = data.official_phone || '-';
    $('#pBadge').textContent = 'Notis sah';
    $('#pBadge').className = 'text-xs font-bold px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800';
    $('#pDemo').classList.toggle('hidden', !data.is_demo);
    $('#urgentFacility').textContent = data.referral_facilities || 'fasiliti kesihatan berhampiran';
    $('#residentForm').classList.remove('hidden');
  } catch (err) {
    $('#pLocality').textContent = 'Tidak dapat menyemak notis';
    showError('Gagal berhubung dengan pelayan. Semak liputan internet dan muat semula halaman ini.');
  }
}

boot();
