// Staff account administration (admins only). Login accounts themselves are
// created in the Supabase dashboard; here an admin assigns the role and status.
import { ctx, isAdmin, myDistrict } from '../ctx.js';
import { districtList } from './operation.js';
import { $, esc, toast } from '../util.js';
import { modalHeader } from '../modal.js';

const S = ctx.state;

export function init() {
  $('#btnOpenAdmin').addEventListener('click', open);
}

async function open() {
  if (!isAdmin()) return;
  let list = [];
  try {
    list = await ctx.call('admin_list_staff');
    S.staffAccounts = list;
  } catch (e) {
    toast(e.message, 'error');
    return;
  }
  const dlg = ctx.openModal(`${modalHeader('Pentadbiran', 'Akaun Petugas')}
    <div class="p-5 space-y-4 text-xs">
      <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 leading-relaxed">
        <strong>Langkah:</strong> 1) Cipta akaun log masuk di Supabase → Authentication → Users → <em>Add user</em> (e-mel + kata laluan, <em>Auto confirm</em>).
        2) Daftarkan e-mel itu di bawah dengan peranan dan daerah. Pengguna menukar kata laluan sendiri selepas log masuk pertama.
        <br><strong>Daerah akses:</strong> akaun hanya melihat dan mengubah operasi daerahnya. Pilihan <em>Semua daerah</em> untuk pentadbir negeri sahaja.
      </div>
      <form id="staffForm" class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input id="sEmail" type="email" required placeholder="E-mel akaun" class="rounded-xl border border-slate-300 px-3 py-2" />
        <input id="sName" type="text" required minlength="2" maxlength="120" placeholder="Nama penuh" class="rounded-xl border border-slate-300 px-3 py-2" />
        <select id="sRole" class="rounded-xl border border-slate-300 bg-white px-3 py-2">
          <option value="petugas">Petugas (rekod lawatan, susulan)</option>
          <option value="penyelia">Penyelia (+ operasi, roster, pengesahan, pembatalan)</option>
          <option value="admin">Pentadbir (+ akaun petugas)</option>
        </select>
        <input id="sFacility" type="text" maxlength="80" placeholder="Fasiliti (cth. KKTM)" class="rounded-xl border border-slate-300 px-3 py-2" />
        <select id="sDistrict" aria-label="Daerah akses" class="rounded-xl border border-slate-300 bg-white px-3 py-2">${districtOptions()}</select>
        <label class="flex items-center gap-2 font-bold"><input id="sActive" type="checkbox" checked class="w-4 h-4" /> Aktif</label>
        <button type="submit" class="bg-teal-700 text-white font-bold py-2 rounded-xl">Simpan akaun</button>
      </form>
      <div class="overflow-x-auto"><table class="w-full">
        <thead><tr class="bg-slate-100 font-bold"><th class="p-2 text-left">Nama</th><th class="p-2 text-left">E-mel</th><th class="p-2">Peranan</th><th class="p-2">Daerah</th><th class="p-2">Status</th><th class="p-2"></th></tr></thead>
        <tbody id="staffRows">${rowsHtml(list)}</tbody>
      </table></div>
    </div>`, { wide: true });
  dlg.querySelector('#staffRows').addEventListener('click', (e) => {
    const b = e.target.closest('[data-edit]');
    if (!b) return;
    const s = list.find((x) => x.user_id === b.dataset.edit);
    dlg.querySelector('#sEmail').value = s.email || '';
    dlg.querySelector('#sName').value = s.full_name;
    dlg.querySelector('#sRole').value = s.role;
    dlg.querySelector('#sFacility').value = s.facility || '';
    dlg.querySelector('#sActive').checked = s.active;
    dlg.querySelector('#sDistrict').value = s.district || '*';
  });
  dlg.querySelector('#staffForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await ctx.call('admin_upsert_staff', {
        p_email: dlg.querySelector('#sEmail').value.trim(), p_full_name: dlg.querySelector('#sName').value.trim(),
        p_role: dlg.querySelector('#sRole').value, p_facility: dlg.querySelector('#sFacility').value.trim() || null,
        p_active: dlg.querySelector('#sActive').checked, p_district: dlg.querySelector('#sDistrict').value
      });
      list = await ctx.call('admin_list_staff');
      S.staffAccounts = list;
      dlg.querySelector('#staffRows').innerHTML = rowsHtml(list);
      dlg.querySelector('#staffForm').reset();
      toast('Akaun petugas disimpan.');
    } catch (ex) {
      toast(ex.message, 'error');
    }
  });
}

// A district admin can only give their own district; an all-district admin can
// give any district, or every district (listed last so it is never picked by default).
function districtOptions() {
  if (myDistrict()) return `<option value="${esc(myDistrict())}">PKD ${esc(myDistrict())}</option>`;
  return `${districtList().map((d) => `<option value="${esc(d)}" ${d === 'Muallim' ? 'selected' : ''}>PKD ${esc(d)}</option>`).join('')}
    <option value="*">Semua daerah (pentadbir negeri)</option>`;
}

function rowsHtml(list) {
  const roles = { admin: 'Pentadbir', penyelia: 'Penyelia', petugas: 'Petugas' };
  return list.map((s) => `<tr class="border-b border-slate-100">
    <td class="p-2 font-bold">${esc(s.full_name)}</td><td class="p-2">${esc(s.email || '')}</td>
    <td class="p-2 text-center">${esc(roles[s.role] || s.role)}</td>
    <td class="p-2 text-center">${s.district ? `PKD ${esc(s.district)}` : '<strong>Semua daerah</strong>'}</td>
    <td class="p-2 text-center">${s.active ? '<span class="text-emerald-700 font-bold">Aktif</span>' : '<span class="text-slate-400">Tidak aktif</span>'}</td>
    <td class="p-2 text-right"><button type="button" data-edit="${esc(s.user_id)}" class="px-2 py-1 rounded bg-slate-100 font-bold">Ubah</button></td></tr>`).join('');
}
