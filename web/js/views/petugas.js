// Tab 5: roster (Pencalonan Petugas) — counts are computed by the server.
import { ctx, isSupervisor, isAdmin, opLocked, teamCount } from '../ctx.js';
import { $, esc, toast } from '../util.js';

const S = ctx.state;

export function init() {
  $('#rosterForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await ctx.call('roster_save', { p: {
        operation_id: S.opId, full_name: $('#rosName').value.trim(), position: $('#rosPosition').value.trim(),
        facility: $('#rosFacility').value.trim(), team: Number($('#rosTeam').value), user_id: $('#rosUser').value || null
      } });
      $('#rosName').value = '';
      $('#rosPosition').value = '';
      toast('Petugas ditambah.');
      ctx.refresh();
    } catch (ex) {
      toast(ex.message, 'error');
    }
  });
  $('#rosterBody').addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-team-for]');
    if (!sel) return;
    const row = S.roster.rows.find((r) => r.id === sel.dataset.teamFor);
    await saveRow({ ...row, team: Number(sel.value) });
  });
  $('#rosterBody').addEventListener('click', async (e) => {
    const toggle = e.target.closest('[data-toggle]');
    const del = e.target.closest('[data-delete]');
    if (toggle) {
      const row = S.roster.rows.find((r) => r.id === toggle.dataset.toggle);
      await saveRow({ ...row, confirmation: row.confirmation === 'Disahkan' ? 'Belum Disahkan' : 'Disahkan' });
    }
    if (del && window.confirm('Buang petugas ini daripada senarai pencalonan?')) {
      try {
        await ctx.call('roster_delete', { p_id: del.dataset.delete });
        ctx.refresh();
      } catch (ex) {
        toast(ex.message, 'error');
      }
    }
  });
}

async function saveRow(row) {
  try {
    await ctx.call('roster_save', { p: row });
    ctx.refresh();
  } catch (ex) {
    toast(ex.message, 'error');
    ctx.refresh();
  }
}

export async function render() {
  const r = S.roster || { required_staff: 0, confirmed: 0, remaining: 0, rows: [] };
  $('#rosterCards').innerHTML = [
    ['Keperluan petugas', r.required_staff, 'text-slate-900'],
    ['Disahkan hadir', r.confirmed, 'text-emerald-700'],
    ['Baki keperluan', r.remaining, r.remaining > 0 ? 'text-rose-700' : 'text-slate-900']
  ].map(([l, v, c]) => `<div class="bg-white rounded-2xl p-4 shadow-sm border border-slate-200"><span class="text-xs font-semibold text-slate-500 block">${l}</span><span class="text-2xl font-extrabold ${c}">${v}</span></div>`).join('');
  const editable = isSupervisor() && !opLocked();
  const n = teamCount();
  $('#rosTeam').innerHTML = Array.from({ length: n }, (_, i) => `<option value="${i + 1}">Pasukan ${i + 1}</option>`).join('');
  $('#rosterBody').innerHTML = r.rows.length ? r.rows.map((s, i) => `
    <tr class="hover:bg-slate-50">
      <td class="p-2.5 text-slate-500 rt-hide">${i + 1}</td>
      <td class="p-2.5 font-bold rt-first">${esc(s.full_name)}${s.user_id ? ' <span title="Dipautkan kepada akaun log masuk" class="text-[10px] text-teal-700">● akaun</span>' : ''}</td>
      <td class="p-2.5" data-label="Jawatan">${esc(s.position || '-')}</td>
      <td class="p-2.5" data-label="Fasiliti">${esc(s.facility || '-')}</td>
      <td class="p-2.5" data-label="Pasukan">${editable ? `<select data-team-for="${esc(s.id)}" class="rounded border border-slate-300 px-1 py-0.5">${Array.from({ length: n }, (_, t) => `<option value="${t + 1}" ${t + 1 === s.team ? 'selected' : ''}>P${t + 1}</option>`).join('')}</select>` : `P${esc(s.team)}`}</td>
      <td class="p-2.5" data-label="Pengesahan">${editable ? `<button type="button" data-toggle="${esc(s.id)}" class="text-[11px] font-bold px-2 py-0.5 rounded ${s.confirmation === 'Disahkan' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}">${esc(s.confirmation)}</button>` : esc(s.confirmation)}</td>
      <td class="p-2.5 text-right rt-full">${editable ? `<button type="button" data-delete="${esc(s.id)}" class="text-rose-600 font-bold" aria-label="Buang">✕<span class="md:hidden"> Buang</span></button>` : ''}</td>
    </tr>`).join('') : '<tr><td colspan="7" class="p-6 text-center text-slate-400 rt-full">Belum ada petugas dalam senarai.</td></tr>';

  // Linking roster rows to login accounts needs the staff list (admins only).
  if (isAdmin() && !S.staffAccounts) {
    try { S.staffAccounts = await ctx.call('admin_list_staff'); } catch (_) { S.staffAccounts = []; }
  }
  const accounts = (S.staffAccounts || []).filter((a) => a.active);
  $('#rosUser').innerHTML = '<option value="">Pautan akaun log masuk (pilihan)</option>'
    + accounts.map((a) => `<option value="${esc(a.user_id)}">${esc(a.full_name)} · ${esc(a.email)}</option>`).join('');
  $('#rosUser').classList.toggle('hidden', !isAdmin());
}
