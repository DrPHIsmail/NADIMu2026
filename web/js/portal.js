// Resident portal: anonymous, token from the QR code (?t=...). Only notice-level
// information is shown; the submission is idempotent per request_id.
// Bahasa Melayu or English: the toggle at the top, or ?lang=en in the link; the
// choice is remembered on this device. Values sent to the server stay in BM.
import { esc, uuid, fmtDateTime } from './util.js';
import { STRINGS, SYMPTOMS, WARNINGS, SLOTS, CHECKLIST } from './portal-i18n.js';

const cfg = window.NADIMU_CONFIG;
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
});
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const params = new URLSearchParams(window.location.search);
const token = params.get('t') || '';
const LANG_KEY = 'nadimu:portal-lang';

let lang = pickLang();
let requestId = uuid();
let notice = null; // portal_verify answer for a valid notice
let problem = null; // { code, phone, district, message } when the notice cannot be used
let loadState = token ? 'checking' : 'nolink';
let result = null; // portal_submit answer (+ what was sent)
let alertShown = false;
let submitKey = 'submit';
let checks = CHECKLIST.map(() => false);

function pickLang() {
  const q = params.get('lang');
  if (q === 'en' || q === 'ms') return q;
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'en' || saved === 'ms') return saved;
  } catch (_) { /* private mode */ }
  return 'ms';
}

function t(key, vars = {}) {
  const s = STRINGS[lang][key] ?? STRINGS.ms[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
}
const label = (item) => item[lang] || item.ms;
const district = () => notice?.district || problem?.district || null;
const pkd = () => (district() ? `PKD ${district()}` : 'PKD');
const telHref = (phone) => `tel:${String(phone).replace(/[^0-9+]/g, '')}`;
const dateOnly = (iso) => fmtDateTime(iso).split(',')[0];

const ICON_PHONE = '<svg viewBox="0 0 24 24" class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
const ICON_PIN = '<svg viewBox="0 0 24 24" class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';

function actionBtn(href, text, cls, icon, external = false) {
  return `<a href="${esc(href)}" ${external ? 'target="_blank" rel="noopener noreferrer"' : ''}
    class="flex items-center justify-center gap-2 px-3 py-3 rounded-xl text-sm font-extrabold text-center ${cls}">${icon}<span>${esc(text)}</span></a>`;
}

// ---------------------------------------------------------------------------
// Referral facilities (district directory from the server, nearest first)
// ---------------------------------------------------------------------------
const facilitiesOf = (kind) => (notice?.facilities || []).filter((f) => f.kind === kind)
  .sort((a, b) => (a.position || 0) - (b.position || 0));

function directionsUrl(f) {
  const dest = f.latitude != null && f.longitude != null
    ? `${f.latitude},${f.longitude}`
    : [f.name, f.address || (district() ? `${district()}, Perak` : 'Perak')].join(', ');
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
}
const searchUrl = (query) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;

function nearestUrl(kind) {
  const f = facilitiesOf(kind)[0];
  if (f) return directionsUrl(f);
  return searchUrl(kind === 'HOSPITAL' ? 'hospital' : 'klinik kesihatan');
}

function bannerFacility() {
  const names = [facilitiesOf('HOSPITAL')[0], facilitiesOf('KK')[0]].filter(Boolean)
    .map((f) => (f.kind === 'HOSPITAL' ? `${f.name} (${t('kindHOSPITAL').split('·').pop().trim()})` : f.name));
  if (names.length) return names.join(' / ');
  return notice?.referral_facilities || t('bannerFallback');
}

function facilityCard(f) {
  const ranked = f.ranked && f.position === 1;
  return `<div class="p-3 rounded-xl border border-slate-200 bg-slate-50 space-y-1.5">
    <div class="flex items-start justify-between gap-2">
      <div class="min-w-0">
        <p class="text-sm font-extrabold text-slate-900 leading-snug">${esc(f.name)}</p>
        <p class="text-[11px] font-bold uppercase tracking-wide text-slate-500">${esc(t(`kind${f.kind}`))}</p>
      </div>
      ${ranked ? `<span class="shrink-0 whitespace-nowrap text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-teal-700 text-white">${esc(t('nearest'))}</span>` : ''}
    </div>
    ${f.hours ? `<p class="text-xs text-slate-600"><strong>${esc(t('hours'))}:</strong> ${esc(f.hours)}</p>` : ''}
    ${f.address ? `<p class="text-xs text-slate-600">${esc(f.address)}</p>` : ''}
    <div class="grid ${f.phone ? 'grid-cols-2' : 'grid-cols-1'} gap-2 pt-1">
      ${f.phone ? actionBtn(telHref(f.phone), `${t('btnCall')} ${f.phone}`, 'bg-white text-slate-900 border border-slate-300 !py-2.5 text-xs', ICON_PHONE) : ''}
      ${actionBtn(directionsUrl(f), t('btnDirections'), 'bg-teal-700 text-white !py-2.5 text-xs', ICON_PIN, true)}
    </div>
  </div>`;
}

function renderFacilities(severity) {
  const box = $('#facilityBox');
  if (severity === 'NONE') {
    box.classList.add('hidden');
    return;
  }
  const first = severity === 'WARNING' ? 'HOSPITAL' : 'KK';
  const second = first === 'HOSPITAL' ? 'KK' : 'HOSPITAL';
  const list = [...facilitiesOf(first).slice(0, 3), ...facilitiesOf(second).slice(0, 2)];
  $('#facilityTitle').textContent = t(severity === 'WARNING' ? 'facWarning' : 'facSymptom');
  if (list.length) {
    $('#facilityNote').textContent = facilitiesOf(first)[0]?.ranked ? t('facRanked') : t('facUnranked');
    $('#facilityList').innerHTML = list.map(facilityCard).join('');
  } else {
    // No directory for this district yet: the referral text of the operation and a map search.
    $('#facilityNote').textContent = notice?.referral_facilities ? t('facFallbackNote') : t('facUnranked');
    $('#facilityList').innerHTML = `${notice?.referral_facilities
      ? `<p class="p-3 rounded-xl border border-slate-200 bg-slate-50 text-sm font-bold text-slate-900">${esc(notice.referral_facilities)}</p>` : ''}
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        ${actionBtn(searchUrl(first === 'HOSPITAL' ? 'hospital' : 'klinik kesihatan'), t(first === 'HOSPITAL' ? 'facSearchHospital' : 'facSearchClinic'), 'bg-teal-700 text-white', ICON_PIN, true)}
        ${actionBtn(searchUrl(second === 'HOSPITAL' ? 'hospital' : 'klinik kesihatan'), t(second === 'HOSPITAL' ? 'facSearchHospital' : 'facSearchClinic'), 'bg-white text-slate-900 border border-slate-300', ICON_PIN, true)}
      </div>`;
  }
  box.classList.remove('hidden');
}

// ---------------------------------------------------------------------------
// Language
// ---------------------------------------------------------------------------
function applyLang() {
  document.documentElement.lang = lang === 'en' ? 'en' : 'ms';
  $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  // Only fixed dictionary strings are written as HTML.
  $$('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
  $$('#langToggle [data-lang]').forEach((b) => {
    const on = b.dataset.lang === lang;
    b.setAttribute('aria-pressed', String(on));
    b.className = `lang-btn h-11 min-w-[2.75rem] px-3 rounded-full ${on ? 'bg-white text-teal-900' : 'text-teal-100'}`;
  });
  renderBoxes();
  renderSlots();
  $('#fPhone').placeholder = t('phonePlaceholder');
  if (!$('#btnSubmit').disabled) $('#btnSubmit').textContent = t(submitKey);
  renderNotice();
  updateSymptomUi(false);
  updateRequestUi();
  if (result) renderResult();
  if (!$('#alertDialog').classList.contains('hidden')) renderDialog();
}

function setLang(next) {
  if (next === lang) return;
  lang = next;
  try { localStorage.setItem(LANG_KEY, lang); } catch (_) { /* ignore */ }
  applyLang();
}

// ---------------------------------------------------------------------------
// Notice card
// ---------------------------------------------------------------------------
function renderNotice() {
  $('#pPkdName').textContent = district() ? t('pkdOffice', { district: district() }) : t('pkdOfficeGeneric');
  $('#pHotlineLabel').innerHTML = t('hotline', { pkd: `<span id="pPkdShort">${esc(pkd())}</span>` });
  document.title = `${t('docTitle')} — ${pkd()}`;
  const monitor = notice?.purpose === 'MONITOR';
  $('#pSubtitle').textContent = monitor ? t('subtitleMonitor', { days: notice.monitor_days || 14 }) : t('subtitleLocked');
  $('#formIntro').textContent = monitor ? t('introMonitor') : t('introLocked');
  const badge = $('#pBadge');
  if (loadState === 'ok') {
    $('#pLocality').textContent = t('locality', { locality: notice.locality });
    $('#pNotice').textContent = notice.notice_code;
    $('#pPremise').textContent = notice.premise_code;
    $('#pPhone').textContent = notice.official_phone || '-';
    const until = result?.valid_until || notice.expires_at;
    $('#pValid').textContent = until ? t('validUntil', { date: fmtDateTime(until) }) : '';
    $('#pValid').classList.toggle('hidden', !until);
    $('#pDemo').classList.toggle('hidden', !notice.is_demo);
    badge.textContent = t('badgeValid');
    badge.className = 'shrink-0 text-xs font-bold px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800';
  } else if (loadState === 'checking') {
    $('#pLocality').textContent = t('checking');
  } else {
    $('#pLocality').textContent = loadState === 'network' ? t('cannotCheck') : t('noticeInvalid');
    $('#pPhone').textContent = problem?.phone || '-';
    badge.textContent = t('badgeInvalid');
    badge.className = 'shrink-0 text-xs font-bold px-2 py-0.5 rounded-md bg-rose-100 text-rose-800';
    renderError();
  }
}

function renderError() {
  if (!problem) return;
  const own = STRINGS[lang][`err_${problem.code}`];
  const message = own ? t(`err_${problem.code}`) : (problem.message || t('err_NOT_FOUND'));
  const contact = problem.code === 'NETWORK' ? ''
    : problem.phone ? t('contactPhone', { pkd: pkd(), phone: problem.phone }) : t('contactNoPhone', { pkd: pkd() });
  $('#errorText').textContent = `${message} ${contact}`.trim();
}

function showError() {
  $('#residentForm').classList.add('hidden');
  $('#errorBox').classList.remove('hidden');
  renderNotice();
}

// ---------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------
function checked(sel) {
  return $$(`${sel} input:checked`).map((c) => c.value);
}

function boxes(list, cls) {
  return list.map((item) => `
    <label class="flex items-center gap-3 p-3 rounded-xl border ${cls} cursor-pointer">
      <input type="checkbox" value="${esc(item.code)}" class="w-5 h-5 shrink-0" />
      <span class="text-sm font-semibold">${esc(label(item))}</span>
    </label>`).join('');
}

// Re-drawn on a language change; ticked boxes stay ticked.
function renderBoxes() {
  const keep = new Set([...checked('#symptomBoxes'), ...checked('#warningBoxes')]);
  $('#symptomBoxes').innerHTML = boxes(SYMPTOMS, 'border-slate-200 bg-slate-50');
  $('#warningBoxes').innerHTML = boxes(WARNINGS, 'border-rose-200 bg-white text-rose-950');
  $$('#symptomBoxes input, #warningBoxes input').forEach((c) => { c.checked = keep.has(c.value); });
}

function renderSlots() {
  const current = $('#fSlot').value;
  $('#fSlot').innerHTML = SLOTS.map((s) => `<option value="${esc(s.value)}">${esc(label(s))}</option>`).join('');
  $('#fSlot').value = current || '';
}

function updateSymptomUi(fromUser = true) {
  const s = checked('#symptomBoxes');
  const w = checked('#warningBoxes');
  $('#urgentBanner').classList.toggle('hidden', w.length === 0);
  $('#urgentText').textContent = t('bannerText', { facility: bannerFacility() });
  $('#feverAdvice').classList.toggle('hidden', !(s.length > 0 && w.length === 0));
  $('#sympCountBox').classList.toggle('hidden', s.length + w.length === 0);
  if (s.length + w.length > 0 && !$('#fSympCount').value) $('#fSympCount').value = 1;
  // The pop-up comes once, at the first warning sign; the red banner stays.
  if (fromUser && w.length && !alertShown) {
    alertShown = true;
    openDialog();
  }
}

const requestValue = () => document.querySelector('input[name="fRequest"]:checked')?.value || 'NONE';

function updateRequestUi() {
  const r = requestValue();
  $('#slotBox').classList.toggle('hidden', r === 'NONE');
  $('#phoneNeed').textContent = r === 'CALL' ? t('phoneRequired') : t('phoneOptional');
  $('#phoneNeed').className = `font-semibold ${r === 'CALL' ? 'text-rose-700' : 'text-slate-500'}`;
  $$('#requestOptions .req-opt').forEach((l) => {
    const on = l.querySelector('input').checked;
    l.className = `req-opt flex items-center gap-3 p-3 rounded-xl border cursor-pointer ${on ? 'border-teal-500 bg-teal-50' : 'border-slate-200 bg-slate-50'}`;
  });
}

function status(message, kind) {
  const el = $('#submitStatus');
  el.classList.remove('hidden');
  el.className = `p-3 rounded-xl text-sm font-semibold ${kind === 'error' ? 'bg-rose-50 text-rose-900 border border-rose-200' : 'bg-amber-50 text-amber-900 border border-amber-200'}`;
  el.textContent = message;
}

function serverMessage(data) {
  return STRINGS[lang][`srv_${data.code}`] ? t(`srv_${data.code}`, { pkd: pkd() }) : (data.message || t('srv_default'));
}

async function submit(e) {
  e.preventDefault();
  const household = Number($('#fHousehold').value);
  const screened = Number($('#fScreened').value);
  const req = requestValue();
  const phone = $('#fPhone').value.trim();
  if (!$('#fConfirm').checked) return status(t('vConfirm'), 'error');
  if (!household || !screened) return status(t('vCounts'), 'error');
  if (screened > household) return status(t('vOver'), 'error');
  const digits = phone.replace(/[^0-9]/g, '').length;
  if (req === 'CALL' && (digits < 8 || digits > 15)) return status(t('vPhone'), 'error');
  const symptoms = checked('#symptomBoxes');
  const warnings = checked('#warningBoxes');
  const sympCount = Number($('#fSympCount').value) || 0;
  const slot = req === 'NONE' ? '' : $('#fSlot').value;

  const btn = $('#btnSubmit');
  btn.disabled = true;
  btn.textContent = t('sending');
  status(t('sendingTo', { pkd: pkd() }));
  try {
    const { data, error } = await sb.rpc('portal_submit', {
      p_token: token,
      p: {
        request_id: requestId, submitted_at: new Date().toISOString(), confirmed_premise: true,
        household_size: household, screened_count: screened, symptomatic_count: sympCount,
        symptoms, warning_signs: warnings, resident_note: $('#fNote').value.trim(), contact_phone: phone,
        followup_request: req, requested_slot: slot
      }
    });
    if (error) throw error;
    if (!data.ok) {
      status(serverMessage(data), 'error');
      return;
    }
    submitKey = 'submit';
    result = {
      ...data,
      severity: data.severity || (warnings.length ? 'WARNING' : symptoms.length || sympCount ? 'SYMPTOM' : 'NONE'),
      followup_request: data.followup_request || req,
      requested_slot: data.requested_slot !== undefined ? data.requested_slot : (slot || null)
    };
    checks = CHECKLIST.map(() => false);
    $('#submitStatus').classList.add('hidden');
    $('#residentForm').classList.add('hidden');
    $('#urgentBanner').classList.add('hidden');
    $('#feverAdvice').classList.add('hidden');
    renderResult();
    $('#successCard').classList.remove('hidden');
    renderNotice();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    status(t('netFail'), 'error');
    submitKey = 'retry';
  } finally {
    btn.disabled = false;
    btn.textContent = t(submitKey);
  }
}

// ---------------------------------------------------------------------------
// Result screen: urgent care, clinic advice, or the Aedes checklist
// ---------------------------------------------------------------------------
const HERO = {
  WARNING: 'bg-rose-600 text-white border-rose-300',
  SYMPTOM: 'bg-amber-50 text-amber-950 border-amber-300',
  NONE: 'bg-emerald-50 text-emerald-950 border-emerald-300'
};
const SUFFIX = { WARNING: 'Warning', SYMPTOM: 'Symptom', NONE: 'None' };

function renderResult() {
  const sev = result.severity in HERO ? result.severity : 'NONE';
  const sfx = SUFFIX[sev];
  $('#resultHero').className = `rounded-2xl p-5 shadow-lg border-2 ${HERO[sev]}`;
  $('#resultHero').dataset.severity = sev;
  $('#resultKicker').textContent = t(`kicker${sfx}`);
  $('#resultTitle').textContent = t(`title${sfx}`);
  $('#resultText').textContent = t(`text${sfx}`, { locality: notice?.locality || '' });

  const hotline = notice?.official_phone;
  const actions = [];
  if (sev === 'WARNING') {
    actions.push(actionBtn('tel:999', t('call999'), 'bg-white text-rose-700 shadow', ICON_PHONE));
    if (hotline) actions.push(actionBtn(telHref(hotline), t('callPkd', { pkd: pkd() }), 'bg-rose-800 text-white border border-rose-300', ICON_PHONE));
    actions.push(actionBtn(nearestUrl('HOSPITAL'), t('nearestHospital'), 'bg-rose-800 text-white border border-rose-300', ICON_PIN, true));
    actions.push(actionBtn(nearestUrl('KK'), t('nearestClinic'), 'bg-rose-800 text-white border border-rose-300', ICON_PIN, true));
  } else if (sev === 'SYMPTOM') {
    actions.push(actionBtn(nearestUrl('KK'), t('nearestClinic'), 'bg-amber-500 text-slate-950', ICON_PIN, true));
    if (hotline) actions.push(actionBtn(telHref(hotline), t('callPkd', { pkd: pkd() }), 'bg-white text-slate-900 border border-amber-300', ICON_PHONE));
  }
  $('#resultActions').innerHTML = actions.join('');
  $('#resultActions').classList.toggle('hidden', actions.length === 0);

  // The server records a P1 alert in the same transaction as a warning-sign answer.
  $('#alertConfirm').classList.toggle('hidden', sev !== 'WARNING');
  $('#alertConfirmText').textContent = t('alertConfirm', { pkd: pkd(), time: fmtDateTime(result.received_at) });

  renderFacilities(sev);

  $('#watchBox').classList.toggle('hidden', sev !== 'SYMPTOM');
  $('#watchList').innerHTML = WARNINGS.map((w) => `<li class="flex gap-2"><span class="text-rose-600 font-extrabold" aria-hidden="true">!</span><span>${esc(label(w))}</span></li>`).join('');

  $('#checklistBox').classList.toggle('hidden', sev !== 'NONE');
  if (sev === 'NONE') renderChecklist();

  $('#successLabel').textContent = t(`status${sfx}`);
  const req = result.followup_request;
  const slotItem = SLOTS.find((s) => s.value && s.value === result.requested_slot);
  const slotName = slotItem ? label(slotItem) : result.requested_slot;
  const slotText = slotName ? `${t('slotJoin')}${slotName}` : '';
  $('#followupAck').classList.toggle('hidden', !(req === 'VISIT' || req === 'CALL'));
  $('#followupAck').textContent = req === 'CALL' ? t('ackCall', { slot: slotText }) : req === 'VISIT' ? t('ackVisit', { slot: slotText }) : '';
  const until = result.valid_until || notice?.expires_at;
  $('#monitorReminder').classList.toggle('hidden', !until);
  $('#monitorReminder').textContent = until ? t('monitorReminder', { date: dateOnly(until) }) : '';
  $('#ackId').textContent = result.response_id;
  $('#ackAt').textContent = fmtDateTime(result.received_at);
}

function renderChecklist() {
  $('#checkList').innerHTML = CHECKLIST.map((item, i) => `
    <label class="check-item flex items-start gap-3 p-3 rounded-xl border cursor-pointer" data-i="${i}">
      <input type="checkbox" data-i="${i}" class="mt-0.5 w-5 h-5 shrink-0 accent-emerald-600" ${checks[i] ? 'checked' : ''} />
      <span class="text-sm">${esc(label(item))}</span>
    </label>`).join('');
  updateChecklist();
}

// Updated in place so a keyboard user keeps focus on the box just ticked.
function updateChecklist() {
  $$('#checkList .check-item').forEach((el) => {
    const on = checks[Number(el.dataset.i)];
    el.classList.toggle('border-emerald-300', on);
    el.classList.toggle('bg-emerald-50', on);
    el.classList.toggle('border-slate-200', !on);
    el.classList.toggle('bg-slate-50', !on);
    el.querySelector('span').className = `text-sm ${on ? 'line-through text-slate-500' : 'text-slate-800'}`;
  });
  const n = checks.filter(Boolean).length;
  const all = n === CHECKLIST.length;
  $('#checkProgress').textContent = t('checkProgress', { n });
  $('#checkProgress').className = `shrink-0 whitespace-nowrap text-xs font-extrabold px-2.5 py-1 rounded-full ${all ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700'}`;
  $('#checkBar').style.width = `${(100 * n) / CHECKLIST.length}%`;
  $('#checkDone').classList.toggle('hidden', !all);
}

function another() {
  requestId = uuid();
  result = null;
  alertShown = false;
  $$('#symptomBoxes input, #warningBoxes input').forEach((c) => { c.checked = false; });
  ['#fScreened', '#fSympCount', '#fNote'].forEach((s) => { $(s).value = ''; });
  const none = document.querySelector('input[name="fRequest"][value="NONE"]');
  if (none) none.checked = true;
  $('#fSlot').value = '';
  updateSymptomUi(false);
  updateRequestUi();
  $('#successCard').classList.add('hidden');
  $('#residentForm').classList.remove('hidden');
  submitKey = 'submit';
  $('#btnSubmit').textContent = t('submit');
}

// ---------------------------------------------------------------------------
// Warning-sign pop-up
// ---------------------------------------------------------------------------
function renderDialog() {
  $('#alertDialogText').textContent = t('dlgText', { pkd: pkd() });
  const hotline = notice?.official_phone;
  $('#alertDialogActions').innerHTML = [
    actionBtn('tel:999', t('call999'), 'bg-rose-600 text-white', ICON_PHONE),
    hotline ? actionBtn(telHref(hotline), t('callPkd', { pkd: pkd() }), 'bg-white text-slate-900 border-2 border-slate-300', ICON_PHONE) : '',
    actionBtn(nearestUrl('HOSPITAL'), t('nearestHospital'), 'bg-white text-slate-900 border-2 border-slate-300', ICON_PIN, true)
  ].join('');
}

function openDialog() {
  renderDialog();
  $('#alertDialog').classList.remove('hidden');
  document.body.classList.add('overflow-hidden');
  $('#alertDialog [role="alertdialog"]').focus();
}

function closeDialog() {
  $('#alertDialog').classList.add('hidden');
  document.body.classList.remove('overflow-hidden');
  $('#warningBoxes input:checked')?.focus();
}

// ---------------------------------------------------------------------------
async function boot() {
  $('#langToggle').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lang]');
    if (b) setLang(b.dataset.lang);
  });
  $('#symptomBoxes').addEventListener('change', () => updateSymptomUi());
  $('#warningBoxes').addEventListener('change', () => updateSymptomUi());
  $('#requestOptions').addEventListener('change', updateRequestUi);
  $('#residentForm').addEventListener('submit', submit);
  $('#btnAnother').addEventListener('click', another);
  $('#alertDialogOk').addEventListener('click', closeDialog);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#alertDialog').classList.contains('hidden')) closeDialog();
  });
  $('#checkList').addEventListener('change', (e) => {
    const i = Number(e.target.dataset.i);
    if (!Number.isInteger(i)) return;
    checks[i] = e.target.checked;
    updateChecklist();
  });
  applyLang();

  if (!token) {
    problem = { code: 'LINK' };
    showError();
    return;
  }
  try {
    const { data, error } = await sb.rpc('portal_verify', { p_token: token });
    if (error) throw error;
    if (!data.valid) {
      loadState = 'invalid';
      problem = { code: data.reason, phone: data.official_phone, district: data.district, message: data.message };
      showError();
      return;
    }
    notice = data;
    loadState = 'ok';
    renderNotice();
    updateSymptomUi(false);
    $('#residentForm').classList.remove('hidden');
  } catch (err) {
    loadState = 'network';
    problem = { code: 'NETWORK' };
    showError();
  }
}

boot();
