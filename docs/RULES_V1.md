# Peraturan susulan — RULE_V1_OP_2026

Senarai **Susulan** dijana dan dikemas kini oleh pelayan (`app.refresh_task`, dalam `supabase/migrations/20261115130234_engine.sql`). Fungsi ini dipanggil secara automatik selepas setiap peristiwa yang berkaitan:
- lawatan disimpan atau dibatalkan;
- notis dijana, diserahkan atau dibatalkan;
- kad stok dipautkan;
- respons QR diterima;
- premis dikemas kini atau digabungkan.

Setiap premis mempunyai **paling banyak satu tugasan**. Setiap tugasan menyimpan `rule_version`.

## Bila tugasan wujud

Tugasan dicipta apabila premis memenuhi salah satu syarat berikut:

- pernah direkod Kod 2 (berkunci) atau Kod 4 (enggan);
- mempunyai notis QR aktif;
- telah menerima respons QR;
- gejala atau tanda amaran dikesan petugas semasa lawatan.

Premis Kod 1 tanpa gejala yang tidak pernah berkunci/enggan **tidak** menjana tugasan. Begitu juga Kod 3 dan Kod 6, kecuali notis dikeluarkan.

## Keutamaan (dinilai mengikut turutan; yang pertama padan digunakan)

| Tahap | Keutamaan | Syarat |
|---|---|---|
| P1 | **Segera** | Ada tanda amaran, sama ada dari respons QR atau dikesan petugas. *Melekit*: kekal walaupun respons kemudian tiada tanda amaran. |
| P2 | **Perlu semakan gejala** | Ada gejala, sama ada dari respons QR atau saringan petugas. *Melekit*. |
| P3 | **Perlu pengesahan** | Mana-mana respons QR tidak lengkap/bercanggah (premis tidak disahkan, disaring = 0, atau disaring > isi rumah); **atau** (RULE_V2) penduduk memohon lawatan/panggilan yang belum dipenuhi |
| P4 | **Susulan belum respons** | Tiada respons QR dan premis belum pernah dilawati (Kod 1) |
| P5 | **Tiada gejala dilaporkan** | Selain di atas: sudah respons tanpa gejala, atau sudah dilawati tanpa gejala |

*Sebab* keutamaan ditulis dalam Bahasa Melayu untuk setiap tugasan. Contohnya: "Tanda amaran dilaporkan (Pendarahan gusi/hidung) — dilaporkan penduduk melalui QR." Bagi P5, sebab turut menyatakan jika hanya sebahagian isi rumah disaring.

**Mengapa melekit?** Tanda amaran yang pernah dilaporkan tidak boleh "hilang" hanya kerana respons kedua tidak menandanya. Hanya manusia boleh menutup tugasan itu, dengan catatan tindakan.

## RULE_V2_QR_2026: permohonan penduduk

Mulai migrasi `resident_followup` (01/12/2026), tugasan disimpan dengan versi `RULE_V2_QR_2026`. Perbezaannya hanya pada permohonan penduduk dari portal QR:

- **Jenis permohonan:** penduduk memilih *Tidak perlu*, *Mohon lawatan ke rumah* atau *Mohon panggilan telefon dahulu*, dengan masa pilihan.
  - Panggilan tanpa nombor telefon yang sah disimpan sebagai permohonan lawatan.
  - Laporan kesihatan tidak pernah ditolak kerana permohonan ini.
  - Halaman portal versi lama hanya meminta masa: masa yang dipilih dikira sebagai permohonan lawatan, atau panggilan bagi "Mohon panggilan telefon terlebih dahulu".
- **Bila permohonan belum dipenuhi:** permohonan terkini kekal *belum dipenuhi* sehingga pasukan bertemu isi rumah (lawatan Kod 1) selepas permohonan itu.
- **Kesan pada keutamaan:**
  - Tanpa gejala, tanda amaran atau respons tidak lengkap: **P3 Perlu pengesahan**, dengan sebab "Penduduk memohon lawatan susulan ke rumah (Petang …) melalui QR. Sahkan masa dengan penduduk."
  - Bersama P1, P2 atau P3 (tidak lengkap): sebab ditambah "Penduduk juga memohon …".
- **Kesan pada status:** permohonan **baharu** pada tugasan `Selesai`/`Dibatalkan` **membuka semula** tugasan sebagai `Perlu Disemak`, dengan catatan sistem. Permohonan yang sudah wujud sebelum migrasi tidak membuka semula tugasan.

## Masa menunggu dan ambang

Masa menunggu dikira **ketika dibaca** (`list_tasks`), jadi ia sentiasa semasa. Titik mula (*anchor*) ialah yang pertama wujud antara berikut:

1. masa notis QR aktif **diserahkan**;
2. masa notis dijana (bukan kad stok);
3. masa lawatan pertama Kod 2/4.

Bagi P4, jika masa menunggu ≥ `unresponded_hours` operasi (lalai 24 jam), tugasan ditanda **"— MELEBIHI AMBANG"** (`overdue = true`).

## Status tugasan

`Baharu` → `Perlu Disemak` → `Ditugaskan` → `Dihubungi` → `Lawatan Dijadualkan` → `Selesai` / `Dibatalkan`

| Peristiwa | Kesan automatik |
|---|---|
| Tugasan baharu dengan respons atau gejala/tanda amaran petugas | Status `Perlu Disemak` (selain itu `Baharu`) |
| Respons QR baharu pada tugasan `Baharu` | Menjadi `Perlu Disemak` |
| **Bukti gejala/tanda amaran baharu** pada tugasan `Selesai`/`Dibatalkan` | **Dibuka semula** sebagai `Perlu Disemak`, dengan catatan sistem |
| **Lawatan semula Kod 1**, tiada gejala dan tiada sejarah gejala/tanda amaran | Ditutup **`Selesai`** secara automatik, dengan catatan sistem |
| Premis digabungkan sebagai pendua | Tugasan premis pendua `Dibatalkan`; tugasan premis yang dikekalkan dikira semula |

## Tindakan manusia (dikuatkuasakan di pelayan)

- **Menandakan `Selesai` atau `Dibatalkan` memerlukan catatan tindakan sebenar** (maksimum 500 aksara). Jika tiada catatan, pelayan menolak dengan `NOTE_REQUIRED`.
- **Override keutamaan** (contohnya menurunkan P1 selepas pengesahan klinikal) memerlukan sebab. Siapa dan bila override dibuat akan direkod. Keutamaan asal peraturan tetap disimpan (`rule_priority`).
- **Konflik serentak:** setiap kemas kini membawa `revision`. Jika tugasan berubah sejak skrin dimuatkan (oleh petugas lain atau oleh sistem), pelayan menolak dengan `CONFLICT` dan pengguna diminta memuat semula. Ini mengelakkan seseorang menutup tugasan yang baru sahaja dinaikkan kepada P1.
- Setiap kemas kini masuk ke log audit.

## Alert P1

Tanda amaran (dari QR atau lawatan) mencipta **alert** yang:
- dipaparkan serta-merta di dashboard semua staf (masa nyata);
- membuatkan telefon bergetar;
- kekal sehingga seseorang menekan **Akui**. Siapa yang mengakui dan bila akan direkod.

Alert hanya wujud dalam app. Tiada SMS/e-mel/WhatsApp automatik, jadi saluran eskalasi di luar app perlu ditetapkan oleh program (lihat DEPLOY, keputusan terbuka).
