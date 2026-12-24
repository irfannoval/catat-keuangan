import { daysSince, getTodayLocal, isValidDateString, toLocalIsoString } from './date.js';

export const APP_ID = 'catat-keuangan';
export const SCHEMA_VERSION = 2;
export const LEGACY_SCHEMA_VERSION = 1;

export const JENIS_VALUES = ['pemasukan', 'pengeluaran', 'pinjaman', 'bayar_utang', 'transfer'];
export const KATEGORI_JENIS_VALUES = ['pemasukan', 'pengeluaran'];
export const METODE_VALUES = ['tunai', 'utang'];
export const DOMPET_TIPE_VALUES = ['tunai', 'bank', 'ewallet', 'lainnya'];

export const DOMPET_TIPE_LABEL = {
  tunai: 'Tunai',
  bank: 'Rekening Bank',
  ewallet: 'E-Wallet',
  lainnya: 'Lainnya'
};

export const JENIS_LABEL = {
  pemasukan: 'Masuk',
  pengeluaran: 'Keluar',
  pinjaman: 'Pinjam Uang',
  bayar_utang: 'Bayar Utang',
  transfer: 'Pindah Saldo'
};

export const SEED_DOMPET = [
  { id: 'dom_tunai', nama: 'Tunai (Cash)', tipe: 'tunai', saldo_awal: 0, aktif: true, urutan: 1, bawaan: true },
  { id: 'dom_bank', nama: 'Rekening Bank', tipe: 'bank', saldo_awal: 0, aktif: true, urutan: 2, bawaan: true },
  { id: 'dom_ewallet', nama: 'E-Wallet', tipe: 'ewallet', saldo_awal: 0, aktif: true, urutan: 3, bawaan: true }
];

export const SEED_KATEGORI = [
  { id: 'kat_makan', nama: 'Makan', jenis: 'pengeluaran', aktif: true, urutan: 1, bawaan: true },
  { id: 'kat_belanja', nama: 'Belanja', jenis: 'pengeluaran', aktif: true, urutan: 2, bawaan: true },
  { id: 'kat_transport', nama: 'Transport', jenis: 'pengeluaran', aktif: true, urutan: 3, bawaan: true },
  { id: 'kat_biaya_utang', nama: 'Biaya Utang', jenis: 'pengeluaran', aktif: true, urutan: 4, bawaan: true },
  { id: 'kat_lain_keluar', nama: 'Lain-lain', jenis: 'pengeluaran', aktif: true, urutan: 5, bawaan: true },
  { id: 'kat_uang_saku', nama: 'Uang Saku / Kiriman', jenis: 'pemasukan', aktif: true, urutan: 1, bawaan: true },
  { id: 'kat_gaji', nama: 'Gaji / Freelance', jenis: 'pemasukan', aktif: true, urutan: 2, bawaan: true },
  { id: 'kat_lain_masuk', nama: 'Lain-lain', jenis: 'pemasukan', aktif: true, urutan: 3, bawaan: true }
];

export function createDefaultPengaturan() {
  return {
    id: 'utama',
    saldo_awal_diset: false,
    terakhir_ekspor: null,
    dompet_terakhir: 'dom_tunai',
    updated_at: toLocalIsoString()
  };
}

export function generateId(prefix = 'tx') {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function isNonNegInteger(n) {
  return typeof n === 'number' && Number.isInteger(n) && Number.isFinite(n) && n >= 0;
}

export function isPosInteger(n) {
  return typeof n === 'number' && Number.isInteger(n) && Number.isFinite(n) && n > 0;
}

export function formatRupiah(amount) {
  const n = Math.trunc(Number(amount) || 0);
  const abs = Math.abs(n);
  const formatted = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return n < 0 ? `-Rp${formatted}` : `Rp${formatted}`;
}

export function formatNumberDots(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return '';
  const cleaned = digits.replace(/^0+(?=\d)/, '');
  return cleaned.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function parseRupiahInput(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return null;
  const num = Number(digits);
  if (!Number.isSafeInteger(num)) return null;
  return num;
}

export function usesWallet(jenis, metode) {
  return (
    jenis === 'pemasukan' ||
    jenis === 'pinjaman' ||
    jenis === 'bayar_utang' ||
    jenis === 'transfer' ||
    (jenis === 'pengeluaran' && metode === 'tunai')
  );
}

export function isDebtRelevant(jenis, metode) {
  return jenis === 'pinjaman' || jenis === 'bayar_utang' || (jenis === 'pengeluaran' && metode === 'utang');
}

/**
 * Menghitung saldo per sumber dana (dompet) + total global & sisa utang.
 * Saldo dompet W = W.saldo_awal + pemasukan + pinjaman + transfer_masuk
 *                  − pengeluaran(tunai) − bayar_utang − transfer_keluar
 * Sisa utang     = pengeluaran(utang) + pinjaman − bayar_utang
 */
export function calculateTotals(dompetList, transaksiList) {
  const saldoPerDompet = new Map();
  let totalSaldoAwal = 0;

  for (const d of dompetList) {
    const start = isNonNegInteger(d.saldo_awal) ? d.saldo_awal : 0;
    saldoPerDompet.set(d.id, start);
    totalSaldoAwal += start;
  }

  let totalPemasukan = 0;
  let totalPinjaman = 0;
  let totalKeluarTunai = 0;
  let totalKeluarUtang = 0;
  let totalBayarUtang = 0;

  const addToWallet = (id, delta) => {
    if (!id) return;
    saldoPerDompet.set(id, (saldoPerDompet.get(id) ?? 0) + delta);
  };

  for (const tx of transaksiList) {
    const n = tx.nominal;
    if (tx.jenis === 'pemasukan') {
      totalPemasukan += n;
      addToWallet(tx.id_dompet, n);
    } else if (tx.jenis === 'pinjaman') {
      totalPinjaman += n;
      addToWallet(tx.id_dompet, n);
    } else if (tx.jenis === 'pengeluaran') {
      if (tx.metode === 'utang') {
        totalKeluarUtang += n;
      } else {
        totalKeluarTunai += n;
        addToWallet(tx.id_dompet, -n);
      }
    } else if (tx.jenis === 'bayar_utang') {
      totalBayarUtang += n;
      addToWallet(tx.id_dompet, -n);
    } else if (tx.jenis === 'transfer') {
      addToWallet(tx.id_dompet, -n);
      addToWallet(tx.id_dompet_tujuan, n);
    }
  }

  let saldoTotal = 0;
  for (const v of saldoPerDompet.values()) {
    saldoTotal += v;
  }

  const sisaUtang = totalKeluarUtang + totalPinjaman - totalBayarUtang;

  return {
    saldo: saldoTotal,
    totalSaldoAwal,
    saldoPerDompet,
    sisaUtang,
    totalPemasukan,
    totalPinjaman,
    totalKeluarTunai,
    totalKeluarUtang,
    totalBayarUtang
  };
}

export function sortTransactions(list) {
  return [...list].sort((a, b) => {
    if (a.tanggal !== b.tanggal) return a.tanggal < b.tanggal ? 1 : -1;
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
    if (a.id !== b.id) return a.id < b.id ? 1 : -1;
    return 0;
  });
}

export function getKnownParties(transaksiList) {
  const seen = new Map();
  for (const tx of sortTransactions(transaksiList)) {
    if (tx.pihak) {
      const key = tx.pihak.trim().toLowerCase();
      if (key && !seen.has(key)) {
        seen.set(key, tx.pihak.trim());
      }
    }
  }
  return [...seen.values()];
}

export function getDebtPartiesSummary(transaksiList) {
  const map = new Map();
  for (const tx of transaksiList) {
    let delta = 0;
    if (tx.jenis === 'pinjaman' || (tx.jenis === 'pengeluaran' && tx.metode === 'utang')) {
      delta = tx.nominal;
    } else if (tx.jenis === 'bayar_utang') {
      delta = -tx.nominal;
    } else {
      continue;
    }
    const label = tx.pihak ? tx.pihak.trim() : '';
    const key = label ? label.toLowerCase() : '__tanpa_nama__';
    const current = map.get(key) || { label: label || 'Tanpa label', total: 0 };
    current.total += delta;
    map.set(key, current);
  }
  return [...map.values()]
    .filter((entry) => entry.total > 0)
    .sort((a, b) => b.total - a.total);
}

/**
 * Validasi penuh + simulasi invariant per dompet & sisa utang.
 */
export function validateTransactionInput(
  input,
  { dompetList, transaksiList, kategoriList, editingId = null }
) {
  const jenis = input.jenis;
  if (!JENIS_VALUES.includes(jenis)) {
    return { ok: false, error: 'Jenis transaksi tidak valid.' };
  }

  const nominal = typeof input.nominal === 'number' ? input.nominal : parseRupiahInput(input.nominal);
  if (!isPosInteger(nominal)) {
    return { ok: false, error: 'Nominal wajib berupa bilangan bulat lebih dari 0.' };
  }

  const tanggal = (input.tanggal || getTodayLocal()).trim();
  if (!isValidDateString(tanggal)) {
    return { ok: false, error: 'Tanggal tidak valid. Gunakan format YYYY-MM-DD.' };
  }

  const catatanRaw = typeof input.catatan === 'string' ? input.catatan.trim() : '';
  if (catatanRaw.length > 200) {
    return { ok: false, error: 'Catatan maksimal 200 karakter.' };
  }
  const catatan = catatanRaw || null;

  const existingTx = editingId ? transaksiList.find((t) => t.id === editingId) : null;
  if (editingId && !existingTx) {
    return { ok: false, error: 'Transaksi yang diubah tidak ditemukan.' };
  }

  const dompetMap = new Map(dompetList.map((d) => [d.id, d]));

  let metode = null;
  let id_kategori = null;
  let id_dompet = null;
  let id_dompet_tujuan = null;
  let pihak = null;

  if (jenis === 'pemasukan') {
    metode = 'tunai';
    id_kategori = input.id_kategori || null;
  } else if (jenis === 'pengeluaran') {
    metode = input.metode === 'utang' ? 'utang' : input.metode === 'tunai' ? 'tunai' : null;
    if (!metode) {
      return { ok: false, error: 'Pilih metode bayar (Tunai atau Utang).' };
    }
    id_kategori = input.id_kategori || null;
  } else {
    metode = null;
    id_kategori = null;
  }

  // Validasi kategori
  if (jenis === 'pemasukan' || jenis === 'pengeluaran') {
    if (!id_kategori) {
      return { ok: false, error: 'Pilih kategori terlebih dahulu.' };
    }
    const kat = kategoriList.find((k) => k.id === id_kategori);
    if (!kat || kat.jenis !== jenis) {
      return { ok: false, error: 'Kategori tidak sesuai dengan jenis transaksi.' };
    }
    const isKeepingArchivedKat =
      existingTx && existingTx.id_kategori === kat.id && existingTx.jenis === kat.jenis;
    if (!kat.aktif && !isKeepingArchivedKat) {
      return { ok: false, error: 'Kategori ini sudah diarsipkan. Pilih kategori aktif lainnya.' };
    }
  }

  // Validasi sumber dana (dompet)
  if (usesWallet(jenis, metode)) {
    id_dompet = input.id_dompet || null;
    if (!id_dompet) {
      return { ok: false, error: jenis === 'transfer' ? 'Pilih sumber dana asal.' : 'Pilih sumber dana.' };
    }
    const dom = dompetMap.get(id_dompet);
    if (!dom) {
      return { ok: false, error: 'Sumber dana tidak ditemukan.' };
    }
    const isKeepingArchivedDom = existingTx && existingTx.id_dompet === dom.id;
    if (!dom.aktif && !isKeepingArchivedDom) {
      return { ok: false, error: `Sumber dana "${dom.nama}" sudah diarsipkan. Pilih sumber dana aktif.` };
    }
  }

  // Validasi dompet tujuan untuk transfer
  if (jenis === 'transfer') {
    id_dompet_tujuan = input.id_dompet_tujuan || null;
    if (!id_dompet_tujuan) {
      return { ok: false, error: 'Pilih sumber dana tujuan.' };
    }
    if (id_dompet_tujuan === id_dompet) {
      return { ok: false, error: 'Sumber dana asal dan tujuan tidak boleh sama.' };
    }
    const domTujuan = dompetMap.get(id_dompet_tujuan);
    if (!domTujuan) {
      return { ok: false, error: 'Sumber dana tujuan tidak ditemukan.' };
    }
    const isKeepingArchivedTujuan = existingTx && existingTx.id_dompet_tujuan === domTujuan.id;
    if (!domTujuan.aktif && !isKeepingArchivedTujuan) {
      return {
        ok: false,
        error: `Sumber dana tujuan "${domTujuan.nama}" sudah diarsipkan.`
      };
    }
  }

  // Validasi pihak untuk transaksi utang
  if (isDebtRelevant(jenis, metode)) {
    const pihakRaw = typeof input.pihak === 'string' ? input.pihak.trim() : '';
    if (pihakRaw.length > 60) {
      return { ok: false, error: 'Nama pihak / layanan maksimal 60 karakter.' };
    }
    pihak = pihakRaw || null;
  }

  const nowIso = toLocalIsoString();
  const record = {
    id: existingTx ? existingTx.id : generateId('tx'),
    jenis,
    nominal,
    id_kategori,
    metode,
    id_dompet,
    id_dompet_tujuan,
    pihak,
    tanggal,
    catatan,
    created_at: existingTx ? existingTx.created_at : nowIso,
    updated_at: nowIso
  };

  // Simulasi tanpa transaksi lama untuk pesan batas yang akurat
  const baseList = existingTx
    ? transaksiList.filter((t) => t.id !== existingTx.id)
    : transaksiList;
  const baseTotals = calculateTotals(dompetList, baseList);
  const nextTotals = calculateTotals(dompetList, [...baseList, record]);

  if (nextTotals.sisaUtang < 0) {
    if (jenis === 'bayar_utang') {
      return {
        ok: false,
        error: `Pembayaran melebihi sisa utang saat ini (${formatRupiah(baseTotals.sisaUtang)}).`
      };
    }
    return {
      ok: false,
      error: `Perubahan ditolak karena membuat sisa utang menjadi minus (${formatRupiah(nextTotals.sisaUtang)}).`
    };
  }

  // Cek saldo setiap sumber dana agar tidak ada satu pun yang minus
  for (const d of dompetList) {
    const nextWalletSaldo = nextTotals.saldoPerDompet.get(d.id) ?? 0;
    if (nextWalletSaldo < 0) {
      const avail = baseTotals.saldoPerDompet.get(d.id) ?? 0;
      if (jenis === 'bayar_utang' && id_dompet === d.id) {
        return {
          ok: false,
          error: `Pembayaran melebihi saldo ${d.nama} (tersedia ${formatRupiah(avail)}).`
        };
      }
      if (jenis === 'transfer' && id_dompet === d.id) {
        return {
          ok: false,
          error: `Saldo ${d.nama} tidak cukup untuk transfer (tersedia ${formatRupiah(avail)}).`
        };
      }
      return {
        ok: false,
        error: `Saldo ${d.nama} tidak mencukupi (tersedia ${formatRupiah(avail)}).`
      };
    }
  }

  return { ok: true, record, totals: nextTotals };
}

export function validateDeleteTransaction(txId, { dompetList, transaksiList }) {
  const target = transaksiList.find((t) => t.id === txId);
  if (!target) {
    return { ok: false, error: 'Transaksi tidak ditemukan.' };
  }
  const remaining = transaksiList.filter((t) => t.id !== txId);
  const nextTotals = calculateTotals(dompetList, remaining);

  if (nextTotals.sisaUtang < 0) {
    return {
      ok: false,
      error: 'Tidak bisa dihapus karena sudah ada pembayaran utang yang bergantung pada transaksi ini.'
    };
  }

  for (const d of dompetList) {
    const nextWalletSaldo = nextTotals.saldoPerDompet.get(d.id) ?? 0;
    if (nextWalletSaldo < 0) {
      return {
        ok: false,
        error: `Tidak bisa dihapus karena saldo ${d.nama} akan menjadi minus.`
      };
    }
  }

  return { ok: true, totals: nextTotals };
}

export function validateDompetInput(
  { nama: namaRaw, tipe, saldo_awal: saldoAwal },
  existingDompetList,
  transaksiList,
  editingId = null
) {
  const nama = typeof namaRaw === 'string' ? namaRaw.trim() : '';
  if (!nama) {
    return { ok: false, error: 'Nama sumber dana wajib diisi.' };
  }
  if (nama.length > 30) {
    return { ok: false, error: 'Nama sumber dana maksimal 30 karakter.' };
  }
  if (!DOMPET_TIPE_VALUES.includes(tipe)) {
    return { ok: false, error: 'Tipe sumber dana tidak valid.' };
  }
  if (!isNonNegInteger(saldoAwal)) {
    return { ok: false, error: 'Saldo awal wajib berupa bilangan bulat 0 atau lebih.' };
  }

  const lower = nama.toLowerCase();
  const duplicate = existingDompetList.find(
    (d) =>
      d.id !== editingId &&
      d.aktif &&
      d.nama.trim().toLowerCase() === lower
  );
  if (duplicate) {
    return { ok: false, error: `Sumber dana aktif "${duplicate.nama}" sudah ada.` };
  }

  if (editingId) {
    const target = existingDompetList.find((d) => d.id === editingId);
    if (!target) return { ok: false, error: 'Sumber dana tidak ditemukan.' };
    const netFromTx = calculateTotals(
      [{ ...target, saldo_awal: 0 }],
      transaksiList
    ).saldoPerDompet.get(target.id) ?? 0;
    const nextSaldo = saldoAwal + netFromTx;
    if (nextSaldo < 0) {
      const minSaldoAwal = Math.abs(netFromTx);
      return {
        ok: false,
        error: `Saldo awal ${nama} minimal ${formatRupiah(minSaldoAwal)} agar saldonya tidak minus.`
      };
    }
  }

  return { ok: true, nama, tipe, saldo_awal: saldoAwal };
}

export function validateArchiveDompet(dompetId, dompetList, transaksiList) {
  const target = dompetList.find((d) => d.id === dompetId);
  if (!target) return { ok: false, error: 'Sumber dana tidak ditemukan.' };

  if (target.aktif) {
    const activeCount = dompetList.filter((d) => d.aktif).length;
    if (activeCount <= 1) {
      return { ok: false, error: 'Minimal harus ada 1 sumber dana aktif.' };
    }
    const totals = calculateTotals(dompetList, transaksiList);
    const bal = totals.saldoPerDompet.get(target.id) ?? 0;
    if (bal > 0) {
      return {
        ok: false,
        error: `Pindahkan saldo ${formatRupiah(bal)} dari ${target.nama} dulu sebelum mengarsipkan.`
      };
    }
  } else {
    const duplicate = dompetList.find(
      (d) => d.id !== target.id && d.aktif && d.nama.trim().toLowerCase() === target.nama.trim().toLowerCase()
    );
    if (duplicate) {
      return { ok: false, error: `Sudah ada sumber dana aktif "${duplicate.nama}".` };
    }
  }

  return { ok: true };
}

export function validateKategoriInput(namaRaw, jenis, existingKategori, editingId = null) {
  if (!KATEGORI_JENIS_VALUES.includes(jenis)) {
    return { ok: false, error: 'Jenis kategori tidak valid.' };
  }
  const nama = typeof namaRaw === 'string' ? namaRaw.trim() : '';
  if (!nama) {
    return { ok: false, error: 'Nama kategori wajib diisi.' };
  }
  if (nama.length > 40) {
    return { ok: false, error: 'Nama kategori maksimal 40 karakter.' };
  }
  const lower = nama.toLowerCase();
  const duplicate = existingKategori.find(
    (k) =>
      k.id !== editingId &&
      k.jenis === jenis &&
      k.aktif &&
      k.nama.trim().toLowerCase() === lower
  );
  if (duplicate) {
    return { ok: false, error: `Kategori aktif "${duplicate.nama}" sudah ada.` };
  }
  return { ok: true, nama };
}

export function computePeriodRecap({
  transaksiList,
  kategoriList,
  start,
  end,
  categoryJenis = 'pengeluaran',
  filterDompetId = null
}) {
  const katMap = new Map(kategoriList.map((k) => [k.id, k]));
  const inPeriod = sortTransactions(
    transaksiList.filter((t) => {
      if (t.tanggal < start || t.tanggal > end) return false;
      if (filterDompetId) {
        return t.id_dompet === filterDompetId || t.id_dompet_tujuan === filterDompetId;
      }
      return true;
    })
  );

  let totalMasuk = 0;
  let totalKeluar = 0;
  let belanjaUtang = 0;
  let pinjaman = 0;
  let bayarUtang = 0;
  let totalTransfer = 0;

  const perKatAgg = new Map();

  for (const tx of inPeriod) {
    if (tx.jenis === 'pemasukan') {
      totalMasuk += tx.nominal;
    } else if (tx.jenis === 'pengeluaran') {
      totalKeluar += tx.nominal;
      if (tx.metode === 'utang') belanjaUtang += tx.nominal;
    } else if (tx.jenis === 'pinjaman') {
      pinjaman += tx.nominal;
    } else if (tx.jenis === 'bayar_utang') {
      bayarUtang += tx.nominal;
    } else if (tx.jenis === 'transfer') {
      totalTransfer += tx.nominal;
    }

    if (tx.jenis === categoryJenis && tx.id_kategori) {
      const kat = katMap.get(tx.id_kategori);
      const prev = perKatAgg.get(tx.id_kategori) || {
        id_kategori: tx.id_kategori,
        nama: kat ? kat.nama : 'Kategori Tidak Dikenal',
        aktif: kat ? kat.aktif : false,
        total: 0,
        count: 0
      };
      prev.total += tx.nominal;
      prev.count += 1;
      perKatAgg.set(tx.id_kategori, prev);
    }
  }

  const baseForPercent = categoryJenis === 'pemasukan' ? totalMasuk : totalKeluar;
  const perKategori = [...perKatAgg.values()]
    .filter((entry) => entry.total > 0)
    .sort((a, b) => b.total - a.total)
    .map((entry) => ({
      ...entry,
      persen: baseForPercent > 0 ? Math.round((entry.total / baseForPercent) * 1000) / 10 : 0
    }));

  return {
    totalMasuk,
    totalKeluar,
    selisih: totalMasuk - totalKeluar,
    aktivitasUtang: {
      belanjaUtang,
      pinjaman,
      bayarUtang,
      totalTransfer,
      adaAktivitas: belanjaUtang > 0 || pinjaman > 0 || bayarUtang > 0 || totalTransfer > 0
    },
    perKategori,
    transaksi: inPeriod
  };
}

export function shouldShowBackupReminder(pengaturan, transaksiList, nowMs = Date.now()) {
  if (!transaksiList || transaksiList.length === 0) return false;
  if (!pengaturan || !pengaturan.terakhir_ekspor) return true;
  return daysSince(pengaturan.terakhir_ekspor, nowMs) >= 7;
}
