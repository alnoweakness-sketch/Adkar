import {
  BASE_SAVINGS_CURRENCY,
  DEBT_DIRECTIONS,
  DEFAULT_MONTHLY_SAVINGS_GOAL,
  SAVING_DIRECTIONS,
  SUPPORTED_CURRENCY_CODES,
  TRANSACTION_STATUSES
} from '../config/constants.js';
import { getMonthBounds, getRecentMonthKeys } from './format.js';

export function normalizeTransactionStatus(tx) {
  return tx?.status === TRANSACTION_STATUSES.PLANNED
    ? TRANSACTION_STATUSES.PLANNED
    : TRANSACTION_STATUSES.EXECUTED;
}

export function isExecuted(tx) {
  return normalizeTransactionStatus(tx) === TRANSACTION_STATUSES.EXECUTED;
}

function getOpeningBalanceFor(state, code, dec) {
  const list = Array.isArray(state?.opening_balances) ? state.opening_balances : [];
  let total = 0;
  for (const ob of list) {
    if (ob && String(ob.currency || '').toUpperCase() === code && ob.active !== false) {
      total = addExact(total, ob.amount, dec);
    }
  }
  return roundMoney(total, dec);
}

/**
 * Carried (closed-month) savings per currency.
 * Only ACTIVE closures count. Each closed month contributes exactly once
 * (keyed by month). This is the sole savings component of net worth:
 * in-month savings entries are goal progress only and never cash.
 */
export function getCarriedSavingsByCurrency(state, knownCurrencies = []) {
  const currencies = knownCurrencies.length > 0 ? knownCurrencies : (state?.currencies || []);
  const decimalsMap = buildDecimalsMap(currencies);
  const closures = state?.month_closures && typeof state.month_closures === 'object'
    ? Object.values(state.month_closures)
    : [];
  const result = {};
  for (const closure of closures) {
    if (!closure || closure.status !== 'closed') continue;
    const carried = closure.carriedByCurrency && typeof closure.carriedByCurrency === 'object'
      ? closure.carriedByCurrency
      : {};
    for (const [rawCode, rawAmount] of Object.entries(carried)) {
      const code = String(rawCode || '').toUpperCase();
      if (!code) continue;
      const dec = getDecimalsFor(code, decimalsMap);
      result[code] = addExact(result[code] || 0, rawAmount, dec);
    }
  }
  for (const code of Object.keys(result)) {
    result[code] = roundMoney(result[code], getDecimalsFor(code, decimalsMap));
  }
  return result;
}

function getDecimalsFor(currencyCode, decimalsMap) {
  const code = String(currencyCode || '').toUpperCase();
  if (decimalsMap && decimalsMap.has(code)) {
    return decimalsMap.get(code);
  }
  return code === 'SYP' ? 0 : 2;
}

function buildDecimalsMap(knownCurrencies = []) {
  const map = new Map();
  for (const c of knownCurrencies) {
    if (typeof c === 'object' && c && c.code && Number.isInteger(c.decimals)) {
      map.set(String(c.code).toUpperCase(), c.decimals);
    }
  }
  return map;
}

export function roundMoney(value, decimals = 4) {
  const safeDec = Number.isInteger(decimals) && decimals >= 0 && decimals <= 4 ? decimals : 4;
  const factor = 10 ** safeDec;
  const num = Number(value) || 0;
  return Math.round((num + Number.EPSILON * Math.sign(num || 1)) * factor) / factor;
}

function addExact(a, b, decimals = 4) {
  const safeDec = Number.isInteger(decimals) && decimals >= 0 && decimals <= 4 ? decimals : 4;
  const factor = 10 ** safeDec;
  const intA = Math.round((Number(a) || 0) * factor);
  const intB = Math.round((Number(b) || 0) * factor);
  return (intA + intB) / factor;
}

export function normalizeSavingDirection(entry) {
  return entry?.direction === SAVING_DIRECTIONS.WITHDRAW
    ? SAVING_DIRECTIONS.WITHDRAW
    : SAVING_DIRECTIONS.DEPOSIT;
}

function emptyCurrencyBucket(currency) {
  return {
    currency,
    income: 0,
    expenses: 0,
    savingsDeposits: 0,
    savingsWithdrawals: 0,
    savings: 0,
    netFlow: 0,
    remainingAfterSavings: 0,
    incomeCount: 0,
    expenseCount: 0,
    savingsCount: 0
  };
}

function finalizeBucket(bucket, decimals = 4) {
  bucket.income = roundMoney(bucket.income, decimals);
  bucket.expenses = roundMoney(bucket.expenses, decimals);
  bucket.savingsDeposits = roundMoney(bucket.savingsDeposits, decimals);
  bucket.savingsWithdrawals = roundMoney(bucket.savingsWithdrawals, decimals);
  bucket.savings = addExact(bucket.savingsDeposits, -bucket.savingsWithdrawals, decimals);
  // Savings are part of net worth but do not reduce operational cash.
  bucket.netFlow = addExact(bucket.income, -bucket.expenses, decimals);
  bucket.remainingAfterSavings = bucket.netFlow;
  return bucket;
}

export function isDateInMonth(dateStr, monthKey) {
  if (typeof dateStr !== 'string' || !monthKey) return false;
  const { start, end } = getMonthBounds(monthKey);
  return dateStr >= start && dateStr <= end;
}

export function getUsedCurrencyCodes(transactions = [], savingsEntries = [], { monthKey = null } = {}) {
  const used = new Set();
  for (const tx of transactions) {
    if (monthKey && !isDateInMonth(tx.date, monthKey)) continue;
    if (tx?.currency) used.add(String(tx.currency).toUpperCase());
  }
  for (const sv of savingsEntries) {
    if (monthKey && !isDateInMonth(sv.date, monthKey)) continue;
    if (sv?.currency) used.add(String(sv.currency).toUpperCase());
  }
  return Array.from(used);
}

/**
 * Operational monthly/period aggregation:
 * - income & expenses come strictly from operational transactions.
 * - savings = net savings allocated (deposits - withdrawals), never counted as expense/income.
 * - debts are never included here.
 */
export function aggregateByCurrency(transactions = [], savingsEntries = [], { monthKey = null, knownCurrencies = [] } = {}) {
  const buckets = new Map();
  const decimalsMap = buildDecimalsMap(knownCurrencies);

  const ensure = (code) => {
    const normalized = String(code || '').toUpperCase();
    if (!normalized) return null;
    if (!buckets.has(normalized)) {
      buckets.set(normalized, emptyCurrencyBucket(normalized));
    }
    return buckets.get(normalized);
  };

  for (const c of knownCurrencies) {
    const code = typeof c === 'string' ? c : c?.code;
    if (code) ensure(code);
  }

  for (const tx of transactions) {
    if (!isExecuted(tx)) continue;
    if (monthKey && !isDateInMonth(tx.date, monthKey)) continue;
    const bucket = ensure(tx.currency);
    if (!bucket) continue;
    const dec = getDecimalsFor(bucket.currency, decimalsMap);
    if (tx.type === 'income') {
      bucket.income = addExact(bucket.income, tx.amount, dec);
      bucket.incomeCount += 1;
    } else if (tx.type === 'expense') {
      bucket.expenses = addExact(bucket.expenses, tx.amount, dec);
      bucket.expenseCount += 1;
    }
  }

  for (const sv of savingsEntries) {
    if (monthKey && !isDateInMonth(sv.date, monthKey)) continue;
    const bucket = ensure(sv.currency);
    if (!bucket) continue;
    const dec = getDecimalsFor(bucket.currency, decimalsMap);
    const dir = normalizeSavingDirection(sv);
    if (dir === SAVING_DIRECTIONS.WITHDRAW) {
      bucket.savingsWithdrawals = addExact(bucket.savingsWithdrawals, sv.amount, dec);
    } else {
      bucket.savingsDeposits = addExact(bucket.savingsDeposits, sv.amount, dec);
    }
    bucket.savingsCount += 1;
  }

  const result = {};
  for (const [code, bucket] of buckets.entries()) {
    result[code] = finalizeBucket(bucket, getDecimalsFor(code, decimalsMap));
  }
  return result;
}

/**
 * Unified single-source-of-truth balance sheet & net financial position per currency.
 *
 * Rules:
 * - Income:               +availableBalance
 * - Expense:              -availableBalance
 * - Savings entries:      goal progress only; no cash or asset impact
 * - Debt I owe (new cash):-nothing on income; +availableBalance, +debtsOwe
 * - Debt I owe (old):     +debtsOwe only (availableBalance unchanged)
 * - Debt I owe payment:   -availableBalance, -debtsOwe (not counted as expense)
 * - Debt to me (new cash):+nothing on expense; -availableBalance, +debtsOwedToMe
 * - Debt to me (old):     +debtsOwedToMe only (availableBalance unchanged)
 * - Debt to me payment:   +availableBalance, -debtsOwedToMe (not counted as income)
 *
 * totalFunds           = availableBalance
 * netFinancialPosition = availableBalance + debtsOwedToMe - debtsOwe
 *
 * v5: availableBalance also includes opening_balances (never income).
 * Planned transactions are excluded. Carried savings are NOT part of
 * availableBalance; they enter only the USD net-worth valuation.
 * Optional asOfDate (YYYY-MM-DD): only cash effects on/before that date
 * count (opening balances count when their date <= asOfDate); debt
 * remaining is computed from payments on/before asOfDate.
 */
export function calculateFinancialPosition(state, currency, knownCurrencies = [], { asOfDate = null } = {}) {
  const currencies = knownCurrencies.length > 0 ? knownCurrencies : (state?.currencies || []);
  const decimalsMap = buildDecimalsMap(currencies);
  const code = String(currency || BASE_SAVINGS_CURRENCY).toUpperCase();
  const dec = getDecimalsFor(code, decimalsMap);
  const withinAsOf = (dateStr) => !asOfDate || (typeof dateStr === 'string' && dateStr <= asOfDate);

  let totalIncome = 0;
  let totalExpenses = 0;
  let totalSavingsDeposits = 0;
  let totalSavingsWithdrawals = 0;
  let debtCashIn = 0;   // borrowing with affectsBalance === true
  let debtCashOut = 0;  // lending with affectsBalance === true
  let debtRepaidOut = 0;     // payments made on debts I owe
  let debtRecoveredIn = 0;   // payments received on debts owed to me
  let debtsOwe = 0;
  let debtsOwedToMe = 0;
  let conversionSourceOut = 0;
  let conversionTargetIn = 0;

  for (const tx of state?.transactions || []) {
    if (String(tx?.currency || '').toUpperCase() !== code) continue;
    if (!isExecuted(tx)) continue;
    if (!withinAsOf(tx.date)) continue;
    if (tx.type === 'income') {
      totalIncome = addExact(totalIncome, tx.amount, dec);
    } else if (tx.type === 'expense') {
      totalExpenses = addExact(totalExpenses, tx.amount, dec);
    }
  }

  for (const sv of state?.savings_entries || []) {
    if (String(sv?.currency || '').toUpperCase() !== code) continue;
    if (asOfDate && !withinAsOf(sv.date)) continue;
    if (normalizeSavingDirection(sv) === SAVING_DIRECTIONS.WITHDRAW) {
      totalSavingsWithdrawals = addExact(totalSavingsWithdrawals, sv.amount, dec);
    } else {
      totalSavingsDeposits = addExact(totalSavingsDeposits, sv.amount, dec);
    }
  }

  for (const conversion of state?.currency_conversions || []) {
    if (!withinAsOf(conversion?.date)) continue;
    if (String(conversion?.fromCurrency || '').toUpperCase() === code) {
      conversionSourceOut = addExact(conversionSourceOut, conversion.fromAmount, dec);
    }
    if (String(conversion?.toCurrency || '').toUpperCase() === code) {
      conversionTargetIn = addExact(conversionTargetIn, conversion.toAmount, dec);
    }
  }

  for (const d of state?.debts || []) {
    if (!d || String(d.currency || '').toUpperCase() !== code) continue;
    if (asOfDate && typeof d.date === 'string' && d.date > asOfDate) continue;
    const original = roundMoney(Number(d.amount) || 0, dec);
    const affectsCash = d.affectsBalance === true;
    const isOwedToMe = d.direction === DEBT_DIRECTIONS.OWED_TO_ME;

    let paidTotal = 0;
    let paidAffectingCash = 0;
    for (const p of Array.isArray(d.payments) ? d.payments : []) {
      if (asOfDate && typeof p.date === 'string' && p.date > asOfDate) continue;
      const pAmt = roundMoney(Number(p.amount) || 0, dec);
      paidTotal = addExact(paidTotal, pAmt, dec);
      if (p.affectsBalance !== false) {
        paidAffectingCash = addExact(paidAffectingCash, pAmt, dec);
      }
    }

    const remaining = roundMoney(Math.max(0, addExact(original, -paidTotal, dec)), dec);

    if (isOwedToMe) {
      debtsOwedToMe = addExact(debtsOwedToMe, remaining, dec);
      if (affectsCash) debtCashOut = addExact(debtCashOut, original, dec);
      debtRecoveredIn = addExact(debtRecoveredIn, paidAffectingCash, dec);
    } else {
      debtsOwe = addExact(debtsOwe, remaining, dec);
      if (affectsCash) debtCashIn = addExact(debtCashIn, original, dec);
      debtRepaidOut = addExact(debtRepaidOut, paidAffectingCash, dec);
    }
  }

  let openingBalance = 0;
  for (const ob of Array.isArray(state?.opening_balances) ? state.opening_balances : []) {
    if (!ob || String(ob.currency || '').toUpperCase() !== code || ob.active === false) continue;
    if (asOfDate && typeof ob.date === 'string' && ob.date > asOfDate) continue;
    openingBalance = addExact(openingBalance, ob.amount, dec);
  }
  openingBalance = roundMoney(openingBalance, dec);

  let availableBalance = openingBalance;
  availableBalance = addExact(availableBalance, totalIncome, dec);
  availableBalance = addExact(availableBalance, -totalExpenses, dec);
  availableBalance = addExact(availableBalance, debtCashIn, dec);
  availableBalance = addExact(availableBalance, -debtCashOut, dec);
  availableBalance = addExact(availableBalance, -debtRepaidOut, dec);
  availableBalance = addExact(availableBalance, debtRecoveredIn, dec);
  availableBalance = addExact(availableBalance, -conversionSourceOut, dec);
  availableBalance = addExact(availableBalance, conversionTargetIn, dec);
  availableBalance = roundMoney(availableBalance, dec);

  const totalFunds = availableBalance;
  const netFinancialPosition = roundMoney(
    addExact(addExact(availableBalance, debtsOwedToMe, dec), -debtsOwe, dec),
    dec
  );

  return {
    currency: code,
    openingBalance,
    totalIncome: roundMoney(totalIncome, dec),
    totalExpenses: roundMoney(totalExpenses, dec),
    totalSavingsDeposits: roundMoney(totalSavingsDeposits, dec),
    totalSavingsWithdrawals: roundMoney(totalSavingsWithdrawals, dec),
    savingsBalance: 0,
    debtCashIn: roundMoney(debtCashIn, dec),
    debtCashOut: roundMoney(debtCashOut, dec),
    debtRepaidOut: roundMoney(debtRepaidOut, dec),
    debtRecoveredIn: roundMoney(debtRecoveredIn, dec),
    debtsOwe: roundMoney(debtsOwe, dec),
    debtsOwedToMe: roundMoney(debtsOwedToMe, dec),
    availableBalance,
    totalFunds,
    netFinancialPosition
  };
}

export function calculateAllFinancialPositions(state, currencyCodes = SUPPORTED_CURRENCY_CODES, options = {}) {
  const known = state?.currencies || [];
  const result = {};
  for (const code of currencyCodes) {
    result[code] = calculateFinancialPosition(state, code, known, options);
  }
  return result;
}

/**
 * Display-only unified net worth valuation in USD.
 * Never mutates stored balances or performs real currency conversions.
 *
 * netSyp = availableSYP + debtsOwedToMeSYP - debtsOweSYP
 * netUsd = availableUSD + debtsOwedToMeUSD - debtsOweUSD
 * netWorthUsd = netUsd + (netSyp / exchangeRateUsdToSyp)
 *
 * v5 net worth = available (converted) + carried closed-month savings
 * (converted at CURRENT rate for live valuation; historical reports keep
 * their frozen rate) + debtsOwedToMe - debtsOwe. Carried savings never
 * touch availableBalance, so there is no double-count and no subtraction.
 */
export function calculateUnifiedNetWorthUSD(state, exchangeRateOverride = undefined) {
  const positions = calculateAllFinancialPositions(state, SUPPORTED_CURRENCY_CODES);
  const sypPos = positions.SYP;
  const usdPos = positions.USD;
  const carriedByCurrency = getCarriedSavingsByCurrency(state, state?.currencies || []);
  const carriedSyp = roundMoney(carriedByCurrency.SYP || 0, 0);
  const carriedUsd = roundMoney(carriedByCurrency.USD || 0, 2);
  const rawRate = exchangeRateOverride !== undefined
    ? exchangeRateOverride
    : state?.settings?.exchangeRateUsdToSyp;
  const parsedRate = rawRate === null || rawRate === undefined || rawRate === '' ? NaN : Number(rawRate);
  const hasRate = Number.isFinite(parsedRate) && parsedRate > 0;

  if (!hasRate) {
    return {
      hasRate: false,
      exchangeRate: null,
      exchangeRateUpdatedAt: state?.settings?.exchangeRateUpdatedAt || null,
      sypPosition: sypPos,
      usdPosition: usdPos,
      netSyp: sypPos.netFinancialPosition,
      netUsd: usdPos.netFinancialPosition,
      carriedSyp,
      carriedUsd,
      netSypWithCarried: roundMoney(sypPos.netFinancialPosition + carriedSyp, 0),
      netUsdWithCarried: roundMoney(usdPos.netFinancialPosition + carriedUsd, 2),
      sypInUsd: null,
      netWorthUsd: null,
      availableUsdEquiv: null,
      debtsOwedToMeUsdEquiv: null,
      debtsOweUsdEquiv: null
    };
  }

  const netSypWithCarried = roundMoney(sypPos.netFinancialPosition + carriedSyp, 0);
  const netUsdWithCarried = roundMoney(usdPos.netFinancialPosition + carriedUsd, 2);
  const sypInUsdRaw = netSypWithCarried / parsedRate;
  return {
    hasRate: true,
    exchangeRate: parsedRate,
    exchangeRateUpdatedAt: state?.settings?.exchangeRateUpdatedAt || null,
    sypPosition: sypPos,
    usdPosition: usdPos,
    netSyp: netSypWithCarried,
    netUsd: netUsdWithCarried,
    carriedSyp,
    carriedUsd,
    netSypWithCarried,
    netUsdWithCarried,
    sypInUsd: roundMoney(sypInUsdRaw, 2),
    netWorthUsd: roundMoney(netUsdWithCarried + sypInUsdRaw, 2),
    availableUsdEquiv: roundMoney(usdPos.availableBalance + (sypPos.availableBalance / parsedRate), 2),
    debtsOwedToMeUsdEquiv: roundMoney(usdPos.debtsOwedToMe + (sypPos.debtsOwedToMe / parsedRate), 2),
    debtsOweUsdEquiv: roundMoney(usdPos.debtsOwe + (sypPos.debtsOwe / parsedRate), 2)
  };
}

export function calculateMonthlySavingsGoalProgress(
  savingsEntries = [],
  monthKey,
  goalAmount = DEFAULT_MONTHLY_SAVINGS_GOAL,
  goalCurrency = BASE_SAVINGS_CURRENCY,
  knownCurrencies = [],
  exchangeRateUsdToSyp = undefined
) {
  const decimalsMap = buildDecimalsMap(knownCurrencies);
  const currency = String(goalCurrency || BASE_SAVINGS_CURRENCY).toUpperCase();
  const dec = getDecimalsFor(currency, decimalsMap);
  const target = Number(goalAmount) > 0 ? roundMoney(goalAmount, dec) : DEFAULT_MONTHLY_SAVINGS_GOAL;
  const bounds = getMonthBounds(monthKey);
  const rawRate = exchangeRateUsdToSyp === undefined
    ? undefined
    : exchangeRateUsdToSyp;
  const parsedRate = rawRate === null || rawRate === undefined || rawRate === '' ? NaN : Number(rawRate);
  const hasRate = Number.isFinite(parsedRate) && parsedRate > 0;

  const toGoalCurrency = (amount, entryCurrency) => {
    const value = Number(amount) || 0;
    const code = String(entryCurrency || '').toUpperCase();
    if (code === currency) return value;
    if (!hasRate) return 0;
    if (currency === 'SYP' && code === 'USD') return value * parsedRate;
    if (currency === 'USD' && code === 'SYP') return value / parsedRate;
    return 0;
  };

  let deposits = 0;
  let withdrawals = 0;
  let entryCount = 0;

  for (const entry of savingsEntries) {
    const entryCurrency = String(entry.currency || '').toUpperCase();
    if (entry.date >= bounds.start && entry.date <= bounds.end) {
      const goalAmountForEntry = toGoalCurrency(entry.amount, entryCurrency);
      if (goalAmountForEntry === 0 && entryCurrency !== currency) continue;
      if (normalizeSavingDirection(entry) === SAVING_DIRECTIONS.WITHDRAW) {
        withdrawals = addExact(withdrawals, goalAmountForEntry, dec);
      } else {
        deposits = addExact(deposits, goalAmountForEntry, dec);
      }
      entryCount += 1;
    }
  }

  const savedAmount = roundMoney(addExact(deposits, -withdrawals, dec), dec);
  const rawPercentage = target > 0 ? (savedAmount / target) * 100 : 0;
  const percentage = Math.round(rawPercentage * 10) / 10;
  const progressBarPercent = Math.min(100, Math.max(0, percentage));
  const remaining = roundMoney(Math.max(0, addExact(target, -savedAmount, dec)), dec);
  const surplus = roundMoney(Math.max(0, addExact(savedAmount, -target, dec)), dec);
  const achieved = savedAmount >= target;

  return {
    monthKey,
    currency,
    target,
    deposits: roundMoney(deposits, dec),
    withdrawals: roundMoney(withdrawals, dec),
    savedAmount,
    remaining,
    surplus,
    percentage,
    progressBarPercent,
    achieved,
    entryCount,
    periodStart: bounds.start,
    periodEnd: bounds.end
  };
}

export function getExpenseBreakdownByCategory(transactions = [], currency, monthKey = null, knownCurrencies = []) {
  const decimalsMap = buildDecimalsMap(knownCurrencies);
  const targetCurrency = String(currency || '').toUpperCase();
  const dec = getDecimalsFor(targetCurrency, decimalsMap);
  const map = new Map();
  let total = 0;

  for (const tx of transactions) {
    if (!isExecuted(tx)) continue;
    if (tx.type !== 'expense') continue;
    if (String(tx.currency).toUpperCase() !== targetCurrency) continue;
    if (monthKey && !isDateInMonth(tx.date, monthKey)) continue;
    const cat = tx.category || 'بدون تصنيف';
    map.set(cat, addExact(map.get(cat) || 0, tx.amount, dec));
    total = addExact(total, tx.amount, dec);
  }

  return Array.from(map.entries())
    .map(([category, amount]) => ({
      category,
      amount,
      share: total > 0 ? Math.round((amount / total) * 1000) / 10 : 0
    }))
    .sort((a, b) => b.amount - a.amount);
}

export function buildMonthlySeries(transactions = [], savingsEntries = [], currency, endMonthKey, monthsCount = 6, knownCurrencies = []) {
  const targetCurrency = String(currency || '').toUpperCase();
  const months = getRecentMonthKeys(endMonthKey, monthsCount);
  return months.map((monthKey) => {
    const byCur = aggregateByCurrency(transactions, savingsEntries, { monthKey, knownCurrencies });
    const bucket = byCur[targetCurrency] || emptyCurrencyBucket(targetCurrency);
    return {
      monthKey,
      income: bucket.income,
      expenses: bucket.expenses,
      savings: bucket.savings,
      savingsDeposits: bucket.savingsDeposits,
      savingsWithdrawals: bucket.savingsWithdrawals,
      netFlow: bucket.netFlow,
      remainingAfterSavings: bucket.remainingAfterSavings
    };
  });
}

export function buildRecentActivity(transactions = [], savingsEntries = [], options = 8, debts = null) {
  const limit = typeof options === 'number' ? options : (options?.limit ?? 8);
  const monthKey = typeof options === 'object' ? (options?.monthKey || null) : null;
  const debtList = Array.isArray(debts) ? debts : (typeof options === 'object' && Array.isArray(options?.debts) ? options.debts : []);

  const combined = [
    ...transactions
      .filter((tx) => isExecuted(tx))
      .filter((tx) => (monthKey ? isDateInMonth(tx.date, monthKey) : true))
      .map((tx) => ({
        id: tx.id,
        recordKind: 'transaction',
        type: tx.type,
        amount: tx.amount,
        currency: tx.currency,
        date: tx.date,
        label: tx.type === 'income' ? (tx.source || 'بدون تصنيف') : (tx.category || 'بدون تصنيف'),
        note: tx.note || '',
        createdAt: tx.createdAt || tx.date
      })),
    ...savingsEntries
      .filter((sv) => (monthKey ? isDateInMonth(sv.date, monthKey) : true))
      .map((sv) => {
        const dir = normalizeSavingDirection(sv);
        return {
          id: sv.id,
          recordKind: 'saving',
          type: dir === SAVING_DIRECTIONS.WITHDRAW ? 'saving_withdraw' : 'saving',
          direction: dir,
          amount: sv.amount,
          currency: sv.currency,
          date: sv.date,
          label: dir === SAVING_DIRECTIONS.WITHDRAW ? 'سحب من الادخار' : 'إيداع في هدف الادخار',
          note: sv.note || '',
          createdAt: sv.createdAt || sv.date
        };
      }),
    ...debtList.flatMap((d) => {
      const items = [];
      if (!monthKey || isDateInMonth(d.date, monthKey)) {
        const isOwedToMe = d.direction === DEBT_DIRECTIONS.OWED_TO_ME;
        items.push({
          id: d.id,
          debtId: d.id,
          recordKind: 'debt',
          type: isOwedToMe ? 'debt_owed' : 'debt_owe',
          affectsBalance: d.affectsBalance === true,
          amount: d.amount,
          currency: d.currency,
          date: d.date,
          label: d.personName,
          note: d.note || (d.affectsBalance === true ? (isOwedToMe ? 'إقراض' : 'اقتراض') : 'دين قديم'),
          createdAt: d.createdAt || d.date
        });
      }
      for (const p of Array.isArray(d.payments) ? d.payments : []) {
        if (monthKey && !isDateInMonth(p.date, monthKey)) continue;
        const isOwedToMe = d.direction === DEBT_DIRECTIONS.OWED_TO_ME;
        items.push({
          id: p.id,
          debtId: d.id,
          recordKind: 'debt_payment',
          type: isOwedToMe ? 'debt_recover' : 'debt_repay',
          amount: p.amount,
          currency: d.currency,
          date: p.date,
          label: d.personName,
          note: p.note || (isOwedToMe ? 'استرداد دين' : 'سداد دين'),
          createdAt: p.createdAt || p.date
        });
      }
      return items;
    })
  ];

  return combined
    .sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return String(b.createdAt).localeCompare(String(a.createdAt));
    })
    .slice(0, limit);
}

export function buildMonthlyReportSnapshot(state, monthKey) {
  const currencies = state?.currencies || [];
  const exchangeRateRaw = Number(state?.settings?.exchangeRateUsdToSyp);
  const exchangeRateUsdToSyp = Number.isFinite(exchangeRateRaw) && exchangeRateRaw > 0 ? exchangeRateRaw : null;
  const byCurrency = aggregateByCurrency(state?.transactions || [], state?.savings_entries || [], {
    monthKey,
    knownCurrencies: currencies
  });
  const { end } = getMonthBounds(monthKey);
  const positionsByCurrency = calculateAllFinancialPositions(state, SUPPORTED_CURRENCY_CODES, { asOfDate: end });
  const goalProgress = calculateMonthlySavingsGoalProgress(
    state?.savings_entries || [],
    monthKey,
    state?.month_closures?.[monthKey]?.status === 'closed'
      ? state.month_closures[monthKey].goalAmount
      : (state?.savings_goals?.[monthKey]?.goalAmount ?? state?.settings?.monthlySavingsGoal ?? DEFAULT_MONTHLY_SAVINGS_GOAL),
    state?.settings?.baseCurrency ?? BASE_SAVINGS_CURRENCY,
    currencies,
    exchangeRateUsdToSyp
  );
  const currencyConversions = (state?.currency_conversions || [])
    .filter((conversion) => isDateInMonth(conversion.date, monthKey))
    .map((conversion) => ({ ...conversion }));

  const exchangeRateUpdatedAt = exchangeRateUsdToSyp ? (state?.settings?.exchangeRateUpdatedAt || null) : null;
  const monthEndState = {
    ...state,
    month_closures: Object.fromEntries(
      Object.entries(state?.month_closures || {}).filter(([key, closure]) => closure?.status === 'closed' && key <= monthKey)
    )
  };
  const unifiedNetWorth = calculateUnifiedNetWorthUSD(monthEndState, exchangeRateUsdToSyp);

  return {
    id: monthKey,
    month: monthKey,
    byCurrency,
    positionsByCurrency,
    exchangeRateUsdToSyp,
    exchangeRateUpdatedAt,
    unifiedNetWorth,
    currencyConversions,
    savingsGoal: goalProgress.target,
    goalProgress,
    generatedAt: new Date().toISOString()
  };
}
