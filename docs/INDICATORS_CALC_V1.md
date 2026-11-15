# Indikator dashboard — CALC_V1

Setiap angka di dashboard, jadual pasukan, mesej WhatsApp, CSV dan *snapshot* laporan datang daripada **satu** fungsi pelayan: `app.calc_kpi(operation_id)` (`supabase/migrations/20261115130234_engine.sql`). Tiada angka dikira semula di telefon. Output membawa `calc_version: "CALC_V1"`. Snapshot laporan yang disahkan menyimpan versi ini bersama datanya, jadi laporan lama kekal boleh ditafsir walaupun takrif berubah kelak.

## Kod status lawatan

| Kod | Maksud | Ada saringan penghuni? |
|---|---|---|
| 1 | Dilawati: penghuni ditemui dan disaring | Ya |
| 2 | Berkunci | Tidak |
| 3 | Kosong (rumah tiada penghuni) | Tidak |
| 4 | Enggan | Tidak |
| 6 | Tanah / lot kosong | Tidak |

Untuk Kod selain 1, pelayan mengosongkan medan saringan: penghuni, bergejala, rujukan, sampel, gejala dan tanda amaran. Pelayan juga menyemak bahawa **dirujuk ≤ bergejala** dan **sampel ≤ bergejala**, dan menetapkan bergejala = 1 jika ada gejala/tanda amaran ditanda tetapi bilangan bergejala dibiarkan 0.

## Asas pengiraan: keadaan premis

Indikator dikira **per premis**, bukan per lawatan. Satu premis boleh ada beberapa lawatan (lawatan awal, kemudian lawatan semula). Untuk setiap premis (`app.premise_states`):

- Lawatan yang dibatalkan (*void*) diabaikan.
- Lawatan bagi premis yang telah **digabungkan** sebagai pendua dikira untuk premis yang dikekalkan.
- **Status terkini** ialah status lawatan terakhir mengikut masa pelayan merekodkannya.
- **Pernah dilawati** bermaksud ada sekurang-kurangnya satu lawatan Kod 1.

## Indikator utama (6 kad skor)

| # | Indikator | Takrif CALC_V1 |
|---|---|---|
| 1 | **Premis dalam lokaliti** (`lokaliti`) | Semua premis operasi **kecuali** premis yang status terkininya Kod 6 dan tidak pernah dilawati (`lot_kosong`) |
| 2 | **Premis dilawati** (`dilawati`) | Premis dengan sekurang-kurangnya satu lawatan Kod 1 |
| 3 | **Tidak dilawati** (`tidak_dilawati`) | `lokaliti − dilawati` = `berkunci + kosong + enggan + belum` |
| | ↳ berkunci / kosong / enggan | Tidak pernah dilawati dan status terkini Kod 2 / 3 / 4 |
| | ↳ belum | Premis tanpa sebarang lawatan sah, contohnya semua lawatannya telah dibatalkan |
| 4 | **Penduduk diperiksa** (`penduduk`) | Jumlah penghuni yang disaring pada **lawatan Kod 1 terkini** setiap premis. Lawatan semula tidak menggandakan bilangan. |
| 5 | **Kes bergejala dikesan** (`bergejala`) | Bagi setiap premis, bilangan bergejala **tertinggi** antara lawatannya, kemudian dijumlahkan |
| 6 | **Rujukan & sampel** (`rujukan`, `sampel`) | Seperti bergejala: nilai tertinggi per premis, dijumlahkan |
| | **Pencapaian liputan ACD** (`liputan_pct`) | `round(100 × dilawati / lokaliti)`, dibundarkan menjauhi sifar pada .5 (contoh 6/11 = 54.5 → 55%). Tiada nilai jika lokaliti = 0. Sasaran paparan: ≥ 80% (lencana hijau). |

Identiti `tidak_dilawati = berkunci + kosong + enggan + belum` sentiasa benar kerana setiap premis dalam lokaliti jatuh ke tepat satu kumpulan. Kumpulan itu ditentukan oleh "pernah dilawati" dan status terkini. Sebagai contoh, premis Kod 2 yang kemudian dilawati semula dengan Kod 1 dikira **dilawati**, bukan berkunci.

## Bahagian C dan 4 kad ringkasan

| Indikator | Takrif |
|---|---|
| Takungan / Abate / Risalah | Bilangan **premis** yang pernah direkodkan takungan berpotensi Aedes / tindakan Abate / risalah. Nota: kotak *Risalah* ditanda secara lalai bila Kod 1 dipilih, dan petugas boleh menyahtanda. |
| Premis didaftar (`premis_unik`) | Semua premis (selepas gabungan pendua), **termasuk** lot kosong |
| ↳ perlu semakan pendua (`perlu_semakan`) | Premis yang ditanda sebagai kemungkinan pendua alamat dan belum disemak penyelia |
| Lawatan fizikal (`lawatan_fizikal`) | Bilangan lawatan sah (tidak dibatalkan), termasuk lawatan semula |
| ↳ lawatan semula (`lawatan_semula`) | Lawatan ke premis yang sudah ada lawatan sebelumnya (ditentukan pelayan) |
| Respons QR (nombor besar = `premis_respons`) | `respons` = bilangan borang penduduk; `premis_respons` = premis berbeza yang menghantar respons; `notis_aktif` = notis aktif belum tamat tempoh; `kad_stok` = kad stok belum dipautkan |
| Tugasan susulan | Tugasan terbuka (bukan Selesai/Dibatalkan) mengikut keutamaan berkesan (override penyelia, jika ada). Lihat [RULES_V1.md](RULES_V1.md). |

## Jadual pasukan

Takrif yang sama dikira bagi setiap pasukan. Pasukan sesebuah premis ialah pasukan semasa premis itu didaftarkan (penyelia boleh mengubahnya). Lawatan oleh pasukan lain ke premis yang sama dikira untuk pasukan premis tersebut. `pasukan_aktif` ialah bilangan pasukan yang ada sekurang-kurangnya satu premis dalam lokaliti atau satu premis dilawati.

## Contoh semakan (data demo)

Fungsi `seed_demo_operation()` mencipta 12 premis, 13 lawatan (satu lawatan semula) dan 1 respons QR. Hasil CALC_V1 yang diuji dalam `supabase/tests/50_contacts_verify_demo.sql` dan di Supabase sebenar:

| Indikator | Nilai | Sebab |
|---|---|---|
| lokaliti | 11 | 12 premis − 1 lot kosong (Kod 6) |
| dilawati | 6 | 5 rumah Kod 1 + 1 rumah berkunci yang dilawati semula dengan Kod 1 |
| tidak dilawati | 5 | 3 berkunci + 1 kosong + 1 enggan + 0 belum |
| penduduk | 23 | 4 + 3 + 5 + 2 + 6 + 3 |
| bergejala | 2 | Dikesan petugas di dua premis |
| liputan | 55% | 6 / 11 |

## Keputusan yang perlu disahkan oleh pemilik program

Takrif di atas dipilih untuk mengekalkan maksud borang asal. Namun perkara berikut ialah **keputusan dasar**, bukan fakta teknikal, dan perlu disahkan oleh Pegawai Epidemiologi/KPAS sebelum laporan rasmi:

1. **Kod 6 tidak termasuk dalam lokaliti**, tetapi hanya jika lot itu tidak pernah dilawati sebagai Kod 1.
2. **Enggan (Kod 4) dikira "tidak dilawati"**, bukan "dilawati".
3. **Penduduk = saringan Kod 1 terkini** setiap premis, bukan jumlah semua lawatan.
4. **Kes bergejala hanya daripada saringan petugas.** Gejala yang dilaporkan sendiri oleh penduduk melalui QR **tidak** ditambah ke kad *Kes bergejala dikesan*. Ia muncul dalam kad Respons QR dan Tugasan susulan, serta senarai susulan, sehingga petugas mengesahkannya. Jika program mahu ia dijumlahkan, ini perlu menjadi CALC_V2 supaya laporan lama tidak berubah makna.
