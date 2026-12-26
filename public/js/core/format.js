export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function getTodayISO(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function getCurrentMonthKey(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
}

export function getMonthBounds(monthKey) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ''));
  if (!match) {
    throw new Error('صيغة الشهر غير صالحة');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    throw new Error('رقم الشهر غير صالح');
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    year,
    month,
    start: `${year}-${pad2(month)}-01`,
    end: `${year}-${pad2(month)}-${pad2(lastDay)}`,
    days: lastDay
  };
}

export function shiftMonthKey(monthKey, delta) {
  const { year, month } = getMonthBounds(monthKey);
  const total = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return `${nextYear}-${pad2(nextMonth)}`;
}

export function getRecentMonthKeys(endMonthKey, count = 6) {
  const list = [];
  for (let i = count - 1; i >= 0; i--) {
    list.push(shiftMonthKey(endMonthKey, -i));
  }
  return list;
}

/**
 * Formats YYYY-MM strictly as numeric MM/YYYY (e.g. "2026-12" -> "12/2026")
 */
export function formatMonthLabel(monthKey) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ''));
  if (!match) return String(monthKey || '');
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return String(monthKey || '');
  return `${pad2(month)}/${year}`;
}

export function formatShortMonthLabel(monthKey) {
  return formatMonthLabel(monthKey);
}

/**
 * Formats YYYY-MM-DD (or ISO timestamp prefix) strictly as numeric DD/MM/YYYY (e.g. "2026-12-26" -> "26/12/2026")
 */
export function formatDateArabic(dateStr) {
  const raw = String(dateStr || '').trim();
  const isoDate = raw.slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return raw;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return raw;
  return `${pad2(day)}/${pad2(month)}/${year}`;
}

export function formatDateNumeric(dateStr) {
  return formatDateArabic(dateStr);
}

export function getCurrencyMeta(currencyCode, currencies = []) {
  const upper = String(currencyCode || 'SYP').trim().toUpperCase();
  const found = currencies.find((c) => String(c.code).toUpperCase() === upper);
  if (found) return found;
  if (upper === 'SYP') return { code: 'SYP', name: 'ليرة سورية', symbol: 'ل.س', decimals: 0 };
  if (upper === 'USD') return { code: 'USD', name: 'دولار أمريكي', symbol: '$', decimals: 2 };
  return {
    code: upper,
    name: upper,
    symbol: upper,
    decimals: 2
  };
}

export function formatNumber(amount, decimals = 0) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '0';
  const safeDecimals = Math.max(0, Math.min(4, Number(decimals) || 0));
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: safeDecimals,
    maximumFractionDigits: safeDecimals
  }).format(num);
}

export function formatMoney(amount, currencyCode, currencies = [], { signed = false } = {}) {
  const meta = getCurrencyMeta(currencyCode, currencies);
  const num = Number(amount);
  const safeNum = Number.isFinite(num) ? num : 0;
  const absFormatted = formatNumber(Math.abs(safeNum), meta.decimals);
  let sign = '';
  if (safeNum < 0) sign = '-';
  else if (signed && safeNum > 0) sign = '+';
  return `${sign}${absFormatted} ${meta.code}`;
}

export function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function generateId(prefix = 'rec') {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`;
}
