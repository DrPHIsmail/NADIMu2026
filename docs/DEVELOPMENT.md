# Pembangunan dan ujian tempatan

## Keperluan

- PostgreSQL 15+ (server dan klien: `initdb`, `pg_ctl`, `psql`, `pgbench`). Supabase menggunakan PostgreSQL 17; ujian tempatan telah dijalankan dengan 16 dan CI menggunakan 17.
- Node.js 22.
- Untuk E2E: Playwright dengan Chromium.

## Pangkalan data tempatan

Ujian tidak memerlukan Supabase. Fail `scripts/supabase-local-stubs.sql` meniru bahagian Supabase yang digunakan oleh migrasi:
- peranan `anon` / `authenticated` / `service_role`;
- `auth.users` dan `auth.uid()`, yang membaca `request.jwt.claims`;
- skema `extensions` dengan pgcrypto;
- *default privileges* Supabase;
- publication `supabase_realtime`.

**Fail ini tidak boleh dijalankan di Supabase.**

```bash
initdb -D ~/nadimu-pg -U postgres --auth=trust
pg_ctl -D ~/nadimu-pg -o "-p 54329 -k /tmp" -l ~/nadimu-pg.log start
npm ci
```

Skrip menggunakan `PGHOST=/tmp PGPORT=54329 PGUSER=postgres` secara lalai. Tukar pemboleh ubah persekitaran ini untuk pelayan lain.

| Arahan | Fungsi |
|---|---|
| `npm run test:sql` | Cipta semula pangkalan data `nadimu_test`, pasang stub + semua migrasi, jalankan `supabase/tests/*.sql` |
| `scripts/db-test.sh --migrate-only` | Pasang sahaja (tanpa ujian) |
| `npm run test:load` | Selepas `--migrate-only`: pgbench, 10 klien serentak, lawatan baharu + ulangan ID yang sama. Menyemak tiada premis yatim, kod berganda atau pendua tidak ditanda. |
| `npm run dev` | Pelayan dev di `http://127.0.0.1:8787`, meniru Auth + RPC Supabase atas `nadimu_dev`. Pengguna tempatan: `admin@local.test` / `Admin-12345`, `penyelia@local.test` / `Penyelia-12345`, `petugas1@local.test` & `petugas2@local.test` / `Petugas-12345`. Realtime tidak ditiru, jadi app menggunakan kemas kini berkala 20 s. |
| `npm run test:e2e` | Playwright: 20 senario dua pengguna atas pelayan dev (`nadimu_e2e`) |
| `npm run test:layout` | Audit susun atur: setiap tab, dialog dan portal pada 360/375/390/768/1280 px, untuk setiap tema (asal, rujukan, lapangan). Gagal jika ada skrol mendatar, elemen keluar skrin, teks/pilihan terpotong, elemen bertindih atau lencana terbalut. Pada lebar telefon (< 768 px) juga gagal jika butang/medan < 44 × 44 px, teks medan < 16 px (iOS mengezum bila disentuh) atau teks < 12 px. Bar yang melekat di bawah skrin (bar Simpan, nav bawah) disemak berasingan. `LAYOUT_SHOTS=1` menyimpan tangkapan skrin. |
| `npm run build:css` | Jana pemboleh ubah tema (`scripts/build-themes.mjs`, termasuk semakan kontras), kemudian kompil Tailwind ke `web/assets/app.css`. Jalankan selepas mengubah kelas dalam HTML/JS atau tema, dan commit hasilnya. |

Ujian SQL ditulis sebagai blok `DO` menggunakan pembantu dalam `supabase/tests/00_helpers.sql`:
- `test.eq`, `test.raises`;
- `test.login(uid)` untuk menjadi pengguna tertentu dengan peranan `authenticated`;
- `test.anon()`.

Setiap fail ujian berjalan dalam transaksi yang di-rollback.

## Mengubah pangkalan data

1. **Jangan sunting migrasi yang sudah dipasang.** Cipta fail baharu `supabase/migrations/<YYYYMMDDHHMMSS>_<nama>.sql`.
2. Tambah atau kemas kini ujian dalam `supabase/tests/`, kemudian `npm run test:sql`.
3. Fungsi API baharu dalam skema `public` mesti diberi geran secara eksplisit, kerana migrasi menarik balik `EXECUTE` secara lalai:
   - fungsi tulis: `SECURITY DEFINER`, `set search_path = ''`, mula dengan `app.require_staff(...)`;
   - fungsi baca: `SECURITY INVOKER`.
4. Pasang ke Supabase dengan salah satu cara:
   - `supabase link --project-ref ixgsinijcbzwnahocupt` kemudian `supabase db push`. Versi diambil dari nama fail.
   - Dashboard SQL Editor / MCP `apply_migration`. Supabase akan merekod versi berdasarkan masa pemasangan; **namakan semula fail repo** supaya sepadan (`select version, name from supabase_migrations.schema_migrations`), seperti yang dibuat untuk semua migrasi setakat ini.
5. Selepas memasang, semak **Security Advisor** dan **Performance Advisor**. Amaran yang diterima disenaraikan dalam [SECURITY.md](SECURITY.md).
6. Jika takrif indikator atau peraturan susulan berubah, naikkan versi (`CALC_V2`, `RULE_V2_…`) dan kemas kini dokumen berkaitan.

## Mengubah app web

- Tiada bundler. Modul ES dimuat terus oleh pelayar.
- **Perpustakaan pihak ketiga** disimpan dalam `web/vendor/`, jadi tiada CDN diperlukan:
  - supabase-js 2.118.0, Chart.js 4.4.1, qrcode-generator 1.4.4;
  - ExcelJS 4.4.0, dengan `exceljs.LICENSE.txt`;
  - Leaflet 1.9.4 dalam `web/vendor/leaflet/`, dengan `LICENSE.txt`.
- **Muat apabila perlu sahaja:**
  - ExcelJS (±1 MB) dimuat hanya semasa eksport Excel (`web/js/views/excel.js`). E2E membaca fail Excel yang dimuat turun dengan pakej npm `exceljs` yang sama.
  - Leaflet dimuat hanya apabila kad peta di dashboard dibuka.
  - E2E dan audit susun atur tidak memuat jubin dari OpenStreetMap: `tile.openstreetmap.org` dijawab dengan jubin kosong. Jangan buang ini, kerana dasar OSM melarang muat turun pukal/automatik.
- **Portal penduduk dwibahasa:**
  - Teks portal ada dalam `web/js/portal-i18n.js` (BM dan EN). Kod gejala dan masa pilihan yang dihantar ke pelayan kekal dalam BM.
  - Bahasa dipilih dengan butang BM/EN atau `?lang=en`, dan diingat di peranti (`nadimu:portal-lang`).
- `web/index.html` dan `web/portal.html` mempunyai meta **Content-Security-Policy** yang ketat. Skrip inline tidak dibenarkan, dan `connect-src` hanya membenarkan URL Supabase projek.
- Naikkan `VERSION` dalam `web/sw.js` untuk setiap keluaran.
- **Paparan latihan** (`web/latihan.html`, `web/js/latihan.js`, gaya `.lat-*` dalam `src/tailwind.css`): app dalam `<iframe>` 390 × 844 di dalam bingkai telefon. App staf menolak dijalankan dalam frame (perlindungan *clickjacking*); satu-satunya pengecualian ialah `latihan.html` pada laman yang sama sebagai tetingkap teratas.
- **Tarikh dan masa.** Medan tarikh/masa menggunakan pemilih pelayar dengan muka paparan sendiri (`pickerField` dalam `web/js/util.js`): nilai sentiasa dipapar `DD/MM/YYYY (Hari)` dan `5.30 PM` walau apa pun bahasa peranti, dan menaip tidak mengubah nilai (pemilih dibuka). Masa operasi disimpan sebagai `HH:MM`; teks lama seperti `5.00 petang` masih dibaca oleh `parseClock`. Masa dalam jadual dan eksport: `DD/MM/YYYY, HH:MM` (waktu Malaysia). Mesej pemakluman dan laporan WhatsApp diakhiri baris "dijana" (`fmtStamp`).

### Tema paparan

Tema dipilih dalam `web/config.js` (`theme`) dan dipasang oleh `web/theme.js` sebagai `data-theme` pada `<html>` sebelum halaman dilukis. `?tema=` dalam alamat ialah pratonton sekali sahaja.

- `scripts/build-themes.mjs` menjana `src/themes.generated.css`: pemboleh ubah warna (10 keluarga × 11 tona), fon, bucu dan bayang bagi setiap tema. Ia gagal jika tema baharu melanggar peraturan kontras: teks putih atas tona 600, teks gelap atas tona 50/100, dan teks kelabu atas latar berwarna, semuanya ≥ 4.5:1. `asal` menggunakan warna asal Tailwind tanpa perubahan.
- `tailwind.config.js` menghalakan nama warna Tailwind (`teal-700`, `rose-600` …) kepada pemboleh ubah tersebut. Markup tidak perlu diubah untuk menukar tema.
- `src/theme-components.css` mengandungi gaya komponen khusus tema: fon, kad skor, kad liputan, alert, log masuk dan ikon nav. Setiap peraturan bermula dengan nama tema, jadi `asal` tidak terjejas.
- Fon dihos sendiri dalam `web/assets/fonts/` (lesen SIL OFL, lihat `OFL.txt`). Pelayar hanya memuat turun fon tema yang aktif.
- Cuba tema lain secara tempatan: `DEV_THEME=lapangan npm run dev`.
- `npm run test:layout` mengaudit semua tema. Untuk mengehadkan: `LAYOUT_THEMES=rujukan npm run test:layout`.

## CI (GitHub Actions)

`.github/workflows/ci.yml` berjalan pada setiap push dan pull request:

| Job | Apa |
|---|---|
| `sql` | PostgreSQL 17 (service container) → `scripts/db-test.sh` |
| `e2e` | PostgreSQL 17 + Playwright Chromium → `npm run test:e2e`, kemudian `npm run test:layout`. Hasil dan tangkapan skrin disimpan sebagai artifact jika gagal. |
| `css` | `npm run build:css`, kemudian pastikan `web/assets/app.css` dalam repo sudah dikemas kini |

`.github/workflows/pages.yml` menghantar `web/` ke GitHub Pages:
- secara automatik selepas CI **lulus** untuk push ke branch lalai, menghantar tepat commit yang diuji;
- atau secara manual (Actions → Run workflow).

Pages mesti diaktifkan dengan Source: *GitHub Actions*; lihat DEPLOY langkah 3.
