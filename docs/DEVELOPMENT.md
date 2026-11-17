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
| `npm run test:e2e` | Playwright: 13 senario dua pengguna atas pelayan dev (`nadimu_e2e`) |
| `npm run test:layout` | Audit susun atur: setiap tab, dialog dan portal pada 360/375/390/768/1280 px. Gagal jika ada skrol mendatar, elemen keluar skrin, teks/pilihan terpotong, elemen bertindih atau lencana terbalut. `LAYOUT_SHOTS=1` menyimpan tangkapan skrin. |
| `npm run build:css` | Kompil Tailwind ke `web/assets/app.css`. Jalankan selepas mengubah kelas dalam HTML/JS, dan commit hasilnya. |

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
   - Dashboard SQL Editor / MCP `apply_migration`. Supabase akan merekod versi berdasarkan masa pemasangan; **namakan semula fail repo** supaya sepadan (`select version, name from supabase_migrations.schema_migrations`), seperti yang dibuat untuk lima migrasi pertama.
5. Selepas memasang, semak **Security Advisor** dan **Performance Advisor**. Amaran yang diterima disenaraikan dalam [SECURITY.md](SECURITY.md).
6. Jika takrif indikator atau peraturan susulan berubah, naikkan versi (`CALC_V2`, `RULE_V2_…`) dan kemas kini dokumen berkaitan.

## Mengubah app web

- Tiada bundler. Modul ES dimuat terus oleh pelayar.
- Perpustakaan pihak ketiga disimpan dalam `web/vendor/` (supabase-js 2.118.0, Chart.js 4.4.1, qrcode-generator 1.4.4), jadi tiada CDN diperlukan.
- `web/index.html` dan `web/portal.html` mempunyai meta **Content-Security-Policy** yang ketat. Skrip inline tidak dibenarkan, dan `connect-src` hanya membenarkan URL Supabase projek.
- Naikkan `VERSION` dalam `web/sw.js` untuk setiap keluaran.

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

## Field workflow regression checks (v1.1.0)

Run `npm run test:unit` after `npm ci` for the IndexedDB and queue tests.
The browser suite now includes draft restoration, logout/account separation,
storage failure, rejection correction, session expiry and reference-list recovery.
For an existing local Chromium installation, set `CHROMIUM_EXECUTABLE_PATH`.
The default remains Playwright's installed browser.

`npm run dev` and the browser tests apply SQL using `pg`; only a PostgreSQL
server is required for those commands. `test:sql` and `test:load` still need
`psql` and `pgbench`. See [FIELD_REDESIGN.md](FIELD_REDESIGN.md) for storage
migration, interface behavior, assets and release considerations.
