# Keselamatan dan data peribadi

Sistem ini menyimpan data kesihatan dan maklumat peribadi penduduk. Dokumen ini menerangkan siapa boleh melihat dan mengubah apa, dan bagaimana ia dikuatkuasakan.

## Ringkasan model

1. **Tiada jadual didedahkan kepada internet.** Semua jadual berada dalam skema `app`, yang tidak disenaraikan dalam Data API Supabase. Peranan `anon` tiada akses langsung ke skema itu. Peranan `authenticated` hanya ada `SELECT`, dan hanya pada jadual yang perlu dibaca.
2. **Semua penulisan melalui fungsi pelayan** (`public.*`, `SECURITY DEFINER`, `search_path = ''`). Setiap fungsi:
   - menyemak peranan pemanggil (`app.require_staff`);
   - mengesahkan input;
   - menulis log audit.

   Klien tidak boleh `INSERT`/`UPDATE`/`DELETE` terus.
3. **Bacaan tertakluk kepada RLS.** Fungsi bacaan ialah `SECURITY INVOKER`, jadi Row Level Security terpakai sama seperti Realtime.
4. **Geran eksplisit.** Migrasi menarik balik `EXECUTE` daripada semua peranan, kemudian memberi semula kepada senarai fungsi yang tepat. `anon` hanya boleh memanggil `get_reference`, `portal_verify` dan `portal_submit`.

## Peranan

| Tindakan | petugas | penyelia | admin |
|---|:-:|:-:|:-:|
| Lihat dashboard, premis, lawatan, notis, tugasan, roster | ✓ | ✓ | ✓ |
| Rekod lawatan, jana/serah/batal notis QR, kad stok | ✓ | ✓ | ✓ |
| Kemas kini tugasan susulan, akui alert | ✓ | ✓ | ✓ |
| Cipta/ubah operasi, tukar status, Bahagian D (sahkan) | | ✓ | ✓ |
| Batal rekod lawatan, ubah/gabung premis, roster, data demo | | ✓ | ✓ |
| Lihat log audit | | ✓ | ✓ |
| Buka semula operasi yang disahkan | | | ✓ |
| Urus akaun staf dan peranan | | | ✓ |

Pengguna yang berjaya log masuk tetapi **tiada profil staf aktif** tidak dapat berbuat apa-apa: semua RPC menolak dengan `NOT_AUTHORIZED` dan RLS memulangkan 0 baris. Ini disahkan di projek sebenar. Walaupun begitu, **pendaftaran awam mesti dimatikan** (lihat DEPLOY langkah 1).

## Akses mengikut daerah

Setiap akaun staf mempunyai **daerah** (salah satu daripada 12 daerah Perak) atau **Semua daerah** (pentadbir negeri). Daerah ditetapkan oleh pentadbir dalam **Urus akaun petugas**. Ia tidak dipilih semasa log masuk, dan pengguna tidak boleh menukarnya sendiri. Selepas log masuk, pelayan menapis setiap permintaan mengikut daerah akaun itu:

- **Membaca:** polisi RLS. Staf hanya melihat operasi daerahnya, serta premis, lawatan, data peribadi, notis, respons, tugasan, alert, roster, snapshot dan log audit bagi operasi tersebut. Realtime mengikut polisi yang sama.
- **Menulis:** trigger `app.guard_district` pada jadual operasi menolak sebarang perubahan oleh staf ke operasi di luar daerahnya (`DISTRICT_DENIED`), walau melalui fungsi mana pun.
- **Fungsi yang memulangkan data tanpa menulis** menyemak daerah sendiri: token QR (`get_notice_token`), rekod lawatan yang dihantar semula, dan operasi yang boleh ditulis.
- **Pentadbiran staf:** pentadbir daerah hanya melihat dan mengurus staf daerahnya, dan tidak boleh memberi akses semua daerah. Hanya pentadbir semua daerah boleh berbuat demikian. Pentadbir semua daerah yang aktif terakhir tidak boleh dibuang atau dihadkan (`LAST_SUPERADMIN`).
- **Portal penduduk** (tanpa log masuk) tidak terjejas.

Semasa ciri ini dipasang (25/11/2026), pentadbir sedia ada kekal dengan akses semua daerah, manakala penyelia dan petugas sedia ada ditetapkan kepada Muallim.

Operasi berstatus **DISAHKAN** dikunci: semua penulisan lapangan ditolak (`OPERATION_LOCKED`) sehingga admin membukanya semula dengan sebab yang direkod.

## Data peribadi

| Data | Disimpan di | Siapa boleh baca |
|---|---|---|
| Nama/telefon ketua isi rumah, catatan pesakit (dari petugas) | `app.visit_contacts` | Penyelia/admin; petugas yang merekodnya; petugas yang dalam roster pasukan yang sama untuk operasi itu |
| Telefon/catatan penduduk (dari portal QR) | `app.response_contacts` | Penyelia/admin; petugas dalam roster pasukan premis tersebut |
| Alamat premis, kod, koordinat | `app.premises` | Semua staf aktif |
| Token QR | `app.notice_tokens` | **Tiada sesiapa** melalui API. Hanya fungsi pelayan membacanya. |

Pengasingan ini membolehkan dashboard dan senarai premis dikongsi luas tanpa mendedahkan nombor telefon. App hanya menyimpan data **bukan peribadi** dalam storan telefon untuk kegunaan luar talian: dashboard, senarai premis dan kad stok belum dipaut. Fail CSV yang dieksport dilindungi daripada *formula injection*.

## Portal penduduk (tanpa log masuk)

- **Akses hanya dengan token dalam QR.** Token ialah 18 bait rawak (144-bit), base64url, 24 aksara, dijana oleh `extensions.gen_random_bytes`. Meneka token tidak praktikal.
- **Tempoh sah token:**
  - Notis rumah berkunci: `token_ttl_hours` operasi (lalai 72 jam) dari masa notis diserahkan/dipautkan.
  - Kad pemantauan Kod 1: `monitor_days` operasi (lalai 14 hari).
  - Respons yang sah memanjangkan pautan hingga hujung tempoh pemantauan.
  - Kad stok di rak sah 30 hari.
  - Notis boleh dibatalkan serta-merta.
- **Portal tidak memaparkan alamat.** Ia hanya memaparkan kod notis, kod premis, lokaliti, telefon rasmi dan fasiliti rujukan. Jika QR terjatuh ke tangan orang lain, alamat tidak bocor.
  - Fasiliti disusun mengikut jarak dari premis, tetapi **jarak tidak dipulangkan**. Tiga jarak ke tiga fasiliti yang diketahui sudah cukup untuk mengira semula lokasi rumah.
- **Had kadar:** 6 penghantaran sejam, dan 30 keseluruhan bagi setiap notis (60 bagi kad pemantauan). Penghantaran membawa `request_id` supaya hantar semula tidak menduakan rekod.
- **Pautan dikongsi melalui WhatsApp** (butang *Kongsi Pautan WhatsApp* pada notis) mengandungi token. Sesiapa yang memegang pautan boleh menghantar respons bagi premis itu, tetapi tidak boleh melihat data. Hantar hanya kepada penghuni premis berkenaan.
- **Input penduduk disaring di pelayan.** Gejala yang tidak dikenali dibuang, nombor dihadkan 0–60, telefon dibersihkan, teks dipotong.

## Peta operasi (dashboard)

- **Popup penanda** hanya memaparkan kod premis, status lawatan dan tahap keutamaan P1–P5, dengan pautan Google Maps ke koordinat premis. Ia tidak memaparkan nama, nombor telefon atau alamat.
- **Jubin peta dari OpenStreetMap:**
  - Pelayar staf memuat jubin dari `tile.openstreetmap.org` (dibenarkan dalam `img-src` CSP `index.html`).
  - OSM melihat kawasan yang sedang dipaparkan dan alamat IP peranti, tetapi tidak menerima titik premis: penanda dilukis dalam pelayar.
  - Jubin menghantar Referer **asal laman sahaja** (`strict-origin-when-cross-origin`), seperti dikehendaki dasar penggunaan jubin OSM. Halaman lain kekal `no-referrer`.
  - Pustaka peta dimuat hanya apabila kad peta dibuka.

## Penemuan *Security Advisor* Supabase yang diterima (by design)

| Amaran | Sebab diterima |
|---|---|
| `rls_enabled_no_policy` pada `app.notice_tokens` | Disengajakan: tiada sebarang akses terus. Token hanya dibaca oleh fungsi pelayan. |
| `anon_security_definer_function_executable` (3 fungsi portal) | Portal penduduk memang tanpa log masuk. Fungsi ini disemak satu persatu: had kadar, tiada alamat, input disaring. |
| `authenticated_security_definer_function_executable` (25 fungsi) | Corak reka bentuk: semua penulisan melalui fungsi yang menyemak peranan sendiri. Ujian `supabase/tests/10_security.sql` mengesahkan setiap peranan ditolak dengan betul. |

Jalankan semula Security Advisor selepas setiap migrasi baharu. Sebarang amaran **selain** tiga di atas perlu disiasat.

## Tanggungjawab operasi (bukan kod)

1. **Matikan pendaftaran awam** di Supabase Auth.
2. **Hentikan sistem lama.**
   - Google Sheet asal masih boleh disunting oleh "sesiapa yang ada pautan" dan mengandungi data peribadi; tukar perkongsian kepada akaun tertentu sahaja.
   - Nyahaktifkan *deployment* Apps Script lama yang boleh diakses tanpa log masuk.
3. **Kata laluan staf:** gunakan kata laluan unik (minimum yang ditetapkan di Supabase Auth). Bila staf berhenti, nyahaktifkan profilnya dalam panel Admin; akses ditolak serta-merta.
4. **Kunci `service_role` / *secret key* Supabase tidak boleh** dimasukkan ke dalam repo, app web atau mana-mana fail yang dikongsi. App hanya menggunakan *publishable key*, yang memang direka untuk awam.
5. **Lokasi data (residensi).** Projek berada di rantau **Singapura**; Supabase tidak menawarkan rantau Malaysia. Semak dasar KKM/JKN mengenai penyimpanan data kesihatan di luar negara sebelum guna data sebenar. **This needs verification.**
6. **Clickjacking.** GitHub Pages tidak boleh menghantar header `X-Frame-Options`/`frame-ancestors`. Sebagai ganti, app staf mengosongkan halaman dan berhenti jika dibuka dalam frame laman lain (diuji). `web/_headers` hanya berkesan jika app dipindahkan ke Cloudflare Pages/Netlify.
