import { DEBT_DIRECTIONS, DEBT_STATUSES, SUPPORTED_CURRENCY_CODES } from '../config/constants.js';
import { roundMoney } from './finance.js';

function getDecimalsForCurrency(currencyCode, knownCurrencies = []) {
  const code = String(currencyCode || '').toUpperCase();
  const found = knownCurrencies.find((c) => typeof c === 'object' && c && String(c.code).toUpperCase() === code);
  if (found && Number.isInteger(found.decimals)) return found.decimals;
  return code === 'SYP' ? 0 : 2;
}

function addExact(a, b, decimals = 2) {
  const safeDec = Number.isInteger(decimals) && decimals >= 0 && decimals <= 4 ? decimals : 2;
  const factor = 10 ** safeDec;
  const intA = Math.round((Number(a) || 0) * factor);
  const intB = Math.round((Number(b) || 0) * factor);
  return (intA + intB) / factor;
}

export function getDebtDirectionLabel(direction) {
  return direction === DEBT_DIRECTIONS.OWED_TO_ME ? 'دين لي' : 'دين عليّ';
}

export function getDebtStatusLabel(status) {
  if (status === DEBT_STATUSES.PAID) return 'مسدد بالكامل';
  if (status === DEBT_STATUSES.PARTIAL) return 'مسدد جزئياً';
  return 'غير مسدد';
}

export function getDebtPaidAmount(debt, knownCurrencies = [], { excludePaymentId = null } = {}) {
  if (!debt || !Array.isArray(debt.payments)) return 0;
  const dec = getDecimalsForCurrency(debt.currency, knownCurrencies);
  let sum = 0;
  for (const p of debt.payments) {
    if (excludePaymentId && p.id === excludePaymentId) continue;
    sum = addExact(sum, Number(p.amount) || 0, dec);
  }
  return roundMoney(sum, dec);
}

export function getDebtRemainingAmount(debt, knownCurrencies = []) {
  if (!debt) return 0;
  const dec = getDecimalsForCurrency(debt.currency, knownCurrencies);
  const original = roundMoney(Number(debt.amount) || 0, dec);
  const paid = getDebtPaidAmount(debt, knownCurrencies);
  return roundMoney(Math.max(0, addExact(original, -paid, dec)), dec);
}

export function getDebtStatus(debt, knownCurrencies = []) {
  const paid = getDebtPaidAmount(debt, knownCurrencies);
  const remaining = getDebtRemainingAmount(debt, knownCurrencies);
  if (remaining <= 0 && paid > 0) return DEBT_STATUSES.PAID;
  if (paid > 0 && remaining > 0) return DEBT_STATUSES.PARTIAL;
  return DEBT_STATUSES.UNPAID;
}

export function enrichDebt(debt, knownCurrencies = []) {
  const dec = getDecimalsForCurrency(debt.currency, knownCurrencies);
  const originalAmount = roundMoney(Number(debt.amount) || 0, dec);
  const paidAmount = getDebtPaidAmount(debt, knownCurrencies);
  const remainingAmount = getDebtRemainingAmount(debt, knownCurrencies);
  const status = getDebtStatus(debt, knownCurrencies);
  const percentPaid = originalAmount > 0 ? Math.min(100, Math.round((paidAmount / originalAmount) * 1000) / 10) : 0;

  return {
    ...debt,
    originalAmount,
    paidAmount,
    remainingAmount,
    status,
    statusLabel: getDebtStatusLabel(status),
    directionLabel: getDebtDirectionLabel(debt.direction),
    percentPaid
  };
}

function emptyDebtBucket(currency) {
  return {
    currency,
    oweOriginal: 0,
    owePaid: 0,
    oweRemaining: 0,
    oweCount: 0,
    oweActiveCount: 0,
    owedOriginal: 0,
    owedPaid: 0,
    owedRemaining: 0,
    owedCount: 0,
    owedActiveCount: 0
  };
}

/**
 * Strictly separates debts by currency (SYP vs USD, never summed together)
 * and by direction (owe vs owed_to_me).
 */
export function aggregateDebtsByCurrency(debts = [], knownCurrencies = []) {
  const map = new Map();

  const ensure = (code) => {
    const up = String(code || '').toUpperCase();
    if (!up) return null;
    if (!map.has(up)) map.set(up, emptyDebtBucket(up));
    return map.get(up);
  };

  for (const code of SUPPORTED_CURRENCY_CODES) {
    ensure(code);
  }

  for (const debt of debts) {
    if (!debt) continue;
    const bucket = ensure(debt.currency);
    if (!bucket) continue;
    const dec = getDecimalsForCurrency(bucket.currency, knownCurrencies);
    const original = roundMoney(Number(debt.amount) || 0, dec);
    const paid = getDebtPaidAmount(debt, knownCurrencies);
    const remaining = getDebtRemainingAmount(debt, knownCurrencies);
    const isActive = remaining > 0;

    if (debt.direction === DEBT_DIRECTIONS.OWED_TO_ME) {
      bucket.owedOriginal = addExact(bucket.owedOriginal, original, dec);
      bucket.owedPaid = addExact(bucket.owedPaid, paid, dec);
      bucket.owedRemaining = addExact(bucket.owedRemaining, remaining, dec);
      bucket.owedCount += 1;
      if (isActive) bucket.owedActiveCount += 1;
    } else {
      bucket.oweOriginal = addExact(bucket.oweOriginal, original, dec);
      bucket.owePaid = addExact(bucket.owePaid, paid, dec);
      bucket.oweRemaining = addExact(bucket.oweRemaining, remaining, dec);
      bucket.oweCount += 1;
      if (isActive) bucket.oweActiveCount += 1;
    }
  }

  const result = {};
  for (const [code, bucket] of map.entries()) {
    const dec = getDecimalsForCurrency(code, knownCurrencies);
    bucket.oweOriginal = roundMoney(bucket.oweOriginal, dec);
    bucket.owePaid = roundMoney(bucket.owePaid, dec);
    bucket.oweRemaining = roundMoney(bucket.oweRemaining, dec);
    bucket.owedOriginal = roundMoney(bucket.owedOriginal, dec);
    bucket.owedPaid = roundMoney(bucket.owedPaid, dec);
    bucket.owedRemaining = roundMoney(bucket.owedRemaining, dec);
    result[code] = bucket;
  }
  return result;
}

/**
 * Summarizes remaining debts per person, keeping SYP and USD strictly separate.
 */
export function summarizeDebtsByPerson(debts = [], knownCurrencies = []) {
  const people = new Map();

  for (const d of debts) {
    const enriched = enrichDebt(d, knownCurrencies);
    if (enriched.remainingAmount <= 0) continue;
    const key = `${enriched.personName.trim().toLowerCase()}|${enriched.direction}|${enriched.currency}`;
    if (!people.has(key)) {
      people.set(key, {
        personName: enriched.personName.trim(),
        direction: enriched.direction,
        currency: enriched.currency,
        remainingAmount: 0,
        count: 0
      });
    }
    const entry = people.get(key);
    const dec = getDecimalsForCurrency(enriched.currency, knownCurrencies);
    entry.remainingAmount = addExact(entry.remainingAmount, enriched.remainingAmount, dec);
    entry.count += 1;
  }

  return Array.from(people.values()).sort((a, b) => b.remainingAmount - a.remainingAmount);
}

export function isDebtOverdue(debt, todayISO, knownCurrencies = []) {
  if (!debt?.dueDate || !todayISO) return false;
  const remaining = getDebtRemainingAmount(debt, knownCurrencies);
  return remaining > 0 && debt.dueDate < todayISO;
}
