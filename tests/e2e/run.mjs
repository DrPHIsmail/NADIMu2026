// End-to-end test: two users (supervisor on desktop, field officer on a phone)
// against the local dev server. Covers live dashboard updates, QR -> portal ->
// P1 alert, follow-up closure rules, duplicate prevention, offline outbox and
// Bahagian D locking.   node tests/e2e/run.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

process.env.DEV_DB = process.env.DEV_DB || 'nadimu_e2e';
const { start, DEV_USERS } = await import('../../scripts/dev-server.mjs');

const PORT = Number(process.env.E2E_PORT || 8799);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.E2E_OUT || path.resolve('test-results');
fs.mkdirSync(OUT, { recursive: true });

const server = await start({ reset: true, port: PORT });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
const consoleErrors = [];
let currentStep = '';

function track(page, who) {
  page.on('console', (m) => {
    // 400s are API validation refusals that the test provokes on purpose and the UI shows.
    if (m.type() === 'error' && !/websocket|realtime|ERR_CONNECTION|ERR_INTERNET_DISCONNECTED|404 \(Not Found\)|status of 40[01]/i.test(m.text())) consoleErrors.push(`${who}: ${m.text()}`);
  });
  page.on('pageerror', (e) => consoleErrors.push(`${who}: PAGEERROR ${e.message}`));
  page.on('dialog', (d) => d.accept());
}

async function login(page, email) {
  const u = DEV_USERS.find((x) => x.email === email);
  await page.goto(`${BASE}/`);
  await page.fill('#loginEmail', u.email);
  await page.fill('#loginPassword', u.password);
  await page.click('#loginButton');
  await page.waitForSelector('#appView:not(.hidden)');
}

const tab = (page, name) => page.locator(`.tab-btn[data-tab="${name}"]:visible`).first().click();
const toastText = async (page) => (await page.waitForSelector('#toast:not(.hidden)')).textContent();

async function step(name, fn) {
  currentStep = name;
  const t = Date.now();
  await fn();
  console.log(`  ✔ ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
}

const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const fieldCtx = await browser.newContext({ ...devices['Pixel 7'] });
const admin = await adminCtx.newPage();
const field = await fieldCtx.newPage();
track(admin, 'penyelia');
track(field, 'petugas');

try {
  console.log('E2E NADI Muallim');

  await step('admin creates an operation', async () => {
    await login(admin, 'admin@local.test');
    await admin.click('#btnNoOpCreate');
    await admin.fill('#f_code', 'OP-E2E-1');
    await admin.fill('#f_locality', 'Kg. Ujian E2E');
    await admin.fill('#f_op_date', '2026-11-20');
    await admin.fill('#f_official_phone', '05-0000000');
    await admin.fill('#f_team_count', '3');
    await admin.click('#opForm button[type="submit"]');
    await admin.waitForFunction(() => document.querySelector('#opDateTime')?.textContent.includes('OP-E2E-1'));
  });

  await step('admin adds a rostered officer linked to an account', async () => {
    await tab(admin, 'petugas');
    await admin.fill('#rosName', 'Petugas Satu');
    await admin.fill('#rosPosition', 'PPP');
    await admin.fill('#rosFacility', 'KKTM');
    await admin.selectOption('#rosTeam', '1');
    await admin.waitForSelector('#rosUser option:nth-child(2)', { state: 'attached' });
    await admin.selectOption('#rosUser', { label: 'Petugas Satu · petugas1@local.test' });
    await admin.click('#rosterForm button[type="submit"]');
    await admin.waitForSelector('#rosterBody >> text=PETUGAS SATU');
    await tab(admin, 'dashboard');
  });

  await step('field officer records a symptomatic household on a phone', async () => {
    await login(field, 'petugas1@local.test');
    await tab(field, 'borang');
    await field.fill('#inpAddress', 'No 5 Jalan Ujian');
    await field.click('.status-btn[data-status="1"]');
    await field.fill('#inpOccupants', '4');
    await field.click('#symptomChips [data-code="Demam panas mengejut"]');
    await field.fill('#inpRef', '1');
    await field.fill('#inpHeadName', 'Ahmad');
    await field.fill('#inpHeadPhone', '0123456789');
    await field.click('#btnSaveVisit');
    const t = await toastText(field);
    if (!/PRM-E2E-001/.test(t)) throw new Error(`unexpected toast: ${t}`);
    await tab(field, 'premis');
    await field.waitForSelector('#visitTableBody >> text=No 5 Jalan Ujian');
    await tab(field, 'borang');
  });

  await step('supervisor dashboard updates by itself (no click)', async () => {
    await admin.waitForFunction(() => document.querySelector('#kpiRatio')?.textContent.includes('(1 / 1 premis)'), null, { timeout: 30000 });
    const symp = await admin.textContent('#kpiCards');
    if (!/Kes bergejala dikesan\s*1\s*orang/.test(symp.replace(/\s+/g, ' '))) throw new Error(`symptomatic not shown: ${symp}`);
  });

  let portal;
  await step('locked house -> QR issued by the server -> resident portal reports a warning sign', async () => {
    await field.fill('#inpAddress', 'No 7 Jalan Ujian');
    await field.click('.status-btn[data-status="2"]');
    await field.click('#btnSaveVisitQr');
    await field.waitForSelector('#qrBox svg');
    const heading = await field.textContent('[role="dialog"] h3');
    if (!/NTC-/.test(heading)) throw new Error(`no notice code: ${heading}`);
    [portal] = await Promise.all([fieldCtx.waitForEvent('page'), field.click('#qrOpen')]);
    track(portal, 'penduduk');
    await portal.waitForSelector('#residentForm:not(.hidden)');
    if (!/Kg\. Ujian E2E/.test(await portal.textContent('#pLocality'))) throw new Error('portal locality missing');
    await portal.check('#fConfirm');
    await portal.fill('#fHousehold', '3');
    await portal.fill('#fScreened', '3');
    await portal.check('#warningBoxes input[value="Pendarahan gusi/hidung"]');
    await portal.waitForSelector('#urgentBanner:not(.hidden)');
    await portal.click('#btnSubmit');
    await portal.waitForSelector('#successCard:not(.hidden)');
    if (!/Tanda amaran/.test(await portal.textContent('#successLabel'))) throw new Error('resident not told to seek care');
    await field.click('[role="dialog"] [data-close]');
  });

  await step('supervisor receives the P1 alert and sees a Segera task first', async () => {
    await admin.waitForSelector('#alertsBox:not(.hidden)', { timeout: 30000 });
    await tab(admin, 'susulan');
    const first = admin.locator('#taskList > div').first();
    const text = await first.textContent();
    if (!/Segera/.test(text) || !/No 7 Jalan Ujian/.test(text)) throw new Error(`first task: ${text.slice(0, 200)}`);
    if (!/0123456789|Dilaporkan: Pendarahan/.test(await admin.textContent('#taskList'))) throw new Error('response details missing');
  });

  await step('closing a task requires a note; override is recorded', async () => {
    await admin.locator('#taskList > div').first().locator('[data-action="update"]').click();
    await admin.selectOption('#tStatus', 'Selesai');
    await admin.click('#taskForm button[type="submit"]');
    await admin.waitForSelector('#tError:not(.hidden)');
    if (!/rekod tindakan sebenar/i.test(await admin.textContent('#tError'))) throw new Error('note not enforced');
    await admin.fill('#tNote', 'Dihubungi 6.15 ptg; pesakit ke Jabatan Kecemasan Hospital Slim River.');
    await admin.click('#taskForm button[type="submit"]');
    await admin.waitForSelector('[role="dialog"]', { state: 'detached' });
    await admin.selectOption('#taskFilterWait', 'all');
    await admin.waitForSelector('#taskList >> text=Status: Selesai');
    await tab(admin, 'dashboard');
    await admin.click('#alertsBox [data-ack]');
    await admin.waitForSelector('#alertsBox', { state: 'hidden' });
  });

  await step('duplicate address is caught and becomes a revisit', async () => {
    await field.fill('#inpAddress', 'No. 5, Kampung Ujian');
    await field.waitForSelector('#dupBox:not(.hidden) >> text=PRM-E2E-001');
    await field.click('#dupBox [data-use]');
    await field.waitForSelector('#pickedPremise:not(.hidden)');
    await field.click('.status-btn[data-status="1"]');
    await field.fill('#inpOccupants', '5');
    await field.click('#btnSaveVisit');
    const t = await toastText(field);
    if (!/Lawatan semula disimpan: PRM-E2E-001/.test(t)) throw new Error(`unexpected toast: ${t}`);
  });

  await step('offline visit is queued on the phone and sent when back online', async () => {
    await fieldCtx.setOffline(true);
    await field.fill('#inpAddress', 'No 9 Jalan Ujian');
    await field.click('.status-btn[data-status="2"]');
    await field.click('#btnSaveVisit');
    await field.waitForFunction(() => document.querySelector('#toastText')?.textContent.includes('Tiada talian'));
    const t = await toastText(field);
    if (!/Tiada talian/.test(t)) throw new Error(`unexpected toast: ${t}`);
    await field.waitForSelector('#outboxList:not(.hidden) >> text=No 9 Jalan Ujian');
    if (!/belum dihantar/.test(await field.textContent('#syncText'))) throw new Error('pending count not shown');
    await fieldCtx.setOffline(false);
    await field.waitForSelector('#outboxList', { state: 'hidden', timeout: 30000 });
    await tab(field, 'premis');
    await field.waitForSelector('#visitTableBody >> text=No 9 Jalan Ujian');
    await tab(field, 'borang');
  });

  await step('dashboard totals are computed from records', async () => {
    await admin.click('#btnRefresh');
    await admin.waitForFunction(() => document.querySelector('#kpiRatio')?.textContent.includes('(1 / 3 premis)'));
    const cards = (await admin.textContent('#metricCards')).replace(/\s+/g, ' ');
    if (!/Kes bergejala/.test(cards) || !/Respons QR/.test(cards)) throw new Error(`metric cards: ${cards}`);
    await tab(admin, 'premis');
    if (!/4 daripada 4 rekod lawatan.*3 premis unik/.test(await admin.textContent('#visitListSubtitle'))) throw new Error('visit totals do not match');
    await tab(admin, 'dashboard');
  });

  await step('complete draft survives reload and account changes', async () => {
    await field.click('.status-btn[data-status="1"]');
    await field.fill('#inpAddress', 'No 21 Draft Ujian');
    await field.fill('#inpOccupants', '5');
    await field.click('#symptomChips [data-code="Demam panas mengejut"]');
    await field.fill('#inpRef', '1');
    await field.fill('#inpSamp', '1');
    await field.fill('#inpHeadName', 'Wakil Ujian');
    await field.fill('#inpHeadPhone', '0100000021');
    await field.fill('#inpPatientNote', 'Synthetic draft recovery test');
    await field.fill('#inpLat', '3.7001');
    await field.fill('#inpLng', '101.5101');
    await field.check('#chkBreeding');
    await field.waitForFunction(() => document.querySelector('#draftStatus').textContent.includes('Draf disimpan'));
    await field.reload();
    await field.waitForSelector('#appView:not(.hidden)');
    await field.waitForFunction(() => document.querySelector('#inpAddress').value === 'No 21 Draft Ujian');
    for (const [id, expected] of Object.entries({ inpOccupants:'5', inpSymp:'1', inpRef:'1', inpSamp:'1', inpHeadName:'Wakil Ujian', inpHeadPhone:'0100000021', inpPatientNote:'Synthetic draft recovery test', inpLat:'3.7001', inpLng:'101.5101' })) {
      if (await field.inputValue('#' + id) !== expected) throw new Error('Draft field lost: ' + id);
    }
    if (!await field.isChecked('#chkBreeding') || await field.getAttribute('#symptomChips [data-code="Demam panas mengejut"]', 'aria-pressed') !== 'true') throw new Error('Draft choices lost');
    await field.click('#btnUserMenu'); await field.click('#btnLogout');
    await field.waitForSelector('#loginView:not(.hidden)');
    await login(field, 'petugas2@local.test'); await tab(field, 'borang');
    if (await field.inputValue('#inpAddress')) throw new Error('Another account can see the draft');
    await field.click('#btnUserMenu'); await field.click('#btnLogout');
    await field.waitForSelector('#loginView:not(.hidden)');
    await login(field, 'petugas1@local.test'); await tab(field, 'borang');
    await field.waitForFunction(() => document.querySelector('#inpAddress').value === 'No 21 Draft Ujian');
    await field.click('#btnResetForm');
    await field.waitForFunction(() => document.querySelector('#inpAddress').value === '');
  });

  await step('device write failure keeps the form and never reports saved', async () => {
    await fieldCtx.setOffline(true);
    await field.fill('#inpAddress', 'No 23 Storage Ujian');
    await field.click('.status-btn[data-status="2"]');
    await field.fill('#inpRepName', 'Wakil Storan');
    await field.fill('#inpRepPhone', '0100000023');
    await field.evaluate(() => {
      window.originalDevicePut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'records') throw new DOMException('Synthetic quota fault', 'QuotaExceededError');
        return window.originalDevicePut.apply(this, args);
      };
    });
    await field.click('#btnSaveVisit');
    await field.waitForSelector('#formError:not(.hidden)');
    if (!/Simpanan peranti gagal/.test(await field.textContent('#formError'))) throw new Error('Storage error missing');
    if (await field.inputValue('#inpAddress') !== 'No 23 Storage Ujian') throw new Error('Unsaved address cleared');
    if (await field.isVisible('#outboxList')) throw new Error('Failed write shown as queued');
    await field.evaluate(() => { IDBObjectStore.prototype.put = window.originalDevicePut; });
    await field.click('#btnSaveVisit');
    await field.waitForSelector('#outboxList >> text=No 23 Storage Ujian');
    await field.waitForFunction(() => document.querySelector('#inpAddress').value === '');
    await field.click('#btnUserMenu'); await field.click('#btnLogout');
    await field.waitForSelector('#loginView:not(.hidden)');
    await fieldCtx.setOffline(false);
    await login(field, 'petugas2@local.test'); await tab(field, 'borang');
    if (await field.isVisible('#outboxList')) throw new Error('Another account can see the queue');
    await field.click('#btnUserMenu'); await field.click('#btnLogout');
    await field.waitForSelector('#loginView:not(.hidden)');
    await login(field, 'petugas1@local.test');
    await field.waitForSelector('#outboxList', {state:'hidden'});
    await tab(field, 'premis');
    await field.waitForSelector('#visitTableBody >> text=No 23 Storage Ujian');
    await tab(field, 'borang');
  });

  await step('rejected offline record can be corrected with its original ID', async () => {
    await fieldCtx.setOffline(true);
    await field.fill('#inpAddress', 'No 25 Reject Ujian');
    await field.click('.status-btn[data-status="2"]');
    await field.fill('#inpRepName', 'Wakil Ditolak');
    await field.click('#btnSaveVisit');
    await field.waitForSelector('#outboxList >> text=No 25 Reject Ujian');
    let originalId;
    await field.route('**/rest/v1/rpc/save_visit', async (route) => {
      originalId = route.request().postDataJSON().p.visit_id;
      await route.fulfill({status:400, contentType:'application/json', body:JSON.stringify({code:'P0001',message:'SYNTHETIC_REJECTION',hint:'Semak alamat ujian'})});
    });
    await fieldCtx.setOffline(false);
    await field.waitForSelector('#outboxList [data-correct]');
    await field.unroute('**/rest/v1/rpc/save_visit');
    await field.click('#outboxList [data-correct]');
    if (await field.inputValue('#inpRepName') !== 'Wakil Ditolak') throw new Error('Rejected contact lost');
    await field.fill('#inpAddress', 'No 25 Corrected Ujian');
    const sent = field.waitForRequest('**/rest/v1/rpc/save_visit');
    await field.click('#btnSaveVisit');
    if ((await sent).postDataJSON().p.visit_id !== originalId) throw new Error('Correction changed idempotency ID');
    await field.waitForSelector('#outboxList', {state:'hidden'});
    await tab(field, 'premis');
    await field.waitForSelector('#visitTableBody >> text=No 25 Corrected Ujian');
    await tab(field, 'borang');
  });

  await step('expired session preserves a draft before requesting login', async () => {
    await field.fill('#inpAddress', 'No 27 Expiry Ujian');
    await field.click('.status-btn[data-status="2"]');
    await field.fill('#inpRepName', 'Wakil Sesi');
    await field.waitForFunction(() => document.querySelector('#draftStatus').textContent.includes('Draf disimpan'));
    await field.route('**/rest/v1/rpc/save_visit', (route) => route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({code:'PGRST301',message:'JWT expired'})}));
    await field.route('**/auth/v1/token?grant_type=refresh_token', (route) => route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({code:'refresh_token_not_found',message:'Synthetic expired refresh token'})}));
    await field.click('#btnSaveVisit');
    await field.waitForSelector('#loginView:not(.hidden)');
    await field.unroute('**/rest/v1/rpc/save_visit');
    await field.unroute('**/auth/v1/token?grant_type=refresh_token');
    await login(field, 'petugas1@local.test'); await tab(field, 'borang');
    await field.waitForFunction(() => document.querySelector('#inpAddress').value === 'No 27 Expiry Ujian');
    if (await field.inputValue('#inpRepName') !== 'Wakil Sesi') throw new Error('Expired session lost contact');
    await field.click('#btnResetForm');
  });

  await step('missing reference lists block saving and offer recovery', async () => {
    const context = await browser.newContext({ ...devices['Pixel 7'] });
    const page = await context.newPage(); track(page, 'reference-recovery');
    await page.route('**/rest/v1/rpc/get_reference', (route) => route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({code:'REFERENCE_UNAVAILABLE',message:'Synthetic unavailable reference'})}));
    await login(page, 'petugas2@local.test'); await tab(page, 'borang');
    await page.waitForSelector('#dataHealth:not(.hidden)');
    await page.fill('#inpAddress', 'No 29 Reference Ujian');
    await page.click('#btnSaveVisit');
    await page.waitForSelector('#formError:not(.hidden)');
    if (!/Senarai gejala/.test(await page.textContent('#formError'))) throw new Error('Missing reference did not block save');
    await page.unroute('**/rest/v1/rpc/get_reference');
    await page.click('#btnRetryData');
    await page.waitForSelector('#symptomChips [data-code]');
    await page.waitForSelector('#dataHealth', {state:'hidden'});
    if (await page.inputValue('#inpAddress') !== 'No 29 Reference Ujian') throw new Error('Retry cleared the draft');
    await context.close();
  });

  await step('Bahagian D verification locks field entry', async () => {
    await tab(admin, 'pasukan');
    await admin.fill('#vName', 'Dr. Pengesah Ujian');
    await admin.click('#verifyForm button[type="submit"]');
    await admin.waitForSelector('#verifyContent >> text=Disahkan oleh Dr. Pengesah Ujian');
    await field.reload();
    await field.waitForSelector('#appView:not(.hidden)');
    await tab(field, 'borang');
    await field.waitForSelector('#lockedNotice:not(.hidden)');
    if (await field.isVisible('#visitForm')) throw new Error('locked visit form is still visible');
  });

  await step('an invalid QR token is refused politely', async () => {
    const p = await fieldCtx.newPage();
    track(p, 'penduduk2');
    await p.goto(`${BASE}/portal.html?t=AAAAAAAAAAAAAAAAAAAAAAAA`);
    await p.waitForSelector('#errorBox:not(.hidden)');
    await p.close();
  });

  await step('demo mode is switched from the account menu and closed from the banner', async () => {
    await admin.click('#btnUserMenu');
    await admin.click('#btnToggleDemo');
    await admin.waitForSelector('#demoBanner:not(.hidden)');
    if (!(await admin.isHidden('#userMenu'))) throw new Error('account menu stayed open');
    if (/OP-E2E-1/.test(await admin.textContent('#opDateTime'))) throw new Error('real operation still shown in demo mode');
    await admin.click('#btnExitDemo');
    await admin.waitForSelector('#demoBanner', { state: 'hidden' });
    await admin.waitForFunction(() => document.querySelector('#opDateTime')?.textContent.includes('OP-E2E-1'));
  });

  await admin.screenshot({ path: path.join(OUT, 'e2e-supervisor.png'), fullPage: true });
  await field.screenshot({ path: path.join(OUT, 'e2e-field.png'), fullPage: false });
  if (consoleErrors.length) throw new Error(`console errors:\n${consoleErrors.join('\n')}`);
  console.log('E2E PASSED');
} catch (e) {
  console.log(`  ✘ ${currentStep}: ${e.message}`);
  await admin.screenshot({ path: path.join(OUT, 'e2e-failure-supervisor.png'), fullPage: true }).catch(() => {});
  await field.screenshot({ path: path.join(OUT, 'e2e-failure-field.png'), fullPage: true }).catch(() => {});
  if (consoleErrors.length) console.log(`console errors:\n${consoleErrors.join('\n')}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
}
