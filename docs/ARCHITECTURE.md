# Seni bina

```
 Telefon petugas / PC penyelia                  Penduduk (imbas QR)
 web/index.html  (PWA, boleh luar talian)       web/portal.html
   │ supabase-js: Auth + RPC + Realtime           │ supabase-js: RPC sahaja (anon)
   ▼                                              ▼
 ┌──────────────────────────── Supabase ─────────────────────────────┐
 │ Auth (e-mel + kata laluan)                                        │
 │ PostgREST  /rest/v1/rpc/<fungsi>   ← hanya skema public (fungsi)  │
 │ Realtime   perubahan jadual app.*  ← RLS disemak setiap pelanggan │
 │ PostgreSQL 17                                                     │
 │   public.*   fungsi API sahaja (tiada jadual)                     │
 │   app.*      jadual, enjin indikator, peraturan susulan, audit    │
 └───────────────────────────────────────────────────────────────────┘
```

App web ialah fail statik. Semua logik yang menentukan kebenaran data ada dalam pangkalan data:
- pengesahan input;
- kod premis;
- jenis lawatan;
- indikator;
- keutamaan susulan;
- kebenaran peranan.

Klien hanya memaparkan data dan menghantar permintaan. Ini menyelesaikan punca utama masalah versi Apps Script, iaitu pengiraan berselerak di klien dan di sheet.

## Model data

| Jadual (`app.*`) | Isi |
|---|---|
| `operations` | Satu operasi ACD: daerah (salah satu `ref_districts`), lokaliti, tarikh, bilangan pasukan, ambang susulan, status DRAF → AKTIF → SELESAI → DISAHKAN |
| `ref_districts` | 12 daerah Negeri Perak (rujukan untuk borang operasi dan eksport Excel) |
| `staff_profiles` | Profil staf (pautan ke `auth.users`), peranan, daerah akses (kosong = semua daerah), aktif/tidak |
| `operation_staff` | Pencalonan petugas (roster) setiap operasi dan pasukan |
| `premises` | Daftar premis setiap operasi: kod `PRM-<lokaliti>-NNN`, alamat ternormal, koordinat, bendera pendua, `merged_into` |
| `visits` | Setiap lawatan fizikal (ID dijana peranti), Kod 1/2/3/4/6, saringan, gejala, tindakan lapangan, GPS. Satu lawatan boleh ada beberapa tindakan lapangan; ia disimpan dalam `field_action` dipisahkan `; ` (contoh `Pendidikan Kesihatan; Notis Seksyen 8(1)`). |
| `visit_contacts` | Data peribadi dari lawatan (dipisahkan, RLS ketat) |
| `notices`, `notice_tokens` | Notis QR / kad stok dan tokennya (token tiada akses API) |
| `responses`, `response_contacts` | Respons penduduk dari portal, dan telefon/catatan (dipisahkan) |
| `tasks` | Satu tugasan susulan setiap premis (peraturan RULE_V1) |
| `alerts` | Alert P1 (tanda amaran) sehingga diakui |
| `report_snapshots` | Salinan beku KPI semasa pengesahan Bahagian D |
| `audit_log` | Siapa buat apa, bila |
| `ref_symptoms` | 6 gejala + 4 tanda amaran (rujukan) |

## Aliran tulis: rekod lawatan

1. Telefon menjana `visit_id` (UUID) dan memasukkan rekod ke **outbox** (`localStorage`, mengikut pengguna), kemudian memanggil `rpc('save_visit')`.
2. Pelayan mengambil *advisory lock* atas `visit_id`. Jika lawatan itu sudah wujud, keputusan asal dipulangkan (*idempotent replay*). Ini meliputi tekan dua kali, rangkaian terputus selepas simpan, atau dua peranti menghantar rekod yang sama.
3. Input disahkan. Premis dipilih dengan salah satu cara berikut:
   - **premis sedia ada** (`premise_id`); premis yang telah digabung diganti dengan premis yang dikekalkan;
   - **premis baharu**: baris operasi dikunci supaya kod `PRM-…-NNN` berurutan tanpa berganda.

   Alamat ternormal (`app.normalize_address`) dibandingkan dengan premis lain. Jika sama, premis **ditanda untuk semakan**, bukan ditolak, kecuali petugas mengesahkan ia premis berbeza.
4. Lawatan disimpan. Jenis `INITIAL`/`REVISIT` ditentukan pelayan.
5. Seterusnya, dalam transaksi yang sama:
   - lokasi premis dikemas kini (GPS peranti menggantikan lokasi yang kurang tepat);
   - kad stok dipautkan;
   - `refresh_task` dijalankan;
   - alert P1 dicipta jika ada tanda amaran;
   - audit ditulis.
6. *Commit* → WAL → Realtime → semua skrin yang melanggan operasi itu.

Semua fungsi tulis lain mengikut corak yang sama: semak peranan, kunci baris, sahkan, tulis, kira semula tugasan, audit. Kemas kini yang boleh bertembung (operasi, premis, tugasan) membawa `revision`. Jika `revision` sudah lapuk, permintaan ditolak dengan `CONFLICT` dan tidak menimpa kerja orang lain.

## Aliran baca dan masa nyata

- App melanggan satu saluran Realtime bagi operasi semasa: `postgres_changes` pada `app.visits`, `premises`, `notices`, `responses`, `tasks`, `operation_staff` (ditapis `operation_id`), `operations` (ditapis `id`) dan `alerts` (INSERT).
- Setiap event mencetuskan muat semula (*debounce* 700 ms) yang memanggil 6 RPC baca:
  - `get_dashboard`, yang memanggil `calc_kpi`;
  - `list_premises`, `list_tasks`, `list_visits`, `list_notices`, `list_roster`.
- Status penyegerakan:

  | Keadaan | Di mana dipaparkan | Kekerapan kemas kini |
  |---|---|---|
  | Masa nyata (saluran `SUBSCRIBED`) | Baris "Dikemas kini …" di dashboard: *kemas kini automatik masa nyata* | Ikut event, ditambah bacaan sandaran setiap **60 s** |
  | Berkala (saluran gagal/ditutup) | Baris yang sama: *kemas kini setiap 20 saat* | Setiap **20 s** |
  | Luar talian / rekod belum dihantar | Lencana merah/kuning di header ("Luar talian", "2 belum dihantar"), hanya muncul bila perlu | Data simpanan peranti dipaparkan; outbox menunggu |

  App juga memuat semula bila tab kembali kelihatan dan bila talian pulih.
- Diukur di projek sebenar (Singapura): event tiba ±0.25 s selepas simpan selesai. Dashboard penyelia berubah ±4 s selepas petugas menekan Simpan; ini merangkumi simpan, event, debounce 700 ms dan 6 bacaan. Ukuran ini dibuat dari pelayan ujian, bukan dari Malaysia.
- *Had diketahui:* event `DELETE` dengan penapis mungkin tidak dihantar oleh Realtime [Medium confidence]. Satu-satunya pemadaman dalam app ialah membuang petugas dari roster; ia akan kelihatan melalui bacaan sandaran (≤ 60 s).

## Luar talian

- **Outbox:** lawatan yang gagal dihantar kerana rangkaian disimpan mengikut pengguna, dalam susunan FIFO. Ia dihantar semula secara automatik dengan `visit_id` yang sama, jadi tiada pendua. Rekod yang **ditolak** pelayan (contohnya input tidak sah) dipindahkan ke senarai gagal untuk tindakan pengguna; ia tidak dicuba tanpa henti.
- **Service worker** (`web/sw.js`): *network-first* untuk fail app, dengan salinan untuk luar talian. Panggilan API tidak disimpan oleh service worker.
- Hanya data **bukan peribadi** disimpan untuk luar talian.

## Notis QR

| Jenis | Kod | Kegunaan |
|---|---|---|
| Notis premis | `NTC-YYMMDD-XXXXXX` | Dijana untuk premis tertentu (biasanya Kod 2), ditinggalkan di pintu |
| Kad stok | `STK-YYMMDD-XXXXXX` | Dicetak awal (6 setiap A4) dan **dipautkan** ke premis di lapangan, untuk kawasan tanpa liputan data |

Token QR membuka `portal.html?t=<token>`. Portal memanggil `portal_verify` dan `portal_submit` tanpa log masuk. Respons mengemas kini tugasan susulan dan, jika ada tanda amaran, mencipta alert P1 di semua skrin staf.

URL portal dalam QR = `portalBaseUrl` dalam `web/config.js`. Jika `portalBaseUrl` kosong, URL ialah `portal.html` di lokasi hosting app. **QR yang telah dicetak bergantung pada URL ini**; lihat DEPLOY.

## Versi takrif

| Versi | Diterangkan dalam |
|---|---|
| `CALC_V1` (indikator) | [INDICATORS_CALC_V1.md](INDICATORS_CALC_V1.md) |
| `RULE_V1_OP_2026` (susulan) | [RULES_V1.md](RULES_V1.md) |

Versi disimpan dalam output dan snapshot. Perubahan takrif pada masa depan perlu versi baharu, bukan suntingan senyap.
