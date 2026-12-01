// Layout audit: opens every screen, dialog and the resident portal at phone,
// tablet and desktop widths and reports layout defects that a person would see
// as "clipped", "overlapping" or "sideways scrolling":
//   page-horizontal-scroll  the page is wider than the screen
//   outside-viewport        an element sticks out past the screen edge
//   truncated-text          text cut off by overflow/ellipsis
//   select-truncated        the chosen option of a dropdown does not fit
//   overlap                 two buttons/labels/texts/images cover each other
//   wrapped-chip            a pill/badge that wrapped onto two lines
// and, at phone widths (< 768px), what makes field use hard:
//   small-target            a button or field smaller than 44 x 44px
//   input-zoom              a field with text under 16px (iOS zooms in on tap)
//   tiny-text               text smaller than 12px
// Runs against the local dev server (no Supabase needed).
//   node tests/e2e/layout-audit.mjs            -> report, exit 1 on defects
//   LAYOUT_SHOTS=1 node tests/e2e/layout-audit.mjs  -> also save screenshots
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

process.env.DEV_DB = process.env.DEV_DB || 'nadimu_layout';
const { start, DEV_USERS } = await import('../../scripts/dev-server.mjs');

const PORT = Number(process.env.LAYOUT_PORT || 8798);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.E2E_OUT || path.resolve('test-results');
const SHOTS = process.env.LAYOUT_SHOTS === '1';
// Every visual theme is audited (web/config.js `theme`), so switching theme is safe.
const THEMES = (process.env.LAYOUT_THEMES || 'asal,rujukan,lapangan').split(',');
const VIEWPORTS = (process.env.LAYOUT_VIEWPORTS || '360x740,375x667,390x844,768x1024,1280x900')
  .split(',').map((s) => { const [w, h] = s.split('x').map(Number); return { w, h }; });
fs.mkdirSync(OUT, { recursive: true });

// --------------------------------------------------------------------------
// In-page detector. `rootSel` limits the check to one region (a dialog, the
// bottom navigation); fixed-position regions and bars that stick to the bottom
// of the screen (they float over the content by design) are checked on their own.
// --------------------------------------------------------------------------
function detect(rootSel) {
  const root = rootSel ? document.querySelector(rootSel) : document.body;
  if (!root) return [{ type: 'missing-root', el: rootSel }];
  const out = [];
  const vw = document.documentElement.clientWidth;
  const visible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    if (el.classList.contains('sr-only')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const insideFixed = (el) => {
    for (let p = el; p && p !== root; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.position === 'fixed' || (cs.position === 'sticky' && cs.bottom !== 'auto')) return true;
    }
    return false;
  };
  const inHScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
    return false;
  };
  const ownText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const textLines = (el) => {
    const tops = new Set();
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const rr of range.getClientRects()) if (rr.width > 0) tops.add(Math.round(rr.top));
    }
    return tops.size;
  };
  // Part of an element that can actually be seen: cut by every ancestor that
  // clips its content (scroll boxes, overflow hidden).
  const visibleBox = (rect, el) => {
    let { left, top, right, bottom } = rect;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const pcs = getComputedStyle(p);
      if (pcs.overflowX !== 'visible' || pcs.overflowY !== 'visible') {
        const pr = p.getBoundingClientRect();
        left = Math.max(left, pr.left); top = Math.max(top, pr.top);
        right = Math.min(right, pr.right); bottom = Math.min(bottom, pr.bottom);
      }
    }
    return { left, top, right, bottom };
  };
  const name = (el) => {
    const t = (el.innerText || el.value || el.getAttribute('aria-label') || el.alt || '')
      .trim().replace(/\s+/g, ' ').slice(0, 48);
    return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} "${t}"`;
  };

  if (!rootSel) {
    const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    if (sw > vw + 1) out.push({ type: 'page-horizontal-scroll', detail: `${sw}px > ${vw}px` });
  }

  const all = [...root.querySelectorAll('*')].filter((el) => visible(el) && !insideFixed(el) && !el.closest('.leaflet-container'));
  for (const el of all) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (!inHScroller(el) && (r.right > vw + 1 || r.left < -1)) {
      out.push({ type: 'outside-viewport', el: name(el), detail: `${Math.round(r.left)}..${Math.round(r.right)} of ${vw}` });
    }
    const clips = cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.textOverflow === 'ellipsis';
    if (clips && ownText(el) && el.scrollWidth > el.clientWidth + 1) {
      out.push({ type: 'truncated-text', el: name(el), detail: `${el.scrollWidth} > ${el.clientWidth}` });
    }
    // pills/badges (fully rounded, small) must keep their text on one line
    const radius = parseFloat(cs.borderTopLeftRadius) || 0;
    if (radius >= r.height / 2 - 1 && r.height < 80 && ownText(el) && el.tagName !== 'BUTTON' && textLines(el) > 1) {
      out.push({ type: 'wrapped-chip', el: name(el), detail: `${textLines(el)} lines` });
    }
  }

  // Field use on phones: thumb-sized targets, no zoom-on-tap, readable text.
  if (vw < 768) {
    for (const el of all) {
      const cs = getComputedStyle(el);
      if (/^(BUTTON|SELECT|TEXTAREA|INPUT|SUMMARY)$/.test(el.tagName) && !/^(checkbox|radio|hidden|range)$/.test(el.type)) {
        const r = el.getBoundingClientRect();
        if (r.width < 43.5 || r.height < 43.5) out.push({ type: 'small-target', el: name(el), detail: `${Math.round(r.width)}x${Math.round(r.height)}px` });
        if (/^(SELECT|TEXTAREA|INPUT)$/.test(el.tagName) && parseFloat(cs.fontSize) < 16) out.push({ type: 'input-zoom', el: name(el), detail: cs.fontSize });
      }
      if (ownText(el) && parseFloat(cs.fontSize) < 12) out.push({ type: 'tiny-text', el: name(el), detail: cs.fontSize });
    }
  }

  const canvas = document.createElement('canvas').getContext('2d');
  for (const s of root.querySelectorAll('select')) {
    if (!visible(s) || insideFixed(s) || s.selectedIndex < 0) continue;
    const cs = getComputedStyle(s);
    canvas.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const textW = canvas.measureText(s.options[s.selectedIndex].text).width;
    const avail = s.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    if (textW > avail + 1) out.push({ type: 'select-truncated', el: name(s), detail: `${Math.round(textW)} > ${Math.round(avail)}` });
  }

  const leaves = all.filter((el) => /^(BUTTON|A|SELECT|INPUT|TEXTAREA|IMG|LABEL|H1|H2|H3)$/.test(el.tagName)
    || (ownText(el) && el.children.length === 0));
  const boxes = leaves.map((el) => (getComputedStyle(el).display === 'inline'
    ? [...el.getClientRects()] : [el.getBoundingClientRect()]).map((rr) => visibleBox(rr, el)));
  const overlapOf = (ba, bb) => {
    let best = null;
    for (const ra of ba) {
      for (const rb of bb) {
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (w > 2 && h > 2 && (!best || w * h > best.w * best.h)) best = { w, h };
      }
    }
    return best;
  };
  for (let i = 0; i < leaves.length; i++) {
    for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i]; const b = leaves[j];
      if (a.contains(b) || b.contains(a)) continue;
      const o = overlapOf(boxes[i], boxes[j]);
      if (o) out.push({ type: 'overlap', el: name(a), other: name(b), detail: `${Math.round(o.w)}x${Math.round(o.h)}px` });
    }
  }
  return out;
}

// --------------------------------------------------------------------------
const server = await start({ reset: true, port: PORT });
// Map tiles are never fetched from OpenStreetMap by the audit: a blank tile is served instead.
const BLANK_TILE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const stubTiles = (c) => c.route('https://tile.openstreetmap.org/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: BLANK_TILE }));
const browser = await chromium.launch();
const report = [];
const errors = [];
let theme = THEMES[0];

// Serve config.js with the theme under test. Service workers are blocked in the
// audit contexts so this substitution is never bypassed.
async function useTheme(context, name) {
  await context.route('**/config.js', async (route) => {
    const res = await route.fetch();
    const text = await res.text();
    const body = /theme:\s*['"]/.test(text)
      ? text.replace(/theme:\s*(['"])[^'"]*\1/, `theme: '${name}'`)
      : text.replace(/\};\s*$/, `, theme: '${name}' };`);
    if (!body.includes(`theme: '${name}'`)) throw new Error(`could not set theme ${name} in config.js`);
    await route.fulfill({ response: res, body });
  });
}

async function check(page, vp, state, rootSel, shotName) {
  await page.evaluate(() => document.fonts && document.fonts.ready);
  const shown = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  if (shown !== theme) errors.push(`${theme} ${vp.w}x${vp.h} ${state}: page shows theme "${shown}", expected "${theme}"`);
  if (!rootSel) await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(250);
  const issues = await page.evaluate(detect, rootSel || null);
  for (const i of issues) report.push({ vp: `${vp.w}x${vp.h}`, state: `${theme}/${state}`, ...i });
  if (SHOTS && shotName) {
    await page.screenshot({ path: path.join(OUT, `${theme}-${vp.w}-${shotName}.png`), fullPage: !rootSel });
  }
}

const admin = DEV_USERS.find((u) => u.role === 'admin');
async function login(page) {
  await page.goto(`${BASE}/`);
  await page.fill('#loginEmail', admin.email);
  await page.fill('#loginPassword', admin.password);
  await page.click('#loginButton');
  await page.waitForSelector('#appView:not(.hidden)');
}

// One-time setup: demo operation with realistic data, saved session.
const setupCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await setupCtx.addInitScript(() => { try { localStorage.setItem('nadimu:demo', '1'); } catch (_) {} });
const setup = await setupCtx.newPage();
await login(setup);
await setup.click('#btnNoOpSeedDemo');
await setup.waitForFunction(() => document.querySelector('#opSelect')?.value && document.querySelector('#kpiRatio')?.textContent.includes('premis'));
await setup.waitForTimeout(800);
await setup.locator('.tab-btn[data-tab="borang"]:visible').first().click();
await setup.fill('#inpAddress', 'Audit Peta 1');
if (await setup.isVisible('#btnGpsManual')) await setup.click('#btnGpsManual'); // phones only; on desktop the fields are always shown
await setup.fill('#inpLat', '3.6901');
await setup.fill('#inpLng', '101.5199');
await setup.click('.status-btn[data-status="1"]');
await setup.click('#btnStepNext');
await setup.fill('#inpOccupants', '3');
await setup.click('#btnStepNext');
await setup.click('#btnSaveVisit');
await setup.waitForSelector('#visitTableBody >> text=Audit Peta 1');
await setup.evaluate(() => { try { localStorage.removeItem('nadimu:tab'); } catch (_) {} });
const storageState = await setupCtx.storageState();
await setupCtx.close();

async function openUserMenu(page) {
  if (await page.locator('#userMenu').isHidden()) await page.click('#btnUserMenu');
  await page.waitForSelector('#userMenu:not(.hidden)');
}
const tab = async (page, name) => {
  await page.locator(`.tab-btn[data-tab="${name}"]:visible`).first().click();
  await page.waitForTimeout(400);
};
const closeModal = async (page) => {
  await page.keyboard.press('Escape');
  await page.waitForSelector('[role="dialog"]', { state: 'detached' }).catch(() => {});
};
async function modal(page, vp, state, opener, shot) {
  try {
    await opener();
    await page.waitForSelector('[role="dialog"]', { timeout: 5000 });
    await check(page, vp, state, '[role="dialog"]', shot);
  } catch (e) {
    errors.push(`${theme} ${vp.w}x${vp.h} ${state}: ${e.message.split('\n')[0]}`);
  }
  await closeModal(page);
}

for (const vp of THEMES.flatMap((t) => VIEWPORTS.map((v) => ({ ...v, theme: t })))) {
  theme = vp.theme;
  const phone = vp.w < 768;
  // Login screen
  const anonCtx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  await useTheme(anonCtx, theme);
  await stubTiles(anonCtx);
  const anon = await anonCtx.newPage();
  await anon.goto(`${BASE}/`);
  await check(anon, vp, 'login', null, 'login');
  await anonCtx.close();

  const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, isMobile: phone, hasTouch: phone, storageState, serviceWorkers: 'block' });
  await useTheme(ctx, theme);
  await stubTiles(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${theme} ${vp.w}: PAGEERROR ${e.message}`));
  page.on('dialog', (d) => d.accept());
  await page.goto(`${BASE}/`);
  await page.waitForSelector('#appView:not(.hidden)');
  await page.waitForFunction(() => document.querySelector('#kpiRatio')?.textContent.includes('premis'));

  // Dashboard (with both collapsible tables open)
  await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
  await page.waitForSelector('#opMap path.leaflet-interactive', { timeout: 10000 })
    .catch(() => errors.push(`${theme} ${vp.w}x${vp.h} dashboard: no marker on the live map`));
  await check(page, vp, 'dashboard', null, 'dashboard');
  await check(page, vp, 'dashboard-brief', '#briefCard', null);
  await check(page, vp, 'dashboard-map', '#mapCard', null);
  if (phone) await check(page, vp, 'bottom-nav', 'nav[aria-label="Navigasi mudah alih"]', null);

  // Header menus
  try {
    await openUserMenu(page);
    await check(page, vp, 'user-menu', '#userMenu', 'user-menu');
    await page.keyboard.press('Escape');
    await page.mouse.click(5, vp.h - 120);
  } catch (e) { errors.push(`${theme} ${vp.w} user-menu: ${e.message.split('\n')[0]}`); }

  // Borang, one part at a time: A with Kod 1, then B and C; Kod 2 (B not
  // needed, C has the extra QR button); then the existing-premise picker.
  await tab(page, 'borang');
  await page.click('.status-btn[data-status="1"]');
  await check(page, vp, 'borang-a', null, 'borang-a');
  await check(page, vp, 'borang-bar-a', '.form-actions', null);
  if (phone) {
    await page.click('#btnGpsManual');
    await check(page, vp, 'borang-gps-manual', '#gpsManualGrid', null);
    await page.click('#btnGpsManual');
  }
  try {
    await page.fill('#inpAddress', 'Audit Susun Atur 1');
    await page.click('#btnStepNext');
    await page.waitForSelector('#stepB:not(.hidden)', { timeout: 5000 });
    await check(page, vp, 'borang-b', null, 'borang-b');
    await check(page, vp, 'borang-bar-b', '.form-actions', null);
    await page.click('#btnStepNext');
    await page.waitForSelector('#stepC:not(.hidden)', { timeout: 5000 });
    await check(page, vp, 'borang-c', null, 'borang-c');
    await check(page, vp, 'borang-bar-c', '.form-actions', null);
    await page.click('#formSteps [data-step="A"]');
    await page.click('.status-btn[data-status="2"]');
    await page.click('#btnStepNext');
    await page.waitForSelector('#stepC:not(.hidden)', { timeout: 5000 });
    await check(page, vp, 'borang-c-kod2', null, 'borang-c-kod2');
    await check(page, vp, 'borang-bar-c-kod2', '.form-actions', null);
    await page.click('#btnStepBack');
    await page.waitForSelector('#stepA:not(.hidden)', { timeout: 5000 });
  } catch (e) { errors.push(`${theme} ${vp.w}x${vp.h} borang steps: ${e.message.split('\n')[0]}`); }
  await page.selectOption('#inpPremiseMode', 'existing');
  await page.fill('#inpPremiseSearch', 'Demo');
  await page.waitForTimeout(300);
  await check(page, vp, 'borang-existing', null, 'borang-existing');
  await page.click('#btnResetForm');

  await modal(page, vp, 'modal-batch-print', () => page.click('#btnOpenBatch'), 'modal-batch');
  await modal(page, vp, 'modal-notice-qr', () => page.locator('#visitTableBody [data-action="qr"]').first().click(), 'modal-qr');

  // Training view (latihan.html): the app inside a phone frame; phones get a note instead
  try {
    const lat = await ctx.newPage();
    lat.on('pageerror', (e) => errors.push(`${theme} ${vp.w}: latihan PAGEERROR ${e.message}`));
    await lat.goto(`${BASE}/latihan.html`);
    await lat.waitForTimeout(600);
    await check(lat, vp, 'latihan', null, 'latihan');
    await lat.close();
  } catch (e) { errors.push(`${theme} ${vp.w} latihan: ${e.message.split('\n')[0]}`); }

  // Resident portal opened from a notice
  try {
    await page.locator('#visitTableBody [data-action="qr"]').first().click();
    await page.waitForSelector('#qrOpen');
    const [portal] = await Promise.all([ctx.waitForEvent('page'), page.click('#qrOpen')]);
    await portal.waitForSelector('#residentForm:not(.hidden)');
    await check(portal, vp, 'portal', null, 'portal');
    let severity = 'WARNING';
    await portal.route('**/rest/v1/rpc/portal_submit', (r) => r.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, replay: false, response_id: '00000000-0000-4000-8000-000000000001', received_at: new Date().toISOString(),
        severity, followup_request: severity === 'NONE' ? 'VISIT' : 'NONE', requested_slot: severity === 'NONE' ? 'Petang (2.30 petang - 5.00 petang)' : null,
        valid_until: new Date(Date.now() + 14 * 864e5).toISOString(), status_label: '-' })
    }));
    await portal.check('#fConfirm');
    await portal.fill('#fHousehold', '4');
    await portal.fill('#fScreened', '2');
    await portal.check('#warningBoxes input >> nth=0');
    await portal.waitForSelector('#alertDialog:not(.hidden)');
    await check(portal, vp, 'portal-alert-popup', '[role="alertdialog"]', 'portal-popup');
    await portal.click('#alertDialogOk');
    await check(portal, vp, 'portal-form-warning', null, null);
    for (const sev of ['WARNING', 'SYMPTOM', 'NONE']) {
      severity = sev;
      if (sev !== 'WARNING') {
        await portal.click('#btnAnother');
        await portal.fill('#fScreened', '2');
        if (sev === 'SYMPTOM') await portal.check('#symptomBoxes input >> nth=0');
        if (sev === 'NONE') {
          await portal.click('#langToggle [data-lang="en"]');
          await portal.check('input[name="fRequest"][value="VISIT"]');
          await check(portal, vp, 'portal-form-en', null, 'portal-form-en');
        }
      }
      await portal.click('#btnSubmit');
      await portal.waitForSelector(`#resultHero[data-severity="${sev}"]`);
      if (sev === 'NONE') await portal.check('#checkList input >> nth=0');
      await check(portal, vp, `portal-result-${sev.toLowerCase()}`, null, `portal-result-${sev.toLowerCase()}`);
    }
    await portal.close();
  } catch (e) { errors.push(`${theme} ${vp.w} portal: ${e.message.split('\n')[0]}`); }
  await closeModal(page);

  // Excel export dialog (dashboard, inside the results table)
  await tab(page, 'dashboard');
  await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
  await modal(page, vp, 'modal-export-excel', () => page.click('#btnExportExcel'), 'modal-export');

  // Susulan
  await tab(page, 'susulan');
  await check(page, vp, 'susulan', null, 'susulan');
  await modal(page, vp, 'modal-task', () => page.locator('#taskList [data-action="update"]').first().click(), 'modal-task');

  // Pasukan & Petugas
  await tab(page, 'pasukan');
  await check(page, vp, 'pasukan', null, 'pasukan');
  await tab(page, 'petugas');
  await check(page, vp, 'petugas', null, 'petugas');

  // Header actions and account dialogs
  await tab(page, 'dashboard');
  await modal(page, vp, 'modal-operation', () => page.click('#btnEditOp'), 'modal-operation');
  await modal(page, vp, 'modal-pemakluman', () => page.click('#btnPemakluman'), 'modal-pemakluman');
  for (const [state, id] of [['modal-admin', '#btnOpenAdmin'], ['modal-facilities', '#btnOpenFacilities'], ['modal-audit', '#btnOpenAudit'], ['modal-password', '#btnChangePassword']]) {
    await modal(page, vp, state, async () => { await openUserMenu(page); await page.click(id); }, state);
  }
  await ctx.close();
}

await browser.close();
server.close();

// --------------------------------------------------------------------------
const byKey = new Map();
for (const r of report) {
  const key = `${r.type} | ${r.state} | ${r.el || ''}${r.other ? ' ⟂ ' + r.other : ''}`;
  if (!byKey.has(key)) byKey.set(key, { ...r, vps: [] });
  byKey.get(key).vps.push(r.vp);
}
const rows = [...byKey.values()].sort((a, b) => a.type.localeCompare(b.type) || a.state.localeCompare(b.state));
fs.writeFileSync(path.join(OUT, 'layout-report.json'), JSON.stringify(rows, null, 1));
console.log(`Layout audit: ${rows.length} distinct defects (${report.length} occurrences) across ${VIEWPORTS.length} viewports x ${THEMES.length} themes (${THEMES.join(', ')})`);
for (const r of rows) {
  console.log(`- [${r.type}] ${r.state}: ${r.el || ''}${r.other ? ' ⟂ ' + r.other : ''} (${r.detail}) @ ${[...new Set(r.vps)].join(', ')}`);
}
if (errors.length) {
  console.log('Script errors:');
  for (const e of errors) console.log(`  ! ${e}`);
}
process.exit(rows.length || errors.length ? 1 : 0);
