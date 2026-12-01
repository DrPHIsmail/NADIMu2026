# Pemasangan dan senarai semak sebelum guna sebenar

| Komponen | Keadaan (20/11/2026) |
|---|---|
| Pangkalan data | Projek Supabase **`ixgsinijcbzwnahocupt`** (NADIMu2026-SG), rantau **Singapura (ap-southeast-1)**. 10 migrasi dipasang; skema sepadan dengan repo (disemak semula 01/12/2026); ujian asap, Realtime dan app sebenar lulus. |
| App web | **Dalam talian**: <https://drphismail.github.io/NADIMu2026/>. Dihoskan di GitHub Pages daripada folder `web/`, dihantar automatik selepas CI lulus. Diuji hujung-ke-hujung pada laman sebenar. |
| Projek lama Tokyo `qldevnjpedrjicqihzcu` | Tidak digunakan lagi dan kosong; padam (langkah 7). |

Rantau Malaysia tidak ditawarkan oleh Supabase (senarai rantau semasa tiada `ap-southeast-5`), jadi Singapura dipilih sebagai yang terdekat. Data tetap disimpan di luar Malaysia. Semak dasar KKM/JKN tentang penyimpanan data kesihatan di luar negara. **This needs verification.**

## 1. Tetapan Supabase Auth (Dashboard projek `NADIMu2026-SG`)

Nama menu di Dashboard Supabase berubah dari semasa ke semasa; cari tetapan yang setara jika label berbeza.

- [ ] **Matikan pendaftaran awam.** Authentication → Sign In / Providers → matikan *Allow new users to sign up*.
  - Disemak 15/11/2026: masih **dibenarkan** (`disable_signup: false`).
  - Akaun yang mendaftar sendiri tidak boleh berbuat apa-apa (tiada profil staf; diuji), tetapi ia tidak sepatutnya wujud.
- [ ] **URL Configuration → Site URL** = URL app di GitHub Pages (langkah 3). Ini diperlukan untuk pautan e-mel pemulihan kata laluan.
- [ ] (Disyorkan) Authentication → Passwords: panjang minimum ≥ 10.
- [ ] (Disyorkan untuk "lupa kata laluan") **SMTP sendiri.** SMTP lalai Supabase sangat terhad dan bertujuan untuk ujian sahaja [Medium confidence; semak dokumentasi semasa]. Lihat langkah 6.

## 2. Akaun admin pertama

1. Dashboard → Authentication → Users → **Add user** → *Create new user*. Isi e-mel dan kata laluan, dan tandakan **Auto Confirm User**.
2. Dashboard → SQL Editor, jalankan:
   ```sql
   select app.bootstrap_first_admin('emel.admin@contoh.gov.my', 'Nama Penuh Admin');
   ```
   Hasilnya `Admin created for …`. Fungsi ini menolak jika admin aktif sudah wujud, dan hanya boleh dijalankan dari SQL Editor (bukan dari API).
3. Log masuk ke app → menu pengguna (kanan atas) → **Urus akaun petugas**.
4. Untuk setiap staf lain:
   - cipta akaun di Authentication → Users (dengan *Auto Confirm*);
   - kemudian daftarkan e-melnya dalam **Urus akaun petugas** dengan peranan petugas / penyelia / pentadbir, dan **daerah akses**. Akaun hanya melihat data daerahnya. *Semua daerah* hanya untuk pentadbir negeri; lihat SECURITY, "Akses mengikut daerah".

   Staf menukar kata laluan sendiri melalui menu → **Tukar kata laluan**.
5. **Fasiliti rujukan penduduk** (menu → *Fasiliti rujukan penduduk*, untuk pentadbir dan penyelia). Penduduk yang melaporkan gejala atau tanda amaran melalui QR melihat senarai ini, dengan butang telefon dan arah Google Maps. Untuk setiap klinik kesihatan dan hospital (Jabatan Kecemasan) yang menjadi rujukan daerah:
   - sahkan nama;
   - isi nombor telefon dan waktu operasi;
   - isi koordinat: dalam Google Maps, klik kanan pada bangunan dan salin "lat, lng".

   PKD Muallim bermula dengan tiga fasiliti daripada teks rujukan lama: KK Tanjong Malim, KK Slim River dan Hospital Slim River.
   - Tiada nombor telefon atau waktu operasi diisi untuk ketiga-tiganya.
   - Koordinat KK Tanjong Malim dan Hospital Slim River diambil daripada OpenStreetMap dan ditanda *perlu disahkan*.
   - KK Slim River tiada dalam OpenStreetMap, jadi tiada koordinat.

   Senarai klinik disusun mengikut jarak dari premis **hanya apabila semua klinik aktif mempunyai koordinat**; jika tidak, ia mengikut nombor susunan. Peraturan yang sama untuk hospital.

## 3. Hosting: GitHub Pages

Akaun GitHub Pro membenarkan Pages untuk repo private. **Laman Pages itu sendiri boleh dibuka oleh sesiapa** yang tahu URL; ini dijangka. Fail app tidak mengandungi rahsia, dan semua data dilindungi oleh log masuk serta RLS.

1. [x] **Aktifkan Pages (sekali sahaja):** repo → **Settings → Pages → Build and deployment → Source: *GitHub Actions***. Dibuat 15/11/2026. **Jangan** tekan *Configure* pada cadangan "GitHub Pages Jekyll" atau "Static HTML". Repo ini sudah ada aliran kerjanya sendiri (`pages.yml`), yang menghantar `web/` sahaja. Cadangan "Static HTML" akan menghantar seluruh repo dan bertembung dengan aliran kerja ini.
2. [x] **Hantar versi pertama** (dibuat 15/11/2026): repo → **Actions → Deploy web app to GitHub Pages → Run workflow**. Selepas ini, setiap push ke branch lalai yang **lulus CI** dihantar secara automatik (`.github/workflows/pages.yml`). Commit yang gagal ujian tidak akan dihantar.
3. [x] URL app: **`https://drphismail.github.io/NADIMu2026/`**. URL ini **sensitif huruf besar/kecil** (`/nadimu2026/` memberi 404), jadi kongsi pautan tepat seperti ini. QR tidak terjejas kerana ia dijana daripada URL yang sedang dibuka.
   - app staf ialah `…/NADIMu2026/`;
   - portal penduduk ialah `…/NADIMu2026/portal.html`.

   Buka URL app, log masuk, dan pastikan baris "Dikemas kini …" di dashboard berbunyi **kemas kini automatik masa nyata**.
4. [ ] Isi **Site URL** Supabase (langkah 1) dengan URL ini.
5. [ ] Pada telefon: menu → **Pasang di skrin utama**.

> **QR bergantung pada URL ini.** URL portal dicetak ke dalam setiap notis dan kad stok. Selepas QR pertama dicetak, **jangan**:
> - menukar nama repo;
> - memindahkan hosting;
> - mematikan Pages.
>
> GitHub tidak menjamin ubah hala selepas nama repo ditukar [Medium confidence], jadi QR lama akan rosak. Jika mahukan domain sendiri (contohnya subdomain rasmi), tetapkan *Custom domain* di Settings → Pages **sebelum** mencetak QR. Domain sendiri juga boleh diisi dalam `portalBaseUrl` (`web/config.js`).

GitHub Pages tidak menyokong header HTTP tersuai, jadi fail `web/_headers` diabaikan di sana. Perlindungan *clickjacking* disediakan oleh app sendiri: app staf tidak akan berjalan dalam frame laman lain (diuji). Meta CSP dan `referrer no-referrer` dalam HTML kekal berkuat kuasa.

### Setiap kali mengemas kini app

Naikkan `VERSION` dalam `web/sw.js` (dan `appVersion` dalam `web/config.js`). Ini memastikan telefon membuang salinan lama dan memuat fail baharu. Push ke branch lalai, dan CI serta Pages akan mengendalikan yang selebihnya.

### Tukar tema paparan

App ada tiga tema. Fungsi, data dan ujian sama; hanya rupa yang berbeza.

| Nilai `theme` | Rupa |
|---|---|
| `'lapangan'` | Gaya lapangan: kertas dan dakwat, butang kuning untuk tindakan lapangan, fon Atkinson Hyperlegible. **Aktif sekarang** (sejak v1.2.0). |
| `'rujukan'` | Gaya Musemind: latar krim hangat, kad putih, tajuk serif, butang pil hitam. Aktif dalam v1.1.0. |
| `'asal'` | Rupa asal app (sebelum 20/11/2026). |

**Lihat dahulu tanpa mengubah apa-apa:** buka app dengan `?tema=` di hujung alamat. Contohnya <https://drphismail.github.io/NADIMu2026/?tema=rujukan> (atau `?tema=lapangan`, `?tema=asal`). Tiada apa disimpan; tab biasa kekal dengan tema semasa.

**Tukar untuk semua pengguna (kira-kira 5 minit, tanpa komputer pembangun):**

1. Di GitHub, buka repo **DrPHIsmail/NADIMu2026**, pastikan branch **`claude/nadimu-supabase-v1`**, kemudian buka fail **`web/config.js`**.
2. Tekan ikon pensel (*Edit this file*).
3. Tukar satu baris, contohnya `theme: 'lapangan',` kepada `theme: 'rujukan',`. Kekalkan tanda petik dan koma.
4. Tekan **Commit changes…**, pilih *Commit directly to the claude/nadimu-supabase-v1 branch*, kemudian **Commit changes**.
5. Tunggu tab **Actions**: *CI* lulus (±4 minit), kemudian *Deploy web app to GitHub Pages* (±1 minit).
6. Pengguna menutup dan membuka semula app. Telefon yang luar talian akan bertukar bila dalam talian semula.

Untuk kembali, ulang langkah yang sama dengan `'lapangan'`.

Keselamatan pertukaran:
- Setiap push menjalankan audit susun atur untuk **ketiga-tiga** tema (360 hingga 1280 px). Jadi tema yang dipilih sentiasa sudah diuji.
- Jika nilai disalah taip, app jatuh kepada rupa `asal`. Ia tidak rosak.
- Kod tepat sebelum sistem tema ialah commit **`fdc600c`** (v1.0.6) di branch `claude/nadimu-supabase-v1`, sebagai rujukan pembangun. Jika mahu, beri ia nama tetap di GitHub: **Releases → Draft a new release → Choose a tag**, taip `ui-asal-v1.0.6`, pilih *Target* commit `fdc600c`.

## 4. Latihan dan ujian penerimaan

- [ ] Gunakan **Mod Demo** (butang kuning) dan **Jana Data Demo** (muncul bila tiada operasi demo) untuk latihan. Operasi demo diasingkan (`is_demo`) dan tidak bercampur dengan data sebenar.
- [ ] Ujian berkumpulan, dengan sekurang-kurangnya 3 telefon dan 1 PC penyelia, pada lokasi sebenar (liputan rangkaian kawasan ACD):
  - [ ] rekod lawatan;
  - [ ] Kod 2 → notis QR → imbas dengan telefon lain → isi portal (cuba BM dan EN; tanda amaran → pop-up; selepas hantar → skrin keputusan);
  - [ ] Kod 1 → **Simpan & Jana Kad Pemantauan** → imbas → laporkan gejala baharu / mohon lawatan;
  - [ ] dashboard: peta operasi (rekod lawatan dengan GPS) dan ringkasan taktikal;
  - [ ] semak alert P1 dan susulan;
  - [ ] mod kapal terbang → rekod → hidupkan semula → rekod dihantar;
  - [ ] pengesahan Bahagian D.

## 5. Keputusan program sebelum laporan rasmi

Perkara berikut **bukan keputusan teknikal**. Ia perlu disahkan oleh pemilik program, contohnya Pegawai Epidemiologi/KPAS:

- [ ] Takrif indikator: Kod 6, Enggan, penduduk, bergejala QR. Lihat [INDICATORS_CALC_V1.md](INDICATORS_CALC_V1.md#keputusan-yang-perlu-disahkan-oleh-pemilik-program).
- [ ] **Saluran eskalasi P1 di luar app.** App hanya memaparkan alert dan menggetarkan telefon yang sedang membuka app. Tiada SMS/WhatsApp/e-mel automatik.
- [ ] **Semakan klinikal teks untuk penduduk (BM dan EN):** pop-up tanda amaran, tiga skrin keputusan selepas hantar (rawatan segera / klinik kesihatan hari ini / tiada gejala), nasihat ubat (paracetamol, elak aspirin/ibuprofen) dan senarai semak "Cari & Musnah Aedes 10 minit". Teks ada dalam `web/js/portal-i18n.js` dan `app.resident_status_label`.
- [ ] **Sasaran liputan 80%** yang digunakan oleh lencana dashboard dan ringkasan taktikal (`COVERAGE_TARGET` dalam `web/js/views/dashboard.js`): sahkan dengan garis panduan KKM semasa.
- [ ] **Tempoh pemantauan kendiri** (lalai 14 hari, boleh diubah setiap operasi) dan had 60 respons bagi setiap kad pemantauan.
- [ ] **Data perintis Ketoyong** (dari Google Sheet) **tidak** dipindahkan kerana mengandungi data peribadi. Jika perlu, ia memerlukan keputusan dan prosedur import berasingan.
- [ ] **Hentikan sistem lama.** Hadkan perkongsian Google Sheet asal (kini "sesiapa yang ada pautan" boleh menyunting) dan nyahaktifkan *deployment* Apps Script yang terbuka.

## 6. Kata laluan terlupa

App menyokong **tukar** kata laluan selepas log masuk, tetapi tiada butang "lupa kata laluan". Pilihan:

1. **Disyorkan** (selepas SMTP sendiri dan Site URL ditetapkan): Dashboard → Authentication → Users → pilih pengguna → *Send password recovery*. Pautan e-mel membuka app dalam keadaan log masuk, dan pengguna terus **Tukar kata laluan**. Aliran ini belum diuji hujung-ke-hujung kerana tiada SMTP. **This needs verification.**
2. **Segera, tanpa e-mel** (admin, SQL Editor):
   ```sql
   update auth.users
      set encrypted_password = extensions.crypt('KataLaluanSementara-123', extensions.gen_salt('bf'))
    where email = 'emel.staf@contoh.gov.my';
   ```
   Beritahu staf kata laluan sementara itu, dan minta dia menukarnya selepas log masuk.

## 7. Padam projek lama (Tokyo)

Projek `NADIMu2026` (`qldevnjpedrjicqihzcu`, Tokyo) tidak lagi digunakan oleh app dan tidak mengandungi data. Pendaftaran awamnya masih terbuka, dan ia mengira dalam had projek aktif pelan Free. Padamkan di Dashboard: projek itu → **Settings → General → Delete project**. Tindakan ini tidak boleh diundur, dan sengaja tidak dibuat secara automatik.

## 8. Kapasiti dan kos (pelan Free)

- **Muat semula data.** Setiap muat semula membaca dashboard dan semua senarai operasi.
  - Diukur untuk operasi **640 premis / 640 lawatan / 231 tugasan**: ≈ 1.05 MB mentah, ≈ **100 KB dimampatkan**. Supabase menghantar gzip/brotli; ini disahkan.
  - Anggaran kasar: 10 peranti × 2 muat semula/minit × 3 jam ≈ **150–200 MB setiap operasi besar**.
- **Had pelan Free:** kuota *egress* bulanan, projek dijeda selepas tempoh tidak aktif, dan tiada sandaran yang boleh dimuat turun. **This needs verification** pada halaman harga Supabase semasa.
  - Untuk data kesihatan sebenar, pertimbangkan pelan **Pro**, terutamanya untuk sandaran harian dan supaya projek tidak dijeda.
  - Pantau halaman *Usage* selepas operasi pertama.
- **Ujian beban tempatan:** 10 klien serentak menyimpan 600 lawatan dan 300 ulangan, 0 gagal.

## Tukar projek / rantau (rujukan)

Langkah ini telah dibuat sekali (Tokyo → Singapura, 15/11/2026):

1. Cipta projek baharu.
2. Pasang semua migrasi dalam `supabase/migrations/` (kini 10) **mengikut turutan nama fail**, menggunakan salah satu cara:
   - SQL Editor;
   - `supabase link --project-ref <ref>` kemudian `supabase db push`;
   - MCP `apply_migration`.

   Jika bukan melalui CLI, namakan semula fail repo mengikut versi yang direkod (`select version, name from supabase_migrations.schema_migrations`).
3. Kemas kini app web dengan URL dan *publishable key* baharu:
   - `web/config.js`: `supabaseUrl`, `supabaseKey`;
   - meta **Content-Security-Policy** dalam `web/index.html` **dan** `web/portal.html` (`connect-src https://<ref>.supabase.co wss://<ref>.supabase.co`). Jika ini terlupa, pelayar menyekat semua sambungan.
4. Ulang langkah 1–2 dokumen ini, kemudian padam projek lama.
