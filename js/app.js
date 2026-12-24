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
  saveDompet,
  saveKategori,
  saveMultipleDompetAndPengaturan,
  savePengaturan,
  saveTransaksi
} from './db.js';
import {
  calculateTotals,
  computePeriodRecap,
  DOMPET_TIPE_LABEL,
  DOMPET_TIPE_VALUES,
  formatNumberDots,
  formatRupiah,
  generateId,
  getDebtPartiesSummary,
  getKnownParties,
  isDebtRelevant,
  parseRupiahInput,
  shouldShowBackupReminder,
  sortTransactions,
  usesWallet,
  validateArchiveDompet,
  validateDeleteTransaction,
  validateDompetInput,
  validateKategoriInput,
  validateTransactionInput
} from './domain.js';

const APP_VERSION = 'v1.1.0';

const state = {
  tab: 'beranda', // 'beranda' | 'rekap' | 'pengaturan'
  pengaturan: null,
  dompet: [],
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
  rekapFilterDompetId: null,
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
  }, type === 'error' ? 3800 : 2400);
}

function getKatMap() {
  return new Map(state.kategori.map((k) => [k.id, k]));
}

function getDompetMap() {
  return new Map(state.dompet.map((d) => [d.id, d]));
}

function getCurrentTotals() {
  return calculateTotals(state.dompet, state.transaksi);
}

function getDefaultActiveDompetId() {
  const last = state.pengaturan?.dompet_terakhir;
  if (last && state.dompet.some((d) => d.id === last && d.aktif)) {
    return last;
  }
  const first = state.dompet.find((d) => d.aktif);
  return first ? first.id : (state.dompet[0]?.id || null);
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
    els.headerSubtitle.textContent = 'Sumber dana, kategori & cadangan data';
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

function renderTxItem(tx, katMap, domMap) {
  let iconClass = tx.jenis;
  let iconGlyph = '−';
  let title = '';
  let amountClass = 'negative';
  let amountPrefix = '−';
  const tags = [];

  const dom = tx.id_dompet ? domMap.get(tx.id_dompet) : null;
  const domTujuan = tx.id_dompet_tujuan ? domMap.get(tx.id_dompet_tujuan) : null;

  if (tx.jenis === 'pemasukan') {
    const kat = katMap.get(tx.id_kategori);
    iconGlyph = '+';
    title = kat ? kat.nama : 'Pemasukan';
    amountClass = 'positive';
    amountPrefix = '+';
    if (dom) tags.push(`<span class="tx-tag wallet">${escapeHtml(dom.nama)}</span>`);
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
      if (dom) tags.push(`<span class="tx-tag wallet">${escapeHtml(dom.nama)}</span>`);
    }
    if (kat && !kat.aktif) tags.push('<span class="tx-tag archived">Arsip</span>');
  } else if (tx.jenis === 'pinjaman') {
    iconClass = 'utang';
    iconGlyph = '↓';
    title = 'Pinjam Uang';
    amountClass = 'amber';
    amountPrefix = '+';
    tags.push('<span class="tx-tag">Utang +</span>');
    if (dom) tags.push(`<span class="tx-tag wallet">${escapeHtml(dom.nama)}</span>`);
  } else if (tx.jenis === 'bayar_utang') {
    iconClass = 'bayar_utang';
    iconGlyph = '✓';
    title = 'Bayar Utang';
    amountClass = 'neutral';
    amountPrefix = '−';
    if (dom) tags.push(`<span class="tx-tag wallet">${escapeHtml(dom.nama)}</span>`);
  } else if (tx.jenis === 'transfer') {
    iconClass = 'transfer';
    iconGlyph = '⇄';
    title = `${dom ? dom.nama : '?'} → ${domTujuan ? domTujuan.nama : '?'}`;
    amountClass = 'transfer';
    amountPrefix = '';
    tags.push('<span class="tx-tag wallet">Pindah saldo</span>');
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
  const domMap = getDompetMap();
  const recent = sortTransactions(state.transaksi).slice(0, 8);
  const showReminder = shouldShowBackupReminder(state.pengaturan, state.transaksi);

  // Tampilkan semua dompet aktif + dompet arsip jika saldonya masih > 0
  const visibleWallets = state.dompet.filter(
    (d) => d.aktif || (totals.saldoPerDompet.get(d.id) ?? 0) > 0
  );
  const canTransfer = state.dompet.filter((d) => d.aktif).length >= 2;

  const reminderDays = state.pengaturan.terakhir_ekspor
    ? daysSince(state.pengaturan.terakhir_ekspor)
    : null;
  const reminderDesc = reminderDays === null
    ? 'Kamu belum pernah ekspor cadangan JSON.'
    : `Terakhir ekspor ${reminderDays} hari yang lalu.`;

  const html = `
    <section class="hero-card" aria-label="Total saldo saat ini">
      <p class="hero-label">Total saldo semua sumber dana</p>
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

    <section class="card" aria-label="Sumber dana">
      <div class="section-header">
        <div>
          <h2 class="section-title">Sumber dana</h2>
          <p class="section-sub">Ketuk untuk lihat mutasi</p>
        </div>
        ${canTransfer ? `
          <button type="button" class="link-btn" data-action="open-transfer">⇄ Pindah saldo</button>
        ` : ''}
      </div>
      <div class="wallet-grid">
        ${visibleWallets.map((d) => {
          const bal = totals.saldoPerDompet.get(d.id) ?? 0;
          return `
            <button type="button" class="wallet-card" data-action="filter-wallet-rekap" data-id="${escapeHtml(d.id)}">
              <div class="wallet-card-head">
                <span class="wallet-dot ${escapeHtml(d.tipe)}" aria-hidden="true"></span>
                <span class="wallet-name">${escapeHtml(d.nama)}</span>
              </div>
              <span class="wallet-bal num">${formatRupiah(bal)}</span>
            </button>
          `;
        }).join('')}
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
          ${recent.map((tx) => renderTxItem(tx, katMap, domMap)).join('')}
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
    categoryJenis: state.rekapKatJenis,
    filterDompetId: state.rekapFilterDompetId
  });
  const katMap = getKatMap();
  const domMap = getDompetMap();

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

    <div class="filter-select-row">
      <label for="select-rekap-dompet">Sumber dana:</label>
      <select id="select-rekap-dompet" class="input select-sm">
        <option value="">Semua sumber dana</option>
        ${state.dompet.map((d) => `
          <option value="${escapeHtml(d.id)}" ${state.rekapFilterDompetId === d.id ? 'selected' : ''}>
            ${escapeHtml(d.nama)}${d.aktif ? '' : ' (Arsip)'}
          </option>
        `).join('')}
      </select>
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
          <h2 class="section-title">Aktivitas utang & pindah saldo</h2>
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
        ${recap.aktivitasUtang.totalTransfer > 0 ? `
          <div class="debt-activity-row">
            <span>Pindah saldo antar sumber</span>
            <strong class="num" style="color:#4b5688;">${formatRupiah(recap.aktivitasUtang.totalTransfer)}</strong>
          </div>
        ` : ''}
        <p class="info-note" style="margin-top:8px;">
          Pinjaman, bayar utang, dan pindah saldo tidak dihitung sebagai pemasukan atau pengeluaran.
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
          ${shownTx.map((tx) => renderTxItem(tx, katMap, domMap)).join('')}
        </div>
      ` : `
        <div class="empty-state" style="padding:18px 8px;">
          <p style="margin:0;">Tidak ada transaksi pada periode ini.</p>
        </div>
      `}
    </section>
  `;

  els.main.innerHTML = html;

  const domSelect = document.getElementById('select-rekap-dompet');
  if (domSelect) {
    domSelect.addEventListener('change', () => {
      state.rekapFilterDompetId = domSelect.value || null;
      renderRekap();
    });
  }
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
      <div class="section-header" style="margin-bottom:6px;">
        <div>
          <h2 class="section-title">Sumber dana (Dompet)</h2>
          <p class="section-sub">Total saldo: <b class="num">${formatRupiah(totals.saldo)}</b></p>
        </div>
      </div>

      <div>
        ${state.dompet.map((d) => {
          const bal = totals.saldoPerDompet.get(d.id) ?? 0;
          return `
            <div class="wallet-manage-row">
              <div class="wallet-manage-meta">
                <span class="wallet-dot ${escapeHtml(d.tipe)}" aria-hidden="true"></span>
                <div class="wallet-manage-text">
                  <strong class="${d.aktif ? '' : 'archived'}">${escapeHtml(d.nama)}${d.aktif ? '' : ' <span class="tx-tag archived">Arsip</span>'}</strong>
                  <span class="num">${escapeHtml(DOMPET_TIPE_LABEL[d.tipe] || d.tipe)} · Saldo: <b>${formatRupiah(bal)}</b> (awal ${formatRupiah(d.saldo_awal)})</span>
                </div>
              </div>
              <div class="cat-manage-actions">
                <button type="button" class="btn btn-secondary btn-sm" data-action="edit-dompet" data-id="${escapeHtml(d.id)}">
                  Ubah
                </button>
                <button type="button" class="btn ${d.aktif ? 'btn-danger' : 'btn-secondary'} btn-sm" data-action="toggle-dompet-aktif" data-id="${escapeHtml(d.id)}">
                  ${d.aktif ? 'Arsipkan' : 'Aktifkan'}
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>

      <form id="form-add-dompet" class="inline-add-wallet" novalidate>
        <input type="text" id="input-new-dompet-nama" class="input" maxlength="30" placeholder="Tambah sumber dana (mis. BCA, GoPay)…" />
        <div class="inline-add-wallet-row">
          <select id="input-new-dompet-tipe" class="input">
            ${DOMPET_TIPE_VALUES.map((t) => `<option value="${t}">${escapeHtml(DOMPET_TIPE_LABEL[t])}</option>`).join('')}
          </select>
          <button type="submit" class="btn btn-primary btn-sm" style="min-height:44px;padding:0 18px;">Tambah</button>
        </div>
      </form>
      <p class="info-note" style="margin-top:8px;">
        Pindahkan saldo dulu ke sumber dana lain sebelum mengarsipkan dompet yang masih bersaldo.
      </p>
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
          <span>Mendukung file cadangan v1 & v2 (validasi + konfirmasi)</span>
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
          <span>${APP_VERSION} · Skema data v2 (Multi Sumber Dana)</span>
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
          <span>${state.transaksi.length} transaksi · ${state.dompet.length} sumber dana · ${state.kategori.length} kategori</span>
        </div>
      </div>
    </section>
  `;

  els.main.innerHTML = html;

  const addDompetForm = document.getElementById('form-add-dompet');
  if (addDompetForm) {
    addDompetForm.addEventListener('submit', handleAddDompet);
  }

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

function openOnboardingModal() {
  state.modal = { type: 'onboarding' };
  const activeDompets = state.dompet.filter((d) => d.aktif);

  openModal(
    `
    <div class="sheet-header">
      <h2 id="modal-title" class="sheet-title">Selamat datang!</h2>
    </div>
    <form id="form-onboarding" class="form-stack" novalidate>
      <p class="form-hint" style="margin-top:-6px;">
        Isi saldo awal di masing-masing sumber dana yang kamu pegang sekarang. Kosongkan jika Rp0.
      </p>
      ${activeDompets.map((d) => `
        <div class="field">
          <label class="field-label" for="onboard-${escapeHtml(d.id)}">
            <span><span class="wallet-dot ${escapeHtml(d.tipe)}" style="display:inline-block;margin-right:6px;"></span>${escapeHtml(d.nama)}</span>
          </label>
          <div class="amount-input-wrap">
            <span class="amount-prefix">Rp</span>
            <input
              type="text"
              id="onboard-${escapeHtml(d.id)}"
              data-dompet-id="${escapeHtml(d.id)}"
              class="input amount-input onboard-amt"
              style="min-height:48px;font-size:20px;"
              inputmode="numeric"
              autocomplete="off"
              placeholder="0"
            />
          </div>
        </div>
      `).join('')}
      <div id="onboarding-error" class="form-error hidden"></div>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary btn-block">Simpan saldo awal</button>
        <button type="button" class="btn btn-secondary btn-block" data-action="skip-onboarding">Mulai semua dari Rp0</button>
      </div>
    </form>
    `,
    { dismissible: false }
  );

  for (const inp of document.querySelectorAll('.onboard-amt')) {
    inp.addEventListener('input', () => {
      inp.value = formatNumberDots(inp.value);
    });
  }

  document.getElementById('form-onboarding').addEventListener('submit', async (e) => {
    e.preventDefault();
    const updatedDompets = state.dompet.map((d) => ({ ...d }));
    for (const inp of document.querySelectorAll('.onboard-amt')) {
      const domId = inp.dataset.dompetId;
      const val = inp.value.trim() === '' ? 0 : parseRupiahInput(inp.value);
      const target = updatedDompets.find((d) => d.id === domId);
      if (target) {
        const check = validateDompetInput(
          { nama: target.nama, tipe: target.tipe, saldo_awal: val },
          updatedDompets,
          state.transaksi,
          target.id
        );
        if (!check.ok) {
          const errEl = document.getElementById('onboarding-error');
          errEl.textContent = check.error;
          errEl.classList.remove('hidden');
          return;
        }
        target.saldo_awal = val;
      }
    }
    const nextPengaturan = {
      ...state.pengaturan,
      saldo_awal_diset: true,
      updated_at: toLocalIsoString()
    };
    await saveMultipleDompetAndPengaturan(updatedDompets, nextPengaturan);
    state.dompet = updatedDompets;
    state.pengaturan = nextPengaturan;
    closeModal();
    renderCurrentTab();
    showToast('Saldo awal tersimpan.', 'success');
  });
}

function openEditDompetModal(dompetId) {
  const dom = state.dompet.find((d) => d.id === dompetId);
  if (!dom) return;
  state.modal = { type: 'edit_dompet', dompetId };

  openModal(`
    <div class="sheet-header">
      <h2 id="modal-title" class="sheet-title">Ubah sumber dana</h2>
      <button type="button" class="icon-btn" data-action="close-modal" aria-label="Tutup">✕</button>
    </div>
    <form id="form-edit-dompet" class="form-stack" novalidate>
      <div class="field">
        <label class="field-label" for="input-edit-dompet-nama">Nama sumber dana</label>
        <input type="text" id="input-edit-dompet-nama" class="input" maxlength="30" value="${escapeHtml(dom.nama)}" />
      </div>
      <div class="field">
        <label class="field-label" for="input-edit-dompet-tipe">Tipe</label>
        <select id="input-edit-dompet-tipe" class="input">
          ${DOMPET_TIPE_VALUES.map((t) => `<option value="${t}" ${dom.tipe === t ? 'selected' : ''}>${escapeHtml(DOMPET_TIPE_LABEL[t])}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label class="field-label" for="input-edit-dompet-sa">Saldo awal</label>
        <div class="amount-input-wrap">
          <span class="amount-prefix">Rp</span>
          <input
            type="text"
            id="input-edit-dompet-sa"
            class="input amount-input"
            style="min-height:48px;font-size:22px;"
            inputmode="numeric"
            autocomplete="off"
            value="${escapeHtml(formatNumberDots(dom.saldo_awal))}"
          />
        </div>
      </div>
      <div id="edit-dompet-error" class="form-error hidden"></div>
      <div class="form-actions-row">
        <button type="button" class="btn btn-secondary" data-action="close-modal">Batal</button>
        <button type="submit" class="btn btn-primary">Simpan</button>
      </div>
    </form>
  `);

  const saInput = document.getElementById('input-edit-dompet-sa');
  saInput.addEventListener('input', () => {
    saInput.value = formatNumberDots(saInput.value);
  });

  document.getElementById('form-edit-dompet').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nama = document.getElementById('input-edit-dompet-nama').value;
    const tipe = document.getElementById('input-edit-dompet-tipe').value;
    const rawSa = saInput.value.trim();
    const saldo_awal = rawSa === '' ? 0 : parseRupiahInput(rawSa);

    const check = validateDompetInput(
      { nama, tipe, saldo_awal },
      state.dompet,
      state.transaksi,
      dom.id
    );
    if (!check.ok) {
      const errEl = document.getElementById('edit-dompet-error');
      errEl.textContent = check.error;
      errEl.classList.remove('hidden');
      return;
    }

    const updated = {
      ...dom,
      nama: check.nama,
      tipe: check.tipe,
      saldo_awal: check.saldo_awal
    };
    await saveDompet(updated);
    state.dompet = state.dompet.map((d) => (d.id === updated.id ? updated : d));
    closeModal();
    renderCurrentTab();
    showToast('Sumber dana diperbarui.', 'success');
  });
}

function getTxFormCategories(jenis, editingTx) {
  return state.kategori.filter((k) => {
    if (k.jenis !== jenis) return false;
    if (k.aktif) return true;
    return editingTx && editingTx.jenis === jenis && editingTx.id_kategori === k.id;
  });
}

function getTxFormWallets(editingTx, field = 'id_dompet') {
  return state.dompet.filter((d) => {
    if (d.aktif) return true;
    return editingTx && editingTx[field] === d.id;
  });
}

function openTransactionModal({ mode = 'create', initialJenis = 'pengeluaran', tx = null } = {}) {
  const isEdit = mode === 'edit' && Boolean(tx);
  const jenis = isEdit ? tx.jenis : initialJenis;
  const metode = isEdit ? (tx.metode || 'tunai') : 'tunai';

  const availableKat = jenis === 'pemasukan' || jenis === 'pengeluaran'
    ? getTxFormCategories(jenis, isEdit ? tx : null)
    : [];
  const defaultKatId = isEdit && tx.id_kategori
    ? tx.id_kategori
    : (availableKat[0] ? availableKat[0].id : null);

  const defaultDompetId = isEdit && tx.id_dompet
    ? tx.id_dompet
    : getDefaultActiveDompetId();

  const otherWallet = state.dompet.find((d) => d.aktif && d.id !== defaultDompetId);
  const defaultTujuanId = isEdit && tx.id_dompet_tujuan
    ? tx.id_dompet_tujuan
    : (otherWallet ? otherWallet.id : null);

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
      id_dompet: defaultDompetId,
      id_dompet_tujuan: defaultTujuanId,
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
  const baseTotals = calculateTotals(state.dompet, baseList);

  const showMetode = d.jenis === 'pengeluaran';
  const showKategori = d.jenis === 'pemasukan' || d.jenis === 'pengeluaran';
  const showWallet = usesWallet(d.jenis, d.metode);
  const showTujuan = d.jenis === 'transfer';
  const showPihak = isDebtRelevant(d.jenis, d.metode);

  const availableKat = showKategori ? getTxFormCategories(d.jenis, m.editingTx) : [];
  const availableDompet = showWallet ? getTxFormWallets(m.editingTx, 'id_dompet') : [];
  const availableTujuan = showTujuan
    ? getTxFormWallets(m.editingTx, 'id_dompet_tujuan').filter((w) => w.id !== d.id_dompet)
    : [];
  const knownParties = getKnownParties(state.transaksi);

  const selectedWalletSaldo = d.id_dompet ? (baseTotals.saldoPerDompet.get(d.id_dompet) ?? 0) : 0;
  const selectedWalletObj = state.dompet.find((w) => w.id === d.id_dompet);
  const maxPayDebt = Math.max(0, Math.min(baseTotals.sisaUtang, selectedWalletSaldo));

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
      <div class="segmented compact" role="tablist" aria-label="Jenis transaksi">
        <button type="button" class="seg-btn ${d.jenis === 'pengeluaran' ? 'active pengeluaran' : ''}" data-action="tx-set-jenis" data-jenis="pengeluaran">Keluar</button>
        <button type="button" class="seg-btn ${d.jenis === 'pemasukan' ? 'active pemasukan' : ''}" data-action="tx-set-jenis" data-jenis="pemasukan">Masuk</button>
        <button type="button" class="seg-btn ${d.jenis === 'pinjaman' ? 'active pinjaman' : ''}" data-action="tx-set-jenis" data-jenis="pinjaman">Pinjam</button>
        <button type="button" class="seg-btn ${d.jenis === 'bayar_utang' ? 'active bayar_utang' : ''}" data-action="tx-set-jenis" data-jenis="bayar_utang">Bayar</button>
        <button type="button" class="seg-btn ${d.jenis === 'transfer' ? 'active transfer' : ''}" data-action="tx-set-jenis" data-jenis="transfer">Pindah</button>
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
          <p class="form-hint">Sisa utang: ${formatRupiah(baseTotals.sisaUtang)} · Saldo ${escapeHtml(selectedWalletObj?.nama || 'dompet')}: ${formatRupiah(selectedWalletSaldo)}</p>
        ` : ''}
      </div>

      ${showMetode ? `
        <div class="field">
          <span class="field-label">Metode bayar</span>
          <div class="segmented">
            <button type="button" class="seg-btn ${d.metode === 'tunai' ? 'active' : ''}" data-action="tx-set-metode" data-metode="tunai">Langsung (Cash/Bank)</button>
            <button type="button" class="seg-btn ${d.metode === 'utang' ? 'active pinjaman' : ''}" data-action="tx-set-metode" data-metode="utang">Utang (Paylater/dll.)</button>
          </div>
        </div>
      ` : ''}

      ${showWallet ? `
        <div class="field">
          <span class="field-label">${d.jenis === 'transfer' ? 'Dari sumber dana' : d.jenis === 'pemasukan' || d.jenis === 'pinjaman' ? 'Masuk ke sumber dana' : 'Ambil dari sumber dana'}</span>
          <div class="chip-grid">
            ${availableDompet.map((w) => {
              const bal = baseTotals.saldoPerDompet.get(w.id) ?? 0;
              return `
                <button type="button" class="chip ${d.id_dompet === w.id ? 'selected' : ''}" data-action="tx-set-dompet" data-dompet-id="${escapeHtml(w.id)}">
                  ${escapeHtml(w.nama)}<span class="chip-sub num">${formatRupiah(bal)}</span>
                </button>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      ${showTujuan ? `
        <div class="field">
          <span class="field-label">Ke sumber dana tujuan</span>
          ${availableTujuan.length > 0 ? `
            <div class="chip-grid">
              ${availableTujuan.map((w) => {
                const bal = baseTotals.saldoPerDompet.get(w.id) ?? 0;
                return `
                  <button type="button" class="chip amber ${d.id_dompet_tujuan === w.id ? 'selected' : ''}" data-action="tx-set-dompet-tujuan" data-dompet-id="${escapeHtml(w.id)}">
                    ${escapeHtml(w.nama)}<span class="chip-sub num">${formatRupiah(bal)}</span>
                  </button>
                `;
              }).join('')}
            </div>
          ` : `
            <p class="form-hint">Tambahkan minimal 2 sumber dana aktif di Pengaturan untuk memindahkan saldo.</p>
          `}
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
          placeholder="${d.jenis === 'transfer' ? 'Contoh: Tarik tunai di ATM' : 'Contoh: Nasi goreng depan kos'}"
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

  const metode = d.jenis === 'pengeluaran' ? d.metode : d.jenis === 'pemasukan' ? 'tunai' : null;
  const check = validateTransactionInput(
    {
      jenis: d.jenis,
      nominal: parseRupiahInput(d.nominalStr),
      metode,
      id_kategori: d.jenis === 'pemasukan' || d.jenis === 'pengeluaran' ? d.id_kategori : null,
      id_dompet: usesWallet(d.jenis, metode) ? d.id_dompet : null,
      id_dompet_tujuan: d.jenis === 'transfer' ? d.id_dompet_tujuan : null,
      pihak: isDebtRelevant(d.jenis, metode) ? d.pihak : null,
      tanggal: d.tanggal,
      catatan: d.catatan
    },
    {
      dompetList: state.dompet,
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

    // Simpan sumber dana terakhir dipakai agar input berikutnya makin cepat
    if (check.record.id_dompet && check.record.id_dompet !== state.pengaturan.dompet_terakhir) {
      const nextPeng = {
        ...state.pengaturan,
        dompet_terakhir: check.record.id_dompet,
        updated_at: toLocalIsoString()
      };
      await savePengaturan(nextPeng);
      state.pengaturan = nextPeng;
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
    dompetList: state.dompet,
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
      ${preview.migratedFromV1 ? `
        <div class="update-banner" style="margin-top:0;">
          <span>Cadangan versi 1 terdeteksi. Saldo & transaksi lama otomatis dipetakan ke <b>Tunai (Cash)</b>.</span>
        </div>
      ` : ''}
      <div class="preview-box">
        <div class="preview-row"><span>Tanggal ekspor</span><strong>${escapeHtml(formatTimestampLocal(preview.exportedAt))}</strong></div>
        <div class="preview-row"><span>Jumlah sumber dana</span><strong class="num">${preview.jumlahDompet}</strong></div>
        <div class="preview-row"><span>Jumlah transaksi</span><strong class="num">${preview.jumlahTransaksi}</strong></div>
        <div class="preview-row"><span>Jumlah kategori</span><strong class="num">${preview.jumlahKategori}</strong></div>
        <div class="preview-row"><span>Total saldo hasil hitung</span><strong class="num">${formatRupiah(preview.saldoAkhir)}</strong></div>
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
      dompet: state.dompet,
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

async function handleAddDompet(e) {
  e.preventDefault();
  const namaInput = document.getElementById('input-new-dompet-nama');
  const tipeInput = document.getElementById('input-new-dompet-tipe');
  const check = validateDompetInput(
    { nama: namaInput.value, tipe: tipeInput.value, saldo_awal: 0 },
    state.dompet,
    state.transaksi
  );
  if (!check.ok) {
    showToast(check.error, 'error');
    return;
  }
  const maxUrutan = state.dompet.reduce((max, d) => Math.max(max, d.urutan || 0), 0);
  const newDom = {
    id: generateId('dom'),
    nama: check.nama,
    tipe: check.tipe,
    saldo_awal: 0,
    aktif: true,
    urutan: maxUrutan + 1,
    bawaan: false
  };
  await saveDompet(newDom);
  state.dompet = [...state.dompet, newDom];
  renderCurrentTab();
  showToast('Sumber dana ditambahkan.', 'success');
}

async function handleToggleDompetAktif(dompetId) {
  const dom = state.dompet.find((d) => d.id === dompetId);
  if (!dom) return;

  const check = validateArchiveDompet(dompetId, state.dompet, state.transaksi);
  if (!check.ok) {
    showToast(check.error, 'error');
    return;
  }

  const updated = { ...dom, aktif: !dom.aktif };
  await saveDompet(updated);
  state.dompet = state.dompet.map((d) => (d.id === updated.id ? updated : d));
  renderCurrentTab();
  showToast(updated.aktif ? 'Sumber dana diaktifkan kembali.' : 'Sumber dana diarsipkan.', 'info');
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
    const check = validateKategoriInput(kat.nama, kat.jenis, state.kategori, kat.id);
    if (!check.ok) {
      showToast(check.error, 'error');
      return;
    }
  } else {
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
      saldo_awal_diset: true,
      updated_at: toLocalIsoString()
    };
    savePengaturan(nextPeng).then(() => {
      state.pengaturan = nextPeng;
      closeModal();
      renderCurrentTab();
      showToast('Saldo awal diset semua ke Rp0.', 'info');
    });
  } else if (action === 'open-add-tx') {
    openTransactionModal({ mode: 'create', initialJenis: 'pengeluaran' });
  } else if (action === 'open-pay-debt') {
    openTransactionModal({ mode: 'create', initialJenis: 'bayar_utang' });
  } else if (action === 'open-add-loan') {
    openTransactionModal({ mode: 'create', initialJenis: 'pinjaman' });
  } else if (action === 'open-transfer') {
    openTransactionModal({ mode: 'create', initialJenis: 'transfer' });
  } else if (action === 'edit-tx') {
    const tx = state.transaksi.find((t) => t.id === target.dataset.id);
    if (tx) openTransactionModal({ mode: 'edit', tx });
  } else if (action === 'filter-wallet-rekap') {
    state.rekapFilterDompetId = target.dataset.id;
    state.rekapFilterKatId = null;
    state.tab = 'rekap';
    renderCurrentTab();
    window.scrollTo({ top: 0, behavior: 'auto' });
  } else if (action === 'goto-rekap') {
    state.tab = 'rekap';
    renderCurrentTab();
  } else if (action === 'quick-export') {
    handleExport();
  } else if (action === 'trigger-import') {
    const fileInput = document.getElementById('input-import-file');
    if (fileInput) fileInput.click();
  } else if (action === 'edit-dompet') {
    openEditDompetModal(target.dataset.id);
  } else if (action === 'toggle-dompet-aktif') {
    handleToggleDompetAktif(target.dataset.id);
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
    const d = state.modal.draft;
    d.jenis = nextJenis;
    state.modal.error = '';

    if (nextJenis === 'pemasukan' || nextJenis === 'pengeluaran') {
      const avail = getTxFormCategories(nextJenis, state.modal.editingTx);
      const stillValid = avail.some((k) => k.id === d.id_kategori);
      if (!stillValid) {
        d.id_kategori = avail[0] ? avail[0].id : null;
      }
      if (nextJenis === 'pemasukan') {
        d.metode = 'tunai';
      }
    }
    if (!d.id_dompet) {
      d.id_dompet = getDefaultActiveDompetId();
    }
    if (nextJenis === 'transfer') {
      if (!d.id_dompet_tujuan || d.id_dompet_tujuan === d.id_dompet) {
        const other = getTxFormWallets(state.modal.editingTx, 'id_dompet_tujuan')
          .find((w) => w.id !== d.id_dompet);
        d.id_dompet_tujuan = other ? other.id : null;
      }
    }
    renderTransactionModal({ focusNominal: false });
  } else if (action === 'tx-set-metode') {
    if (!state.modal || state.modal.type !== 'tx') return;
    state.modal.draft.metode = target.dataset.metode;
    state.modal.error = '';
    renderTransactionModal({ focusNominal: false });
  } else if (action === 'tx-set-dompet') {
    if (!state.modal || state.modal.type !== 'tx') return;
    const d = state.modal.draft;
    d.id_dompet = target.dataset.dompetId;
    if (d.jenis === 'transfer' && d.id_dompet_tujuan === d.id_dompet) {
      const other = getTxFormWallets(state.modal.editingTx, 'id_dompet_tujuan')
        .find((w) => w.id !== d.id_dompet);
      d.id_dompet_tujuan = other ? other.id : null;
    }
    state.modal.error = '';
    renderTransactionModal({ focusNominal: false });
  } else if (action === 'tx-set-dompet-tujuan') {
    if (!state.modal || state.modal.type !== 'tx') return;
    state.modal.draft.id_dompet_tujuan = target.dataset.dompetId;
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
      dompetList: state.dompet,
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
        state.dompet = fresh.dompet;
        state.kategori = fresh.kategori;
        state.transaksi = fresh.transaksi;
        state.rekapFilterKatId = null;
        state.rekapFilterDompetId = null;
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
      // Tetap berjalan normal tanpa SW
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
    state.dompet = data.dompet;
    state.kategori = data.kategori;
    state.transaksi = data.transaksi;

    renderCurrentTab();

    if (!state.pengaturan.saldo_awal_diset) {
      openOnboardingModal();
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
