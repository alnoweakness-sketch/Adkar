import { APP_NAME, SCHEMA_VERSION } from '../config/constants.js';
import { getDebtDirectionLabel, getDebtPaidAmount, getDebtRemainingAmount, getDebtStatusLabel, getDebtStatus } from '../core/debts.js';
import { getTodayISO } from '../core/format.js';
import { sanitizeCSVCell, validateBackupPayload } from '../core/validation.js';

export function buildJSONBackupPayload(state) {
  return {
    app: APP_NAME,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    data: {
      settings: state.settings,
      currencies: state.currencies,
      categories: state.categories,
      income_sources: state.income_sources,
      transactions: state.transactions,
      savings_entries: state.savings_entries,
      currency_conversions: state.currency_conversions || [],
      debts: state.debts || [],
      opening_balances: state.opening_balances || [],
      month_closures: state.month_closures || {},
      savings_goals: state.savings_goals || {},
      audit_log: state.audit_log || [],
      sync_tombstones: state.sync_tombstones || [],
      monthly_reports: state.monthly_reports || {}
    }
  };
}

export function buildCSVContent(state) {
  const headers = ['النوع', 'التاريخ', 'المبلغ', 'العملة', 'المصدر / التصنيف / الشخص', 'ملاحظات', 'المعرّف'];
  const rows = [];

  for (const tx of state.transactions || []) {
    rows.push([
      tx.status === 'planned' ? (tx.type === 'income' ? 'دخل مخطط' : 'مصروف مخطط') : (tx.type === 'income' ? 'دخل' : 'مصروف'),
      tx.date,
      tx.amount,
      tx.currency,
      tx.type === 'income' ? tx.source : tx.category,
      tx.note || '',
      tx.id
    ]);
  }

  for (const ob of state.opening_balances || []) {
    if (ob.active === false) continue;
    rows.push(['رصيد افتتاحي', ob.date, ob.amount, ob.currency, 'رصيد افتتاحي', ob.note || '', ob.id]);
  }

  for (const sv of state.savings_entries || []) {
    const isWithdraw = sv.direction === 'withdraw';
    rows.push([
      isWithdraw ? 'سحب من الادخار' : 'إيداع في هدف الادخار',
      sv.date,
      sv.amount,
      sv.currency,
      'هدف الادخار',
      sv.note || '',
      sv.id
    ]);
  }

  for (const conversion of state.currency_conversions || []) {
    rows.push([
      'تحويل عملة فعلي',
      conversion.date,
      conversion.fromAmount,
      conversion.fromCurrency,
      `إلى ${conversion.toAmount} ${conversion.toCurrency}`,
      `${conversion.note || ''} · سعر الصرف: ${conversion.exchangeRate}`,
      conversion.id
    ]);
  }

  for (const d of state.debts || []) {
    const paid = getDebtPaidAmount(d, state.currencies);
    const remaining = getDebtRemainingAmount(d, state.currencies);
    const statusLabel = getDebtStatusLabel(getDebtStatus(d, state.currencies));
    const impactLabel = d.affectsBalance === true ? 'حركة نقدية' : 'دين قديم';
    rows.push([
      getDebtDirectionLabel(d.direction),
      d.date,
      d.amount,
      d.currency,
      d.personName,
      `${impactLabel} · ${statusLabel} (مسدد: ${paid}، متبقي: ${remaining})${d.note ? ` — ${d.note}` : ''}`,
      d.id
    ]);
  }

  rows.sort((a, b) => String(b[1]).localeCompare(String(a[1])));

  const lines = [headers, ...rows].map((row) => row.map(sanitizeCSVCell).join(','));
  // Prepend UTF-8 BOM so Excel renders Arabic text cleanly
  return '\uFEFF' + lines.join('\r\n');
}

function triggerDownload(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadJSONBackup(state) {
  const payload = buildJSONBackupPayload(state);
  const filename = `adkar-finance-backup-${getTodayISO()}.json`;
  triggerDownload(JSON.stringify(payload, null, 2), filename, 'application/json;charset=utf-8');
  return filename;
}

export function downloadLegacyBackup(legacyBackup) {
  const filename = `adkar-finance-legacy-currencies-${getTodayISO()}.json`;
  triggerDownload(JSON.stringify(legacyBackup, null, 2), filename, 'application/json;charset=utf-8');
  return filename;
}

export function downloadCSVExport(state) {
  const csv = buildCSVContent(state);
  const filename = `adkar-finance-records-${getTodayISO()}.csv`;
  triggerDownload(csv, filename, 'text/csv;charset=utf-8');
  return filename;
}

export async function parseAndValidateBackupFile(file) {
  if (!file) {
    return { valid: false, errors: ['لم يتم اختيار أي ملف'] };
  }
  const text = await file.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { valid: false, errors: ['صيغة الملف غير صالحة — تأكد من أنه ملف JSON سليم'] };
  }
  return validateBackupPayload(parsed);
}
