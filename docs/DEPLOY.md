# Pemasangan dan senarai semak sebelum guna sebenar

Pangkalan data **sudah dipasang** di projek Supabase `qldevnjpedrjicqihzcu`. Lima migrasi dalam `supabase/migrations/` telah dipasang dan disahkan, dan projek kini kosong. Baki kerja ialah tetapan Auth, akaun admin pertama dan hosting app web.

> **Keputusan yang paling murah dibuat SEKARANG, ketika projek masih kosong:**
> 1. **Rantau projek.** Projek kini di **Tokyo (ap-northeast-1)**.
>    - Singapura (ap-southeast-1) lebih dekat ke Malaysia, jadi kependaman lebih rendah [Medium confidence].
>    - Semak juga dasar KKM/JKN tentang penyimpanan data kesihatan di luar negara. **This needs verification.**
>    - Untuk menukar rantau, cipta projek baharu (lihat bahagian "Tukar projek / rantau").
> 2. **URL hosting muktamad.** URL portal dicetak ke dalam QR. **Jangan cetak notis atau kad stok sebelum URL ini muktamad**: QR yang sudah dicetak akan rosak jika hosting bertukar. Domain sendiri (contohnya subdomain rasmi) paling selamat untuk jangka panjang.

## 1. Tetapan Supabase Auth (Dashboard)

Nama menu di Dashboard Supabase berubah dari semasa ke semasa; cari tetapan yang setara jika label berbeza.

- [ ] **Matikan pendaftaran awam.** Authentication → Sign In / Providers → matikan *Allow new users to sign up*.
  - Disemak pada 15/11/2026: tetapan ini masih **dibenarkan** (`disable_signup: false`).
  - Akaun yang mendaftar sendiri tidak boleh berbuat apa-apa (tiada profil staf), tetapi ia tidak sepatutnya wujud.
- [ ] **URL Configuration → Site URL** = URL app selepas dihoskan. Ini diperlukan untuk pautan e-mel pemulihan kata laluan.
- [ ] (Disyorkan) Authentication → Passwords: panjang minimum ≥ 10.
- [ ] (Disyorkan untuk "lupa kata laluan") **SMTP sendiri.** SMTP lalai Supabase sangat terhad dan bertujuan untuk ujian sahaja [Medium confidence; semak dokumentasi semasa]. Lihat bahagian 6.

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
   - kemudian daftarkan e-melnya dalam **Urus akaun petugas** dengan peranan petugas / penyelia / pentadbir.

   Staf menukar kata laluan sendiri melalui menu → **Tukar kata laluan**.

## 3. Hosting app web (folder `web/`)

App ialah fail statik: tiada build, tiada pelayan. Hoskan **kandungan folder `web/`**. Semua laluan fail adalah relatif, jadi subpath seperti `/nadimu2026/` juga berfungsi.

| Pilihan | Kos | Nota |
|---|---|---|
| **Cloudflare Pages** (disyorkan) | Percuma | Sambung repo GitHub (repo private disokong). Build command: *(kosong)*. Output directory: `web`. Fail `web/_headers` memberi perlindungan *clickjacking*. |
| **Netlify** | Percuma | Sama: publish directory `web`, tiada build command. `_headers` disokong. |
| **GitHub Pages** | Repo ini **private**, jadi Pages memerlukan pelan GitHub berbayar, atau repo dijadikan public | Aliran kerja `.github/workflows/pages.yml` (jalan manual). Settings → Pages → Source: *GitHub Actions*. `_headers` diabaikan. |

Selepas hosting:

- [ ] Buka `<URL>/` dan log masuk. Lencana atas sepatutnya bertukar kepada **Masa nyata**.
- [ ] Jika portal mahu dihoskan di URL lain atau lebih pendek, isi `portalBaseUrl` dalam `web/config.js`. Contohnya: `'https://acd.contoh.gov.my/portal.html'`.
- [ ] Pada telefon: menu → **Pasang di skrin utama**.

### Setiap kali mengemas kini app

Naikkan `VERSION` dalam `web/sw.js` (dan `appVersion` dalam `web/config.js`). Ini memastikan telefon membuang salinan lama dan memuat fail baharu.

## 4. Latihan dan ujian penerimaan

- [ ] Gunakan **Mod Demo** (butang kuning) dan **Jana Data Demo** (muncul bila tiada operasi demo) untuk latihan. Operasi demo diasingkan (`is_demo`) dan tidak bercampur dengan data sebenar.
- [ ] Ujian berkumpulan, dengan sekurang-kurangnya 3 telefon dan 1 PC penyelia, pada lokasi sebenar (liputan rangkaian kawasan ACD):
  - [ ] rekod lawatan;
  - [ ] Kod 2 → notis QR → imbas dengan telefon lain → isi portal;
  - [ ] semak alert P1 dan susulan;
  - [ ] mod kapal terbang → rekod → hidupkan semula → rekod dihantar;
  - [ ] pengesahan Bahagian D.

## 5. Keputusan program sebelum laporan rasmi

Perkara berikut **bukan keputusan teknikal**. Ia perlu disahkan oleh pemilik program, contohnya Pegawai Epidemiologi/KPAS:

- [ ] Takrif indikator: Kod 6, Enggan, penduduk, bergejala QR. Lihat [INDICATORS_CALC_V1.md](INDICATORS_CALC_V1.md#keputusan-yang-perlu-disahkan-oleh-pemilik-program).
- [ ] **Saluran eskalasi P1 di luar app.** App hanya memaparkan alert dan menggetarkan telefon yang sedang membuka app. Tiada SMS/WhatsApp/e-mel automatik.
- [ ] **Semakan klinikal teks untuk penduduk:** nasihat demam di portal, dan mesej selepas hantar ("Tanda amaran direkodkan. Sila dapatkan rawatan segera…").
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

## 7. Kapasiti dan kos (pelan Free)

- **Muat semula data.** Setiap muat semula membaca dashboard dan semua senarai operasi.
  - Diukur untuk operasi **640 premis / 640 lawatan / 231 tugasan**: ≈ 1.05 MB mentah, ≈ **100 KB dimampatkan**. Supabase menghantar gzip/brotli; ini disahkan pada projek ini.
  - Anggaran kasar: 10 peranti × 2 muat semula/minit × 3 jam ≈ **150–200 MB setiap operasi besar**.
- **Had pelan Free:** kuota *egress* bulanan, projek dijeda selepas tempoh tidak aktif, dan tiada sandaran yang boleh dimuat turun. **This needs verification** pada halaman harga Supabase semasa.
  - Untuk data kesihatan sebenar, pertimbangkan pelan **Pro**, terutamanya untuk sandaran harian dan supaya projek tidak dijeda.
  - Pantau halaman *Usage* selepas operasi pertama.
- **Ujian beban tempatan:** 10 klien serentak menyimpan 600 lawatan dan 300 ulangan, 0 gagal.

## Tukar projek / rantau

1. Cipta projek baharu (contohnya rantau Singapura).
2. Pasang 5 migrasi **mengikut turutan nama fail**, menggunakan salah satu cara:
   - SQL Editor;
   - `supabase link --project-ref <ref>` kemudian `supabase db push`;
   - MCP `apply_migration`.
3. Kemas kini app web dengan URL dan *publishable key* baharu:
   - `web/config.js`: `supabaseUrl`, `supabaseKey`;
   - meta **Content-Security-Policy** dalam `web/index.html` **dan** `web/portal.html` (`connect-src https://<ref>.supabase.co wss://<ref>.supabase.co`). Jika ini terlupa, pelayar menyekat semua sambungan.
4. Ulang langkah 1–2 dokumen ini, kemudian padam projek lama.

Versi migrasi dalam repo dipadankan dengan versi yang direkod Supabase, supaya Supabase CLI melihat repo dan projek sebagai selari. Pada projek baharu, `supabase db push` akan merekod versi yang sama.
