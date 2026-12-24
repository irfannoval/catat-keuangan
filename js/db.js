import { toLocalIsoString } from './date.js';
import {
  createDefaultPengaturan,
  isNonNegInteger,
  SEED_DOMPET,
  SEED_KATEGORI,
  usesWallet
} from './domain.js';

const DB_NAME = 'catat_keuangan_db';
const DB_VERSION = 2;

let dbPromise = null;

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Gagal mengakses IndexedDB.'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Transaksi database gagal.'));
    tx.onabort = () => reject(tx.error || new Error('Transaksi database dibatalkan.'));
  });
}

export function openDb() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;

      if (!db.objectStoreNames.contains('transaksi')) {
        const txStore = db.createObjectStore('transaksi', { keyPath: 'id' });
        txStore.createIndex('by_tanggal', 'tanggal', { unique: false });
        txStore.createIndex('by_jenis', 'jenis', { unique: false });
      }

      if (!db.objectStoreNames.contains('kategori')) {
        const katStore = db.createObjectStore('kategori', { keyPath: 'id' });
        katStore.createIndex('by_jenis', 'jenis', { unique: false });
      }

      if (!db.objectStoreNames.contains('pengaturan')) {
        db.createObjectStore('pengaturan', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('dompet')) {
        db.createObjectStore('dompet', { keyPath: 'id' });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Tidak dapat membuka database lokal.'));
    };
  });

  return dbPromise;
}

export async function initDbAndSeed() {
  const db = await openDb();
  const tx = db.transaction(['dompet', 'kategori', 'pengaturan', 'transaksi'], 'readwrite');
  const domStore = tx.objectStore('dompet');
  const katStore = tx.objectStore('kategori');
  const pengStore = tx.objectStore('pengaturan');
  const txStore = tx.objectStore('transaksi');

  const existingKatCount = await reqToPromise(katStore.count());
  if (existingKatCount === 0) {
    for (const kat of SEED_KATEGORI) {
      katStore.put(kat);
    }
  }

  let existingPeng = await reqToPromise(pengStore.get('utama'));
  const existingDomCount = await reqToPromise(domStore.count());

  if (existingDomCount === 0) {
    // Migrasi aman dari skema v1: saldo_awal lama dipindahkan ke dom_tunai
    const legacySaldoAwal =
      existingPeng && isNonNegInteger(existingPeng.saldo_awal)
        ? existingPeng.saldo_awal
        : 0;

    for (const d of SEED_DOMPET) {
      domStore.put({
        ...d,
        saldo_awal: d.id === 'dom_tunai' ? legacySaldoAwal : d.saldo_awal
      });
    }

    // Petakan transaksi v1 yang belum punya id_dompet
    const allTx = await reqToPromise(txStore.getAll());
    for (const item of allTx) {
      if (item.id_dompet === undefined) {
        const needsWallet = usesWallet(item.jenis, item.metode);
        txStore.put({
          ...item,
          id_dompet: needsWallet ? 'dom_tunai' : null,
          id_dompet_tujuan: null
        });
      }
    }

    if (existingPeng) {
      const migratedPeng = {
        id: 'utama',
        saldo_awal_diset: Boolean(existingPeng.saldo_awal_diset),
        terakhir_ekspor: existingPeng.terakhir_ekspor || null,
        dompet_terakhir: existingPeng.dompet_terakhir || 'dom_tunai',
        updated_at: toLocalIsoString()
      };
      pengStore.put(migratedPeng);
      existingPeng = migratedPeng;
    }
  }

  if (!existingPeng) {
    pengStore.put(createDefaultPengaturan());
  }

  await txDone(tx);
  return loadAllData();
}

export async function loadAllData() {
  const db = await openDb();
  const tx = db.transaction(['pengaturan', 'dompet', 'kategori', 'transaksi'], 'readonly');
  const [pengaturan, dompet, kategori, transaksi] = await Promise.all([
    reqToPromise(tx.objectStore('pengaturan').get('utama')),
    reqToPromise(tx.objectStore('dompet').getAll()),
    reqToPromise(tx.objectStore('kategori').getAll()),
    reqToPromise(tx.objectStore('transaksi').getAll())
  ]);
  await txDone(tx);

  dompet.sort((a, b) => {
    if ((a.urutan ?? 0) !== (b.urutan ?? 0)) return (a.urutan ?? 0) - (b.urutan ?? 0);
    return a.nama.localeCompare(b.nama, 'id');
  });

  kategori.sort((a, b) => {
    if (a.jenis !== b.jenis) return a.jenis.localeCompare(b.jenis);
    if ((a.urutan ?? 0) !== (b.urutan ?? 0)) return (a.urutan ?? 0) - (b.urutan ?? 0);
    return a.nama.localeCompare(b.nama, 'id');
  });

  return {
    pengaturan: pengaturan || createDefaultPengaturan(),
    dompet,
    kategori,
    transaksi
  };
}

export async function saveTransaksi(record) {
  const db = await openDb();
  const tx = db.transaction('transaksi', 'readwrite');
  tx.objectStore('transaksi').put(record);
  await txDone(tx);
}

export async function deleteTransaksi(id) {
  const db = await openDb();
  const tx = db.transaction('transaksi', 'readwrite');
  tx.objectStore('transaksi').delete(id);
  await txDone(tx);
}

export async function saveDompet(record) {
  const db = await openDb();
  const tx = db.transaction('dompet', 'readwrite');
  tx.objectStore('dompet').put(record);
  await txDone(tx);
}

export async function saveMultipleDompetAndPengaturan(dompetList, pengaturan) {
  const db = await openDb();
  const tx = db.transaction(['dompet', 'pengaturan'], 'readwrite');
  const domStore = tx.objectStore('dompet');
  for (const d of dompetList) {
    domStore.put(d);
  }
  tx.objectStore('pengaturan').put(pengaturan);
  await txDone(tx);
}

export async function saveKategori(record) {
  const db = await openDb();
  const tx = db.transaction('kategori', 'readwrite');
  tx.objectStore('kategori').put(record);
  await txDone(tx);
}

export async function savePengaturan(record) {
  const db = await openDb();
  const tx = db.transaction('pengaturan', 'readwrite');
  tx.objectStore('pengaturan').put(record);
  await txDone(tx);
}

/**
 * Penggantian seluruh data secara atomik dalam satu transaksi IndexedDB.
 */
export async function replaceAllData({ pengaturan, dompet, kategori, transaksi }) {
  const db = await openDb();
  const tx = db.transaction(['pengaturan', 'dompet', 'kategori', 'transaksi'], 'readwrite');

  const pengStore = tx.objectStore('pengaturan');
  const domStore = tx.objectStore('dompet');
  const katStore = tx.objectStore('kategori');
  const txStore = tx.objectStore('transaksi');

  pengStore.clear();
  domStore.clear();
  katStore.clear();
  txStore.clear();

  pengStore.put(pengaturan);
  for (const d of dompet) {
    domStore.put(d);
  }
  for (const k of kategori) {
    katStore.put(k);
  }
  for (const t of transaksi) {
    txStore.put(t);
  }

  await txDone(tx);
}

export async function requestPersistentStorage() {
  try {
    if (navigator.storage && typeof navigator.storage.persisted === 'function') {
      const already = await navigator.storage.persisted();
      if (already) return true;
    }
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
  } catch {
    // Best-effort saja
  }
  return false;
}
