// Referral facilities of a district (admins and supervisors). When a resident
// reports symptoms or a warning sign through the QR portal, these are listed
// with call and directions buttons, nearest first from the premise when every
// facility of that kind has coordinates.
import { ctx, isSupervisor, myDistrict, currentOp } from '../ctx.js';
import { districtList } from './operation.js';
import { $, esc, toast } from '../util.js';
import { modalHeader } from '../modal.js';

const KIND = { KK: 'Klinik Kesihatan', HOSPITAL: 'Hospital (Jabatan Kecemasan)' };
let list = [];
let district = null;

export function init() {
  $('#btnOpenFacilities').addEventListener('click', open);
}

async function load() {
  list = await ctx.call('list_facilities', { p_district: district });
}

async function open() {
  if (!isSupervisor()) return;
  district = myDistrict() || currentOp()?.district || 'Muallim';
  try {
    await load();
  } catch (e) {
    toast(e.network ? 'Perlu talian internet untuk mengurus fasiliti.' : e.message, 'error');
    return;
  }
  const dlg = ctx.openModal(`${modalHeader('Rujukan penduduk', 'Fasiliti Kesihatan Terdekat')}
    <div class="p-5 space-y-4 text-xs">
      <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 leading-relaxed">
        Penduduk yang melaporkan <strong>gejala</strong> melalui QR dirujuk ke <strong>klinik kesihatan</strong> terdekat; yang melaporkan <strong>tanda amaran</strong> ke <strong>Jabatan Kecemasan hospital</strong>. Senarai disusun mengikut jarak dari lokasi premis apabila <em>semua</em> fasiliti sejenis mempunyai koordinat; jika tidak, mengikut nombor susunan.
        Pastikan nombor telefon dan waktu operasi telah disahkan.
      </div>
      ${myDistrict() ? `<p class="font-bold text-teal-900">Senarai PKD ${esc(district)}</p>` : `
      <div><label for="facDistrict" class="block font-bold mb-1">Daerah senarai</label>
        <select id="facDistrict" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold">
          ${districtList().map((d) => `<option ${d === district ? 'selected' : ''}>${esc(d)}</option>`).join('')}
        </select></div>`}
      <div id="facWarn" class="hidden p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 font-semibold"></div>
      <div id="facRows" class="space-y-2"></div>
      <form id="facForm" class="grid grid-cols-1 sm:grid-cols-2 gap-2 p-3 rounded-xl border border-teal-200 bg-teal-50/60" novalidate>
        <p id="facFormTitle" class="sm:col-span-2 font-extrabold text-teal-950 text-sm">Tambah fasiliti</p>
        <input type="hidden" id="facId" />
        <div class="sm:col-span-2"><label for="facName" class="block font-bold mb-1">Nama fasiliti *</label>
          <input id="facName" type="text" maxlength="120" placeholder="Contoh: Klinik Kesihatan Behrang" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></div>
        <div><label for="facKind" class="block font-bold mb-1">Jenis</label>
          <select id="facKind" class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="KK">${KIND.KK}</option><option value="HOSPITAL">${KIND.HOSPITAL}</option></select></div>
        <div><label for="facPhone" class="block font-bold mb-1">No. telefon</label>
          <input id="facPhone" type="tel" maxlength="40" placeholder="Contoh: 05-459 1234" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></div>
        <div class="sm:col-span-2"><label for="facHours" class="block font-bold mb-1">Waktu operasi</label>
          <input id="facHours" type="text" maxlength="120" placeholder="Contoh: Isnin-Jumaat 8.00 pagi - 5.00 petang" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></div>
        <div class="sm:col-span-2"><label for="facAddress" class="block font-bold mb-1">Alamat (pilihan)</label>
          <input id="facAddress" type="text" maxlength="200" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></div>
        <div><label for="facCoords" class="block font-bold mb-1">Koordinat (lat, lng)</label>
          <input id="facCoords" type="text" inputmode="decimal" placeholder="Salin dari Google Maps: 3.6887, 101.5243" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></div>
        <div><label for="facSource" class="block font-bold mb-1">Sumber koordinat</label>
          <input id="facSource" type="text" maxlength="80" placeholder="Contoh: Disahkan PKD" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></div>
        <div><label for="facOrder" class="block font-bold mb-1">Nombor susunan (0-999)</label>
          <input id="facOrder" type="number" min="0" max="999" inputmode="numeric" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></div>
        <label class="flex items-center gap-2 font-bold self-end pb-2"><input id="facActive" type="checkbox" checked class="w-4 h-4" /> Aktif (dipaparkan kepada penduduk)</label>
        <p id="facError" class="hidden sm:col-span-2 p-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-900 font-bold" role="alert"></p>
        <div class="sm:col-span-2 flex flex-wrap gap-2">
          <button type="submit" class="flex-1 bg-teal-700 text-white font-bold py-2 rounded-xl">Simpan fasiliti</button>
          <button id="facReset" type="button" class="bg-white border border-slate-300 font-bold px-4 py-2 rounded-xl">Kosongkan</button>
        </div>
      </form>
    </div>`, { wide: true });

  const render = () => {
    dlg.querySelector('#facRows').innerHTML = list.length ? list.map((f) => `
      <div class="p-3 rounded-xl border ${f.active ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-70'} flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div class="min-w-0 space-y-0.5">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-sm font-extrabold text-slate-900">${esc(f.name)}</span>
            <span class="text-[10px] font-bold px-2 py-0.5 rounded ${f.kind === 'HOSPITAL' ? 'bg-rose-100 text-rose-800' : 'bg-teal-100 text-teal-900'}">${esc(KIND[f.kind] || f.kind)}</span>
            ${f.active ? '' : '<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-200 text-slate-700">Tidak aktif</span>'}
          </div>
          <div class="text-slate-600">${f.phone ? `Tel: ${esc(f.phone)}` : '<span class="text-amber-800 font-bold">Tiada no. telefon</span>'}${f.hours ? ` · ${esc(f.hours)}` : ''}</div>
          <div class="text-slate-500">${f.latitude != null ? `Koordinat ${esc(Number(f.latitude).toFixed(5))}, ${esc(Number(f.longitude).toFixed(5))}${f.coords_source ? ` · ${esc(f.coords_source)}` : ''}` : '<span class="text-amber-800 font-bold">Tiada koordinat</span>'} · Susunan ${esc(f.sort_order)}</div>
        </div>
        <button type="button" data-edit="${esc(f.id)}" class="shrink-0 text-xs font-bold bg-slate-800 text-white px-3 py-1.5 rounded-lg">Kemas kini</button>
      </div>`).join('') : `<div class="p-4 rounded-xl bg-slate-50 border border-dashed border-slate-300 text-center text-slate-600">Tiada fasiliti untuk PKD ${esc(district)}. Penduduk akan melihat teks rujukan operasi dan carian Google Maps.</div>`;
    const gaps = ['KK', 'HOSPITAL'].map((kind) => {
      const active = list.filter((f) => f.active && f.kind === kind);
      const missing = active.filter((f) => f.latitude == null).length;
      return active.length > 1 && missing ? `${KIND[kind]}: ${missing} daripada ${active.length} tiada koordinat, jadi senarai ${kind === 'KK' ? 'klinik' : 'hospital'} dipaparkan mengikut nombor susunan (bukan jarak).` : '';
    }).filter(Boolean);
    const warn = dlg.querySelector('#facWarn');
    warn.classList.toggle('hidden', gaps.length === 0);
    warn.innerHTML = gaps.map(esc).join('<br>');
  };

  const fill = (f) => {
    dlg.querySelector('#facFormTitle').textContent = f ? `Kemas kini: ${f.name}` : 'Tambah fasiliti';
    dlg.querySelector('#facId').value = f?.id || '';
    dlg.querySelector('#facName').value = f?.name || '';
    dlg.querySelector('#facKind').value = f?.kind || 'KK';
    dlg.querySelector('#facPhone').value = f?.phone || '';
    dlg.querySelector('#facHours').value = f?.hours || '';
    dlg.querySelector('#facAddress').value = f?.address || '';
    dlg.querySelector('#facCoords').value = f?.latitude != null ? `${f.latitude}, ${f.longitude}` : '';
    dlg.querySelector('#facSource').value = f?.coords_source || '';
    dlg.querySelector('#facOrder').value = f?.sort_order ?? '';
    dlg.querySelector('#facActive').checked = f ? f.active : true;
    dlg.querySelector('#facError').classList.add('hidden');
  };

  render();
  dlg.querySelector('#facDistrict')?.addEventListener('change', async (e) => {
    district = e.target.value;
    try {
      await load();
      fill(null);
      render();
    } catch (ex) {
      toast(ex.message, 'error');
    }
  });
  dlg.querySelector('#facRows').addEventListener('click', (e) => {
    const b = e.target.closest('[data-edit]');
    if (!b) return;
    fill(list.find((f) => f.id === b.dataset.edit));
    dlg.querySelector('#facName').focus();
  });
  dlg.querySelector('#facReset').addEventListener('click', () => fill(null));
  dlg.querySelector('#facForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = dlg.querySelector('#facError');
    const showErr = (m) => { err.textContent = m; err.classList.remove('hidden'); };
    const coords = dlg.querySelector('#facCoords').value.trim();
    let lat = null;
    let lng = null;
    if (coords) {
      const m = coords.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
      if (!m || Math.abs(Number(m[1])) > 90 || Math.abs(Number(m[2])) > 180) {
        return showErr('Koordinat tidak sah. Gunakan format "lat, lng", contoh 3.6887, 101.5243.');
      }
      lat = Number(m[1]);
      lng = Number(m[2]);
    }
    const order = dlg.querySelector('#facOrder').value;
    try {
      await ctx.call('save_facility', {
        p: {
          id: dlg.querySelector('#facId').value || null,
          district,
          name: dlg.querySelector('#facName').value.trim(),
          kind: dlg.querySelector('#facKind').value,
          phone: dlg.querySelector('#facPhone').value.trim(),
          hours: dlg.querySelector('#facHours').value.trim(),
          address: dlg.querySelector('#facAddress').value.trim(),
          latitude: lat,
          longitude: lng,
          coords_source: dlg.querySelector('#facSource').value.trim(),
          sort_order: order === '' ? null : Number(order),
          active: dlg.querySelector('#facActive').checked
        }
      });
      await load();
      fill(null);
      render();
      toast('Fasiliti disimpan.');
    } catch (ex) {
      showErr(ex.network ? 'Perlu talian internet untuk menyimpan.' : ex.message);
    }
  });
}
