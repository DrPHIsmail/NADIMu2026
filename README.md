# NADIMu 2026 — e-ACD Denggi (PKD Muallim)

Sistem rekod *Active Case Detection* (ACD) denggi. Ia mengandungi:

- borang lapangan untuk ramai petugas serentak (telefon, boleh luar talian), diisi satu bahagian demi satu: A Premis → B Saringan (Kod 1 sahaja) → C Persekitaran & Tindakan;
- dashboard masa nyata, dengan **peta operasi GIS langsung** (premis berkoordinat GPS mengikut warna risiko; popup tanpa data peribadi) dan **ringkasan taktikal**: tiga syor tindakan dikira daripada angka operasi dengan peraturan tetap, boleh disertakan dalam laporan WhatsApp;
- notis QR untuk penduduk premis berkunci, dan **kad pemantauan kendiri** untuk isi rumah yang telah disaring (Kod 1, sah 14 hari secara lalai). Pautan boleh dicetak atau dikongsi melalui WhatsApp;
- portal penduduk dwibahasa (BM / EN) tanpa log masuk:
  - penduduk melaporkan gejala atau memohon lawatan/panggilan susulan;
  - tanda amaran memaparkan pop-up serta-merta (999, talian PKD, hospital terdekat);
  - selepas hantar, skrin keputusan ikut keadaan: rawatan segera, klinik kesihatan hari ini, atau senarai semak "Cari & Musnah Aedes 10 minit";
- direktori **fasiliti rujukan** setiap daerah (klinik kesihatan dan Jabatan Kecemasan hospital), disusun mengikut jarak dari premis;
- senarai susulan berkeutamaan (P1–P5); permohonan lawatan penduduk dijadikan P3 dan membuka semula tugasan yang telah ditutup;
- pengesahan laporan (Bahagian D);
- paparan latihan: app sebenar dalam bingkai telefon 3D untuk taklimat anggota (`latihan.html`);
- operasi dan akses data mengikut daerah (12 daerah Perak; staf hanya melihat data daerahnya, pentadbir negeri melihat semua) dan lokaliti, dengan eksport Excel sehari mengikut daerah: helaian Dashboard, Pasukan, Rekod Lawatan dan Nota dalam satu fail.

Ia dibina semula daripada versi Google Apps Script + Google Sheets. Konsep dan fungsi asal dikekalkan, tetapi data, pengiraan dan keselamatan kini dipegang oleh pangkalan data (Supabase/PostgreSQL).

| Bahagian | Teknologi |
|---|---|
| Pangkalan data, API, log masuk, masa nyata | Supabase: PostgreSQL 17, PostgREST RPC, Auth, Realtime |
| App staf (`web/index.html`) dan portal penduduk (`web/portal.html`) | HTML + JavaScript (ES modules) statik, tanpa build step selain CSS |
| Gaya | Tailwind CSS 3 (dikompil ke `web/assets/app.css`) |

## Status semasa

| Perkara | Status |
|---|---|
| Pangkalan data: projek Supabase `ixgsinijcbzwnahocupt`, **Singapura** | **Dipasang** (10 migrasi). Skema di Supabase sepadan dengan kod repo: fungsi, geran fungsi, lajur, kekangan, indeks, polisi dan trigger (disemak semula 01/12/2026). |
| Ujian asap di Supabase sebenar (data demo penuh, dalam transaksi yang di-rollback) | **Lulus**: semua angka KPI sama dengan ujian tempatan |
| Realtime di projek sebenar | **Lulus**: event tiba ±0.25 s selepas simpan selesai |
| App web sebenar dalam Chromium, disambung ke Supabase sebenar | **Lulus**: dashboard penyelia berubah sendiri ±4 s selepas petugas simpan; alert P1 ±4.5 s; 0 ralat |
| Hosting app web | **Dalam talian** di GitHub Pages: <https://drphismail.github.io/NADIMu2026/>. Dihantar automatik selepas CI lulus. Diuji hujung-ke-hujung pada laman sebenar: dashboard berubah sendiri ±3 s; alert P1 ±3.5 s; 0 ralat. |
| Akaun admin pertama | **Belum**: lihat DEPLOY langkah 2 |
| Paparan latihan | <https://drphismail.github.io/NADIMu2026/latihan.html>: app dalam bingkai iPhone (390 × 844), pilihan Telefon 3D / Telefon rata / Desktop, dan kod QR untuk peserta. Untuk komputer atau projektor. |
| Tema paparan | **`lapangan`** (kertas dan dakwat, fon Atkinson Hyperlegible). Boleh ditukar kepada `rujukan` (gaya Musemind) atau `asal` dengan satu baris dalam `web/config.js`: lihat DEPLOY, "Tukar tema paparan". |

Ujian di projek sebenar dibuat dalam transaksi yang di-rollback atau dengan data sementara yang dipadam selepas ujian.

## Perbezaan utama berbanding versi Apps Script

1. **Satu sumber kebenaran.** Setiap angka dashboard dan laporan dikira oleh satu fungsi pelayan (`app.calc_kpi`, CALC_V1). Tiada lagi jumlah yang ditaip tangan atau formula di sheet.
2. **Ramai peranti serentak tanpa kehilangan data.**
   - Setiap lawatan membawa ID unik yang dijana di telefon, jadi tekan dua kali atau hantar semula tidak menghasilkan pendua.
   - Penulisan dibuat dalam transaksi dan diserialkan dengan *lock*.
   - Ujian beban: 600 lawatan baharu dan 300 ulangan daripada 10 klien serentak, 0 gagal, 0 kod premis berganda.
3. **Masa nyata sebenar.** Supabase Realtime menolak perubahan ke semua skrin. Jika saluran terputus, app kembali kepada kemas kini setiap 20 s, dan semasa "masa nyata" app tetap membaca semula setiap 60 s sebagai sandaran.
4. **Keselamatan.**
   - Tiada akses awam ke data.
   - Akaun staf mempunyai peranan admin / penyelia / petugas.
   - Semua penulisan melalui fungsi pelayan yang menyemak peranan.
   - Portal penduduk hanya boleh diakses dengan token rawak 144-bit dalam QR.
   - Data peribadi (nama/telefon) disimpan dalam jadual berasingan yang lebih ketat.
5. **Luar talian.** Rekod lawatan disimpan dalam *outbox* telefon dan dihantar automatik bila talian pulih.

## Struktur repo

```
supabase/migrations/   Skema, enjin indikator & peraturan susulan, API (versi = versi di Supabase)
supabase/tests/        Ujian SQL (keselamatan, KPI, notis/portal, tugasan, data peribadi, demo)
web/                   App staf + portal penduduk (fail statik yang dihoskan)
scripts/               Ujian tempatan, ujian beban, pelayan dev yang meniru Supabase
tests/e2e/             Ujian pelayar (Playwright) — 24 senario dua pengguna
docs/                  Dokumentasi
```

## Ujian

| Arahan | Apa yang diuji |
|---|---|
| `npm run test:sql` | Migrasi + ujian SQL pada PostgreSQL tempatan |
| `npm run test:load` | Ujian beban serentak (pgbench); jalankan selepas `scripts/db-test.sh --migrate-only` |
| `npm run test:e2e` | 24 senario pelayar: penyelia + petugas + penduduk, daerah, borang A → B → C, pemakluman komuniti, peta GIS, ringkasan taktikal, portal BM/EN (pop-up tanda amaran, skrin keputusan, permohonan lawatan, senarai semak Aedes), kad pemantauan Kod 1, fasiliti rujukan, luar talian, pengesahan, WhatsApp, eksport Excel, Mod Demo, paparan latihan |
| `npm run test:layout` | Audit susun atur pada 5 saiz (360 px hingga desktop) × 3 tema, termasuk peta, ringkasan taktikal, pop-up dan skrin keputusan portal (BM/EN): tiada teks terpotong, bertindih atau skrol mendatar |
| `npm run build:css` | Kompil Tailwind ke `web/assets/app.css` |

Persediaan tempatan diterangkan dalam [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). GitHub Actions (`.github/workflows/ci.yml`) menjalankan ujian SQL, E2E dan semakan CSS pada setiap push. Apabila CI lulus pada branch lalai, `pages.yml` menghantar `web/` ke GitHub Pages.

## Dokumentasi

- [docs/DEPLOY.md](docs/DEPLOY.md): langkah pemasangan dan senarai semak sebelum guna sebenar (**baca dahulu**)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): reka bentuk sistem
- [docs/INDICATORS_CALC_V1.md](docs/INDICATORS_CALC_V1.md): takrif setiap indikator dashboard
- [docs/RULES_V1.md](docs/RULES_V1.md): peraturan keutamaan susulan P1–P5
- [docs/SECURITY.md](docs/SECURITY.md): model keselamatan dan data peribadi
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): pembangunan dan ujian tempatan
