import { daysSince, getTodayLocal, isValidDateString, toLocalIsoString } from './date.js';

export const APP_ID = 'catat-keuangan';
export const SCHEMA_VERSION = 1;

export const JENIS_VALUES = ['pemasukan', 'pengeluaran', 'pinjaman', 'bayar_utang'];
export const KATEGORI_JENIS_VALUES = ['pemasukan', 'pengeluaran'];
export const METODE_VALUES = ['tunai', 'utang'];

export const JENIS_LABEL = {
  pemasukan: 'Masuk',
  pengeluaran: 'Keluar',
  pinjaman: 'Pinjam Uang',
  bayar_utang: 'Bayar Utang'
};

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
    saldo_awal: 0,
    saldo_awal_diset: false,
    terakhir_ekspor: null,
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

/**
 * Rumus turunan bebas double-counting (PRD v2 bagian 5.2):
 * Saldo = saldo_awal + Σ(pemasukan) + Σ(pinjaman) − Σ(pengeluaran WHERE metode='tunai') − Σ(bayar_utang)
 * Sisa utang = Σ(pengeluaran WHERE metode='utang') + Σ(pinjaman) − Σ(bayar_utang)
 */
export function calculateTotals(saldoAwal, transaksiList) {
  const start = isNonNegInteger(saldoAwal) ? saldoAwal : 0;
  let totalPemasukan = 0;
  let totalPinjaman = 0;
  let totalKeluarTunai = 0;
  let totalKeluarUtang = 0;
  let totalBayarUtang = 0;

  for (const tx of transaksiList) {
    const n = tx.nominal;
    if (tx.jenis === 'pemasukan') {
      totalPemasukan += n;
    } else if (tx.jenis === 'pinjaman') {
      totalPinjaman += n;
    } else if (tx.jenis === 'pengeluaran') {
      if (tx.metode === 'utang') {
        totalKeluarUtang += n;
      } else {
        totalKeluarTunai += n;
      }
    } else if (tx.jenis === 'bayar_utang') {
      totalBayarUtang += n;
    }
  }

  return {
    saldo: start + totalPemasukan + totalPinjaman - totalKeluarTunai - totalBayarUtang,
    sisaUtang: totalKeluarUtang + totalPinjaman - totalBayarUtang,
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

export function isDebtRelevant(jenis, metode) {
  return jenis === 'pinjaman' || jenis === 'bayar_utang' || (jenis === 'pengeluaran' && metode === 'utang');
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
 * Validasi penuh + simulasi invariant global untuk tambah/ubah transaksi.
 */
export function validateTransactionInput(
  input,
  { saldoAwal, transaksiList, kategoriList, editingId = null }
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

  let metode = null;
  let id_kategori = null;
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
    // pinjaman & bayar_utang wajib id_kategori = null dan metode = null
    metode = null;
    id_kategori = null;
  }

  if (jenis === 'pemasukan' || jenis === 'pengeluaran') {
    if (!id_kategori) {
      return { ok: false, error: 'Pilih kategori terlebih dahulu.' };
    }
    const kat = kategoriList.find((k) => k.id === id_kategori);
    if (!kat || kat.jenis !== jenis) {
      return { ok: false, error: 'Kategori tidak sesuai dengan jenis transaksi.' };
    }
    const isKeepingArchived = existingTx && existingTx.id_kategori === kat.id && existingTx.jenis === kat.jenis;
    if (!kat.aktif && !isKeepingArchived) {
      return { ok: false, error: 'Kategori ini sudah diarsipkan. Pilih kategori aktif lainnya.' };
    }
  }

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
  const baseTotals = calculateTotals(saldoAwal, baseList);
  const nextTotals = calculateTotals(saldoAwal, [...baseList, record]);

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

  if (nextTotals.saldo < 0) {
    if (jenis === 'bayar_utang') {
      return {
        ok: false,
        error: `Pembayaran melebihi saldo tersedia (${formatRupiah(baseTotals.saldo)}).`
      };
    }
    return {
      ok: false,
      error: `Perubahan ditolak karena saldo tidak mencukupi (tersedia ${formatRupiah(baseTotals.saldo)}).`
    };
  }

  return { ok: true, record, totals: nextTotals };
}

export function validateDeleteTransaction(txId, { saldoAwal, transaksiList }) {
  const target = transaksiList.find((t) => t.id === txId);
  if (!target) {
    return { ok: false, error: 'Transaksi tidak ditemukan.' };
  }
  const remaining = transaksiList.filter((t) => t.id !== txId);
  const nextTotals = calculateTotals(saldoAwal, remaining);

  if (nextTotals.sisaUtang < 0) {
    return {
      ok: false,
      error: 'Tidak bisa dihapus karena sudah ada pembayaran utang yang bergantung pada transaksi ini.'
    };
  }
  if (nextTotals.saldo < 0) {
    return {
      ok: false,
      error: 'Tidak bisa dihapus karena sudah ada pengeluaran atau pembayaran utang yang memakai saldo ini.'
    };
  }
  return { ok: true, totals: nextTotals };
}

export function validateSaldoAwalChange(newSaldoAwal, transaksiList) {
  if (!isNonNegInteger(newSaldoAwal)) {
    return { ok: false, error: 'Saldo awal wajib berupa bilangan bulat 0 atau lebih.' };
  }
  const currentNetFromTx = calculateTotals(0, transaksiList).saldo;
  const nextSaldo = newSaldoAwal + currentNetFromTx;
  if (nextSaldo < 0) {
    const minSaldoAwal = Math.abs(currentNetFromTx);
    return {
      ok: false,
      error: `Saldo awal minimal ${formatRupiah(minSaldoAwal)} agar saldo saat ini tidak minus.`
    };
  }
  return { ok: true, saldoAkhir: nextSaldo };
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
  categoryJenis = 'pengeluaran'
}) {
  const katMap = new Map(kategoriList.map((k) => [k.id, k]));
  const inPeriod = sortTransactions(
    transaksiList.filter((t) => t.tanggal >= start && t.tanggal <= end)
  );

  let totalMasuk = 0;
  let totalKeluar = 0;
  let belanjaUtang = 0;
  let pinjaman = 0;
  let bayarUtang = 0;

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
      adaAktivitas: belanjaUtang > 0 || pinjaman > 0 || bayarUtang > 0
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
