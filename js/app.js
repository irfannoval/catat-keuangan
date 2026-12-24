import {
  buildBackupPayload,
  downloadBackupFile,
  validateBackupObject
} from './backup.js';
import {
  daysSince,
  formatDateFull,
  formatDateShort,
  formatMonthLabel,
  formatTimestampLocal,
  formatWeekLabel,
  getMonthBounds,
  getTodayLocal,
  getWeekBounds,
  shiftDays,
  shiftMonth,
  toLocalIsoString
} from './date.js';
import {
  deleteTransaksi,
  initDbAndSeed,
  loadAllData,
  replaceAllData,
  requestPersistentStorage,
  saveKategori,
  savePengaturan,
  saveTransaksi
} from './db.js';
import {
  calculateTotals,
  computePeriodRecap,
  formatNumberDots,
  formatRupiah,
  generateId,
  getDebtPartiesSummary,
  getKnownParties,
  isDebtRelevant,
  parseRupiahInput,
  shouldShowBackupReminder,
  sortTransactions,
  validateDeleteTransaction,
  validateKategoriInput,
  validateSaldoAwalChange,
  validateTransactionInput
} from './domain.js';

const APP_VERSION = 'v1.0.0';

const state = {
  tab: 'beranda', // 'beranda' | 'rekap' | 'pengaturan'
  pengaturan: null,
  kategori: [],
  transaksi: [],
  storagePersisted: null,
  swWaiting: null,
  // Rekap view state
  rekapMode: 'mingguan', // 'mingguan' | 'bulanan'
  rekapAnchorDate: getTodayLocal(),
  rekapMonth: (() => {
    const now = new Date();
    return { year: now.getFullYear(), monthIndex: now.getMonth() };
  })(),
  rekapKatJenis: 'pengeluaran',
  rekapFilterKatId: null,
  // Pengaturan view state
  settingsKatJenis: 'pengeluaran',
  // Active modal
  modal: null
};

const els = {
  headerTitle: document.getElementById('header-title'),
  headerSubtitle: document.getElementById('header-subtitle'),
  offlineBadge: document.getElementById('offline-badge'),
  updateBanner: document.getElementById('update-banner'),
  btnReloadApp: document.getElementById('btn-reload-app'),
  main: document.getElementById('app-main'),
  navButtons: document.querySelectorAll('.nav-item'),
  fabAdd: document.getElementById('btn-fab-add'),
  modalRoot: document.getElementById('modal-root'),
  modalSheet: document.getElementById('modal-sheet'),
  toastRoot: document.getElementById('toast-root')
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  els.toastRoot.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, type === 'error' ? 3600 : 2400);
}

function getKatMap() {
  return new Map(state.kategori.map((k) => [k.id, k]));
}

function getCurrentTotals() {
  return calculateTotals(state.pengaturan.saldo_awal, state.transaksi);
}

function updateOnlineBadge() {
  if (navigator.onLine) {
    els.offlineBadge.classList.add('hidden');
  } else {
    els.offlineBadge.classList.remove('hidden');
  }
}

function updateHeader() {
  if (state.tab === 'beranda') {
    els.headerTitle.textContent = 'Beranda';
    els.headerSubtitle.textContent = formatDateFull(getTodayLocal());
  } else if (state.tab === 'rekap') {
    els.headerTitle.textContent = 'Rekap';
    els.headerSubtitle.textContent = state.rekapMode === 'mingguan'
      ? 'Ringkasan mingguan (Senin–Minggu)'
      : 'Ringkasan bulanan';
  } else {
    els.headerTitle.textContent = 'Pengaturan';
    els.headerSubtitle.textContent = 'Saldo awal, kategori & cadangan data';
  }

  for (const btn of els.navButtons) {
    const isActive = btn.dataset.tab === state.tab;
    btn.classList.toggle('active', isActive);
    if (isActive) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  }
}

function renderTxItem(tx, katMap) {
  let iconClass = tx.jenis;
  let iconGlyph = '−';
  let title = '';
  let amountClass = 'negative';
  let amountPrefix = '−';
  const tags = [];

  if (tx.jenis === 'pemasukan') {
    const kat = katMap.get(tx.id_kategori);
    iconGlyph = '+';
    title = kat ? kat.nama : 'Pemasukan';
    amountClass = 'positive';
    amountPrefix = '+';
    if (kat && !kat.aktif) tags.push('<span class="tx-tag archived">Arsip</span>');
  } else if (tx.jenis === 'pengeluaran') {
    const kat = katMap.get(tx.id_kategori);
    title = kat ? kat.nama : 'Pengeluaran';
    if (tx.metode === 'utang') {
      iconClass = 'utang';
      iconGlyph = '↗';
      amountClass = 'amber';
      tags.push('<span class="tx-tag">Utang</span>');
    } else {
      iconGlyph = '−';
      amountClass = 'negative';
    }
    if (kat && !kat.aktif) tags.push('<span class="tx-tag archived">Arsip</span>');
  } else if (tx.jenis === 'pinjaman') {
    iconClass = 'utang';
    iconGlyph = '↓';
    title = 'Pinjam Uang';
    amountClass = 'amber';
    amountPrefix = '+';
    tags.push('<span class="tx-tag">Utang +</span>');
  } else if (tx.jenis === 'bayar_utang') {
    iconClass = 'bayar_utang';
    iconGlyph = '✓';
    title = 'Bayar Utang';
    amountClass = 'neutral';
    amountPrefix = '−';
  }

  const metaParts = [];
  if (tx.pihak) metaParts.push(escapeHtml(tx.pihak));
  if (tx.catatan) metaParts.push(escapeHtml(tx.catatan));
  const metaText = metaParts.join(' · ');

  return `
    <button type="button" class="tx-item" data-action="edit-tx" data-id="${escapeHtml(tx.id)}">
      <div class="tx-left">
        <span class="tx-icon ${iconClass}" aria-hidden="true">${iconGlyph}</span>
        <div class="tx-body">
          <p class="tx-title">${escapeHtml(title)}</p>
          <p class="tx-meta">
            ${tags.join('')}
            ${metaText ? `<span>${metaText}</span>` : ''}
          </p>
        </div>
      </div>
      <div class="tx-right">
        <div class="tx-amount num ${amountClass}">${amountPrefix}${formatRupiah(tx.nominal)}</div>
        <div class="tx-date-mini">${escapeHtml(formatDateShort(tx.tanggal))}</div>
      </div>
    </button>
  `;
}

function renderBeranda() {
  const totals = getCurrentTotals();
  const week = getWeekBounds(getTodayLocal());
  const weekRecap = computePeriodRecap({
    transaksiList: state.transaksi,
    kategoriList: state.kategori,
    start: week.start,
    end: week.end
  });
  const parties = getDebtPartiesSummary(state.transaksi);
  const katMap = getKatMap();
  const recent = sortTransactions(state.transaksi).slice(0, 8);
  const showReminder = shouldShowBackupReminder(state.pengaturan, state.transaksi);

  const reminderDays = state.pengaturan.terakhir_ekspor
    ? daysSince(state.pengaturan.terakhir_ekspor)
    : null;
  const reminderDesc = reminderDays === null
    ? 'Kamu belum pernah ekspor cadangan JSON.'
    : `Terakhir ekspor ${reminderDays} hari yang lalu.`;

  const html = `
    <section class="hero-card" aria-label="Saldo saat ini">
      <p class="hero-label">Saldo saat ini</p>
      <p class="hero-amount num">${formatRupiah(totals.saldo)}</p>
      <div class="hero-meta-grid">
        <div>
          <p class="hero-meta-label">Masuk minggu ini</p>
          <p class="hero-meta-value num">+${formatRupiah(weekRecap.totalMasuk)}</p>
        </div>
        <div>
          <p class="hero-meta-label">Keluar minggu ini</p>
          <p class="hero-meta-value num">−${formatRupiah(weekRecap.totalKeluar)}</p>
        </div>
      </div>
    </section>

    ${totals.sisaUtang > 0 ? `
      <section class="debt-banner" aria-label="Sisa utang">
        <div class="debt-banner-top">
          <div>
            <p class="debt-label">Sisa utang</p>
            <p class="debt-amount num">${formatRupiah(totals.sisaUtang)}</p>
          </div>
          <button type="button" class="btn btn-amber btn-sm" data-action="open-pay-debt">
            Bayar utang
          </button>
        </div>
        ${parties.length > 0 && !(parties.length === 1 && parties[0].label === 'Tanpa label') ? `
          <div class="debt-party-list">
            ${parties.map((p) => `<span class="debt-party-chip num">${escapeHtml(p.label)}: ${formatRupiah(p.total)}</span>`).join('')}
          </div>
        ` : ''}
      </section>
    ` : ''}

    <div class="quick-actions ${totals.sisaUtang > 0 ? '' : 'single'}">
      <button type="button" class="btn btn-primary" data-action="open-add-tx">
        + Catat Transaksi
      </button>
      ${totals.sisaUtang > 0 ? `
        <button type="button" class="btn btn-secondary" data-action="open-add-loan">
          Pinjam Uang
        </button>
      ` : ''}
    </div>

    ${showReminder ? `
      <div class="reminder-banner" role="region" aria-label="Pengingat cadangan data">
        <div>
          <strong>Waktunya cadangkan data</strong>
          <span>${escapeHtml(reminderDesc)}</span>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-action="quick-export">
          Ekspor
        </button>
      </div>
    ` : ''}

    <section class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">Transaksi terbaru</h2>
          <p class="section-sub">${state.transaksi.length > 0 ? 'Ketuk untuk ubah atau hapus' : 'Belum ada catatan'}</p>
        </div>
        ${state.transaksi.length > 0 ? `
          <button type="button" class="link-btn" data-action="goto-rekap">Lihat rekap</button>
        ` : ''}
      </div>

      ${recent.length > 0 ? `
        <div class="tx-list">
          ${recent.map((tx) => renderTxItem(tx, katMap)).join('')}
        </div>
      ` : `
        <div class="empty-state">
          <p>Mulai catat pengeluaran atau pemasukan pertamamu — kurang dari 10 detik.</p>
          <button type="button" class="btn btn-primary btn-sm" data-action="open-add-tx">
            Catat sekarang
          </button>
        </div>
      `}
    </section>
  `;

  els.main.innerHTML = html;
}

function getActiveRekapPeriod() {
  if (state.rekapMode === 'mingguan') {
    const bounds = getWeekBounds(state.rekapAnchorDate);
    return {
      start: bounds.start,
      end: bounds.end,
      title: formatWeekLabel(bounds.start, bounds.end),
      sub: 'Senin – Minggu'
    };
  }
  const bounds = getMonthBounds(state.rekapMonth.year, state.rekapMonth.monthIndex);
  return {
    start: bounds.start,
    end: bounds.end,
    title: formatMonthLabel(state.rekapMonth.year, state.rekapMonth.monthIndex),
    sub: `${bounds.start.slice(8)} – ${bounds.end.slice(8)}`
  };
}

function renderRekap() {
  const period = getActiveRekapPeriod();
  const recap = computePeriodRecap({
    transaksiList: state.transaksi,
    kategoriList: state.kategori,
    start: period.start,
    end: period.end,
    categoryJenis: state.rekapKatJenis
  });
  const katMap = getKatMap();

  const filteredKat = state.rekapFilterKatId
    ? katMap.get(state.rekapFilterKatId)
    : null;
  const shownTx = state.rekapFilterKatId
    ? recap.transaksi.filter(
        (t) => t.jenis === state.rekapKatJenis && t.id_kategori === state.rekapFilterKatId
      )
    : recap.transaksi;

  const selisihClass = recap.selisih > 0 ? 'positive' : recap.selisih < 0 ? 'negative' : '';
  const selisihPrefix = recap.selisih > 0 ? '+' : recap.selisih < 0 ? '−' : '';

  const html = `
    <div class="segmented" role="tablist" aria-label="Periode rekap">
      <button type="button" class="seg-btn ${state.rekapMode === 'mingguan' ? 'active' : ''}" data-action="set-rekap-mode" data-mode="mingguan">
        Mingguan
      </button>
      <button type="button" class="seg-btn ${state.rekapMode === 'bulanan' ? 'active' : ''}" data-action="set-rekap-mode" data-mode="bulanan">
        Bulanan
      </button>
    </div>

    <div class="period-nav">
      <button type="button" class="icon-btn" data-action="shift-period" data-delta="-1" aria-label="Periode sebelumnya">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
      </button>
      <div class="period-label">
        <strong>${escapeHtml(period.title)}</strong>
        <span>${escapeHtml(period.sub)}</span>
      </div>
      <button type="button" class="icon-btn" data-action="shift-period" data-delta="1" aria-label="Periode berikutnya">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
      </button>
    </div>

    <section class="stats-grid" aria-label="Ringkasan periode">
      <div class="stat-box">
        <p class="stat-label">Total masuk</p>
        <p class="stat-value num positive">+${formatRupiah(recap.totalMasuk)}</p>
      </div>
      <div class="stat-box">
        <p class="stat-label">Total keluar</p>
        <p class="stat-value num negative">−${formatRupiah(recap.totalKeluar)}</p>
      </div>
      <div class="stat-box stat-net">
        <span class="stat-label">Selisih periode</span>
        <strong class="stat-value num ${selisihClass}" style="margin:0;font-size:16px;">${selisihPrefix}${formatRupiah(Math.abs(recap.selisih))}</strong>
      </div>
    </section>

    ${recap.aktivitasUtang.adaAktivitas ? `
      <section class="card">
        <div class="section-header" style="margin-bottom:4px;">
          <h2 class="section-title">Aktivitas utang periode ini</h2>
        </div>
        ${recap.aktivitasUtang.belanjaUtang > 0 ? `
          <div class="debt-activity-row">
            <span>Belanja pakai utang</span>
            <strong class="num" style="color:var(--amber);">${formatRupiah(recap.aktivitasUtang.belanjaUtang)}</strong>
          </div>
        ` : ''}
        ${recap.aktivitasUtang.pinjaman > 0 ? `
          <div class="debt-activity-row">
            <span>Pinjaman baru</span>
            <strong class="num" style="color:var(--amber);">${formatRupiah(recap.aktivitasUtang.pinjaman)}</strong>
          </div>
        ` : ''}
        ${recap.aktivitasUtang.bayarUtang > 0 ? `
          <div class="debt-activity-row">
            <span>Pembayaran utang</span>
            <strong class="num" style="color:#2f5b8f;">${formatRupiah(recap.aktivitasUtang.bayarUtang)}</strong>
          </div>
        ` : ''}
        <p class="info-note" style="margin-top:8px;">
          Pinjaman tidak dihitung sebagai pemasukan, dan bayar utang tidak dihitung sebagai pengeluaran.
        </p>
      </section>
    ` : ''}

    <section class="card">
      <div class="section-header">
        <h2 class="section-title">Total per kategori</h2>
      </div>
      <div class="segmented" style="margin-bottom:14px;">
        <button type="button" class="seg-btn ${state.rekapKatJenis === 'pengeluaran' ? 'active pengeluaran' : ''}" data-action="set-rekap-kat-jenis" data-jenis="pengeluaran">
          Pengeluaran
        </button>
        <button type="button" class="seg-btn ${state.rekapKatJenis === 'pemasukan' ? 'active pemasukan' : ''}" data-action="set-rekap-kat-jenis" data-jenis="pemasukan">
          Pemasukan
        </button>
      </div>

      ${recap.perKategori.length > 0 ? `
        <div class="cat-rank-list">
          ${recap.perKategori.map((item) => {
            const isSelected = state.rekapFilterKatId === item.id_kategori;
            return `
              <button type="button" class="cat-rank-item ${isSelected ? 'selected' : ''}" data-action="toggle-rekap-filter" data-kat-id="${escapeHtml(item.id_kategori)}">
                <div class="cat-rank-top">
                  <span class="cat-rank-name">${escapeHtml(item.nama)}${item.aktif ? '' : ' <span class="tx-tag archived">Arsip</span>'}</span>
                  <span class="cat-rank-val num">${formatRupiah(item.total)}<span class="cat-rank-pct">${item.persen}%</span></span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill ${state.rekapKatJenis}" style="width:${Math.max(2, Math.min(100, item.persen))}%"></div>
                </div>
              </button>
            `;
          }).join('')}
        </div>
        <p class="info-note" style="margin-top:10px;">Ketuk kategori untuk memfilter daftar transaksi di bawah.</p>
      ` : `
        <div class="empty-state" style="padding:18px 8px;">
          <p style="margin:0;">Belum ada ${state.rekapKatJenis === 'pengeluaran' ? 'pengeluaran' : 'pemasukan'} pada periode ini.</p>
        </div>
      `}
    </section>

    <section class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">Daftar transaksi</h2>
          <p class="section-sub">${shownTx.length} transaksi</p>
        </div>
      </div>

      ${filteredKat ? `
        <div class="filter-pill-row">
          <span>Filter: ${escapeHtml(filteredKat.nama)}</span>
          <button type="button" class="link-btn" data-action="clear-rekap-filter">Reset</button>
        </div>
      ` : ''}

      ${shownTx.length > 0 ? `
        <div class="tx-list">
          ${shownTx.map((tx) => renderTxItem(tx, katMap)).join('')}
        </div>
      ` : `
        <div class="empty-state" style="padding:18px 8px;">
          <p style="margin:0;">Tidak ada transaksi pada periode ini.</p>
        </div>
      `}
    </section>
  `;

  els.main.innerHTML = html;
}

function renderPengaturan() {
  const totals = getCurrentTotals();
  const katList = state.kategori.filter((k) => k.jenis === state.settingsKatJenis);
  const lastExportLabel = formatTimestampLocal(state.pengaturan.terakhir_ekspor);

  let persistText = 'Tidak diketahui';
  if (state.storagePersisted === true) persistText = 'Aktif (lebih aman dari pembersihan otomatis)';
  if (state.storagePersisted === false) persistText = 'Standar browser (rutin ekspor JSON)';

  const html = `
    <section class="card">
      <h2 class="section-title" style="margin-bottom:8px;">Saldo awal</h2>
      <div class="setting-row">
        <div class="setting-info">
          <strong class="num">${formatRupiah(state.pengaturan.saldo_awal)}</strong>
          <span>Saldo saat ini: <b class="num">${formatRupiah(totals.saldo)}</b></span>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-action="open-saldo-awal">
          Ubah
        </button>
      </div>
    </section>

    <section class="card">
      <h2 class="section-title" style="margin-bottom:10px;">Kelola kategori</h2>
      <div class="segmented" style="margin-bottom:8px;">
        <button type="button" class="seg-btn ${state.settingsKatJenis === 'pengeluaran' ? 'active pengeluaran' : ''}" data-action="set-settings-kat-jenis" data-jenis="pengeluaran">
          Pengeluaran
        </button>
        <button type="button" class="seg-btn ${state.settingsKatJenis === 'pemasukan' ? 'active pemasukan' : ''}" data-action="set-settings-kat-jenis" data-jenis="pemasukan">
          Pemasukan
        </button>
      </div>

      <div>
        ${katList.map((k) => `
          <div class="cat-manage-row">
            <div class="cat-manage-name ${k.aktif ? '' : 'archived'}">
              <span>${escapeHtml(k.nama)}</span>
              ${k.aktif ? '' : '<span class="tx-tag archived">Arsip</span>'}
            </div>
            <div class="cat-manage-actions">
              <button type="button" class="btn btn-secondary btn-sm" data-action="rename-kat" data-id="${escapeHtml(k.id)}">
                Ubah
              </button>
              <button type="button" class="btn ${k.aktif ? 'btn-danger' : 'btn-secondary'} btn-sm" data-action="toggle-kat-aktif" data-id="${escapeHtml(k.id)}">
                ${k.aktif ? 'Arsipkan' : 'Aktifkan'}
              </button>
            </div>
          </div>
        `).join('')}
      </div>

      <form id="form-add-kat" class="inline-add-form" novalidate>
        <input type="text" id="input-new-kat" class="input" maxlength="40" placeholder="Tambah kategori baru…" />
        <button type="submit" class="btn btn-primary btn-sm" style="flex-shrink:0;">Tambah</button>
      </form>
      <p class="info-note" style="margin-top:8px;">
        Kategori tidak dihapus permanen agar histori transaksi lama tetap utuh.
      </p>
    </section>

    <section class="card">
      <h2 class="section-title" style="margin-bottom:8px;">Cadangan data (JSON)</h2>
      <div class="setting-row">
        <div class="setting-info">
          <strong>Ekspor cadangan</strong>
          <span>Terakhir: ${escapeHtml(lastExportLabel)}</span>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-action="quick-export">
          Ekspor
        </button>
      </div>
      <div class="setting-row">
        <div class="setting-info">
          <strong>Impor cadangan</strong>
          <span>Menimpa semua data setelah validasi & konfirmasi</span>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-action="trigger-import">
          Pilih file
        </button>
        <input type="file" id="input-import-file" accept=".json,application/json" class="hidden" />
      </div>
      <p class="info-note" style="margin-top:8px;">
        Disarankan ekspor rutin tiap akhir minggu untuk mencegah kehilangan data jika cache browser dihapus.
      </p>
    </section>

    <section class="card">
      <h2 class="section-title" style="margin-bottom:8px;">Tentang aplikasi</h2>
      <div class="setting-row">
        <div class="setting-info">
          <strong>Versi aplikasi</strong>
          <span>${APP_VERSION} · Skema data v1</span>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-info">
          <strong>Penyimpanan persisten</strong>
          <span>${escapeHtml(persistText)}</span>
        </div>
      </div>
      <div class="setting-row">
        <div class="setting-info">
          <strong>Total data tersimpan</strong>
          <span>${state.transaksi.length} transaksi · ${state.kategori.length} kategori</span>
        </div>
      </div>
    </section>
  `;

  els.main.innerHTML = html;

  const addKatForm = document.getElementById('form-add-kat');
  if (addKatForm) {
    addKatForm.addEventListener('submit', handleAddKategori);
  }

  const importInput = document.getElementById('input-import-file');
  if (importInput) {
    importInput.addEventListener('change', handleImportFileSelected);
  }
}

function renderCurrentTab() {
  updateHeader();
  if (state.tab === 'beranda') {
    renderBeranda();
  } else if (state.tab === 'rekap') {
    renderRekap();
  } else {
    renderPengaturan();
  }
}

/* ================== MODALS ================== */

function openModal(html, { dismissible = true } = {}) {
  els.modalSheet.innerHTML = `<div class="sheet-handle"></div>${html}`;
  els.modalRoot.classList.remove('hidden');
  els.modalRoot.dataset.dismissible = dismissible ? 'true' : 'false';
}

function closeModal() {
  state.modal = null;
  els.modalRoot.classList.add('hidden');
  els.modalSheet.innerHTML = '';
}

function openSaldoAwalModal({ isOnboarding = false } = {}) {
  state.modal = { type: 'saldo_awal', isOnboarding };
  const currentFormatted = isOnboarding
    ? ''
    : formatNumberDots(state.pengaturan.saldo_awal);

  openModal(
    `
    <div class="sheet-header">
      <h2 id="modal-title" class="sheet-title">${isOnboarding ? 'Selamat datang!' : 'Ubah saldo awal'}</h2>
      ${isOnboarding ? '' : '<button type="button" class="icon-btn" data-action="close-modal" aria-label="Tutup">✕</button>'}
    </div>
    <form id="form-saldo-awal" class="form-stack" novalidate>
      <p class="form-hint" style="margin-top:-6px;">
        ${isOnboarding
          ? 'Masukkan uang yang kamu pegang sekarang (tunai + rekening/e-wallet). Boleh diisi 0.'
          : 'Saldo akhir tidak boleh minus setelah perubahan.'}
      </p>
      <div class="field">
        <label class="field-label" for="input-saldo-awal">Saldo awal</label>
        <div class="amount-input-wrap">
          <span class="amount-prefix">Rp</span>
          <input
            type="text"
            id="input-saldo-awal"
            class="input amount-input"
            inputmode="numeric"
            autocomplete="off"
            placeholder="0"
            value="${escapeHtml(currentFormatted)}"
          />
        </div>
      </div>
      <div id="saldo-awal-error" class="form-error hidden"></div>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary btn-block">Simpan saldo awal</button>
        ${isOnboarding ? '<button type="button" class="btn btn-secondary btn-block" data-action="skip-onboarding">Mulai dari Rp0</button>' : ''}
      </div>
    </form>
    `,
    { dismissible: !isOnboarding }
  );

  const input = document.getElementById('input-saldo-awal');
  input.addEventListener('input', () => {
    input.value = formatNumberDots(input.value);
  });
  setTimeout(() => input.focus(), 60);

  document.getElementById('form-saldo-awal').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('saldo-awal-error');
    const raw = input.value.trim();
    const parsed = raw === '' ? 0 : parseRupiahInput(raw);
    const check = validateSaldoAwalChange(parsed, state.transaksi);
    if (!check.ok) {
      errEl.textContent = check.error;
      errEl.classList.remove('hidden');
      return;
    }
    const nextPengaturan = {
      ...state.pengaturan,
      saldo_awal: parsed,
      saldo_awal_diset: true,
      updated_at: toLocalIsoString()
    };
    await savePengaturan(nextPengaturan);
    state.pengaturan = nextPengaturan;
    closeModal();
    renderCurrentTab();
    showToast('Saldo awal tersimpan.', 'success');
  });
}

function getTxFormCategories(jenis, editingTx) {
  return state.kategori.filter((k) => {
    if (k.jenis !== jenis) return false;
    if (k.aktif) return true;
    return editingTx && editingTx.jenis === jenis && editingTx.id_kategori === k.id;
  });
}

function openTransactionModal({ mode = 'create', initialJenis = 'pengeluaran', tx = null } = {}) {
  const isEdit = mode === 'edit' && Boolean(tx);
  const jenis = isEdit ? tx.jenis : initialJenis;
  const metode = isEdit
    ? (tx.metode || 'tunai')
    : 'tunai';
  const availableKat = jenis === 'pemasukan' || jenis === 'pengeluaran'
    ? getTxFormCategories(jenis, isEdit ? tx : null)
    : [];
  const defaultKatId = isEdit && tx.id_kategori
    ? tx.id_kategori
    : (availableKat[0] ? availableKat[0].id : null);

  state.modal = {
    type: 'tx',
    isEdit,
    editingId: isEdit ? tx.id : null,
    editingTx: isEdit ? tx : null,
    draft: {
      jenis,
      nominalStr: isEdit ? formatNumberDots(tx.nominal) : '',
      metode,
      id_kategori: defaultKatId,
      pihak: isEdit ? (tx.pihak || '') : '',
      tanggal: isEdit ? tx.tanggal : getTodayLocal(),
      catatan: isEdit ? (tx.catatan || '') : ''
    },
    error: ''
  };

  renderTransactionModal();
}

function renderTransactionModal({ focusNominal = true } = {}) {
  const m = state.modal;
  if (!m || m.type !== 'tx') return;
  const d = m.draft;

  const baseList = m.isEdit
    ? state.transaksi.filter((t) => t.id !== m.editingId)
    : state.transaksi;
  const baseTotals = calculateTotals(state.pengaturan.saldo_awal, baseList);
  const maxPayDebt = Math.max(0, Math.min(baseTotals.sisaUtang, baseTotals.saldo));

  const showMetode = d.jenis === 'pengeluaran';
  const showKategori = d.jenis === 'pemasukan' || d.jenis === 'pengeluaran';
  const showPihak = isDebtRelevant(d.jenis, d.metode);
  const availableKat = showKategori ? getTxFormCategories(d.jenis, m.editingTx) : [];
  const knownParties = getKnownParties(state.transaksi);

  const chipColorClass = d.jenis === 'pengeluaran'
    ? 'pengeluaran'
    : d.jenis === 'pemasukan'
      ? ''
      : 'amber';

  openModal(`
    <div class="sheet-header">
      <h2 id="modal-title" class="sheet-title">${m.isEdit ? 'Ubah transaksi' : 'Catat transaksi'}</h2>
      <button type="button" class="icon-btn" data-action="close-modal" aria-label="Tutup">✕</button>
    </div>

    <form id="form-tx" class="form-stack" novalidate>
      <div class="segmented" role="tablist" aria-label="Jenis transaksi">
        <button type="button" class="seg-btn ${d.jenis === 'pengeluaran' ? 'active pengeluaran' : ''}" data-action="tx-set-jenis" data-jenis="pengeluaran">Keluar</button>
        <button type="button" class="seg-btn ${d.jenis === 'pemasukan' ? 'active pemasukan' : ''}" data-action="tx-set-jenis" data-jenis="pemasukan">Masuk</button>
        <button type="button" class="seg-btn ${d.jenis === 'pinjaman' ? 'active pinjaman' : ''}" data-action="tx-set-jenis" data-jenis="pinjaman">Pinjam</button>
        <button type="button" class="seg-btn ${d.jenis === 'bayar_utang' ? 'active bayar_utang' : ''}" data-action="tx-set-jenis" data-jenis="bayar_utang">Bayar</button>
      </div>

      <div class="field">
        <label class="field-label" for="input-tx-nominal">
          <span>Nominal</span>
          ${d.jenis === 'bayar_utang' && maxPayDebt > 0
            ? `<button type="button" class="quick-pill" data-action="tx-pay-full" data-amount="${maxPayDebt}">Bayar lunas (${formatRupiah(maxPayDebt)})</button>`
            : ''}
        </label>
        <div class="amount-input-wrap">
          <span class="amount-prefix">Rp</span>
          <input
            type="text"
            id="input-tx-nominal"
            class="input amount-input"
            inputmode="numeric"
            autocomplete="off"
            placeholder="0"
            value="${escapeHtml(d.nominalStr)}"
          />
        </div>
        ${d.jenis === 'bayar_utang' ? `
          <p class="form-hint">Sisa utang: ${formatRupiah(baseTotals.sisaUtang)} · Saldo tersedia: ${formatRupiah(baseTotals.saldo)}</p>
        ` : ''}
      </div>

      ${showMetode ? `
        <div class="field">
          <span class="field-label">Metode bayar</span>
          <div class="segmented">
            <button type="button" class="seg-btn ${d.metode === 'tunai' ? 'active' : ''}" data-action="tx-set-metode" data-metode="tunai">Tunai</button>
            <button type="button" class="seg-btn ${d.metode === 'utang' ? 'active pinjaman' : ''}" data-action="tx-set-metode" data-metode="utang">Utang (Paylater/dll.)</button>
          </div>
        </div>
      ` : ''}

      ${showKategori ? `
        <div class="field">
          <span class="field-label">Kategori</span>
          ${availableKat.length > 0 ? `
            <div class="chip-grid">
              ${availableKat.map((k) => `
                <button type="button" class="chip ${chipColorClass} ${d.id_kategori === k.id ? 'selected' : ''}" data-action="tx-set-kat" data-kat-id="${escapeHtml(k.id)}">
                  ${escapeHtml(k.nama)}${k.aktif ? '' : ' (Arsip)'}
                </button>
              `).join('')}
            </div>
          ` : `
            <p class="form-hint">Belum ada kategori aktif. Tambah dulu di Pengaturan.</p>
          `}
        </div>
      ` : ''}

      ${showPihak ? `
        <div class="field">
          <label class="field-label" for="input-tx-pihak">Pihak / layanan (opsional)</label>
          <input
            type="text"
            id="input-tx-pihak"
            class="input"
            maxlength="60"
            list="datalist-pihak"
            placeholder="Misal: Paylater, Budi, SPinjam"
            value="${escapeHtml(d.pihak)}"
          />
          ${knownParties.length > 0 ? `
            <datalist id="datalist-pihak">
              ${knownParties.map((p) => `<option value="${escapeHtml(p)}"></option>`).join('')}
            </datalist>
          ` : ''}
        </div>
      ` : ''}

      <div class="field">
        <label class="field-label" for="input-tx-tanggal">Tanggal</label>
        <input type="date" id="input-tx-tanggal" class="input" value="${escapeHtml(d.tanggal)}" />
      </div>

      <div class="field">
        <label class="field-label" for="input-tx-catatan">Catatan (opsional)</label>
        <input
          type="text"
          id="input-tx-catatan"
          class="input"
          maxlength="200"
          placeholder="Contoh: Nasi goreng depan kos"
          value="${escapeHtml(d.catatan)}"
        />
      </div>

      <div id="tx-form-error" class="form-error ${m.error ? '' : 'hidden'}">${escapeHtml(m.error)}</div>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary btn-block">
          ${m.isEdit ? 'Simpan perubahan' : 'Simpan'}
        </button>
        ${m.isEdit ? `
          <button type="button" class="btn btn-danger btn-block" data-action="tx-ask-delete">
            Hapus transaksi
          </button>
        ` : ''}
      </div>
    </form>
  `);

  const nominalInput = document.getElementById('input-tx-nominal');
  nominalInput.addEventListener('input', () => {
    const formatted = formatNumberDots(nominalInput.value);
    nominalInput.value = formatted;
    if (state.modal && state.modal.type === 'tx') {
      state.modal.draft.nominalStr = formatted;
    }
  });

  const dateInput = document.getElementById('input-tx-tanggal');
  dateInput.addEventListener('change', () => {
    if (state.modal && state.modal.type === 'tx') {
      state.modal.draft.tanggal = dateInput.value;
    }
  });

  const catatanInput = document.getElementById('input-tx-catatan');
  catatanInput.addEventListener('input', () => {
    if (state.modal && state.modal.type === 'tx') {
      state.modal.draft.catatan = catatanInput.value;
    }
  });

  const pihakInput = document.getElementById('input-tx-pihak');
  if (pihakInput) {
    pihakInput.addEventListener('input', () => {
      if (state.modal && state.modal.type === 'tx') {
        state.modal.draft.pihak = pihakInput.value;
      }
    });
  }

  document.getElementById('form-tx').addEventListener('submit', handleSubmitTransaction);

  if (focusNominal && !m.isEdit) {
    setTimeout(() => nominalInput.focus(), 60);
  }
}

async function handleSubmitTransaction(e) {
  e.preventDefault();
  const m = state.modal;
  if (!m || m.type !== 'tx') return;
  const d = m.draft;

  const check = validateTransactionInput(
    {
      jenis: d.jenis,
      nominal: parseRupiahInput(d.nominalStr),
      metode: d.jenis === 'pengeluaran' ? d.metode : d.jenis === 'pemasukan' ? 'tunai' : null,
      id_kategori: d.jenis === 'pemasukan' || d.jenis === 'pengeluaran' ? d.id_kategori : null,
      pihak: isDebtRelevant(d.jenis, d.metode) ? d.pihak : null,
      tanggal: d.tanggal,
      catatan: d.catatan
    },
    {
      saldoAwal: state.pengaturan.saldo_awal,
      transaksiList: state.transaksi,
      kategoriList: state.kategori,
      editingId: m.editingId
    }
  );

  if (!check.ok) {
    m.error = check.error;
    const errEl = document.getElementById('tx-form-error');
    if (errEl) {
      errEl.textContent = check.error;
      errEl.classList.remove('hidden');
    }
    return;
  }

  try {
    await saveTransaksi(check.record);
    if (m.isEdit) {
      state.transaksi = state.transaksi.map((t) => (t.id === check.record.id ? check.record : t));
    } else {
      state.transaksi = [...state.transaksi, check.record];
    }
    closeModal();
    renderCurrentTab();
    showToast(m.isEdit ? 'Transaksi diperbarui.' : 'Transaksi tersimpan.', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal menyimpan transaksi.', 'error');
  }
}

function openDeleteConfirmModal(txId) {
  const tx = state.transaksi.find((t) => t.id === txId);
  if (!tx) return;

  const check = validateDeleteTransaction(txId, {
    saldoAwal: state.pengaturan.saldo_awal,
    transaksiList: state.transaksi
  });

  state.modal = { type: 'confirm_delete', txId };

  openModal(`
    <div class="sheet-header">
      <h2 id="modal-title" class="sheet-title">Hapus transaksi?</h2>
      <button type="button" class="icon-btn" data-action="close-modal" aria-label="Tutup">✕</button>
    </div>
    <div class="form-stack">
      <p class="form-hint" style="font-size:14px;color:var(--ink);">
        Transaksi sebesar <strong class="num">${formatRupiah(tx.nominal)}</strong> pada ${escapeHtml(formatDateFull(tx.tanggal))} akan dihapus.
      </p>
      ${check.ok ? '' : `<div class="form-error">${escapeHtml(check.error)}</div>`}
      <div class="form-actions-row">
        <button type="button" class="btn btn-secondary" data-action="close-modal">Batal</button>
        <button type="button" class="btn btn-danger-solid" data-action="confirm-delete-tx" ${check.ok ? '' : 'disabled'}>Hapus</button>
      </div>
    </div>
  `);
}

function openRenameKategoriModal(katId) {
  const kat = state.kategori.find((k) => k.id === katId);
  if (!kat) return;
  state.modal = { type: 'rename_kat', katId };

  openModal(`
    <div class="sheet-header">
      <h2 id="modal-title" class="sheet-title">Ubah nama kategori</h2>
      <button type="button" class="icon-btn" data-action="close-modal" aria-label="Tutup">✕</button>
    </div>
    <form id="form-rename-kat" class="form-stack" novalidate>
      <div class="field">
        <label class="field-label" for="input-rename-kat">Nama kategori</label>
        <input type="text" id="input-rename-kat" class="input" maxlength="40" value="${escapeHtml(kat.nama)}" />
      </div>
      <div id="rename-kat-error" class="form-error hidden"></div>
      <div class="form-actions-row">
        <button type="button" class="btn btn-secondary" data-action="close-modal">Batal</button>
        <button type="submit" class="btn btn-primary">Simpan</button>
      </div>
    </form>
  `);

  const input = document.getElementById('input-rename-kat');
  setTimeout(() => {
    input.focus();
    input.select();
  }, 60);

  document.getElementById('form-rename-kat').addEventListener('submit', async (e) => {
    e.preventDefault();
    const check = validateKategoriInput(input.value, kat.jenis, state.kategori, kat.id);
    if (!check.ok) {
      const errEl = document.getElementById('rename-kat-error');
      errEl.textContent = check.error;
      errEl.classList.remove('hidden');
      return;
    }
    const updated = { ...kat, nama: check.nama };
    await saveKategori(updated);
    state.kategori = state.kategori.map((k) => (k.id === updated.id ? updated : k));
    closeModal();
    renderCurrentTab();
    showToast('Nama kategori diperbarui.', 'success');
  });
}

function openImportPreviewModal(normalized, preview) {
  state.modal = { type: 'confirm_import', normalized };

  openModal(`
    <div class="sheet-header">
      <h2 id="modal-title" class="sheet-title">Konfirmasi impor data</h2>
      <button type="button" class="icon-btn" data-action="close-modal" aria-label="Tutup">✕</button>
    </div>
    <div class="form-stack">
      <p class="form-hint" style="font-size:13.5px;color:var(--ink);">
        Data yang ada di HP ini akan <strong>diganti seluruhnya</strong> dengan isi file cadangan berikut:
      </p>
      <div class="preview-box">
        <div class="preview-row"><span>Tanggal ekspor</span><strong>${escapeHtml(formatTimestampLocal(preview.exportedAt))}</strong></div>
        <div class="preview-row"><span>Jumlah transaksi</span><strong class="num">${preview.jumlahTransaksi}</strong></div>
        <div class="preview-row"><span>Jumlah kategori</span><strong class="num">${preview.jumlahKategori}</strong></div>
        <div class="preview-row"><span>Saldo hasil hitung</span><strong class="num">${formatRupiah(preview.saldoAkhir)}</strong></div>
        <div class="preview-row"><span>Sisa utang hasil hitung</span><strong class="num">${formatRupiah(preview.sisaUtang)}</strong></div>
      </div>
      <div class="form-actions-row">
        <button type="button" class="btn btn-secondary" data-action="close-modal">Batal</button>
        <button type="button" class="btn btn-primary" data-action="confirm-import">Timpa & impor</button>
      </div>
    </div>
  `);
}

/* ================== ACTIONS ================== */

async function handleExport() {
  try {
    const payload = buildBackupPayload({
      pengaturan: state.pengaturan,
      kategori: state.kategori,
      transaksi: state.transaksi
    });
    const filename = downloadBackupFile(payload);
    await savePengaturan(payload.pengaturan);
    state.pengaturan = payload.pengaturan;
    renderCurrentTab();
    showToast(`Cadangan diunduh: ${filename}`, 'success');
  } catch (err) {
    showToast(err.message || 'Gagal mengekspor data.', 'error');
  }
}

async function handleImportFileSelected(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;

  try {
    const text = await file.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      showToast('File bukan JSON yang valid.', 'error');
      return;
    }

    const check = validateBackupObject(parsed);
    if (!check.ok) {
      showToast(check.error, 'error');
      return;
    }
    openImportPreviewModal(check.normalized, check.preview);
  } catch (err) {
    showToast(err.message || 'Gagal membaca file cadangan.', 'error');
  }
}

async function handleAddKategori(e) {
  e.preventDefault();
  const input = document.getElementById('input-new-kat');
  const check = validateKategoriInput(input.value, state.settingsKatJenis, state.kategori);
  if (!check.ok) {
    showToast(check.error, 'error');
    return;
  }
  const sameJenis = state.kategori.filter((k) => k.jenis === state.settingsKatJenis);
  const maxUrutan = sameJenis.reduce((max, k) => Math.max(max, k.urutan || 0), 0);
  const newKat = {
    id: generateId('kat'),
    nama: check.nama,
    jenis: state.settingsKatJenis,
    aktif: true,
    urutan: maxUrutan + 1,
    bawaan: false
  };
  await saveKategori(newKat);
  state.kategori = [...state.kategori, newKat];
  renderCurrentTab();
  showToast('Kategori ditambahkan.', 'success');
}

async function handleToggleKategoriAktif(katId) {
  const kat = state.kategori.find((k) => k.id === katId);
  if (!kat) return;

  if (!kat.aktif) {
    // Cek bentrok nama aktif sebelum mengaktifkan kembali
    const check = validateKategoriInput(kat.nama, kat.jenis, state.kategori, kat.id);
    if (!check.ok) {
      showToast(check.error, 'error');
      return;
    }
  } else {
    // Pastikan masih ada minimal 1 kategori aktif di jenis ini
    const activeCount = state.kategori.filter((k) => k.jenis === kat.jenis && k.aktif).length;
    if (activeCount <= 1) {
      showToast('Minimal harus ada 1 kategori aktif.', 'error');
      return;
    }
  }

  const updated = { ...kat, aktif: !kat.aktif };
  await saveKategori(updated);
  state.kategori = state.kategori.map((k) => (k.id === updated.id ? updated : k));
  renderCurrentTab();
  showToast(updated.aktif ? 'Kategori diaktifkan kembali.' : 'Kategori diarsipkan.', 'info');
}

function handleActionClick(target) {
  const action = target.dataset.action;
  if (!action) return;

  if (action === 'close-modal') {
    closeModal();
  } else if (action === 'skip-onboarding') {
    const nextPeng = {
      ...state.pengaturan,
      saldo_awal: 0,
      saldo_awal_diset: true,
      updated_at: toLocalIsoString()
    };
    savePengaturan(nextPeng).then(() => {
      state.pengaturan = nextPeng;
      closeModal();
      renderCurrentTab();
      showToast('Saldo awal diset ke Rp0.', 'info');
    });
  } else if (action === 'open-add-tx') {
    openTransactionModal({ mode: 'create', initialJenis: 'pengeluaran' });
  } else if (action === 'open-pay-debt') {
    openTransactionModal({ mode: 'create', initialJenis: 'bayar_utang' });
  } else if (action === 'open-add-loan') {
    openTransactionModal({ mode: 'create', initialJenis: 'pinjaman' });
  } else if (action === 'edit-tx') {
    const tx = state.transaksi.find((t) => t.id === target.dataset.id);
    if (tx) openTransactionModal({ mode: 'edit', tx });
  } else if (action === 'goto-rekap') {
    state.tab = 'rekap';
    renderCurrentTab();
  } else if (action === 'quick-export') {
    handleExport();
  } else if (action === 'trigger-import') {
    const fileInput = document.getElementById('input-import-file');
    if (fileInput) fileInput.click();
  } else if (action === 'open-saldo-awal') {
    openSaldoAwalModal({ isOnboarding: false });
  } else if (action === 'set-rekap-mode') {
    state.rekapMode = target.dataset.mode;
    state.rekapFilterKatId = null;
    renderRekap();
    updateHeader();
  } else if (action === 'shift-period') {
    const delta = Number(target.dataset.delta);
    state.rekapFilterKatId = null;
    if (state.rekapMode === 'mingguan') {
      state.rekapAnchorDate = shiftDays(state.rekapAnchorDate, delta * 7);
    } else {
      state.rekapMonth = shiftMonth(state.rekapMonth.year, state.rekapMonth.monthIndex, delta);
    }
    renderRekap();
  } else if (action === 'set-rekap-kat-jenis') {
    state.rekapKatJenis = target.dataset.jenis;
    state.rekapFilterKatId = null;
    renderRekap();
  } else if (action === 'toggle-rekap-filter') {
    const katId = target.dataset.katId;
    state.rekapFilterKatId = state.rekapFilterKatId === katId ? null : katId;
    renderRekap();
  } else if (action === 'clear-rekap-filter') {
    state.rekapFilterKatId = null;
    renderRekap();
  } else if (action === 'set-settings-kat-jenis') {
    state.settingsKatJenis = target.dataset.jenis;
    renderPengaturan();
  } else if (action === 'rename-kat') {
    openRenameKategoriModal(target.dataset.id);
  } else if (action === 'toggle-kat-aktif') {
    handleToggleKategoriAktif(target.dataset.id);
  } else if (action === 'tx-set-jenis') {
    if (!state.modal || state.modal.type !== 'tx') return;
    const nextJenis = target.dataset.jenis;
    state.modal.draft.jenis = nextJenis;
    state.modal.error = '';
    if (nextJenis === 'pemasukan' || nextJenis === 'pengeluaran') {
      const avail = getTxFormCategories(nextJenis, state.modal.editingTx);
      const stillValid = avail.some((k) => k.id === state.modal.draft.id_kategori);
      if (!stillValid) {
        state.modal.draft.id_kategori = avail[0] ? avail[0].id : null;
      }
      if (nextJenis === 'pemasukan') {
        state.modal.draft.metode = 'tunai';
      }
    }
    renderTransactionModal({ focusNominal: false });
  } else if (action === 'tx-set-metode') {
    if (!state.modal || state.modal.type !== 'tx') return;
    state.modal.draft.metode = target.dataset.metode;
    state.modal.error = '';
    renderTransactionModal({ focusNominal: false });
  } else if (action === 'tx-set-kat') {
    if (!state.modal || state.modal.type !== 'tx') return;
    state.modal.draft.id_kategori = target.dataset.katId;
    state.modal.error = '';
    renderTransactionModal({ focusNominal: false });
  } else if (action === 'tx-pay-full') {
    if (!state.modal || state.modal.type !== 'tx') return;
    const amt = Number(target.dataset.amount);
    if (amt > 0) {
      state.modal.draft.nominalStr = formatNumberDots(amt);
      state.modal.error = '';
      renderTransactionModal({ focusNominal: false });
    }
  } else if (action === 'tx-ask-delete') {
    if (!state.modal || state.modal.type !== 'tx' || !state.modal.editingId) return;
    openDeleteConfirmModal(state.modal.editingId);
  } else if (action === 'confirm-delete-tx') {
    if (!state.modal || state.modal.type !== 'confirm_delete') return;
    const txId = state.modal.txId;
    const check = validateDeleteTransaction(txId, {
      saldoAwal: state.pengaturan.saldo_awal,
      transaksiList: state.transaksi
    });
    if (!check.ok) {
      showToast(check.error, 'error');
      return;
    }
    deleteTransaksi(txId)
      .then(() => {
        state.transaksi = state.transaksi.filter((t) => t.id !== txId);
        closeModal();
        renderCurrentTab();
        showToast('Transaksi dihapus.', 'info');
      })
      .catch((err) => showToast(err.message || 'Gagal menghapus transaksi.', 'error'));
  } else if (action === 'confirm-import') {
    if (!state.modal || state.modal.type !== 'confirm_import') return;
    const { normalized } = state.modal;
    replaceAllData(normalized)
      .then(() => loadAllData())
      .then((fresh) => {
        state.pengaturan = fresh.pengaturan;
        state.kategori = fresh.kategori;
        state.transaksi = fresh.transaksi;
        state.rekapFilterKatId = null;
        closeModal();
        renderCurrentTab();
        showToast('Data cadangan berhasil diimpor.', 'success');
      })
      .catch((err) => showToast(err.message || 'Gagal mengimpor data.', 'error'));
  }
}

/* ================== SERVICE WORKER ================== */

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker
    .register('./service-worker.js')
    .then((reg) => {
      if (reg.waiting) {
        state.swWaiting = reg.waiting;
        els.updateBanner.classList.remove('hidden');
      }
      reg.addEventListener('updatefound', () => {
        const nextWorker = reg.installing;
        if (!nextWorker) return;
        nextWorker.addEventListener('statechange', () => {
          if (nextWorker.state === 'installed' && navigator.serviceWorker.controller) {
            state.swWaiting = nextWorker;
            els.updateBanner.classList.remove('hidden');
          }
        });
      });
    })
    .catch(() => {
      // Tetap berjalan normal tanpa SW (misalnya di file://)
    });

  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });
}

/* ================== BOOTSTRAP ================== */

function bindGlobalEvents() {
  document.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
      handleActionClick(actionEl);
    }
  });

  for (const btn of els.navButtons) {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.tab;
      if (targetTab && targetTab !== state.tab) {
        state.tab = targetTab;
        renderCurrentTab();
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    });
  }

  els.fabAdd.addEventListener('click', () => {
    openTransactionModal({ mode: 'create', initialJenis: 'pengeluaran' });
  });

  els.modalRoot.addEventListener('click', (e) => {
    if (e.target === els.modalRoot && els.modalRoot.dataset.dismissible === 'true') {
      closeModal();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.modalRoot.classList.contains('hidden')) {
      if (els.modalRoot.dataset.dismissible === 'true') {
        closeModal();
      }
    }
  });

  els.btnReloadApp.addEventListener('click', () => {
    if (state.swWaiting) {
      state.swWaiting.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  });

  window.addEventListener('online', updateOnlineBadge);
  window.addEventListener('offline', updateOnlineBadge);
}

async function init() {
  bindGlobalEvents();
  updateOnlineBadge();

  try {
    const data = await initDbAndSeed();
    state.pengaturan = data.pengaturan;
    state.kategori = data.kategori;
    state.transaksi = data.transaksi;

    renderCurrentTab();

    if (!state.pengaturan.saldo_awal_diset) {
      openSaldoAwalModal({ isOnboarding: true });
    }

    requestPersistentStorage().then((persisted) => {
      state.storagePersisted = persisted;
      if (state.tab === 'pengaturan') {
        renderPengaturan();
      }
    });

    registerServiceWorker();
  } catch (err) {
    els.main.innerHTML = `
      <section class="card">
        <h2 class="section-title">Gagal memuat database lokal</h2>
        <p class="info-note" style="margin-top:6px;">${escapeHtml(err.message || 'IndexedDB tidak tersedia di browser ini.')}</p>
      </section>
    `;
  }
}

init();
