const MONTH_NAMES = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'
];

const DAY_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatLocalDate(dateObj) {
  return `${dateObj.getFullYear()}-${pad2(dateObj.getMonth() + 1)}-${pad2(dateObj.getDate())}`;
}

export function getTodayLocal() {
  return formatLocalDate(new Date());
}

export function isValidDateString(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return false;
  }
  const [y, m, d] = str.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(y, m - 1, d);
  return (
    check.getFullYear() === y &&
    check.getMonth() === m - 1 &&
    check.getDate() === d
  );
}

export function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function shiftDays(dateStr, days) {
  const dt = parseLocalDate(dateStr);
  dt.setDate(dt.getDate() + days);
  return formatLocalDate(dt);
}

/**
 * Batas minggu Senin (00:00) sampai Minggu (23:59) waktu lokal.
 */
export function getWeekBounds(dateStr) {
  const dt = parseLocalDate(dateStr);
  const jsDay = dt.getDay(); // 0 = Min, 1 = Sen, ...
  const diffToMonday = jsDay === 0 ? -6 : 1 - jsDay;
  const monday = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + diffToMonday);
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  return {
    start: formatLocalDate(monday),
    end: formatLocalDate(sunday)
  };
}

export function getMonthBounds(year, monthIndex) {
  const first = new Date(year, monthIndex, 1);
  const last = new Date(year, monthIndex + 1, 0);
  return {
    start: formatLocalDate(first),
    end: formatLocalDate(last)
  };
}

export function shiftMonth(year, monthIndex, delta) {
  const dt = new Date(year, monthIndex + delta, 1);
  return { year: dt.getFullYear(), monthIndex: dt.getMonth() };
}

export function formatDateShort(dateStr) {
  if (!isValidDateString(dateStr)) return dateStr || '-';
  const today = getTodayLocal();
  if (dateStr === today) return 'Hari ini';
  if (dateStr === shiftDays(today, -1)) return 'Kemarin';
  const dt = parseLocalDate(dateStr);
  return `${dt.getDate()} ${MONTH_SHORT[dt.getMonth()]}`;
}

export function formatDateFull(dateStr) {
  if (!isValidDateString(dateStr)) return dateStr || '-';
  const dt = parseLocalDate(dateStr);
  return `${DAY_SHORT[dt.getDay()]}, ${dt.getDate()} ${MONTH_SHORT[dt.getMonth()]} ${dt.getFullYear()}`;
}

export function formatMonthLabel(year, monthIndex) {
  return `${MONTH_NAMES[monthIndex]} ${year}`;
}

export function formatWeekLabel(start, end) {
  const s = parseLocalDate(start);
  const e = parseLocalDate(end);
  if (s.getFullYear() === e.getFullYear() && s.getMonth() === e.getMonth()) {
    return `${s.getDate()}–${e.getDate()} ${MONTH_SHORT[s.getMonth()]} ${s.getFullYear()}`;
  }
  if (s.getFullYear() === e.getFullYear()) {
    return `${s.getDate()} ${MONTH_SHORT[s.getMonth()]} – ${e.getDate()} ${MONTH_SHORT[e.getMonth()]} ${s.getFullYear()}`;
  }
  return `${s.getDate()} ${MONTH_SHORT[s.getMonth()]} ${s.getFullYear()} – ${e.getDate()} ${MONTH_SHORT[e.getMonth()]} ${e.getFullYear()}`;
}

export function toLocalIsoString(dateObj = new Date()) {
  const offsetMinutes = -dateObj.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absOffset = Math.abs(offsetMinutes);
  const oh = pad2(Math.floor(absOffset / 60));
  const om = pad2(absOffset % 60);
  return (
    `${dateObj.getFullYear()}-${pad2(dateObj.getMonth() + 1)}-${pad2(dateObj.getDate())}` +
    `T${pad2(dateObj.getHours())}:${pad2(dateObj.getMinutes())}:${pad2(dateObj.getSeconds())}${sign}${oh}:${om}`
  );
}

export function formatTimestampLocal(isoStr) {
  if (!isoStr) return 'Belum pernah';
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return 'Tidak valid';
  return `${dt.getDate()} ${MONTH_SHORT[dt.getMonth()]} ${dt.getFullYear()}, ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
}

export function daysSince(isoStr, nowMs = Date.now()) {
  if (!isoStr) return Infinity;
  const t = new Date(isoStr).getTime();
  if (Number.isNaN(t)) return Infinity;
  return Math.max(0, Math.floor((nowMs - t) / (1000 * 60 * 60 * 24)));
}
