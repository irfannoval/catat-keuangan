import { getTodayLocal, isValidDateString, toLocalIsoString } from './date.js';
import {
  APP_ID,
  calculateTotals,
  isDebtRelevant,
  isNonNegInteger,
  isPosInteger,
  JENIS_VALUES,
  KATEGORI_JENIS_VALUES,
  SCHEMA_VERSION
} from './domain.js';

export function buildBackupPayload({ pengaturan, kategori, transaksi, exportedAt = toLocalIsoString() }) {
  const nextPengaturan = {
    id: 'utama',
    saldo_awal: pengaturan.saldo_awal,
    saldo_awal_diset: Boolean(pengaturan.saldo_awal_diset),
    terakhir_ekspor: exportedAt,
    updated_at: pengaturan.updated_at || exportedAt
  };

  return {
    app: APP_ID,
    schema_version: SCHEMA_VERSION,
    exported_at: exportedAt,
    pengaturan: nextPengaturan,
    kategori: kategori.map((k) => ({ ...k })),
    transaksi: transaksi.map((t) => ({ ...t }))
  };
}

export function downloadBackupFile(payload) {
  const filename = `catat-keuangan-${getTodayLocal()}.json`;
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}

/**
 * Validasi ketat file cadangan JSON sesuai PRD v2 bagian 8.3.
 */
export function validateBackupObject(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Format file JSON tidak valid (harus berupa objek).' };
  }

  if (raw.schema_version !== SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Versi skema file tidak didukung (${String(raw.schema_version)}). Dibutuhkan versi ${SCHEMA_VERSION}.`
    };
  }

  if (!raw.pengaturan || typeof raw.pengaturan !== 'object' || Array.isArray(raw.pengaturan)) {
    return { ok: false, error: 'Data pengaturan tidak ditemukan atau rusak.' };
  }

  if (!isNonNegInteger(raw.pengaturan.saldo_awal)) {
    return { ok: false, error: 'saldo_awal harus berupa bilangan bulat >= 0.' };
  }

  if (!Array.isArray(raw.kategori)) {
    return { ok: false, error: 'Daftar kategori tidak valid.' };
  }

  if (!Array.isArray(raw.transaksi)) {
    return { ok: false, error: 'Daftar transaksi tidak valid.' };
  }

  const nowIso = toLocalIsoString();
  const katIds = new Set();
  const katMap = new Map();
  const normalizedKategori = [];

  for (let i = 0; i < raw.kategori.length; i++) {
    const k = raw.kategori[i];
    if (!k || typeof k !== 'object') {
      return { ok: false, error: `Kategori ke-${i + 1} tidak valid.` };
    }
    if (typeof k.id !== 'string' || !k.id.trim()) {
      return { ok: false, error: `ID kategori ke-${i + 1} kosong atau tidak valid.` };
    }
    if (katIds.has(k.id)) {
      return { ok: false, error: `Terdapat ID kategori duplikat: ${k.id}.` };
    }
    const nama = typeof k.nama === 'string' ? k.nama.trim() : '';
    if (!nama || nama.length > 40) {
      return { ok: false, error: `Nama kategori "${k.id}" harus 1–40 karakter.` };
    }
    if (!KATEGORI_JENIS_VALUES.includes(k.jenis)) {
      return { ok: false, error: `Jenis kategori "${nama}" tidak valid.` };
    }
    if (typeof k.aktif !== 'boolean') {
      return { ok: false, error: `Status aktif kategori "${nama}" harus boolean.` };
    }

    const norm = {
      id: k.id,
      nama,
      jenis: k.jenis,
      aktif: k.aktif,
      urutan: isNonNegInteger(k.urutan) ? k.urutan : i + 1,
      bawaan: typeof k.bawaan === 'boolean' ? k.bawaan : false
    };
    katIds.add(norm.id);
    katMap.set(norm.id, norm);
    normalizedKategori.push(norm);
  }

  const txIds = new Set();
  const normalizedTransaksi = [];

  for (let i = 0; i < raw.transaksi.length; i++) {
    const t = raw.transaksi[i];
    if (!t || typeof t !== 'object') {
      return { ok: false, error: `Transaksi ke-${i + 1} tidak valid.` };
    }
    if (typeof t.id !== 'string' || !t.id.trim()) {
      return { ok: false, error: `ID transaksi ke-${i + 1} kosong atau tidak valid.` };
    }
    if (txIds.has(t.id)) {
      return { ok: false, error: `Terdapat ID transaksi duplikat: ${t.id}.` };
    }
    if (!JENIS_VALUES.includes(t.jenis)) {
      return { ok: false, error: `Jenis transaksi "${t.id}" tidak valid.` };
    }
    if (!isPosInteger(t.nominal)) {
      return { ok: false, error: `Nominal transaksi "${t.id}" harus bilangan bulat > 0.` };
    }
    if (!isValidDateString(t.tanggal)) {
      return { ok: false, error: `Tanggal transaksi "${t.id}" tidak valid (${String(t.tanggal)}).` };
    }

    // Relasi id_kategori & metode
    let id_kategori = null;
    let metode = null;
    let pihak = null;

    if (t.jenis === 'pemasukan') {
      if (t.metode !== 'tunai') {
        return { ok: false, error: `Metode untuk pemasukan "${t.id}" harus "tunai".` };
      }
      metode = 'tunai';
      id_kategori = t.id_kategori;
    } else if (t.jenis === 'pengeluaran') {
      if (t.metode !== 'tunai' && t.metode !== 'utang') {
        return { ok: false, error: `Metode untuk pengeluaran "${t.id}" harus "tunai" atau "utang".` };
      }
      metode = t.metode;
      id_kategori = t.id_kategori;
    } else {
      if (t.id_kategori !== null && t.id_kategori !== undefined) {
        return { ok: false, error: `Transaksi "${t.id}" (${t.jenis}) harus memiliki id_kategori null.` };
      }
      if (t.metode !== null && t.metode !== undefined) {
        return { ok: false, error: `Transaksi "${t.id}" (${t.jenis}) harus memiliki metode null.` };
      }
    }

    if (t.jenis === 'pemasukan' || t.jenis === 'pengeluaran') {
      if (typeof id_kategori !== 'string' || !katMap.has(id_kategori)) {
        return { ok: false, error: `Kategori untuk transaksi "${t.id}" tidak ditemukan di file cadangan.` };
      }
      if (katMap.get(id_kategori).jenis !== t.jenis) {
        return { ok: false, error: `Jenis kategori transaksi "${t.id}" tidak cocok dengan jenis transaksi.` };
      }
    }

    if (isDebtRelevant(t.jenis, metode)) {
      if (t.pihak !== null && t.pihak !== undefined) {
        if (typeof t.pihak !== 'string' || t.pihak.trim().length > 60) {
          return { ok: false, error: `Field pihak pada transaksi "${t.id}" tidak valid (maks. 60 karakter).` };
        }
        pihak = t.pihak.trim() || null;
      }
    } else if (t.pihak !== null && t.pihak !== undefined && String(t.pihak).trim() !== '') {
      return { ok: false, error: `Transaksi non-utang "${t.id}" tidak boleh memiliki field pihak.` };
    }

    let catatan = null;
    if (t.catatan !== null && t.catatan !== undefined) {
      if (typeof t.catatan !== 'string' || t.catatan.trim().length > 200) {
        return { ok: false, error: `Catatan pada transaksi "${t.id}" tidak valid (maks. 200 karakter).` };
      }
      catatan = t.catatan.trim() || null;
    }

    const createdAt = typeof t.created_at === 'string' && !Number.isNaN(new Date(t.created_at).getTime())
      ? t.created_at
      : `${t.tanggal}T00:00:00+07:00`;
    const updatedAt = typeof t.updated_at === 'string' && !Number.isNaN(new Date(t.updated_at).getTime())
      ? t.updated_at
      : createdAt;

    txIds.add(t.id);
    normalizedTransaksi.push({
      id: t.id,
      jenis: t.jenis,
      nominal: t.nominal,
      id_kategori,
      metode,
      pihak,
      tanggal: t.tanggal,
      catatan,
      created_at: createdAt,
      updated_at: updatedAt
    });
  }

  const normalizedPengaturan = {
    id: 'utama',
    saldo_awal: raw.pengaturan.saldo_awal,
    saldo_awal_diset:
      typeof raw.pengaturan.saldo_awal_diset === 'boolean' ? raw.pengaturan.saldo_awal_diset : true,
    terakhir_ekspor:
      typeof raw.pengaturan.terakhir_ekspor === 'string' ? raw.pengaturan.terakhir_ekspor : null,
    updated_at:
      typeof raw.pengaturan.updated_at === 'string' ? raw.pengaturan.updated_at : nowIso
  };

  const totals = calculateTotals(normalizedPengaturan.saldo_awal, normalizedTransaksi);
  if (totals.saldo < 0) {
    return {
      ok: false,
      error: `Data cadangan tidak konsisten: saldo akhir bernilai minus (${totals.saldo}).`
    };
  }
  if (totals.sisaUtang < 0) {
    return {
      ok: false,
      error: `Data cadangan tidak konsisten: sisa utang bernilai minus (${totals.sisaUtang}).`
    };
  }

  return {
    ok: true,
    normalized: {
      pengaturan: normalizedPengaturan,
      kategori: normalizedKategori,
      transaksi: normalizedTransaksi
    },
    preview: {
      exportedAt: typeof raw.exported_at === 'string' ? raw.exported_at : null,
      jumlahTransaksi: normalizedTransaksi.length,
      jumlahKategori: normalizedKategori.length,
      saldoAkhir: totals.saldo,
      sisaUtang: totals.sisaUtang
    }
  };
}
