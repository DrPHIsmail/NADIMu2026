// End-to-end test: two users (supervisor on desktop, field officer on a phone)
// against the local dev server. Covers live dashboard updates, QR -> portal ->
// P1 alert, follow-up closure rules, duplicate prevention, offline outbox and
// Bahagian D locking.   node tests/e2e/run.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ExcelJS = require('exceljs');

process.env.DEV_DB = process.env.DEV_DB || 'nadimu_e2e';
const { start, DEV_USERS } = await import('../../scripts/dev-server.mjs');

const PORT = Number(process.env.E2E_PORT || 8799);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.E2E_OUT || path.resolve('test-results');
fs.mkdirSync(OUT, { recursive: true });

const server = await start({ reset: true, port: PORT });
const browser = await chromium.launch();
const consoleErrors = [];
let currentStep = '';

function track(page, who) {
  page.on('console', (m) => {
    // 400s are API validation refusals that the test provokes on purpose and the UI shows.
    if (m.type() === 'error' && !/websocket|realtime|ERR_CONNECTION|404 \(Not Found\)|status of 400/i.test(m.text())) consoleErrors.push(`${who}: ${m.text()}`);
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

// Map tiles are never fetched from OpenStreetMap by the tests: a blank tile is served instead.
const BLANK_TILE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const stubTiles = (c) => c.route('https://tile.openstreetmap.org/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: BLANK_TILE }));
const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const fieldCtx = await browser.newContext({ ...devices['Pixel 7'] });
await stubTiles(adminCtx);
await stubTiles(fieldCtx);
const admin = await adminCtx.newPage();
const field = await fieldCtx.newPage();
track(admin, 'penyelia');
track(field, 'petugas');

try {
  console.log('E2E NADI Muallim');

  await step('login screen: e-ACD title, show-password eye and PKD Muallim copyright', async () => {
    await admin.goto(`${BASE}/`);
    await admin.waitForSelector('#loginForm');
    if ((await admin.textContent('#loginView h1 + p')).trim() !== 'e-ACD') throw new Error('line under the title is not just e-ACD');
    if (!/^Hak Cipta Terpelihara © 2026 PKD Muallim/.test((await admin.textContent('.login-footer')).trim())) throw new Error('copyright line missing');
    await admin.fill('#loginPassword', 'rahsia');
    await admin.click('#btnShowPassword');
    if (await admin.getAttribute('#loginPassword', 'type') !== 'text') throw new Error('the eye does not show the password');
    await admin.click('#btnShowPassword');
    if (await admin.getAttribute('#loginPassword', 'type') !== 'password') throw new Error('the eye does not hide the password');
    await admin.fill('#loginPassword', '');
  });

  await step('admin creates an operation', async () => {
    await login(admin, 'admin@local.test');
    await admin.click('#btnNoOpCreate');
    await admin.fill('#f_code', 'OP-E2E-1');
    await admin.selectOption('#f_district', 'Kinta');
    await admin.fill('#f_locality', 'Kg. Ujian E2E');
    await admin.fill('#f_op_date', '2026-11-20');
    // Date and times come from pickers and are shown as DD/MM/YYYY and 5.30 PM, whatever the browser language
    await admin.fill('#f_assembly_time', '17:00');
    await admin.fill('#f_start_time', '17:30');
    await admin.fill('#f_end_time', '19:30');
    const faces = await admin.$$eval('#opForm .picker-text', (xs) => xs.map((x) => x.textContent));
    if (faces.join('|') !== '20/11/2026 (Jumaat)|5.00 PM|5.30 PM|7.30 PM') throw new Error(`picker faces: ${faces}`);
    await admin.fill('#f_official_phone', '05-0000000');
    await admin.fill('#f_coordinator_name', 'Dr. Penyelaras');
    if ((await admin.textContent('label[for="f_access_notes"]')).trim() !== 'Makluman tambahan') throw new Error('note field not labelled Makluman tambahan');
    await admin.fill('#f_access_notes', 'Sila kurung haiwan peliharaan');
    await admin.fill('#f_team_count', '3');
    await admin.click('#opForm button[type="submit"]');
    await admin.waitForFunction(() => document.querySelector('#opDateTime')?.textContent.includes('OP-E2E-1'));
    const bar = await admin.textContent('#opDateTime');
    if (!bar.includes('OP-E2E-1 | PKD Kinta | 20/11/2026 (Jumaat) | Berkumpul: 5.00 PM | Operasi: 5.30 PM - 7.30 PM')) throw new Error(`operation bar: ${bar}`);
    if ((await admin.textContent('#opSelectText')).trim() !== 'Kg. Ujian E2E · 20/11/2026') throw new Error('operation selector date is not DD/MM/YYYY');
  });

  await step('community notice uses the outbreak template and a calendar date', async () => {
    await admin.click('#btnPemakluman');
    await admin.waitForSelector('#n_preview');
    if (await admin.getAttribute('#n_date', 'type') !== 'date') throw new Error('notice date is not a calendar field');
    await admin.click('[data-tpl="resident"]');
    let text = await admin.inputValue('#n_preview');
    for (const line of [
      '🚨 HEBAHAN KOMUNITI: PENGISYTIHARAN WABAK & SARINGAN KESIHATAN DENGGI (ACD) PKD KINTA 🚨',
      'pasukan kesihatan dari Pejabat Kesihatan Daerah (PKD) Kinta akan menjalankan',
      'Untuk makluman semua penduduk, Kg. Ujian E2E kini telah diisytiharkan sebagai KAWASAN WABAK DENGGI.',
      '📍 Lokaliti: Kg. Ujian E2E', '📅 Tarikh: 20/11/2026 (Jumaat)', '⏰ Masa Operasi: 5.30 PM hingga 7.30 PM',
      'Makluman tambahan: Sila kurung haiwan peliharaan',
      'hubungi Penyelaras PKD Kinta (Dr. Penyelaras) di talian 05-0000000.',
      'Kerjasama erat komuniti Kg. Ujian E2E amat dihargai bagi memutuskan rantaian jangkitan denggi di kawasan kita. Tiada Aedes, Tiada Denggi!'
    ]) if (!text.includes(line)) throw new Error(`notice is missing: ${line}`);
    if (!/Makluman dijana: \d{2}\/\d{2}\/\d{4}, \d{1,2}\.\d{2} (AM|PM)$/m.test(text)) throw new Error('notice has no generated date and time');
    // A typed digit does not change the date; the calendar value does, and the day name follows it.
    await admin.press('#n_date', '1');
    if (await admin.inputValue('#n_date') !== '2026-11-20') throw new Error('typing changed the date');
    await admin.click('[role="dialog"] h3');   // the key opened the calendar: click away to close it, as a user would
    await admin.fill('#n_date', '2026-11-22');
    text = await admin.inputValue('#n_preview');
    if (!text.includes('📅 Tarikh: 22/11/2026 (Ahad)')) throw new Error('day name does not follow the chosen date');
    await admin.fill('#n_note', '');
    if ((await admin.inputValue('#n_preview')).includes('Makluman tambahan')) throw new Error('empty Makluman tambahan still shown');
    await admin.click('[data-tpl="leader"]');
    if (!/Makluman dijana: \d{2}\/\d{2}\/\d{4}, \d{1,2}\.\d{2} (AM|PM)$/m.test(await admin.inputValue('#n_preview'))) throw new Error('leader notice has no generated date and time');
    await admin.click('[role="dialog"] [data-close]');
    await admin.waitForSelector('[role="dialog"]', { state: 'detached' });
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

  await step('admin lists a Kinta referral clinic for residents', async () => {
    await admin.click('#btnUserMenu');
    await admin.click('#btnOpenFacilities');
    await admin.waitForSelector('#facForm');
    if (!/Tiada fasiliti untuk PKD Kinta/.test(await admin.textContent('#facRows'))) throw new Error('facility list is not that of the operation district');
    await admin.fill('#facName', 'Klinik Kesihatan Ujian E2E');
    await admin.fill('#facPhone', '05-111 2222');
    await admin.fill('#facHours', 'Isnin-Jumaat 8.00 pagi - 5.00 petang');
    await admin.fill('#facCoords', 'bukan koordinat');
    await admin.click('#facForm button[type="submit"]');
    await admin.waitForSelector('#facError:not(.hidden) >> text=Koordinat tidak sah');
    await admin.fill('#facCoords', '4.6001, 101.0902');
    await admin.click('#facForm button[type="submit"]');
    await admin.waitForSelector('#facRows >> text=Klinik Kesihatan Ujian E2E');
    if (!/Tel: 05-111 2222/.test(await admin.textContent('#facRows'))) throw new Error('phone not listed');
    await admin.click('[role="dialog"] [data-close]');
    await admin.waitForSelector('[role="dialog"]', { state: 'detached' });
  });

  await step('field officer records a symptomatic household on a phone', async () => {
    await login(field, 'petugas1@local.test');
    await tab(field, 'borang');
    // Bahagian A cannot be left without an address
    await field.click('#btnStepNext');
    await field.waitForSelector('#formError:not(.hidden) >> text=alamat');
    if (!(await field.isVisible('#stepA'))) throw new Error('left Bahagian A without an address');
    await field.fill('#inpAddress', 'No 5 Jalan Ujian');
    await field.click('#btnGpsManual');
    await field.fill('#inpLat', '4.601');
    await field.fill('#inpLng', '101.091');
    // Enter closes the keyboard: it neither moves on nor saves
    await field.press('#inpAddress', 'Enter');
    await field.waitForTimeout(300);
    if (!(await field.isVisible('#stepA')) || await field.isVisible('#btnSaveVisit')) throw new Error('Enter moved the form on');
    await field.click('.status-btn[data-status="1"]');
    await field.click('#btnStepNext');
    await field.waitForSelector('#stepB:not(.hidden)');
    if (!/No 5 Jalan Ujian/.test(await field.textContent('#stepSummary'))) throw new Error('Bahagian B does not name the premise');
    await field.fill('#inpOccupants', '4');
    await field.click('#symptomChips [data-code="Demam panas mengejut"]');
    await field.fill('#inpRef', '1');
    await field.fill('#inpHeadName', 'Ahmad');
    await field.fill('#inpHeadPhone', '0123456789');
    await field.click('#btnStepNext');
    await field.waitForSelector('#stepC:not(.hidden)');
    // Several field actions: the status default, the referral made in Bahagian B, plus two more
    const ticked = await field.$$eval('#actionChips input:checked', (xs) => xs.map((x) => x.value));
    if (ticked.join('|') !== 'Pendidikan Kesihatan|Rujuk Klinik Kesihatan') throw new Error(`actions ticked on arrival: ${ticked}`);
    await field.check('#actionChips input[value="Notis Seksyen 8(1)"]');
    await field.check('#actionChips input[value="Tutup 8(3)(a)"]');
    if (await field.$('#actionChips input[value="Arahan Pembersihan"], #actionChips input[value^="Kompaun"]')) throw new Error('replaced enforcement options still offered');
    await field.click('#btnSaveVisit');
    const t = await toastText(field);
    if (!/PRM-E2E-001/.test(t)) throw new Error(`unexpected toast: ${t}`);
    await field.waitForSelector('#visitTableBody >> text=No 5 Jalan Ujian');
    if (!(await field.isVisible('#stepA'))) throw new Error('form did not return to Bahagian A after saving');
  });

  await step('supervisor dashboard updates by itself (no click)', async () => {
    await admin.waitForFunction(() => document.querySelector('#kpiRatio')?.textContent.includes('(1 / 1 premis)'), null, { timeout: 30000 });
    const symp = await admin.textContent('#kpiCards');
    if (!/Kes bergejala dikesan\s*1\s*orang/.test(symp.replace(/\s+/g, ' '))) throw new Error(`symptomatic not shown: ${symp}`);
    const acts = await admin.$$eval('#sympList .bg-purple-100', (xs) => xs.map((x) => x.textContent.trim()));
    if (acts.join('|') !== 'Pendidikan Kesihatan|Rujuk Klinik Kesihatan|Notis Seksyen 8(1)|Tutup 8(3)(a)') {
      throw new Error(`field actions on the dashboard: ${acts}`);
    }
  });

  await step('live GIS map plots the GPS premise; its popup holds no personal data', async () => {
    if (!(await admin.evaluate(() => document.querySelector('#mapCard').open))) throw new Error('map card closed on a desktop');
    await admin.waitForSelector('#opMap path.leaflet-interactive');
    const legend = (await admin.textContent('#mapLegend')).replace(/\s+/g, ' ');
    if (!/P1 \/ bergejala 1/.test(legend)) throw new Error(`legend: ${legend}`);
    if (!/1 daripada 1 premis berkoordinat/.test(await admin.textContent('#mapSummary'))) throw new Error('map summary count');
    await admin.locator('#opMap path.leaflet-interactive').first().click();
    await admin.waitForSelector('.leaflet-popup-content .map-pop');
    const pop = await admin.textContent('.leaflet-popup-content');
    if (!/PRM-E2E-001/.test(pop) || !/P2 · Perlu semakan gejala/.test(pop) || !/1 - Dilawati/.test(pop)) throw new Error(`popup: ${pop}`);
    if (/Ahmad|0123456789|Jalan Ujian/.test(pop)) throw new Error(`popup shows personal data: ${pop}`);
    const href = await admin.getAttribute('.leaflet-popup-content a.map-pop-btn', 'href');
    if (!/^https:\/\/www\.google\.com\/maps\?q=4\.601%2C101\.091$/.test(href)) throw new Error(`maps link: ${href}`);
    const brief = await admin.$$eval('#briefList li', (xs) => xs.map((x) => x.textContent.trim()));
    if (brief.length !== 3 || !/P2/.test(brief[0])) throw new Error(`tactical brief: ${brief.join(' | ')}`);
  });

  let portal;
  await step('locked house -> QR issued by the server -> resident portal reports a warning sign', async () => {
    await field.fill('#inpAddress', 'No 7 Jalan Ujian');
    await field.click('.status-btn[data-status="2"]');
    await field.click('#btnStepNext');
    // Kod 2: no household screening, straight to Bahagian C
    await field.waitForSelector('#stepC:not(.hidden)');
    if (!(await field.isDisabled('#formSteps [data-step="B"]'))) throw new Error('Bahagian B offered for a locked house');
    await field.click('#btnSaveVisitQr');
    await field.waitForSelector('#qrBox svg');
    const heading = await field.textContent('[role="dialog"] h3');
    if (!/NTC-/.test(heading)) throw new Error(`no notice code: ${heading}`);
    [portal] = await Promise.all([fieldCtx.waitForEvent('page'), field.click('#qrOpen')]);
    track(portal, 'penduduk');
    await portal.waitForSelector('#residentForm:not(.hidden)');
    if (!/Kg\. Ujian E2E/.test(await portal.textContent('#pLocality'))) throw new Error('portal locality missing');
    if ((await portal.textContent('#pPkdShort')) !== 'PKD Kinta' || (await portal.textContent('#pPkdName')) !== 'Pejabat Kesihatan Daerah Kinta') {
      throw new Error('portal does not name the PKD of the operation');
    }
    await portal.check('#fConfirm');
    await portal.fill('#fHousehold', '3');
    await portal.fill('#fScreened', '3');
    await portal.check('#warningBoxes input[value="Pendarahan gusi/hidung"]');
    // the pop-up comes at once, with 999 and the PKD line
    await portal.waitForSelector('#alertDialog:not(.hidden)');
    if (!(await portal.$('#alertDialogActions a[href="tel:999"]')) || !(await portal.$('#alertDialogActions a[href="tel:050000000"]'))) {
      throw new Error('pop-up has no 999 / PKD buttons');
    }
    await portal.click('#alertDialogOk');
    await portal.waitForSelector('#alertDialog', { state: 'hidden' });
    await portal.waitForSelector('#urgentBanner:not(.hidden)');
    await portal.click('#btnSubmit');
    await portal.waitForSelector('#successCard:not(.hidden)');
    if (!/Tanda amaran/.test(await portal.textContent('#successLabel'))) throw new Error('resident not told to seek care');
    if (await portal.getAttribute('#resultHero', 'data-severity') !== 'WARNING') throw new Error('not the urgent result screen');
    if (!(await portal.$('#resultActions a[href="tel:999"]'))) throw new Error('no 999 button on the result');
    if (!/telah direkodkan dalam sistem PKD Kinta/.test(await portal.textContent('#alertConfirmText'))) throw new Error('no confirmation that the alert reached the PKD');
    const fac = await portal.textContent('#facilityList');
    if (!fac.includes('Klinik Kesihatan Ujian E2E') || !(await portal.$('#facilityList a[href="tel:051112222"]'))) throw new Error(`facility list: ${fac}`);
    await field.click('[role="dialog"] [data-close]');
  });

  await step('portal in English: a home visit request and the 10-minute Aedes checklist', async () => {
    await portal.click('#btnAnother');
    await portal.click('#langToggle [data-lang="en"]');
    if ((await portal.textContent('h1')).trim() !== 'Dengue Health Screening Response (ACD)' || await portal.getAttribute('html', 'lang') !== 'en') {
      throw new Error('portal not switched to English');
    }
    await portal.fill('#fScreened', '1');
    await portal.check('input[name="fRequest"][value="VISIT"]');
    await portal.selectOption('#fSlot', 'Petang (2.30 petang - 5.00 petang)');
    await portal.click('#btnSubmit');
    await portal.waitForSelector('#successCard:not(.hidden)');
    if (await portal.getAttribute('#resultHero', 'data-severity') !== 'NONE') throw new Error('not the no-symptom result');
    if ((await portal.textContent('#checkProgress')).trim() !== '0/5 done') throw new Error('checklist progress');
    for (let i = 0; i < 5; i++) await portal.check(`#checkList input[data-i="${i}"]`);
    if ((await portal.textContent('#checkProgress')).trim() !== '5/5 done' || !(await portal.isVisible('#checkDone'))) throw new Error('checklist not completed');
    if (!/home visit request for Afternoon \(2\.30 pm - 5\.00 pm\) was received/.test(await portal.textContent('#followupAck'))) {
      throw new Error(`request acknowledgement: ${await portal.textContent('#followupAck')}`);
    }
    await portal.click('#langToggle [data-lang="ms"]');
    if (!/^Tiada gejala dilaporkan/.test(await portal.textContent('#successLabel'))) throw new Error('result not switched back to Bahasa Melayu');
    await portal.close();
  });

  await step('supervisor receives the P1 alert and sees a Segera task first', async () => {
    await admin.waitForSelector('#alertsBox:not(.hidden)', { timeout: 30000 });
    await tab(admin, 'susulan');
    const first = admin.locator('#taskList > div').first();
    const text = await first.textContent();
    if (!/Segera/.test(text) || !/No 7 Jalan Ujian/.test(text)) throw new Error(`first task: ${text.slice(0, 200)}`);
    if (!/Mohon lawatan · Petang/.test(text)) throw new Error('resident visit request not shown on the task');
    // The latest answer is the visit request sent in English; the P1 reason keeps the warning sign and adds the request.
    if (!/Tanda amaran dilaporkan \(Pendarahan gusi\/hidung\).*Penduduk juga memohon lawatan susulan ke rumah pada waktu Petang/.test(text)) {
      throw new Error(`response details missing: ${text.slice(0, 400)}`);
    }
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
    if (await field.inputValue('#inpPremiseMode') !== 'existing') throw new Error('visit type not switched to Lawatan semula');
    await field.click('.status-btn[data-status="1"]');
    await field.click('#btnStepNext');
    await field.fill('#inpOccupants', '5');
    await field.click('#btnStepNext');
    await field.click('#btnSaveVisit');
    const t = await toastText(field);
    if (!/Lawatan semula disimpan: PRM-E2E-001/.test(t)) throw new Error(`unexpected toast: ${t}`);
  });

  await step('offline visit is queued on the phone and sent when back online', async () => {
    await fieldCtx.setOffline(true);
    await field.fill('#inpAddress', 'No 9 Jalan Ujian');
    await field.click('.status-btn[data-status="2"]');
    await field.click('#btnStepNext');
    await field.click('#btnSaveVisit');
    const t = await toastText(field);
    if (!/Tiada talian/.test(t)) throw new Error(`unexpected toast: ${t}`);
    await field.waitForSelector('#outboxList:not(.hidden) >> text=No 9 Jalan Ujian');
    if (!/belum dihantar/.test(await field.textContent('#syncText'))) throw new Error('pending count not shown');
    await fieldCtx.setOffline(false);
    await field.waitForSelector('#outboxList', { state: 'hidden', timeout: 30000 });
    await field.waitForSelector('#visitTableBody >> text=No 9 Jalan Ujian');
  });

  await step('dashboard totals are computed from records', async () => {
    await admin.click('#btnRefresh');
    await admin.waitForFunction(() => document.querySelector('#kpiRatio')?.textContent.includes('(1 / 3 premis)'));
    const cards = (await admin.textContent('#metricCards')).replace(/\s+/g, ' ');
    if (!/Premis didaftar 3 premis/.test(cards) || !/Lawatan fizikal 4 /.test(cards)) throw new Error(`metric cards: ${cards}`);
  });

  await step('WhatsApp report is visible at the top of the phone dashboard and copies the server totals', async () => {
    await fieldCtx.grantPermissions(['clipboard-read', 'clipboard-write']);
    await tab(field, 'dashboard');
    await field.click('#btnRefresh');
    // Wait for the refresh to finish: its "Data dikemas kini." message would
    // otherwise replace the copy confirmation checked below (a race on slow CI).
    await field.waitForFunction(() => document.querySelector('#toastText')?.textContent.includes('Data dikemas kini'));
    await field.waitForFunction(() => document.querySelector('#kpiRatio')?.textContent.includes('(1 / 3 premis)'));
    await field.evaluate(() => window.scrollTo(0, 0));
    const box = await field.locator('#btnCopyWhatsappTop').boundingBox();
    const vh = field.viewportSize().height;
    if (!box || box.y < 0 || box.y + box.height > vh) throw new Error(`WhatsApp button not on the first screen: ${JSON.stringify(box)} (viewport ${vh})`);
    await field.evaluate(() => navigator.clipboard.writeText(''));
    await field.click('#btnCopyWhatsappTop');
    await field.waitForFunction(() => document.querySelector('#toastText')?.textContent.includes('Laporan disalin'));
    const clip = await field.evaluate(() => navigator.clipboard.readText());
    if (!clip.startsWith('*LAPORAN RINGKASAN ACD DENGGI') || !clip.includes('1. Premis dalam lokaliti: 3') || !clip.includes('*Pencapaian ACD: 33%*')
      || !/\*SYOR TINDAKAN \(automatik\):\*\n1\. .+\n2\. .+\n3\. .+$/.test(clip)) {
      throw new Error(`clipboard: ${clip.slice(0, 300)}`);
    }
    if (!clip.includes('Masa operasi: 5.30 PM - 7.30 PM') || !/^Laporan dijana: \d{2}\/\d{2}\/\d{4}, \d{1,2}\.\d{2} (AM|PM)$/m.test(clip)) {
      throw new Error(`report time lines: ${clip.slice(0, 400)}`);
    }
  });

  await step('Kongsi WhatsApp opens WhatsApp with the report already typed in', async () => {
    await fieldCtx.route('https://wa.me/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>wa.me</p>' }));
    const [wa] = await Promise.all([fieldCtx.waitForEvent('page'), field.click('#btnShareWhatsapp')]);
    await wa.waitForURL(/^https:\/\/wa\.me\//);
    const text = new URL(wa.url()).searchParams.get('text') || '';
    if (!text.startsWith('*LAPORAN RINGKASAN ACD DENGGI') || !text.includes('*Pencapaian ACD: 33%*')) throw new Error(`share link text: ${text.slice(0, 200)}`);
    await wa.close();
  });

  await step('Excel export by district: dashboard, teams and visit records in one workbook', async () => {
    await tab(admin, 'dashboard');
    await admin.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
    await admin.click('#btnExportExcel');
    await admin.waitForSelector('#xGo:not([disabled])');
    if (await admin.inputValue('#xDistrict') !== 'Kinta') throw new Error('export does not start with the district of the operation');
    if (!/^1 lokaliti/.test(await admin.textContent('#xCount'))) throw new Error(`operations listed: ${await admin.textContent('#xCount')}`);
    const [dl] = await Promise.all([admin.waitForEvent('download'), admin.click('#xGo')]);
    if (dl.suggestedFilename() !== 'Hasil_ACD_PKD_Kinta_20-11-2026.xlsx') throw new Error(`file name ${dl.suggestedFilename()}`);
    const file = path.join(OUT, dl.suggestedFilename());
    await dl.saveAs(file);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const names = wb.worksheets.map((w) => w.name).join('|');
    if (names !== 'Dashboard|Pasukan|Rekod Lawatan|Nota') throw new Error(`sheets: ${names}`);
    const d = wb.getWorksheet('Dashboard');
    if (d.getCell('A2').value !== 'PKD Kinta, Negeri Perak') throw new Error(`scope: ${d.getCell('A2').value}`);
    if (!String(d.getCell('A3').value).startsWith('Tarikh operasi: 20/11/2026 (Jumaat)')) throw new Error(`date line: ${d.getCell('A3').value}`);
    const row = [2, 5, 6].map((c) => d.getRow(11).getCell(c).value);
    if (row.join('|') !== 'Kg. Ujian E2E|3|1') throw new Error(`locality row: ${row}`);
    if (d.getRow(12).getCell(2).value !== 'JUMLAH PKD KINTA') throw new Error(`total row: ${d.getRow(12).getCell(2).value}`);
    const visits = wb.getWorksheet('Rekod Lawatan');
    const addresses = [];
    visits.eachRow((r, i) => { if (i > 1) addresses.push(r.getCell(7).value); });
    if (!addresses.includes('No 5 Jalan Ujian') || addresses.length < 4) throw new Error(`visit rows: ${addresses}`);
  });

  await step('a screened household (Kod 1) gets a self-monitoring QR card', async () => {
    await tab(field, 'borang');
    await field.fill('#inpAddress', 'No 11 Jalan Ujian');
    await field.click('.status-btn[data-status="1"]');
    await field.click('#btnStepNext');
    await field.fill('#inpOccupants', '2');
    await field.click('#btnStepNext');
    await field.waitForSelector('#btnSaveVisitQr:not(.hidden)');
    await field.click('#btnSaveVisitQr');
    await field.waitForSelector('#qrBox svg');
    if (!/Kad pemantauan kendiri/.test(await field.textContent('[role="dialog"]'))) throw new Error('not a monitoring card');
    if (!(await field.$('#qrShare'))) throw new Error('no WhatsApp share button');
    const [p] = await Promise.all([fieldCtx.waitForEvent('page'), field.click('#qrOpen')]);
    track(p, 'penduduk-pantau');
    await p.waitForSelector('#residentForm:not(.hidden)');
    if (!/Pemantauan gejala kendiri penghuni \(14 hari\)/.test(await p.textContent('#pSubtitle'))) throw new Error(`portal subtitle: ${await p.textContent('#pSubtitle')}`);
    await p.close();
    await field.click('[role="dialog"] [data-close]');
  });

  await step('access by district: an officer limited to Muallim does not see the Kinta operation', async () => {
    await admin.click('#btnUserMenu');
    if ((await admin.textContent('#userMenuAccess')).trim() !== 'Akses: semua daerah (Perak)') throw new Error('admin access line');
    await admin.click('#btnOpenAdmin');
    await admin.waitForSelector('#staffForm');
    const row = admin.locator('#staffRows tr', { hasText: 'petugas2@local.test' });
    await row.locator('[data-edit]').click();
    await admin.selectOption('#sDistrict', 'Muallim');
    await admin.click('#staffForm button[type="submit"]');
    await admin.waitForSelector('#staffRows tr:has-text("petugas2@local.test") >> text=PKD Muallim');
    await admin.click('[role="dialog"] [data-close]');
    await admin.waitForSelector('[role="dialog"]', { state: 'detached' });

    const otherCtx = await browser.newContext({ ...devices['Pixel 7'] });
    await stubTiles(otherCtx);
    const other = await otherCtx.newPage();
    track(other, 'petugas2');
    await login(other, 'petugas2@local.test');
    const ops = await other.$$eval('#opSelect option', (os) => os.map((o) => o.textContent));
    if (ops.some((t) => /Kg\. Ujian E2E/.test(t))) throw new Error(`officer of Muallim sees: ${ops}`);
    await other.click('#btnUserMenu');
    if ((await other.textContent('#userMenuAccess')).trim() !== 'Akses: PKD Muallim') throw new Error('officer access line');
    await otherCtx.close();
  });

  await step('Bahagian D verification locks field entry', async () => {
    await tab(admin, 'pasukan');
    await admin.fill('#vName', 'Dr. Pengesah Ujian');
    const vDate = await admin.inputValue('#vDate');
    if (!/^\d{2}\/\d{2}\/\d{4} \(/.test(await admin.textContent('#verifyForm .picker-text'))) throw new Error('verification date not shown as DD/MM/YYYY');
    if (await admin.getAttribute('#vDate', 'type') !== 'date' || !/^\d{4}-\d{2}-\d{2}$/.test(vDate)) throw new Error(`verification date is not a calendar date: ${vDate}`);
    // A data refresh must not wipe what the officer has entered.
    await tab(admin, 'dashboard');
    await admin.evaluate(() => { const t = document.querySelector('#toastText'); if (t) t.textContent = ''; });
    await admin.click('#btnRefresh');
    await admin.waitForFunction(() => document.querySelector('#toastText')?.textContent.includes('Data dikemas kini'));
    await tab(admin, 'pasukan');
    if (await admin.inputValue('#vName') !== 'Dr. Pengesah Ujian') throw new Error('verification form lost the name after a refresh');
    await admin.click('#verifyForm button[type="submit"]');
    await admin.waitForSelector('#verifyContent >> text=Disahkan oleh Dr. Pengesah Ujian');
    const [y, m, d] = vDate.split('-');
    if (!(await admin.textContent('#verifyContent')).includes(`pada ${d}/${m}/${y}`)) throw new Error('verification date not recorded as DD/MM/YYYY');
    await field.reload();
    await field.waitForSelector('#appView:not(.hidden)');
    await tab(field, 'borang');
    await field.waitForSelector('#lockedNotice:not(.hidden)');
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

  await step('training view shows the real app inside a 3D phone', async () => {
    if (await admin.getAttribute('#btnPhoneView', 'href') !== 'latihan.html' || !(await admin.isVisible('#btnPhoneView'))) {
      throw new Error('no Paparan telefon link in the desktop header');
    }
    const trainCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await stubTiles(trainCtx);
    const t = await trainCtx.newPage();
    track(t, 'latihan');
    await t.goto(`${BASE}/latihan.html`);
    await t.frameLocator('#appFrame').locator('#loginView, #appView').first().waitFor();
    const width = await t.$eval('#appFrame', (f) => f.contentWindow.innerWidth);
    if (width !== 390) throw new Error(`phone screen is ${width}px wide, not 390`);
    if (await t.getAttribute('body', 'data-view') !== '3d') throw new Error('3D is not the default view');
    if (await t.frameLocator('#appFrame').locator('#btnPhoneView').isVisible()) throw new Error('phone view link shown inside the phone');
    await t.click('button[data-view="flat"]');
    if (await t.getAttribute('body', 'data-view') !== 'flat') throw new Error('flat view not applied');
    if (await t.getAttribute('a.lat-tab', 'href') !== './') throw new Error('Desktop choice does not lead to the app');
    if (!(await t.$('#qrBox svg'))) throw new Error('no QR code for trainees');
    await trainCtx.close();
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
