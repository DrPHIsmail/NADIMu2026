// Tab 3: follow-up tasks (RULE_V2_QR_2026: a resident's visit or call request
// counts as P3 until the household is met), overrides and status updates.
import { ctx, teamCount, opLocked } from '../ctx.js';
import { $, esc, toast, priorityBadge, statusBadge, fmtDateTime, mapUrl } from '../util.js';
import { modalHeader } from '../modal.js';
import * as qr from './qr.js';
import { startRevisit } from './borang.js';

const S = ctx.state;
const PRIOS = ['Segera', 'Perlu semakan gejala', 'Perlu pengesahan', 'Susulan belum respons', 'Tiada gejala dilaporkan'];
const PRIO_SHORT = { 'Perlu semakan gejala': 'Semak gejala', 'Perlu pengesahan': 'Pengesahan', 'Susulan belum respons': 'Belum respons', 'Tiada gejala dilaporkan': 'Tiada gejala' };
const STATUS_SHORT = { 'Lawatan Dijadualkan': 'Dijadualkan' };
const PRIO_LABEL = { 'Segera': '1. Segera', 'Perlu semakan gejala': '2. Perlu semakan gejala', 'Perlu pengesahan': '3. Perlu pengesahan',
  'Susulan belum respons': '4. Belum respons', 'Tiada gejala dilaporkan': '5. Tiada gejala' };
const PRIO_CARD = { 'Segera': 'bg-rose-50 border-rose-300 text-rose-900', 'Perlu semakan gejala': 'bg-amber-50 border-amber-300 text-amber-950',
  'Perlu pengesahan': 'bg-purple-50 border-purple-300 text-purple-950', 'Susulan belum respons': 'bg-blue-50 border-blue-300 text-blue-950',
  'Tiada gejala dilaporkan': 'bg-emerald-50 border-emerald-300 text-emerald-950' };

export function init() {
  ['#taskFilterTeam', '#taskFilterPrio', '#taskFilterStatus', '#taskFilterWait'].forEach((id) => $(id).addEventListener('change', renderList));
  $('#prioCounts').addEventListener('click', (e) => {
    const b = e.target.closest('[data-prio]');
    if (!b) return;
    $('#taskFilterPrio').value = $('#taskFilterPrio').value === b.dataset.prio ? 'all' : b.dataset.prio;
    renderList();
  });
  $('#taskList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-action]');
    if (!b) return;
    const task = S.tasks.find((t) => t.id === b.dataset.id);
    if (!task) return;
    if (b.dataset.action === 'update') openTaskModal(task);
    if (b.dataset.action === 'qr') qr.openNoticeById(task.notice.id);
    if (b.dataset.action === 'issue') qr.issueForPremise(task.premise_id, { markDelivered: true });
    if (b.dataset.action === 'revisit') startRevisit(task.premise_id);
  });
}

// A resident's request from the QR portal: purple while it waits for the team.
function requestBadge(req) {
  if (!req) return '';
  const what = req.kind === 'CALL' ? 'Mohon panggilan' : 'Mohon lawatan';
  const when = req.slot ? ` · ${String(req.slot).split(' (')[0]}` : '';
  return `<span class="text-[10px] font-extrabold px-2 py-0.5 rounded ${req.pending ? 'bg-purple-600 text-white' : 'bg-slate-100 text-slate-600 border border-slate-300'}"
    title="${esc(fmtDateTime(req.at))}">${esc(what + when)}${req.pending ? '' : ' (dipenuhi)'}</span>`;
}

function fillSelect(sel, options, current) {
  sel.innerHTML = options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(current) ? 'selected' : ''}>${esc(l)}</option>`).join('');
}

export function render() {
  const open = S.tasks.filter((t) => t.is_open);
  $('#prioCounts').innerHTML = PRIOS.map((p) => {
    const n = open.filter((t) => t.priority === p).length;
    return `<button type="button" data-prio="${esc(p)}" class="p-3 rounded-xl border text-left ${PRIO_CARD[p]} ${$('#taskFilterPrio').value === p ? 'ring-2 ring-slate-900' : ''}">
      <span class="text-[11px] font-bold block">${PRIO_LABEL[p]}</span><span class="text-2xl font-extrabold">${n}</span></button>`;
  }).join('');
  // Each filter has a visible label above it, so the "all" option is just "Semua".
  fillSelect($('#taskFilterTeam'), [['all', 'Semua'], ...Array.from({ length: teamCount() }, (_, i) => [i + 1, `Pasukan ${i + 1}`])], $('#taskFilterTeam').value || 'all');
  // Short option texts fit two filters side by side on a 360px phone at 16px.
  fillSelect($('#taskFilterPrio'), [['all', 'Semua'], ...PRIOS.map((p) => [p, PRIO_SHORT[p] || p])], $('#taskFilterPrio').value || 'all');
  fillSelect($('#taskFilterStatus'), [['all', 'Semua'], ...(S.ref?.task_statuses || []).map((s) => [s, STATUS_SHORT[s] || s])], $('#taskFilterStatus').value || 'all');
  renderList();
}

function renderList() {
  const team = $('#taskFilterTeam').value;
  const prio = $('#taskFilterPrio').value;
  const status = $('#taskFilterStatus').value;
  const wait = $('#taskFilterWait').value;
  const rows = S.tasks.filter((t) => {
    if (team !== 'all' && String(t.team) !== team) return false;
    if (prio !== 'all' && t.priority !== prio) return false;
    if (status !== 'all' && t.status !== status) return false;
    if (wait === 'open' && !t.is_open) return false;
    if (wait === 'overdue' && !t.overdue) return false;
    if (wait === 'responded' && !t.response_count) return false;
    return true;
  });
  const locked = opLocked();
  $('#taskList').innerHTML = rows.length ? rows.map((t) => {
    const r = t.latest_response;
    return `<div class="p-4 rounded-2xl bg-white border-2 ${t.priority === 'Segera' && t.is_open ? 'border-rose-400' : 'border-slate-200'} ${t.is_open ? '' : 'opacity-70'} shadow-sm space-y-3">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2">
        <div class="flex flex-wrap items-center gap-2">
          ${priorityBadge(t.priority)}
          <span class="text-xs font-bold bg-teal-50 text-teal-900 px-2 py-0.5 rounded border border-teal-200">Pasukan ${esc(t.team)}</span>
          <span class="text-sm font-extrabold">${esc(t.address)}</span><span class="text-xs font-mono text-slate-500">(${esc(t.premise_code)})</span>
          ${t.overdue ? '<span class="text-[10px] font-extrabold bg-rose-100 text-rose-800 px-2 py-0.5 rounded">MELEBIHI 24J</span>' : ''}
          ${requestBadge(t.request)}
        </div>
        <span class="text-xs font-bold px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-300">Status: ${esc(t.status)}</span>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <div class="md:col-span-2 space-y-1.5">
          <div class="font-bold">Sebab keutamaan (${esc(t.rule_version)}):</div>
          <p class="bg-slate-50 p-2.5 rounded-xl border border-slate-200 leading-relaxed">${esc(t.reason)}</p>
          ${t.override_priority ? `<div class="p-2 rounded-xl bg-amber-50 border border-amber-200 text-[11px]"><strong>Override:</strong> ${esc(t.rule_priority)} → ${esc(t.override_priority)} — ${esc(t.override_reason || '')} <em>(${esc(t.override_by_name || '')}, ${esc(fmtDateTime(t.override_at))})</em></div>` : ''}
          ${t.last_action_note ? `<div class="p-2 rounded-xl bg-slate-50 border border-slate-200 text-[11px]"><strong>Tindakan terakhir:</strong> ${esc(t.last_action_note)} <em>(${esc(t.last_action_by_name || '')}, ${esc(fmtDateTime(t.last_action_at))})</em></div>` : ''}
        </div>
        <div class="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-1 text-[11px]">
          <div><strong>Status lawatan:</strong> ${statusBadge(t.latest_status)}</div>
          <div><strong>Notis QR:</strong> ${t.notice ? `${esc(t.notice.code)} (${esc(t.notice.status)}${t.notice.purpose === 'MONITOR' ? ', pemantauan' : ''})` : 'Belum dijana'}</div>
          <div><strong>Menunggu:</strong> ${t.hours_elapsed != null ? `${esc(t.hours_elapsed)} jam` : '-'}</div>
          <div><strong>Respons QR:</strong> ${esc(t.response_count)}</div>
          ${r ? `<div class="pt-1 border-t border-slate-200"><strong>Terkini:</strong> ${esc(fmtDateTime(r.received_at))}${r.requested_slot ? ` · ${esc(r.requested_slot)}` : ''}</div>
            ${r.contact_phone ? `<div><strong>Telefon:</strong> <a class="underline" href="tel:${esc(r.contact_phone.replace(/[^0-9+]/g, ''))}">${esc(r.contact_phone)}</a></div>` : ''}
            ${[...(r.symptoms || []), ...(r.warning_signs || [])].length ? `<div><strong>Dilaporkan:</strong> ${esc([...(r.symptoms || []), ...(r.warning_signs || [])].join(', '))}</div>` : ''}
            ${r.resident_note ? `<div><strong>Catatan:</strong> ${esc(r.resident_note)}</div>` : ''}` : ''}
        </div>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap gap-2">
          ${t.latitude != null ? `<a class="text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-300 px-3 py-1.5 rounded-xl" target="_blank" rel="noopener noreferrer" href="${mapUrl(t.latitude, t.longitude)}">Buka lokasi</a>` : ''}
          ${t.notice ? `<button type="button" data-action="qr" data-id="${esc(t.id)}" class="text-xs font-bold bg-amber-100 text-amber-950 px-3 py-1.5 rounded-xl">Papar / Cetak QR</button>`
            : (!locked ? `<button type="button" data-action="issue" data-id="${esc(t.id)}" class="text-xs font-bold bg-amber-500 text-slate-950 px-3 py-1.5 rounded-xl">+ Jana QR</button>` : '')}
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" data-action="update" data-id="${esc(t.id)}" class="text-xs font-bold bg-slate-800 text-white px-3 py-1.5 rounded-xl">Kemas kini / Override</button>
          ${!locked ? `<button type="button" data-action="revisit" data-id="${esc(t.id)}" class="text-xs font-bold bg-teal-700 text-white px-3 py-1.5 rounded-xl">Rekod lawatan semula</button>` : ''}
        </div>
      </div>
    </div>`;
  }).join('') : '<div class="p-6 rounded-2xl bg-slate-50 border border-slate-200 text-center text-xs text-slate-500">Tiada tugasan sepadan dengan penapis.</div>';
}

function openTaskModal(task) {
  const statuses = S.ref?.task_statuses || [];
  const dlg = ctx.openModal(`${modalHeader('Tugasan susulan', `${esc(task.premise_code)} · ${esc(task.address)}`)}
    <form id="taskForm" class="p-5 space-y-3 text-xs">
      <div>
        <label for="tStatus" class="block font-bold mb-1">Status tugasan</label>
        <select id="tStatus" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
          ${statuses.map((s) => `<option ${s === task.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label for="tOverride" class="block font-bold mb-1">Override keutamaan (peraturan: ${esc(task.rule_priority)})</label>
        <select id="tOverride" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
          <option value="">— Ikut peraturan —</option>
          ${PRIOS.map((p) => `<option ${p === task.override_priority ? 'selected' : ''}>${esc(p)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label for="tAssigned" class="block font-bold mb-1">Ditugaskan kepada</label>
        <input id="tAssigned" type="text" maxlength="80" value="${esc(task.assigned_to || '')}" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
      </div>
      <div>
        <label for="tNote" class="block font-bold mb-1">Catatan tindakan sebenar / sebab override</label>
        <textarea id="tNote" rows="3" maxlength="500" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" placeholder="Contoh: Dihubungi 6.15 ptg; pesakit hadir ke KKTM esok pagi."></textarea>
        <p class="text-[11px] text-slate-500 mt-1">Wajib untuk status Selesai/Dibatalkan dan untuk override.</p>
      </div>
      <div id="tError" class="hidden p-2 rounded-lg bg-rose-50 border border-rose-200 font-bold text-rose-900"></div>
      <button type="submit" class="w-full bg-teal-700 text-white font-bold py-2.5 rounded-xl text-sm">Simpan</button>
    </form>`);
  dlg.querySelector('#taskForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = dlg.querySelector('#tError');
    const status = dlg.querySelector('#tStatus').value;
    const ov = dlg.querySelector('#tOverride').value;
    const args = {
      p_task_id: task.id,
      p_expected_revision: task.revision,
      p_status: status !== task.status ? status : null,
      p_override_priority: ov !== (task.override_priority || '') ? ov : null,
      p_note: dlg.querySelector('#tNote').value.trim() || null,
      p_assigned_to: dlg.querySelector('#tAssigned').value.trim() || null
    };
    try {
      await ctx.call('update_task', args);
      ctx.closeModal();
      toast('Tugasan dikemas kini.');
      ctx.refresh();
    } catch (ex) {
      err.classList.remove('hidden');
      err.textContent = ex.network ? 'Perlu talian untuk mengemas kini tugasan.' : ex.message;
      if (ex.code === 'CONFLICT') ctx.refresh();
    }
  });
}
