import { createDefaultPengaturan, SEED_KATEGORI } from './domain.js';

const DB_NAME = 'catat_keuangan_db';
const DB_VERSION = 1;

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
  const tx = db.transaction(['kategori', 'pengaturan'], 'readwrite');
  const katStore = tx.objectStore('kategori');
  const pengStore = tx.objectStore('pengaturan');

  const existingKatCount = await reqToPromise(katStore.count());
  if (existingKatCount === 0) {
    for (const kat of SEED_KATEGORI) {
      katStore.put(kat);
    }
  }

  const existingPeng = await reqToPromise(pengStore.get('utama'));
  if (!existingPeng) {
    pengStore.put(createDefaultPengaturan());
  }

  await txDone(tx);
  return loadAllData();
}

export async function loadAllData() {
  const db = await openDb();
  const tx = db.transaction(['pengaturan', 'kategori', 'transaksi'], 'readonly');
  const [pengaturan, kategori, transaksi] = await Promise.all([
    reqToPromise(tx.objectStore('pengaturan').get('utama')),
    reqToPromise(tx.objectStore('kategori').getAll()),
    reqToPromise(tx.objectStore('transaksi').getAll())
  ]);
  await txDone(tx);

  kategori.sort((a, b) => {
    if (a.jenis !== b.jenis) return a.jenis.localeCompare(b.jenis);
    if ((a.urutan ?? 0) !== (b.urutan ?? 0)) return (a.urutan ?? 0) - (b.urutan ?? 0);
    return a.nama.localeCompare(b.nama, 'id');
  });

  return {
    pengaturan: pengaturan || createDefaultPengaturan(),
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
 * Jika terjadi error, seluruh perubahan otomatis di-abort.
 */
export async function replaceAllData({ pengaturan, kategori, transaksi }) {
  const db = await openDb();
  const tx = db.transaction(['pengaturan', 'kategori', 'transaksi'], 'readwrite');

  const pengStore = tx.objectStore('pengaturan');
  const katStore = tx.objectStore('kategori');
  const txStore = tx.objectStore('transaksi');

  pengStore.clear();
  katStore.clear();
  txStore.clear();

  pengStore.put(pengaturan);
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
