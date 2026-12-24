# PRD Aplikasi Keuangan Pribadi

**Penulis:** Irfan Noval Ibnu Putra  
**Tanggal:** 24 Desember 2026  
**Versi:** Draf v3 (Penambahan Multi Sumber Dana / Dompet & Pindah Saldo)

---

## 1. Latar Belakang dan Tujuan

Aplikasi web sederhana (PWA) untuk mencatat uang masuk dan keluar setiap hari, melihat rekap mingguan dan bulanan, serta memantau utang. Aplikasi dipakai sendiri di HP dan harus berjalan penuh secara offline.

**Tujuan utama:**
- Mencatat satu transaksi dalam waktu kurang dari 10 detik.
- Tahu uang paling banyak habis untuk apa.
- Tahu saldo dan sisa utang kapan saja dengan akurat.

---

## 2. Pengguna

Satu pengguna (pemilik aplikasi). Tidak memerlukan login atau akun.

---

## 3. Ruang Lingkup Versi 1

**Masuk v1:**
- Pengisian dan perubahan saldo awal **per sumber dana** (`Tunai (Cash)`, `Rekening Bank`, `E-Wallet`, atau kustom).
- Catat, ubah, dan hapus transaksi (`pemasukan`, `pengeluaran`, `pinjaman`, `bayar_utang`, `transfer`).
- Pindah saldo antar sumber dana (misal tarik tunai Bank → Cash, top-up E-Wallet) tanpa masuk rekap pemasukan/pengeluaran.
- Pengelolaan sumber dana (tambah, ubah nama/tipe/saldo awal, arsip/aktifkan ulang) & filter rekap per sumber dana.
- Pengelolaan utang (belanja pakai utang, pinjam uang, bunga/admin/denda, bayar utang, dan label `pihak` opsional).
- Kategori awal bawaan + tambah dan arsip (nonaktifkan) kategori.
- Rekap mingguan (Senin–Minggu) dan bulanan.
- Ekspor dan impor data JSON (mendukung `schema_version: 2` dan migrasi otomatis dari `schema_version: 1`).
- Berjalan offline penuh sebagai PWA.

**Tidak masuk v1 (ditunda ke v2+):**
- Sinkronisasi antar perangkat / backend.
- Koneksi otomatis ke bank atau e-wallet.
- Anggaran (budget) per kategori.
- Cicilan dengan jadwal otomatis dan pengingat jatuh tempo (push notification).

---

## 4. Model Data (IndexedDB)

Semua nominal disimpan sebagai **bilangan bulat rupiah** (integer, tanpa desimal).  
`saldo` dan `sisa_utang` **selalu dihitung dari transaksi**, tidak pernah disimpan sebagai angka tersendiri.  
Seluruh tanggal disimpan dalam format string lokal **`YYYY-MM-DD`** (tidak menggunakan konversi UTC `toISOString()` mentah agar transaksi pukul 00:00–06:59 WIB tidak bergeser hari).

### 4.1 Tabel `transaksi`

| Field | Tipe | Wajib | Aturan |
| --- | --- | --- | --- |
| `id` | `string` | Ya | Unik (`crypto.randomUUID()` dengan fallback) |
| `jenis` | `'pemasukan' \| 'pengeluaran' \| 'pinjaman' \| 'bayar_utang'` | Ya | Jenis transaksi |
| `nominal` | `integer` | Ya | Bilangan bulat `> 0` (rupiah) |
| `id_kategori` | `string \| null` | Kondisional | **Wajib** untuk `pemasukan` dan `pengeluaran` (harus cocok dengan `kategori.jenis`). **Wajib `null`** untuk `pinjaman` dan `bayar_utang`. |
| `metode` | `'tunai' \| 'utang' \| null` | Kondisional | **`'tunai'`** untuk `pemasukan`; **`'tunai'` atau `'utang'`** untuk `pengeluaran`; **wajib `null`** untuk `pinjaman` dan `bayar_utang`. |
| `pihak` | `string \| null` | Tidak | Opsional (maks. 60 karakter, di-*trim*; kosong → `null`). Hanya diisi untuk `pinjaman`, `bayar_utang`, atau `pengeluaran` dengan `metode = 'utang'`; selain itu wajib `null`. |
| `tanggal` | `string` | Ya | Format lokal `YYYY-MM-DD` yang valid di kalender (default hari ini). |
| `catatan` | `string \| null` | Tidak | Opsional (maks. 200 karakter, di-*trim*; kosong → `null`). |
| `created_at` | `string` | Ya | ISO timestamp saat record dibuat (dipakai sebagai pengurut sekunder jika `tanggal` sama). |
| `updated_at` | `string` | Ya | ISO timestamp saat record terakhir diubah. |

**Urutan tampil daftar transaksi:** `tanggal DESC`, lalu `created_at DESC`, lalu `id DESC`.

### 4.2 Tabel `kategori`

| Field | Tipe | Wajib | Aturan |
| --- | --- | --- | --- |
| `id` | `string` | Ya | Unik (seed awal memakai ID stabil, kategori baru pakai UUID) |
| `nama` | `string` | Ya | Di-*trim*, 1–40 karakter. Tidak boleh duplikat (case-insensitive) pada `jenis` yang sama di antara kategori aktif. |
| `jenis` | `'pemasukan' \| 'pengeluaran'` | Ya | Menentukan kategori muncul di mode pemasukan atau pengeluaran. |
| `aktif` | `boolean` | Ya | Default `true`. Kategori tidak dihapus permanen (*hard delete*), melainkan diarsipkan (`false`) agar histori lama tetap valid. |
| `urutan` | `integer` | Ya | Urutan tampil pada chip pilihan kategori. |
| `bawaan` | `boolean` | Ya | `true` untuk kategori seed awal, `false` untuk kategori buatan pengguna. |

**Kategori awal (seed idempoten):**
- **Pengeluaran:**
  1. `kat_makan` — Makan
  2. `kat_belanja` — Belanja
  3. `kat_transport` — Transport
  4. `kat_biaya_utang` — Biaya Utang *(bunga, admin, denda)*
  5. `kat_lain_keluar` — Lain-lain
- **Pemasukan:**
  1. `kat_uang_saku` — Uang Saku / Kiriman
  2. `kat_gaji` — Gaji / Freelance
  3. `kat_lain_masuk` — Lain-lain

> **Prinsip kategori vs metode bayar:** Utang adalah `metode`, bukan kategori. Makan yang dibayar pakai paylater dicatat sebagai `pengeluaran`, `kategori = Makan`, `metode = 'utang'`.

### 4.3 Tabel `pengaturan` (satu record `id = 'utama'`)

| Field | Tipe | Wajib | Aturan |
| --- | --- | --- | --- |
| `id` | `'utama'` | Ya | Kunci tunggal |
| `saldo_awal` | `integer` | Ya | Bilangan bulat `>= 0` (default `0`) |
| `saldo_awal_diset` | `boolean` | Ya | Default `false` agar aplikasi bisa membedakan *belum pernah diisi* dengan *memang Rp0* |
| `terakhir_ekspor` | `string \| null` | Tidak | ISO timestamp ekspor JSON terakhir (untuk pengingat backup jika ≥ 7 hari) |
| `updated_at` | `string` | Ya | ISO timestamp perubahan terakhir |

---

## 5. Aturan Akuntansi, Rumus, dan Efek Transaksi

### 5.1 Tabel Kejadian

| Kejadian | `jenis` | `metode` | `id_kategori` | Saldo | Sisa Utang | Rekap Masuk | Rekap Keluar |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Terima uang (gaji/saku/dll.) | `pemasukan` | `'tunai'` | Wajib (`pemasukan`) | `+nominal` | Tetap | `+nominal` | Tetap |
| Belanja tunai | `pengeluaran` | `'tunai'` | Wajib (`pengeluaran`) | `−nominal` | Tetap | Tetap | `+nominal` |
| Belanja pakai utang (paylater/dll.) | `pengeluaran` | `'utang'` | Wajib (`pengeluaran`) | Tetap | `+nominal` | Tetap | `+nominal` |
| Kena bunga/admin/denda masuk tagihan | `pengeluaran` | `'utang'` | `kat_biaya_utang` | Tetap | `+nominal` | Tetap | `+nominal` |
| Biaya admin/bunga dibayar langsung tunai | `pengeluaran` | `'tunai'` | `kat_biaya_utang` | `−nominal` | Tetap | Tetap | `+nominal` |
| Pinjam uang | `pinjaman` | `null` | `null` | `+nominal` | `+nominal` | Tetap | Tetap |
| Bayar utang | `bayar_utang` | `null` | `null` | `−nominal` | `−nominal` | Tetap | Tetap |

### 5.2 Rumus Turunan (Bebas *Double-Counting*)

- **`Saldo`**  
  `= saldo_awal + Σ(pemasukan) + Σ(pinjaman) − Σ(pengeluaran WHERE metode = 'tunai') − Σ(bayar_utang)`

- **`Sisa utang`**  
  `= Σ(pengeluaran WHERE metode = 'utang') + Σ(pinjaman) − Σ(bayar_utang)`

> **Perbaikan dari draf v1:** Biaya utang (bunga/admin/denda) **tidak** dijumlahkan terpisah di rumus `Sisa utang` karena sudah termasuk dalam `pengeluaran WHERE metode = 'utang'` jika masuk tagihan. Ini mencegah *double-counting* sekaligus tetap mendukung biaya admin yang dibayar tunai.

---

## 6. Aturan Validasi & Edge Case

Semua operasi tulis (tambah, ubah, hapus, ubah saldo awal, impor) dijalankan secara **simulasi terlebih dahulu** terhadap data hasil akhir.

1. **Invariant global (ketat):**  
   Setelah perubahan diterapkan, harus selalu berlaku:
   - `saldo >= 0`
   - `sisa_utang >= 0`  
   Jika salah satu menjadi negatif, perubahan **ditolak** dengan pesan error spesifik yang menjelaskan nominal batasnya (misalnya sisa utang atau saldo saat ini).  
   *(Catatan: validasi dicek terhadap total saldo & utang saat ini, bukan saldo berjalan per tanggal historis, supaya mencatat transaksi lupa tanggal kemarin tidak terblokir selama saldo akhir valid.)*
2. **Validasi `bayar_utang` baru maupun ubah:**
   - Tidak boleh melebihi sisa utang yang dihitung *tanpa* transaksi yang sedang diubah.
   - Tidak boleh melebihi saldo yang dihitung *tanpa* transaksi yang sedang diubah.
3. **Validasi hapus / ubah transaksi lama:**
   - Menghapus transaksi selalu membutuhkan dialog konfirmasi.
   - Jika menghapus `pemasukan` atau `pinjaman` membuat `saldo < 0`, atau menghapus `pinjaman`/`pengeluaran (utang)` membuat `sisa_utang < 0`, penghapusan **ditolak** dengan pesan yang jelas (misal: *"Tidak bisa dihapus karena sudah ada pembayaran utang atau pengeluaran yang bergantung pada saldo/utang ini"*).
4. **Validasi ubah `saldo_awal`:**
   - `saldo_awal` wajib bilangan bulat `>= 0`.
   - Jika diturunkan sehingga `saldo` akhir menjadi `< 0`, perubahan **ditolak** dan UI menampilkan angka minimum `saldo_awal` yang diperbolehkan.
5. **Validasi `nominal`:** wajib bilangan bulat `> 0`. Karakter non-angka dibersihkan saat input.
6. **Validasi `kategori`:**
   - Kategori yang diarsipkan (`aktif = false`) tidak tampil pada input transaksi baru.
   - Saat **mengubah** transaksi lama yang memakai kategori arsip, kategori tersebut tetap ditampilkan sebagai pilihan yang sedang aktif agar user bisa mengubah nominal/catatan tanpa terpaksa mengganti kategori.
7. **Validasi `pihak`:**
   - Bersifat label ringan (opsional). Jika dikosongkan, transaksi tetap masuk ke perhitungan `sisa_utang` total.
   - Form menyediakan saran cepat (`datalist` atau chip) dari daftar nama `pihak` yang pernah dipakai agar input konsisten dan cepat.

---

## 7. Aturan Rekap & Beranda

- **Batas minggu:** Senin `00:00` sampai Minggu `23:59` waktu lokal (berdasarkan string `tanggal`).
- **Batas bulan:** tanggal `01` sampai hari terakhir bulan tersebut (termasuk tahun kabisat).
- **Total masuk periode:** `Σ(pemasukan)` *(tidak memasukkan `pinjaman`)*.
- **Total keluar periode:** `Σ(pengeluaran)` *(gabungan `tunai` dan `utang`; tidak memasukkan `bayar_utang`)*.
- **Selisih periode:** `total masuk − total keluar`.
- **Aktivitas utang periode** (ditampilkan terpisah jika salah satu `> 0`):
  - Belanja pakai utang: `Σ(pengeluaran WHERE metode = 'utang')`
  - Pinjaman baru: `Σ(pinjaman)`
  - Pembayaran utang: `Σ(bayar_utang)`
- **Total per kategori:**
  - Dipisah antara tab **Pengeluaran** (default) dan **Pemasukan**.
  - Hanya menampilkan kategori dengan total `> 0` pada periode terpilih.
  - Diurutkan dari **nominal terbesar ke terkecil** beserta persentase terhadap total kategori pada periode tersebut (1 desimal, atau dibulatkan rapi dengan batang progres visual).
  - Mengetuk satu baris kategori memfilter daftar transaksi di bawahnya (bisa di-reset).

---

## 8. Cadangan Data (Ekspor & Impor JSON)

### 8.1 Format File JSON
Nama file ekspor: `catat-keuangan-YYYY-MM-DD.json`.

```json
{
  "app": "catat-keuangan",
  "schema_version": 1,
  "exported_at": "2026-12-24T21:15:00+07:00",
  "pengaturan": {
    "id": "utama",
    "saldo_awal": 500000,
    "saldo_awal_diset": true,
    "terakhir_ekspor": "2026-12-24T21:15:00+07:00",
    "updated_at": "2026-12-24T21:15:00+07:00"
  },
  "kategori": [],
  "transaksi": []
}
```

### 8.2 Aturan Ekspor
- Saat ekspor berhasil dipicu, `pengaturan.terakhir_ekspor` diperbarui ke waktu ekspor saat ini (baik di IndexedDB maupun di file JSON).
- Pengingat halus muncul di Beranda atau Pengaturan jika sudah ada minimal 1 transaksi dan `terakhir_ekspor` kosong atau `>= 7` hari yang lalu.

### 8.3 Aturan Impor (Mode *Replace* Atomik)
1. **Validasi sebelum menulis data:**
   - JSON valid dan merupakan objek.
   - `schema_version === 1` (jika versi tidak didukung, tolak).
   - `pengaturan.saldo_awal` berupa integer `>= 0`.
   - `kategori` valid: `id` unik, `nama` 1–40 karakter, `jenis` valid, `aktif` boolean.
   - `transaksi` valid: `id` unik, `jenis` valid, `nominal` integer `> 0`, `tanggal` kalender valid `YYYY-MM-DD`, relasi `id_kategori` / `metode` / `pihak` sesuai bagian 4.1, dan semua `id_kategori` non-null ada di daftar `kategori` file.
   - Hasil hitung ulang `saldo >= 0` dan `sisa_utang >= 0`.
2. **Konfirmasi berisiko:** sebelum menimpa, tampilkan ringkasan isi file (tanggal ekspor, jumlah transaksi, jumlah kategori, saldo akhir, sisa utang).
3. **Penulisan atomik:** seluruh penggantian `pengaturan`, `kategori`, dan `transaksi` dilakukan dalam satu transaksi IndexedDB `readwrite`. Jika terjadi error, transaksi di-abort sehingga data lama tetap utuh.

---

## 9. Fitur & Kriteria Selesai

| Fitur | Kriteria Selesai |
| --- | --- |
| **Saldo awal & onboarding** | Saat pertama kali dibuka (`saldo_awal_diset === false`), muncul prompt pengisian saldo awal (boleh Rp0). Saldo awal dapat diubah kapan saja di Pengaturan dengan validasi `saldo akhir >= 0`. |
| **Catat transaksi (< 10 detik)** | Default `jenis = pengeluaran`, `metode = tunai`, `tanggal = hari ini`. Input nominal pakai `inputmode="numeric"` dengan format titik ribuan otomatis. Kategori tampil sebagai chip sekali tap. Ada tombol `Simpan`. |
| **Ubah dan hapus** | Semua transaksi dapat diubah atau dihapus. Hapus wajib konfirmasi. Saldo, sisa utang, dan rekap selalu dihitung ulang. Perubahan yang menyebabkan `saldo < 0` atau `sisa_utang < 0` ditolak dengan pesan jelas. |
| **Pinjam, biaya utang, & bayar utang** | Pinjaman menambah saldo & utang tanpa masuk rekap pemasukan/pengeluaran. Bunga/admin/denda yang dicatat via `pengeluaran` (`metode = utang`, `kat_biaya_utang`) tidak terhitung dua kali. Mode `bayar_utang` punya tombol cepat **Bayar lunas** (`min(sisa_utang, saldo)`). |
| **Kelola kategori** | Kategori awal ter-seed otomatis sekali. User dapat menambah kategori baru dan mengarsipkan/mengaktifkan kembali kategori tanpa merusak histori transaksi lama. |
| **Rekap mingguan & bulanan** | Navigasi minggu (Senin–Minggu) dan bulan. Menampilkan total masuk, total keluar, selisih, aktivitas utang (bila ada), peringkat kategori (terbesar → terkecil + %), dan daftar transaksi terfilter. |
| **Cadangan data** | Ekspor JSON (memperbarui `terakhir_ekspor`) dan impor kembali (mode *replace* atomik dengan validasi ketat & preview konfirmasi) tanpa ada data yang hilang atau berubah tipe. |
| **Offline & PWA** | 100% aset lokal tanpa CDN eksternal. Dapat dipasang ke layar utama HP. Setelah dibuka sekali, seluruh fitur bekerja dalam mode pesawat. |

---

## 10. Alur Layar & UX Ringkas

1. **Beranda:**
   - Kartu utama: **Saldo** dan **Sisa utang** (dengan ringkasan opsional per `pihak` bila ada).
   - Ringkasan minggu ini (Senin–Minggu): total masuk & total keluar.
   - Banner pengingat backup halus (hanya tampil jika ≥ 7 hari belum ekspor & sudah ada transaksi).
   - Aksi cepat: tombol **+ Tambah** (utama) dan **Bayar utang** (aktif jika `sisa_utang > 0`).
   - Daftar 5–10 transaksi terbaru (tap untuk ubah/hapus).
2. **Form Transaksi (modal/halaman):**
   - Pilihan jenis (tab/segmented): `Keluar`, `Masuk`, `Pinjam`, `Bayar`.
   - Input nominal besar (`inputmode="numeric"`, format ribuan live) + tombol **Bayar lunas** pada tab `Bayar`.
   - Toggle metode (`Tunai` / `Utang`) hanya tampil pada tab `Keluar`.
   - Input opsional `Pihak` (dengan saran nama sebelumnya) hanya tampil saat relevan dengan utang.
   - Chip pilihan kategori (hanya tampil pada tab `Keluar` dan `Masuk`).
   - Tanggal (default hari ini, format `YYYY-MM-DD`) dan catatan opsional.
   - Tombol `Hapus` (khusus mode ubah, dengan konfirmasi).
3. **Rekap:**
   - Switcher `Mingguan` / `Bulanan` + tombol geser periode (`<` `>`).
   - Ringkasan total masuk, total keluar, selisih, dan aktivitas utang periode (jika ada).
   - Daftar total per kategori (urut terbesar → terkecil, persentase, progress bar).
   - Daftar transaksi periode terpilih (bisa difilter per kategori).
4. **Pengaturan:**
   - Ubah saldo awal.
   - Kelola kategori (tambah, ubah nama, arsip/aktifkan ulang).
   - Ekspor JSON (beserta info waktu backup terakhir) & Impor JSON (preview + konfirmasi).
   - Informasi versi aplikasi & status penyimpanan offline/persisten.

---

## 11. Kebutuhan Teknis

- **Stack:** HTML, CSS, dan JavaScript murni (ES Modules) tanpa framework atau library eksternal.
- **PWA:** `manifest.webmanifest`, ikon lokal (PNG/SVG), dan `service-worker.js` dengan penamaan versi cache (`CACHE_NAME = 'catat-keuangan-v1'`), strategi *cache-first* untuk aset aplikasi, serta notifikasi halus saat pembaruan versi tersedia.
- **Penyimpanan:** IndexedDB (`catat_keuangan_db`, versi 1) + pemanggilan best-effort `navigator.storage.persist()` agar browser tidak mudah menghapus data saat ruang penyimpanan tipis.
- **Hosting:** GitHub Pages atau layanan HTTPS statis gratis lainnya.

---

## 12. Risiko & Mitigasi

| Risiko | Mitigasi |
| --- | --- |
| Data hilang jika cache browser dihapus / HP rusak | Pengingat backup otomatis jika ≥ 7 hari belum ekspor JSON + `navigator.storage.persist()`. |
| Malas mencatat karena form panjang | Default cerdas, keypad angka otomatis, format ribuan live, kategori chip sekali tap, tombol `Bayar lunas`. |
| Salah hitung tanggal di WIB (`+07:00`) | Seluruh operasi tanggal berbasis string lokal `YYYY-MM-DD`, bukan UTC `toISOString()`. |
| Utang terhitung dua kali | Rumus `Sisa utang` diturunkan murni dari `metode = 'utang'`, `pinjaman`, dan `bayar_utang`. |

---

## 13. Keputusan untuk Pertanyaan Terbuka (v1)

1. **Apakah utang perlu dipisah per pemberi pinjaman atau layanan?**  
   → **Ya, secara ringan.** Tidak dibuat tabel/CRUD terpisah agar v1 tetap cepat. Cukup satu field opsional `pihak` (teks bebas dengan saran otomatis) di transaksi utang sehingga total per pihak bisa dihitung otomatis dari transaksi kapan saja.
2. **Apakah perlu pengingat jatuh tempo?**  
   → **Tidak di v1.** PWA offline tanpa backend tidak bisa menjamin push notification di semua HP saat aplikasi ditutup. Tanggal jatuh tempo sementara bisa ditulis di `catatan`.
3. **Apakah cash, bank, dan e-wallet perlu dipisah di versi berikutnya?**  
   → **Ya, di v2.** Struktur data v2 nantinya tinggal menambahkan tabel `dompet` dan field opsional `id_dompet` di `transaksi` (transaksi lama otomatis dipetakan ke dompet utama).

---

### 4.4 Tabel `dompet` (Sumber Dana)

| Field | Tipe | Wajib | Aturan |
| --- | --- | --- | --- |
| `id` | `string` | Ya | Unik (`dom_tunai`, `dom_bank`, `dom_ewallet` untuk seed awal, UUID untuk dompet baru) |
| `nama` | `string` | Ya | Di-*trim*, 1–30 karakter, unik (case-insensitive) di antara dompet aktif |
| `tipe` | `'tunai' \| 'bank' \| 'ewallet' \| 'lainnya'` | Ya | Label/penanda warna |
| `saldo_awal` | `integer` | Ya | Bilangan bulat `>= 0` (saldo awal per sumber dana) |
| `aktif` | `boolean` | Ya | Default `true`. Hanya bisa diarsipkan jika saldo dompet `= 0` dan masih ada dompet aktif lain |
| `urutan` | `integer` | Ya | Urutan tampil |
| `bawaan` | `boolean` | Ya | `true` untuk seed awal |

> **Perubahan skema `transaksi` v2:** ditambahkan `id_dompet` (wajib untuk `pemasukan`, `pengeluaran` metode `tunai`, `pinjaman`, `bayar_utang`, dan `transfer`; `null` untuk `pengeluaran` metode `utang`) dan `id_dompet_tujuan` (wajib berbeda dari `id_dompet` khusus `transfer`; `null` untuk jenis lain). `saldo_dompet(W)` dihitung terpisah untuk setiap dompet agar tidak ada satu pun sumber dana yang bernilai minus.

### 14. Tahapan Pengerjaan

1. **Struktur proyek & sketsa UI** (layout mobile-first, navigasi bawah: Beranda, Rekap, Pengaturan + tombol `+`).
2. **Lapisan data & domain logic** (IndexedDB, seed kategori, fungsi rumus saldo/utang, validator invariant, helper tanggal lokal `YYYY-MM-DD`, unit-check logika).
3. **Fitur inti transaksi** (onboarding saldo awal, catat, ubah, hapus dengan konfirmasi, dukungan `pihak`, dan tombol `Bayar lunas`).
4. **Rekap mingguan & bulanan** (navigasi periode, peringkat kategori, filter transaksi).
5. **Pengaturan, kategori, ekspor & impor JSON** (atomik + preview konfirmasi + pengingat backup mingguan).
6. **PWA & mode offline** (`manifest.webmanifest`, ikon, `service-worker.js`, `storage.persist()`, uji mode pesawat).
7. **Uji pakai sendiri selama satu minggu** dan evaluasi kebutuhan v2.
