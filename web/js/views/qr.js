// QR notices: show, reprint, A4 batch sheets and pre-printed stock cards.
import { ctx, currentOp } from '../ctx.js';
import { $, esc, toast, copyText, fmtDateTime, portalUrl, renderQr } from '../util.js';
import { modalHeader } from '../modal.js';

const S = ctx.state;

// LOCKED: the household could not be screened (follow-up notice).
// MONITOR: screened occupants report new symptoms during the monitoring window.
const CARD_TEXT = {
  LOCKED: {
    title: 'NOTIS LAWATAN SUSULAN SARINGAN KESIHATAN',
    lead: 'Imbas kod QR untuk menghantar maklum balas saringan atau memohon masa lawatan semula.',
    print: 'Pasukan kesihatan telah melawat premis ini tetapi tiada penghuni ditemui. Imbas kod QR untuk menghantar maklum balas saringan atau memohon lawatan semula.'
  },
  MONITOR: {
    title: 'KAD PEMANTAUAN GEJALA KENDIRI',
    lead: 'Rumah ini telah disaring. Imbas kod QR jika mana-mana penghuni demam atau bergejala dalam tempoh pemantauan, atau untuk memohon lawatan susulan.',
    print: 'Rumah ini telah disaring oleh pasukan kesihatan. Jika mana-mana penghuni demam atau bergejala dalam tempoh pemantauan, imbas kod QR untuk melaporkan atau memohon lawatan susulan.'
  }
};
const cardText = (n) => CARD_TEXT[n.purpose === 'MONITOR' ? 'MONITOR' : 'LOCKED'];

// Text for WhatsApp: premise code and locality only, never a name or an address.
function shareText(n, url) {
  const op = currentOp();
  const monitor = n.purpose === 'MONITOR';
  return [
    `*PKD ${op?.district || 'Muallim'} — ACD Denggi*`,
    `${monitor ? 'Pautan pemantauan gejala kendiri' : 'Pautan maklum balas saringan kesihatan'} bagi premis ${n.premise_code || '-'} (${n.locality || op?.locality || ''}).`,
    `Isi tanpa log masuk${monitor ? ' jika ada penghuni demam atau bergejala' : ''}, atau mohon lawatan susulan:`,
    url,
    `Sah sehingga: ${fmtDateTime(n.expires_at)}`
  ].join('\n');
}

export function showNotice(n) {
  const op = currentOp();
  const url = portalUrl(n.token);
  const delivered = Boolean(n.delivered_at);
  const text = cardText(n);
  const dlg = ctx.openModal(`${modalHeader(n.purpose === 'MONITOR' ? 'Kad pemantauan kendiri' : 'Notis QR susulan', `Notis ${esc(n.code)}`)}
    <div class="p-5 space-y-4">
      <div class="border-2 border-slate-800 rounded-2xl p-4 text-center space-y-2">
        <div class="text-[11px] font-extrabold uppercase tracking-wider text-teal-900">Pejabat Kesihatan Daerah ${esc(op?.district || 'Muallim')}</div>
        <div class="text-xs font-extrabold">${text.title} (ACD DENGGI)</div>
        <p class="text-[11px] text-slate-600">${esc(text.lead)}</p>
        <div id="qrBox" class="w-48 h-48 mx-auto"></div>
        <div class="text-[11px] font-mono text-left grid grid-cols-2 gap-x-3 gap-y-1">
          <div>Notis: <strong>${esc(n.code)}</strong></div><div>Premis: <strong>${esc(n.premise_code || 'BELUM DIPAUTKAN')}</strong></div>
          <div>Lokaliti: <strong>${esc(n.locality || op?.locality || '')}</strong></div><div>Talian: <strong>${esc(n.official_phone || op?.official_phone || '-')}</strong></div>
          <div class="col-span-2">Sah sehingga: <strong>${esc(fmtDateTime(n.expires_at))}</strong> · Status: <strong>${esc(n.status)}</strong></div>
        </div>
        <p class="text-[10px] text-slate-500">Tiada maklumat peribadi atau gejala dicetak pada kad ini.</p>
      </div>
      ${n.status === 'ACTIVE' ? `
      <label class="flex items-center justify-between gap-2 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold">
        <span>Notis fizikal telah ditinggalkan di premis (masa 24 jam bermula)</span>
        <input id="chkDelivered" type="checkbox" class="w-5 h-5 accent-emerald-600" ${delivered ? 'checked' : ''} />
      </label>
      <p class="text-[11px] text-slate-500">${delivered ? `Diserahkan ${esc(fmtDateTime(n.delivered_at))}${n.delivered_by_name ? ` oleh ${esc(n.delivered_by_name)}` : ''}` : 'Belum ditandakan — masa notis dijana digunakan sebagai rujukan.'}</p>` : ''}
      <div class="grid grid-cols-2 gap-2">
        ${n.status === 'ACTIVE' ? '<button id="qrShare" type="button" class="col-span-2 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">Kongsi Pautan WhatsApp (kepada penghuni premis ini sahaja)</button>' : ''}
        <button id="qrCopy" type="button" class="py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold">Salin Pautan</button>
        <button id="qrPrint" type="button" class="py-2 rounded-xl bg-slate-800 text-white text-xs font-bold">Cetak Notis</button>
        <button id="qrOpen" type="button" class="py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold">Buka Portal (Uji)</button>
        ${n.premise_id ? '<button id="qrRegen" type="button" class="py-2 rounded-xl bg-rose-600 text-white text-xs font-bold">Batal & Jana Baharu</button>' : ''}
      </div>
    </div>`);
  renderQr(dlg.querySelector('#qrBox'), url, 4);
  dlg.querySelector('#qrCopy').addEventListener('click', async () => {
    toast((await copyText(url)) ? 'Pautan portal disalin.' : 'Gagal menyalin.', 'ok');
  });
  dlg.querySelector('#qrShare')?.addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = `https://wa.me/?text=${encodeURIComponent(shareText(n, url))}`;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
  dlg.querySelector('#qrPrint').addEventListener('click', () => {
    ctx.closeModal();
    printCards([n]);
  });
  dlg.querySelector('#qrOpen').addEventListener('click', () => {
    if (!op?.is_demo && !window.confirm('Ini operasi SEBENAR. Sebarang borang yang dihantar melalui portal akan direkod sebagai respons penduduk sebenar. Buka juga?')) return;
    window.open(url, '_blank', 'noopener');
  });
  const chk = dlg.querySelector('#chkDelivered');
  if (chk) {
    chk.addEventListener('change', async () => {
      try {
        const res = await ctx.call('set_notice_delivered', { p_notice_id: n.id, p_delivered: chk.checked }, {
          queue: true, meta: { label: `Status serahan ${n.code}` }
        });
        toast(res?.queued ? 'Disimpan dalam peranti; akan dihantar apabila talian pulih.' : 'Status serahan notis dikemas kini.');
        ctx.refresh();
      } catch (e) {
        chk.checked = !chk.checked;
        toast(e.message, 'error');
      }
    });
  }
  const regen = dlg.querySelector('#qrRegen');
  if (regen) {
    regen.addEventListener('click', async () => {
      if (!window.confirm('Batalkan notis ini dan jana notis baharu? Kod QR lama tidak lagi sah.')) return;
      await issueForPremise(n.premise_id, { regenerate: true });
    });
  }
}

export async function openNoticeById(noticeId) {
  try {
    showNotice(await ctx.call('get_notice_token', { p_notice_id: noticeId }));
  } catch (e) {
    toast(e.network ? 'Perlu talian internet untuk memaparkan kod QR.' : e.message, 'error');
  }
}

export async function issueForPremise(premiseId, { regenerate = false, markDelivered = true } = {}) {
  try {
    const n = await ctx.call('issue_notice', { p_premise_id: premiseId, p_mark_delivered: markDelivered, p_regenerate: regenerate });
    showNotice(n);
    ctx.refresh();
    return n;
  } catch (e) {
    toast(e.network ? 'Kod QR hanya boleh dijana oleh pelayan (perlu talian). Gunakan kad stok pra-cetak jika tiada liputan.' : e.message, 'error');
    return null;
  }
}

export function printCards(notices) {
  const op = currentOp();
  const sheet = $('#printSheet');
  const pages = [];
  for (let i = 0; i < notices.length; i += 6) pages.push(notices.slice(i, i + 6));
  sheet.innerHTML = pages.map((page, pi) => `
    <div class="print-page">
      ${page.map((n, i) => `
        <div class="print-card">
          <div class="flex items-center justify-between border-b border-slate-300 pb-1">
            <span class="text-[9px] font-extrabold uppercase tracking-wider">PKD ${esc(op?.district || 'Muallim')} · ACD Denggi</span>
            <span class="text-[9px] font-mono font-bold">${esc(n.code)}</span>
          </div>
          <div class="text-[11px] font-extrabold mt-1">${cardText(n).title}</div>
          <p class="text-[9.5px] leading-snug">${esc(cardText(n).print)} <em>Scan for English: EN.</em></p>
          <div class="flex items-start gap-2 mt-1">
            <div class="w-28 h-28 shrink-0" data-qr="${pi}-${i}"></div>
            <div class="text-[9px] font-mono space-y-0.5">
              <div><strong>Lokaliti:</strong> ${esc(n.locality || op?.locality || '')}</div>
              <div><strong>Premis:</strong> ${n.premise_code ? esc(n.premise_code) : '________________'}</div>
              <div><strong>Pasukan:</strong> ${esc(n.team || '-')}</div>
              <div><strong>Sah sehingga:</strong> ${n.is_stock_card && n.status === 'UNASSIGNED' ? '72 jam selepas diserahkan' : esc(fmtDateTime(n.expires_at))}</div>
              <div><strong>Talian rasmi:</strong> ${esc(n.official_phone || op?.official_phone || '')}</div>
            </div>
          </div>
          <div class="text-[8px] text-slate-500 border-t border-slate-200 pt-0.5 mt-1">Kad ini tidak memaparkan maklumat peribadi atau gejala penghuni.</div>
        </div>`).join('')}
    </div>`).join('');
  pages.forEach((page, pi) => page.forEach((n, i) => renderQr(sheet.querySelector(`[data-qr="${pi}-${i}"]`), portalUrl(n.token), 3)));
  setTimeout(() => window.print(), 150);
}

export function openBatchModal() {
  const locked = (S.premises || []).filter((p) => p.latest_status === '2' && !p.ever_visited);
  const withoutNotice = locked.filter((p) => !p.notice || p.notice.status !== 'ACTIVE');
  const screened = (S.premises || []).filter((p) => p.latest_status === '1');
  const noMonitor = screened.filter((p) => !p.notice || p.notice.status !== 'ACTIVE' || p.notice.purpose !== 'MONITOR');
  const dlg = ctx.openModal(`${modalHeader('Cetakan A4', 'Kad Notis QR & Stok Kad Pra-Cetak')}
    <div class="p-5 space-y-4 text-xs">
      <label class="flex items-center gap-2 p-3 rounded-xl border border-slate-200 bg-white font-bold"><input id="batchMarkDelivered" type="checkbox" class="w-4 h-4" /> Tandakan kad yang dijana sebagai telah diserahkan sekarang</label>
      <div class="p-3 rounded-xl border border-amber-200 bg-amber-50 space-y-2">
        <strong class="text-amber-950">1. Helaian A4 untuk premis berkunci (Kod 2)</strong>
        <p>${locked.length} premis berkunci · ${withoutNotice.length} belum ada notis aktif. Notis dijana di pelayan (6 kad setiap helaian A4).</p>
        <button id="batchLocked" type="button" class="w-full py-2 rounded-xl bg-amber-500 font-bold" ${locked.length ? '' : 'disabled'}>Jana & Cetak ${locked.length} Notis</button>
      </div>
      <div class="p-3 rounded-xl border border-emerald-200 bg-emerald-50 space-y-2">
        <strong class="text-emerald-950">2. Kad pemantauan kendiri untuk premis disaring (Kod 1)</strong>
        <p>${screened.length} premis disaring · ${noMonitor.length} belum ada kad pemantauan aktif. Kad sah ${esc(currentOp()?.monitor_days || 14)} hari; penghuni melaporkan gejala baharu atau memohon lawatan tanpa log masuk.</p>
        <button id="batchMonitor" type="button" class="w-full py-2 rounded-xl bg-emerald-600 text-white font-bold" ${noMonitor.length ? '' : 'disabled'}>Jana & Cetak ${noMonitor.length} Kad Pemantauan</button>
      </div>
      <div class="p-3 rounded-xl border border-indigo-200 bg-indigo-50 space-y-2">
        <strong class="text-indigo-950">3. Kad stok pra-cetak (sebelum premis diketahui)</strong>
        <p>Kad berstatus UNASSIGNED tidak membuka borang sehingga dipautkan kepada premis di lapangan — berguna bila tiada liputan internet.</p>
        <div class="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
          <select id="stockCount" class="rounded-lg border border-slate-300 px-2 py-1.5"><option>6</option><option>12</option><option>18</option><option>24</option><option>30</option></select>
          <select id="stockTeam" class="rounded-lg border border-slate-300 px-2 py-1.5"><option value="">Semua pasukan</option>${Array.from({ length: currentOp()?.team_count || 6 }, (_, i) => `<option value="${i + 1}">Pasukan ${i + 1}</option>`).join('')}</select>
        </div>
        <button id="batchStock" type="button" class="w-full py-2 rounded-xl bg-indigo-600 text-white font-bold">Jana & Cetak Kad Stok</button>
      </div>
      <div class="p-3 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
        <strong>4. Cetak semula kad stok yang belum dipautkan</strong>
        <p>${(S.notices || []).filter((n) => n.status === 'UNASSIGNED').length} kad stok belum dipautkan.</p>
        <button id="batchReprint" type="button" class="w-full py-2 rounded-xl bg-white border border-slate-300 font-bold">Cetak Semula</button>
      </div>
    </div>`);
  dlg.querySelector('#batchLocked').addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Menjana…';
    const markDelivered = dlg.querySelector('#batchMarkDelivered').checked;
    const out = [];
    try {
      for (const p of locked) {
        out.push(await ctx.call('issue_notice', { p_premise_id: p.id, p_mark_delivered: markDelivered, p_regenerate: false }));
      }
      ctx.closeModal();
      printCards(out);
      ctx.refresh();
    } catch (err) {
      toast(err.network ? 'Perlu talian internet untuk menjana notis.' : err.message, 'error');
      e.target.disabled = false;
      e.target.textContent = 'Cuba semula';
    }
  });
  dlg.querySelector('#batchMonitor').addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Menjana…';
    const markDelivered = dlg.querySelector('#batchMarkDelivered').checked;
    const out = [];
    try {
      for (const p of noMonitor) {
        out.push(await ctx.call('issue_notice', { p_premise_id: p.id, p_mark_delivered: markDelivered, p_regenerate: false, p_purpose: 'MONITOR' }));
      }
      ctx.closeModal();
      printCards(out);
      ctx.refresh();
    } catch (err) {
      toast(err.network ? 'Perlu talian internet untuk menjana kad.' : err.message, 'error');
      e.target.disabled = false;
      e.target.textContent = 'Cuba semula';
    }
  });
  dlg.querySelector('#batchStock').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const team = dlg.querySelector('#stockTeam').value;
      const cards = await ctx.call('generate_stock_cards', {
        p_operation_id: S.opId, p_count: Number(dlg.querySelector('#stockCount').value), p_team: team ? Number(team) : null
      });
      ctx.closeModal();
      printCards(cards);
      ctx.refresh();
    } catch (err) {
      toast(err.network ? 'Perlu talian internet untuk menjana kad stok.' : err.message, 'error');
      e.target.disabled = false;
    }
  });
  dlg.querySelector('#batchReprint').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const unassigned = (S.notices || []).filter((n) => n.status === 'UNASSIGNED');
      const cards = [];
      for (const n of unassigned) cards.push(await ctx.call('get_notice_token', { p_notice_id: n.id }));
      ctx.closeModal();
      if (cards.length) printCards(cards);
      else toast('Tiada kad stok untuk dicetak.', 'warn');
    } catch (err) {
      toast(err.message, 'error');
      e.target.disabled = false;
    }
  });
}

