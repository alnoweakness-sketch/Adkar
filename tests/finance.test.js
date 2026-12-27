import test from 'node:test';
import assert from 'node:assert/strict';

import {
  aggregateDebtsByCurrency,
  getDebtPaidAmount,
  getDebtRemainingAmount,
  getDebtStatus,
  summarizeDebtsByPerson
} from '../public/js/core/debts.js';
import {
  aggregateByCurrency,
  buildMonthlyReportSnapshot,
  buildMonthlySeries,
  buildRecentActivity,
  calculateAllFinancialPositions,
  calculateFinancialPosition,
  calculateMonthlySavingsGoalProgress,
  calculateUnifiedNetWorthUSD,
  getExpenseBreakdownByCategory,
  getUsedCurrencyCodes
} from '../public/js/core/finance.js';
import {
  isValidISODate,
  isValidMonthKey,
  sanitizeCSVCell,
  validateAmount,
  validateBackupPayload,
  validateCurrencyConversionInput,
  validateCurrencyInput,
  validateDebtInput,
  validateDebtPaymentInput,
  validateExchangeRate,
  validateSavingInput,
  validateTransactionInput
} from '../public/js/core/validation.js';
import {
  formatDateNumeric,
  formatMonthLabel,
  getMonthBounds,
  shiftMonthKey
} from '../public/js/core/format.js';
import { createInitialUserData, inspectLegacyCurrencies, LocalStorageRepository } from '../public/js/services/storage.js';
import { buildCSVContent, buildJSONBackupPayload } from '../public/js/services/backup.js';
import {
  renderDashboardView,
  renderSettingsView,
  renderTransactionsView
} from '../public/js/ui/views.js';

function installMockLocalStorage() {
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear()
    }
  };
  return store;
}

test('Numeric date formatting displays MM/YYYY and DD/MM/YYYY without month names', () => {
  assert.equal(formatMonthLabel('2026-12'), '12/2026');
  assert.equal(formatMonthLabel('2026-01'), '01/2026');
  assert.equal(formatDateNumeric('2026-12-26'), '26/12/2026');
  assert.equal(formatDateNumeric('2026-03-05T10:20:00Z'), '05/03/2026');
});

test('Validation rejects zero, negative, NaN, invalid dates/months, and restricts new currencies to SYP & USD', () => {
  assert.equal(validateAmount(0).valid, false);
  assert.equal(validateAmount(-500).valid, false);
  assert.equal(validateAmount('abc').valid, false);
  assert.equal(validateAmount('١٥٠٠٠').valid, true);
  assert.equal(validateAmount('١٥٠٠٠').value, 15000);

  assert.equal(isValidISODate('2026-02-28'), true);
  assert.equal(isValidISODate('2026-02-29'), false);
  assert.equal(isValidISODate('2024-02-29'), true);
  assert.equal(isValidISODate('2026-13-01'), false);

  assert.equal(isValidMonthKey('2026-01'), true);
  assert.equal(isValidMonthKey('2026-12'), true);
  assert.equal(isValidMonthKey('2026-13'), false);
  assert.equal(isValidMonthKey('2026-00'), false);

  const currencies = [
    { code: 'SYP', name: 'ليرة سورية', symbol: 'ل.س', decimals: 0 },
    { code: 'USD', name: 'دولار أمريكي', symbol: '$', decimals: 2 }
  ];

  // SYP rejects fractional amount explicitly
  const badSyp = validateTransactionInput(
    { type: 'expense', amount: '1000.4', currency: 'SYP', date: '2026-12-10', category: 'الطعام' },
    currencies
  );
  assert.equal(badSyp.valid, false);
  assert.ok(badSyp.fieldErrors.amount);

  // USD accepts up to 2 decimals and rejects 3 decimals
  assert.equal(
    validateTransactionInput({ type: 'expense', amount: '12.50', currency: 'USD', date: '2026-12-10', category: 'الطعام' }, currencies).valid,
    true
  );
  assert.equal(
    validateTransactionInput({ type: 'expense', amount: '12.555', currency: 'USD', date: '2026-12-10', category: 'الطعام' }, currencies).valid,
    false
  );

  // Non-SYP/USD rejected for new entries and new currency creation
  assert.equal(
    validateTransactionInput({ type: 'income', amount: 100, currency: 'EUR', date: '2026-12-10', source: 'الراتب' }, currencies).valid,
    false
  );
  assert.equal(
    validateSavingInput({ amount: 100, currency: 'TRY', date: '2026-12-10' }, currencies).valid,
    false
  );
  assert.equal(
    validateCurrencyInput({ code: 'EUR', name: 'يورو', symbol: '€', decimals: 2 }, ['SYP', 'USD']).valid,
    false
  );
});

test('Month boundaries handle leap years and year rollovers', () => {
  assert.deepEqual(getMonthBounds('2024-02'), {
    year: 2024,
    month: 2,
    start: '2024-02-01',
    end: '2024-02-29',
    days: 29
  });
  assert.equal(getMonthBounds('2026-02').end, '2026-02-28');
  assert.equal(shiftMonthKey('2026-12', 1), '2027-01');
  assert.equal(shiftMonthKey('2026-01', -1), '2025-12');
});

test('Financial engine isolates SYP and USD and never double-counts savings as expense', () => {
  const currencies = [
    { code: 'SYP', decimals: 0 },
    { code: 'USD', decimals: 2 }
  ];
  const transactions = [
    { id: 'inc_1', type: 'income', amount: 1000000, currency: 'SYP', date: '2026-05-01', source: 'الراتب', note: '' },
    { id: 'exp_1', type: 'expense', amount: 250000, currency: 'SYP', date: '2026-05-05', category: 'الطعام', note: '' },
    { id: 'inc_2', type: 'income', amount: 0.1, currency: 'USD', date: '2026-05-03', source: 'عمل حر', note: '' },
    { id: 'inc_3', type: 'income', amount: 0.2, currency: 'USD', date: '2026-05-04', source: 'عمل حر', note: '' },
    { id: 'exp_2', type: 'expense', amount: 0.05, currency: 'USD', date: '2026-05-08', category: 'الفواتير', note: '' }
  ];
  const savings = [
    { id: 'sav_1', amount: 150000, currency: 'SYP', date: '2026-05-10', note: '' },
    { id: 'sav_2', amount: 150000, currency: 'SYP', date: '2026-05-31', note: '' },
    { id: 'sav_3', amount: 100, currency: 'USD', date: '2026-05-12', note: '' }
  ];

  const byCur = aggregateByCurrency(transactions, savings, { monthKey: '2026-05', knownCurrencies: currencies });
  assert.equal(byCur.SYP.netFlow, 750000);
  assert.equal(byCur.SYP.remainingAfterSavings, 750000);
  assert.equal(byCur.USD.income, 0.3);
  assert.equal(byCur.USD.netFlow, 0.25);

  assert.deepEqual(getUsedCurrencyCodes(transactions, savings, { monthKey: '2026-05' }).sort(), ['SYP', 'USD']);
  assert.equal(buildRecentActivity(transactions, savings, { limit: 10, monthKey: '2026-05' }).length, 8);

  const mayGoal = calculateMonthlySavingsGoalProgress(savings, '2026-05', 300000, 'SYP', currencies);
  assert.equal(mayGoal.achieved, true);
  assert.equal(mayGoal.savedAmount, 300000);

  const usdGoal = calculateMonthlySavingsGoalProgress(
    savings,
    '2026-05',
    300000,
    'SYP',
    currencies,
    15000
  );
  assert.equal(usdGoal.savedAmount, 1800000);
});

test('Real currency conversion moves available cash but does not revalue the converted USD after a rate change', () => {
  installMockLocalStorage();
  const repo = new LocalStorageRepository('adkar_conversion_test');
  const state = repo.load();
  repo.addTransaction(state, { type: 'income', amount: 100000, currency: 'SYP', date: '2026-12-01', source: 'الراتب', note: '' });
  repo.updateExchangeRate(state, 15000);

  const check = validateCurrencyConversionInput(
    { fromCurrency: 'SYP', toCurrency: 'USD', amount: '15000', date: '2026-12-02', note: '' },
    state.currencies,
    state.settings.exchangeRateUsdToSyp
  );
  assert.equal(check.valid, true);
  assert.equal(check.value.toAmount, 1);
  const result = repo.addCurrencyConversion(state, check.value);
  assert.equal(result.ok, true);

  let syp = calculateFinancialPosition(state, 'SYP', state.currencies);
  let usd = calculateFinancialPosition(state, 'USD', state.currencies);
  assert.equal(syp.availableBalance, 85000);
  assert.equal(usd.availableBalance, 1);

  repo.updateExchangeRate(state, 20000);
  const net = calculateUnifiedNetWorthUSD(state);
  assert.equal(net.netSyp, 85000);
  assert.equal(net.netUsd, 1);
  assert.equal(net.netWorthUsd, 5.25);
});

test('Debts: create both directions, partial/full payments, remaining calculation, overpayment guard, currency isolation, reload persistence, edit & safe delete', () => {
  installMockLocalStorage();
  const repo = new LocalStorageRepository('adkar_debts_test');
  const state = repo.load();
  const currencies = state.currencies;

  // Validate rejecting invalid currency for new debt
  assert.equal(
    validateDebtInput({ personName: 'خالد', direction: 'owe', amount: 100, currency: 'EUR', date: '2026-12-26' }, currencies).valid,
    false
  );

  // Create debt I owe (SYP) and debt owed to me (USD)
  const dOweCheck = validateDebtInput(
    { personName: 'أحمد العلي', direction: 'owe', amount: '500000', currency: 'SYP', date: '2026-12-20', dueDate: '2027-01-20', note: 'سلفة شخصية' },
    currencies
  );
  assert.equal(dOweCheck.valid, true);
  const dOwe = repo.addDebt(state, dOweCheck.value);

  const dOwedCheck = validateDebtInput(
    { personName: 'سامر محمد', direction: 'owed_to_me', amount: '200.50', currency: 'USD', date: '2026-12-21', note: 'قرض قصير' },
    currencies
  );
  assert.equal(dOwedCheck.valid, true);
  const dOwed = repo.addDebt(state, dOwedCheck.value);

  // Ensure debts do NOT contaminate income/expenses/savings
  const financeAgg = aggregateByCurrency(state.transactions, state.savings_entries, { monthKey: '2026-12', knownCurrencies: currencies });
  assert.equal(financeAgg.SYP.income, 0);
  assert.equal(financeAgg.SYP.expenses, 0);
  assert.equal(financeAgg.SYP.savings, 0);
  assert.equal(financeAgg.USD.income, 0);

  // Initial status: unpaid
  assert.equal(getDebtStatus(dOwe, currencies), 'unpaid');
  assert.equal(getDebtRemainingAmount(dOwe, currencies), 500000);

  // Partial payment on SYP debt
  const p1Check = validateDebtPaymentInput({ amount: '200000', date: '2026-12-22', note: 'دفعة أولى' }, dOwe, { knownCurrencies: currencies });
  assert.equal(p1Check.valid, true);
  assert.equal(repo.addDebtPayment(state, dOwe.id, p1Check.value).ok, true);
  assert.equal(getDebtPaidAmount(dOwe, currencies), 200000);
  assert.equal(getDebtRemainingAmount(dOwe, currencies), 300000);
  assert.equal(getDebtStatus(dOwe, currencies), 'partial');

  // Overpayment must be rejected (trying 350000 when 300000 remains)
  const overCheck = validateDebtPaymentInput({ amount: '350000', date: '2026-12-23' }, dOwe, { knownCurrencies: currencies });
  assert.equal(overCheck.valid, false);
  assert.ok(overCheck.fieldErrors.amount);
  assert.equal(repo.addDebtPayment(state, dOwe.id, { amount: 350000, date: '2026-12-23', note: '' }).ok, false);

  // Full payment on USD debt (with cents)
  const fullUsd = validateDebtPaymentInput({ amount: '200.50', date: '2026-12-24', note: 'سداد كامل' }, dOwed, { knownCurrencies: currencies });
  assert.equal(fullUsd.valid, true);
  assert.equal(repo.addDebtPayment(state, dOwed.id, fullUsd.value).ok, true);
  assert.equal(getDebtStatus(dOwed, currencies), 'paid');
  assert.equal(getDebtRemainingAmount(dOwed, currencies), 0);

  // Currency isolation in debt summary
  const debtTotals = aggregateDebtsByCurrency(state.debts, currencies);
  assert.equal(debtTotals.SYP.oweRemaining, 300000);
  assert.equal(debtTotals.SYP.owedRemaining, 0);
  assert.equal(debtTotals.USD.oweRemaining, 0);
  assert.equal(debtTotals.USD.owedOriginal, 200.5);
  assert.equal(debtTotals.USD.owedRemaining, 0);

  // Person summary lists only remaining active debts
  const byPerson = summarizeDebtsByPerson(state.debts, currencies);
  assert.equal(byPerson.length, 1);
  assert.equal(byPerson[0].personName, 'أحمد العلي');
  assert.equal(byPerson[0].remainingAmount, 300000);

  // Prevent lowering debt amount below paid amount or changing currency after payments
  assert.equal(
    repo.updateDebt(state, dOwe.id, { personName: 'أحمد العلي', direction: 'owe', amount: 100000, currency: 'SYP', date: '2026-12-20' }).ok,
    false
  );
  assert.equal(
    repo.updateDebt(state, dOwe.id, { personName: 'أحمد العلي', direction: 'owe', amount: 500000, currency: 'USD', date: '2026-12-20' }).ok,
    false
  );

  // Safe edit preserving payments
  assert.equal(
    repo.updateDebt(state, dOwe.id, { personName: 'أحمد العلي (محدّث)', direction: 'owe', amount: 600000, currency: 'SYP', date: '2026-12-20' }).ok,
    true
  );

  // Persistence across simulated reload
  const reloaded = new LocalStorageRepository('adkar_debts_test').load();
  const reloadedOwe = reloaded.debts.find((d) => d.id === dOwe.id);
  assert.equal(reloadedOwe.personName, 'أحمد العلي (محدّث)');
  assert.equal(getDebtRemainingAmount(reloadedOwe, reloaded.currencies), 400000);
  assert.equal(reloadedOwe.payments.length, 1);

  // Safe delete + Undo restore
  const removed = repo.deleteDebt(reloaded, dOwed.id);
  assert.equal(reloaded.debts.length, 1);
  repo.restoreDebt(reloaded, removed);
  assert.equal(reloaded.debts.length, 2);

  // Backup roundtrip includes debts
  const backup = buildJSONBackupPayload(reloaded);
  const checkBackup = validateBackupPayload(backup);
  assert.equal(checkBackup.valid, true);
  assert.equal(checkBackup.summary.debts, 2);

  // CSV includes debts safely
  const csv = buildCSVContent(reloaded);
  assert.equal(csv.includes('دين عليّ'), true);
  assert.equal(csv.includes('دين لي'), true);
});

test('Legacy currencies (EUR/TRY/GBP) are preserved without silent deletion and backed up before restricting active currencies', () => {
  const store = installMockLocalStorage();
  const legacyState = {
    schemaVersion: 1,
    settings: {
      displayName: 'حسابي',
      baseCurrency: 'SYP',
      monthlySavingsGoal: 300000,
      theme: 'light'
    },
    currencies: [
      { code: 'SYP', name: 'ليرة سورية', symbol: 'ل.س', decimals: 0 },
      { code: 'USD', name: 'دولار أمريكي', symbol: '$', decimals: 2 },
      { code: 'EUR', name: 'يورو', symbol: '€', decimals: 2 }
    ],
    categories: [{ id: 'cat-food', name: 'الطعام', active: true }],
    income_sources: [{ id: 'src-salary', name: 'الراتب', active: true }],
    transactions: [
      { id: 'tx_eur_1', type: 'income', amount: 150, currency: 'EUR', date: '2026-05-01', source: 'الراتب', note: 'قديم' }
    ],
    savings_entries: []
  };
  store.set('adkar_legacy_test', JSON.stringify(legacyState));

  const repo = new LocalStorageRepository('adkar_legacy_test');
  const res = repo.loadWithStatus();

  // Active currencies are now strictly SYP & USD
  assert.deepEqual(res.data.currencies.map((c) => c.code), ['SYP', 'USD']);
  // Historical EUR transaction is NOT deleted!
  assert.equal(res.data.transactions.length, 1);
  assert.equal(res.data.transactions[0].currency, 'EUR');
  // Legacy info & safety backup captured
  assert.equal(res.legacyInfo.hasLegacyRecords, true);
  assert.equal(res.legacyInfo.recordsByCurrency.EUR.transactions, 1);
  assert.equal(res.legacyBackupSaved, true);
  assert.ok(repo.getLegacyCurrencyBackup());

  // Inspect helper accurately detects legacy records
  assert.equal(inspectLegacyCurrencies(res.data).codesWithRecords[0], 'EUR');
});

test('Corrupted LocalStorage is rescued and locked against silent overwrite', () => {
  const store = installMockLocalStorage();
  store.set('adkar_corrupt_test', '{broken json!!!');

  const repo = new LocalStorageRepository('adkar_corrupt_test');
  const result = repo.loadWithStatus();
  assert.equal(result.corrupted, true);
  assert.equal(result.rescueSaved, true);
  assert.equal(repo.isLockedCorrupted, true);
  assert.equal(repo.save(result.data), false);
  assert.equal(store.get('adkar_corrupt_test'), '{broken json!!!');

  repo.clearCorruptedAndReset();
  assert.equal(repo.isLockedCorrupted, false);
  assert.equal(repo.loadWithStatus().corrupted, false);
});

test('Pre-import backup snapshot, category rename cascade, backup validation, and CSV sanitization', () => {
  installMockLocalStorage();
  const repo = new LocalStorageRepository('adkar_crud_test');
  const state = repo.load();

  repo.addTransaction(state, {
    type: 'expense', amount: 15000, currency: 'SYP', date: '2026-05-01', category: 'الطعام', note: '=SUM(A1:A2)'
  });
  const foodCat = state.categories.find((c) => c.name === 'الطعام');
  assert.equal(repo.updateCategory(state, foodCat.id, 'طعام ومشروبات').ok, true);
  assert.equal(state.transactions[0].category, 'طعام ومشروبات');
  // Safe delete allowed even when in use, keeping historical label untouched + Undo
  const delRes = repo.deleteCategory(state, foodCat.id);
  assert.equal(delRes.ok, true);
  assert.equal(state.transactions[0].category, 'طعام ومشروبات');
  repo.restoreCategory(state, delRes.removed);
  assert.ok(state.categories.find((c) => c.id === foodCat.id));

  const imported = createInitialUserData();
  repo.replaceAll(imported, { preserveBackup: true });
  assert.ok(repo.getPreImportBackup());
  const restored = repo.restorePreImportBackup();
  assert.equal(restored.transactions.length, 1);

  const bd = getExpenseBreakdownByCategory(restored.transactions, 'SYP', '2026-05', restored.currencies);
  assert.equal(bd[0].category, 'طعام ومشروبات');

  const series = buildMonthlySeries(restored.transactions, restored.savings_entries, 'SYP', '2026-05', 6, restored.currencies);
  assert.equal(series.length, 6);

  const snap = buildMonthlyReportSnapshot(restored, '2026-05');
  assert.equal(snap.byCurrency.SYP.expenses, 15000);

  // Overpaid debt in backup JSON must be rejected
  const badBackup = buildJSONBackupPayload(restored);
  badBackup.data.debts = [{
    id: 'dbt_1',
    personName: 'زيد',
    direction: 'owe',
    amount: 100,
    currency: 'USD',
    date: '2026-12-01',
    payments: [{ id: 'pay_1', amount: 150, date: '2026-12-02', note: '' }]
  }];
  assert.equal(validateBackupPayload(badBackup).valid, false);

  assert.equal(sanitizeCSVCell('=SUM(A1)'), "'=SUM(A1)");
  const csv = buildCSVContent(restored);
  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.equal(csv.includes("'=SUM(A1:A2)"), true);
});

test('Unified v3 financial logic: savings transfers, cash vs old debts, payments, netFinancialPosition per currency, and zero double counting', () => {
  installMockLocalStorage();
  const repo = new LocalStorageRepository('adkar_v3_logic_test');
  const state = repo.load();
  const cur = state.currencies;

  // 1) Income + Expense in SYP
  repo.addTransaction(state, { type: 'income', amount: 1000000, currency: 'SYP', date: '2026-12-01', source: 'الراتب', note: '' });
  repo.addTransaction(state, { type: 'expense', amount: 200000, currency: 'SYP', date: '2026-12-02', category: 'الطعام', note: '' });
  let pos = calculateFinancialPosition(state, 'SYP', cur);
  assert.equal(pos.availableBalance, 800000);
  assert.equal(pos.savingsBalance, 0);
  assert.equal(pos.totalFunds, 800000);
  assert.equal(pos.netFinancialPosition, 800000);

  // 2) Saving deposit moves cash without changing totalFunds or expenses
  const depCheck = validateSavingInput({ amount: '300000', currency: 'SYP', date: '2026-12-03', direction: 'deposit' }, cur);
  assert.equal(depCheck.valid, true);
  assert.equal(depCheck.value.direction, 'deposit');
  repo.addSaving(state, depCheck.value);
  pos = calculateFinancialPosition(state, 'SYP', cur);
  assert.equal(pos.availableBalance, 800000);
  assert.equal(pos.savingsBalance, 300000);
  assert.equal(pos.totalFunds, 1100000);
  assert.equal(pos.netFinancialPosition, 1100000);
  let agg = aggregateByCurrency(state.transactions, state.savings_entries, { monthKey: '2026-12', knownCurrencies: cur });
  assert.equal(agg.SYP.expenses, 200000);
  assert.equal(agg.SYP.savingsDeposits, 300000);
  assert.equal(agg.SYP.savings, 300000);

  // 3) Saving withdrawal returns cash to availableBalance, NOT income, leaves totalFunds unchanged, reduces net goal progress
  const wdrCheck = validateSavingInput({ amount: '100000', currency: 'SYP', date: '2026-12-04', direction: 'withdraw' }, cur);
  assert.equal(wdrCheck.valid, true);
  assert.equal(wdrCheck.value.direction, 'withdraw');
  repo.addSaving(state, wdrCheck.value);
  pos = calculateFinancialPosition(state, 'SYP', cur);
  assert.equal(pos.availableBalance, 800000);
  assert.equal(pos.savingsBalance, 200000);
  assert.equal(pos.totalFunds, 1000000);
  assert.equal(pos.netFinancialPosition, 1000000);
  agg = aggregateByCurrency(state.transactions, state.savings_entries, { monthKey: '2026-12', knownCurrencies: cur });
  assert.equal(agg.SYP.income, 1000000);
  assert.equal(agg.SYP.savingsWithdrawals, 100000);
  assert.equal(agg.SYP.savings, 200000);
  const goal = calculateMonthlySavingsGoalProgress(state.savings_entries, '2026-12', 300000, 'SYP', cur);
  assert.equal(goal.savedAmount, 200000);
  assert.equal(goal.achieved, false);

  // 4) Borrowing cash now (owe, affectsBalance: true) increases cash & liability, NOT income, net unchanged
  const borrowCheck = validateDebtInput({ personName: 'خالد', direction: 'owe', amount: '250000', currency: 'SYP', date: '2026-12-05', affectsBalance: true }, cur);
  const borrowed = repo.addDebt(state, borrowCheck.value);
  pos = calculateFinancialPosition(state, 'SYP', cur);
  assert.equal(pos.availableBalance, 1050000);
  assert.equal(pos.debtsOwe, 250000);
  assert.equal(pos.netFinancialPosition, 1000000);
  agg = aggregateByCurrency(state.transactions, state.savings_entries, { monthKey: '2026-12', knownCurrencies: cur });
  assert.equal(agg.SYP.income, 1000000);

  // 5) Lending cash now (owed_to_me, affectsBalance: true) decreases cash & increases receivable, NOT expense, net unchanged
  const lendCheck = validateDebtInput({ personName: 'رامي', direction: 'owed_to_me', amount: '150000', currency: 'SYP', date: '2026-12-06', affectsBalance: true }, cur);
  const lent = repo.addDebt(state, lendCheck.value);
  pos = calculateFinancialPosition(state, 'SYP', cur);
  assert.equal(pos.availableBalance, 900000);
  assert.equal(pos.debtsOwedToMe, 150000);
  assert.equal(pos.netFinancialPosition, 1000000);
  agg = aggregateByCurrency(state.transactions, state.savings_entries, { monthKey: '2026-12', knownCurrencies: cur });
  assert.equal(agg.SYP.expenses, 200000);

  // 6) Recovering owed debt payment increases cash & decreases receivable, NOT income, net unchanged
  repo.addDebtPayment(state, lent.id, { amount: 50000, date: '2026-12-07', note: '', affectsBalance: true });
  pos = calculateFinancialPosition(state, 'SYP', cur);
  assert.equal(pos.availableBalance, 950000);
  assert.equal(pos.debtsOwedToMe, 100000);
  assert.equal(pos.netFinancialPosition, 1000000);

  // 7) Repaying owed debt payment decreases cash & decreases liability, NOT expense, net unchanged
  repo.addDebtPayment(state, borrowed.id, { amount: 100000, date: '2026-12-08', note: '', affectsBalance: true });
  pos = calculateFinancialPosition(state, 'SYP', cur);
  assert.equal(pos.availableBalance, 850000);
  assert.equal(pos.debtsOwe, 150000);
  assert.equal(pos.netFinancialPosition, 1000000);

  // 8) Old debt (affectsBalance: false) does NOT change availableBalance, adjusts netFinancialPosition
  const oldDebtCheck = validateDebtInput({ personName: 'متجر', direction: 'owe', amount: '50000', currency: 'SYP', date: '2026-12-09', affectsBalance: false }, cur);
  assert.equal(oldDebtCheck.value.affectsBalance, false);
  repo.addDebt(state, oldDebtCheck.value);
  pos = calculateFinancialPosition(state, 'SYP', cur);
  assert.equal(pos.availableBalance, 850000);
  assert.equal(pos.debtsOwe, 200000);
  assert.equal(pos.netFinancialPosition, 950000);

  // 9) Strict currency separation (USD untouched, SYP formula exact)
  repo.addTransaction(state, { type: 'income', amount: 500.25, currency: 'USD', date: '2026-12-10', source: 'عمل حر', note: '' });
  const allPos = calculateAllFinancialPositions(state, ['SYP', 'USD']);
  assert.equal(allPos.SYP.totalFunds, 1050000);
  assert.equal(allPos.SYP.netFinancialPosition, 950000);
  assert.equal(allPos.USD.availableBalance, 500.25);
  assert.equal(allPos.USD.savingsBalance, 0);
  assert.equal(allPos.USD.debtsOwe, 0);
  assert.equal(allPos.USD.netFinancialPosition, 500.25);

  // 10) Activity feed includes debts & payments with recordKind
  const activity = buildRecentActivity(state.transactions, state.savings_entries, { limit: 20, monthKey: '2026-12' }, state.debts);
  assert.equal(activity.some((a) => a.recordKind === 'debt'), true);
  assert.equal(activity.some((a) => a.recordKind === 'debt_payment'), true);

  // 11) Reload idempotency: repeated loads produce identical balances with no duplication
  const reload1 = new LocalStorageRepository('adkar_v3_logic_test').load();
  const reload2 = new LocalStorageRepository('adkar_v3_logic_test').load();
  assert.deepEqual(
    calculateFinancialPosition(reload1, 'SYP', reload1.currencies),
    calculateFinancialPosition(reload2, 'SYP', reload2.currencies)
  );
  assert.equal(reload2.transactions.length, 3);
  assert.equal(reload2.savings_entries.length, 2);
  assert.equal(reload2.debts.length, 3);
});

test('Safe deletion of in-use income source preserves historical transaction label and supports Undo', () => {
  installMockLocalStorage();
  const repo = new LocalStorageRepository('adkar_source_del_test');
  const state = repo.load();

  repo.addTransaction(state, { type: 'income', amount: 120, currency: 'USD', date: '2026-12-01', source: 'الراتب', note: '' });
  const salary = state.income_sources.find((s) => s.name === 'الراتب');
  const res = repo.deleteIncomeSource(state, salary.id);
  assert.equal(res.ok, true);
  assert.equal(state.transactions[0].source, 'الراتب');
  assert.equal(state.income_sources.some((s) => s.id === salary.id), false);

  repo.restoreIncomeSource(state, res.removed);
  assert.equal(state.income_sources.some((s) => s.id === salary.id), true);
});

test('Schema migration v2 -> v3 creates reversible backup, defaults legacy debts to old (affectsBalance: false), and legacy savings to deposit', () => {
  const store = installMockLocalStorage();
  const v2State = {
    schemaVersion: 2,
    settings: {
      displayName: 'حسابي',
      baseCurrency: 'SYP',
      monthlySavingsGoal: 300000,
      theme: 'light'
    },
    currencies: [
      { code: 'SYP', name: 'ليرة سورية', symbol: 'ل.س', decimals: 0 },
      { code: 'USD', name: 'دولار أمريكي', symbol: '$', decimals: 2 }
    ],
    categories: [{ id: 'cat-food', name: 'الطعام', active: true }],
    income_sources: [{ id: 'src-salary', name: 'الراتب', active: true }],
    transactions: [
      { id: 'tx_1', type: 'income', amount: 500000, currency: 'SYP', date: '2026-11-01', source: 'الراتب', note: '' }
    ],
    savings_entries: [
      { id: 'sav_1', amount: 100000, currency: 'SYP', date: '2026-11-05', note: 'ادخار قديم' }
    ],
    debts: [
      { id: 'dbt_1', personName: 'سعيد', direction: 'owe', amount: 200000, currency: 'SYP', date: '2026-11-02', payments: [] }
    ]
  };
  store.set('adkar_v2_mig_test', JSON.stringify(v2State));

  const repo = new LocalStorageRepository('adkar_v2_mig_test');
  const upgraded = repo.load();
  assert.equal(upgraded.schemaVersion, 3);
  assert.equal(upgraded.savings_entries[0].direction, 'deposit');
  assert.equal(upgraded.debts[0].affectsBalance, false);

  // Legacy balance is not silently inflated by the old debt
  const pos = calculateFinancialPosition(upgraded, 'SYP', upgraded.currencies);
  assert.equal(pos.availableBalance, 500000);
  assert.equal(pos.savingsBalance, 100000);
  assert.equal(pos.debtsOwe, 200000);
  assert.equal(pos.netFinancialPosition, 400000);

  // Untouched reversible pre-migration backup saved
  const migBackup = repo.getPreMigrationBackup();
  assert.ok(migBackup);
  assert.equal(migBackup.data.schemaVersion, 2);
  assert.equal(migBackup.data.debts[0].affectsBalance, undefined);
});

test('Unified USD net worth: dual currency conversion, exact user example, rate change without mutating balances, negative values, zero double-counting, and locked report snapshots', () => {
  installMockLocalStorage();
  const repo = new LocalStorageRepository('adkar_nw_usd_test');
  const state = repo.load();

  // Default theme is Material 3 dark and exchange rate starts unset (no automatic API rates)
  assert.equal(state.settings.theme, 'dark');
  assert.equal(state.settings.exchangeRateUsdToSyp, null);

  // Validation rejects zero/negative/NaN, accepts Arabic digits
  assert.equal(validateExchangeRate(0).valid, false);
  assert.equal(validateExchangeRate(-15000).valid, false);
  assert.equal(validateExchangeRate('abc').valid, false);
  assert.equal(validateExchangeRate('١٥٠٠٠').value, 15000);

  // User example: net USD = 500, net SYP = 10,000,000, rate = 15,000 => 1,166.67 USD
  repo.addTransaction(state, { type: 'income', amount: 500, currency: 'USD', date: '2026-12-01', source: 'الراتب', note: '' });
  repo.addTransaction(state, { type: 'income', amount: 10000000, currency: 'SYP', date: '2026-12-02', source: 'الراتب', note: '' });

  // Without rate set, unified net worth is safely null while original positions remain exact
  const unsetNw = calculateUnifiedNetWorthUSD(state);
  assert.equal(unsetNw.hasRate, false);
  assert.equal(unsetNw.netWorthUsd, null);
  assert.equal(unsetNw.netUsd, 500);
  assert.equal(unsetNw.netSyp, 10000000);

  // Set manual rate = 15,000
  const rateRes = repo.updateExchangeRate(state, 15000);
  assert.equal(rateRes.ok, true);
  assert.ok(state.settings.exchangeRateUpdatedAt);

  const nw1 = calculateUnifiedNetWorthUSD(state);
  assert.equal(nw1.hasRate, true);
  assert.equal(nw1.netWorthUsd, 1166.67);
  assert.equal(nw1.sypInUsd, 666.67);
  assert.equal(nw1.netUsd, 500);
  assert.equal(nw1.netSyp, 10000000);

  // Add savings transfer & cash debt — neither should double-count net worth
  repo.addSaving(state, { direction: 'deposit', amount: 3000000, currency: 'SYP', date: '2026-12-03', note: '' });
  repo.addDebt(state, { personName: 'علي', direction: 'owe', affectsBalance: true, amount: 200, currency: 'USD', date: '2026-12-04', note: '' });
  const nwAfterTransfers = calculateUnifiedNetWorthUSD(state);
  assert.equal(nwAfterTransfers.netWorthUsd, 1366.67);

  // Save monthly report snapshot at rate 15,000
  const snap1 = buildMonthlyReportSnapshot(state, '2026-12');
  repo.saveMonthlyReport(state, snap1);
  assert.equal(snap1.exchangeRateUsdToSyp, 15000);
  assert.equal(snap1.unifiedNetWorth.netWorthUsd, 1366.67);

  // Change exchange rate to 20,000 — display updates, original balances untouched, no income/expense created
  const txCountBefore = state.transactions.length;
  repo.updateExchangeRate(state, 20000);
  assert.equal(state.transactions.length, txCountBefore);
  const nw2 = calculateUnifiedNetWorthUSD(state);
  assert.equal(nw2.netSyp, 13000000);
  assert.equal(nw2.netUsd, 500);
  assert.equal(nw2.sypInUsd, 650);
  assert.equal(nw2.netWorthUsd, 1150);

  // Saved historical snapshot MUST keep its original locked rate & net worth!
  const reloaded = new LocalStorageRepository('adkar_nw_usd_test').load();
  const savedSnap = reloaded.monthly_reports['2026-12'];
  assert.equal(savedSnap.exchangeRateUsdToSyp, 15000);
  assert.equal(savedSnap.unifiedNetWorth.netWorthUsd, 1366.67);

  // Negative net currency stays strictly negative in unified net worth
  repo.addDebt(reloaded, { personName: 'مصرف', direction: 'owe', affectsBalance: false, amount: 15000000, currency: 'SYP', date: '2026-12-05', note: 'دين قديم' });
  const negNw = calculateUnifiedNetWorthUSD(reloaded);
  assert.equal(negNw.netSyp, -2000000);
  assert.equal(negNw.sypInUsd, -100);
  assert.equal(negNw.netWorthUsd, 400);
});

test('Settings UI: visible add/edit/toggle/delete controls, active/disabled filters, safe delete of in-use categories & sources, and preserved historical labels', () => {
  installMockLocalStorage();
  const repo = new LocalStorageRepository('adkar_ui_manage_test');
  const state = repo.load();

  // Add a custom category & income source and record transactions using both
  const newCat = repo.addCategory(state, 'اشتراك إنترنت');
  const newSrc = repo.addIncomeSource(state, 'استشارة خاصة');
  assert.ok(newCat?.id);
  assert.ok(newSrc?.id);

  repo.addTransaction(state, {
    type: 'expense',
    amount: 75000,
    currency: 'SYP',
    date: '2026-12-10',
    category: 'اشتراك إنترنت',
    note: 'فاتورة الشهر'
  });
  repo.addTransaction(state, {
    type: 'income',
    amount: 150,
    currency: 'USD',
    date: '2026-12-11',
    source: 'استشارة خاصة',
    note: 'مشروع صغير'
  });

  // Rename category & confirm cascade
  const renamedCat = repo.updateCategory(state, newCat.id, 'إنترنت منزلي');
  assert.equal(renamedCat.ok, true);
  assert.equal(state.transactions.find((t) => t.type === 'expense').category, 'إنترنت منزلي');

  // Disable category & income source and confirm they show under disabled filter tab and hide from active filter tab
  assert.equal(repo.toggleCategoryActive(state, newCat.id).ok, true);
  assert.equal(repo.toggleIncomeSourceActive(state, newSrc.id).ok, true);
  const baseCtx = {
    state,
    firebaseStatus: { mode: 'local', user: null },
    repo,
    preImportBackup: null,
    preMigrationBackup: null,
    legacyInfo: { hasLegacyRecords: false },
    legacyBackupSaved: false
  };

  const disabledHtml = renderSettingsView({ ...baseCtx, namedFilters: { category: 'disabled', source: 'disabled' } });
  assert.equal(disabledHtml.includes('إنترنت منزلي'), true);
  assert.equal(disabledHtml.includes('استشارة خاصة'), true);
  assert.equal(disabledHtml.includes('data-open-modal="category"'), true);
  assert.equal(disabledHtml.includes('data-open-modal="source"'), true);
  assert.equal(disabledHtml.includes('data-named-filter-kind="category"'), true);
  assert.equal(disabledHtml.includes('data-named-filter-kind="source"'), true);
  assert.equal(disabledHtml.includes('data-named-filter-status="disabled"'), true);
  assert.equal(disabledHtml.includes('data-named-action="edit"'), true);
  assert.equal(disabledHtml.includes('data-named-action="toggle"'), true);
  assert.equal(disabledHtml.includes('data-named-action="delete"'), true);
  assert.equal(disabledHtml.includes(`data-open-named="${newCat.id}"`), true);
  assert.equal(disabledHtml.includes(`data-open-named="${newSrc.id}"`), true);
  assert.equal(disabledHtml.includes('data-named-kind="category"'), true);
  assert.equal(disabledHtml.includes('data-named-kind="source"'), true);

  const activeOnlyHtml = renderSettingsView({ ...baseCtx, namedFilters: { category: 'active', source: 'active' } });
  assert.equal(activeOnlyHtml.includes('إنترنت منزلي'), false);
  assert.equal(activeOnlyHtml.includes('استشارة خاصة'), false);

  // Re-enable both and permanently delete BOTH in-use category and in-use income source
  assert.equal(repo.toggleCategoryActive(state, newCat.id).ok, true);
  assert.equal(repo.toggleIncomeSourceActive(state, newSrc.id).ok, true);
  const catDel = repo.deleteCategory(state, newCat.id);
  const srcDel = repo.deleteIncomeSource(state, newSrc.id);
  assert.equal(catDel.ok, true);
  assert.equal(srcDel.ok, true);
  assert.equal(catDel.affectedTransactions, 1);
  assert.equal(srcDel.affectedTransactions, 1);

  // Removed from Settings list
  const afterDelSettings = renderSettingsView({ ...baseCtx, namedFilters: { category: 'all', source: 'all' } });
  assert.equal(afterDelSettings.includes('إنترنت منزلي'), false);
  assert.equal(afterDelSettings.includes('استشارة خاصة'), false);

  // Historical transactions remain completely intact (label, amount, date, note) and marked (محذوف) in filter dropdown
  const defaultFilters = {
    income: { search: '', scope: 'month', currency: 'ALL', label: 'ALL', sort: 'date_desc' },
    expenses: { search: '', scope: 'month', currency: 'ALL', label: 'ALL', sort: 'date_desc' }
  };
  const expView = renderTransactionsView({ state, activeMonth: '2026-12', filters: defaultFilters }, 'expense');
  assert.equal(expView.includes('إنترنت منزلي'), true);
  assert.equal(expView.includes('إنترنت منزلي (محذوف)'), true);
  assert.equal(expView.includes('75,000'), true);
  assert.equal(expView.includes('10/12/2026'), true);
  assert.equal(expView.includes('فاتورة الشهر'), true);

  const incView = renderTransactionsView({ state, activeMonth: '2026-12', filters: defaultFilters }, 'income');
  assert.equal(incView.includes('استشارة خاصة'), true);
  assert.equal(incView.includes('استشارة خاصة (محذوف)'), true);
  assert.equal(incView.includes('150.00'), true);
  assert.equal(incView.includes('11/12/2026'), true);
  assert.equal(incView.includes('مشروع صغير'), true);

  // Undo restores both items
  repo.restoreCategory(state, catDel.removed);
  repo.restoreIncomeSource(state, srcDel.removed);
  const restoredSettings = renderSettingsView({ ...baseCtx, namedFilters: { category: 'all', source: 'all' } });
  assert.equal(restoredSettings.includes('إنترنت منزلي'), true);
  assert.equal(restoredSettings.includes('استشارة خاصة'), true);

  // Escape HTML safety check for custom item names
  const xssAttempt = repo.addCategory(state, '<img src=x onerror=alert(1)>');
  assert.ok(xssAttempt?.id);
  const safeSettings = renderSettingsView({ ...baseCtx, namedFilters: { category: 'all', source: 'all' } });
  assert.equal(safeSettings.includes('<img src=x'), false);
  assert.equal(safeSettings.includes('&lt;img src=x'), true);
});

test('Dashboard UI renders M3 Hero USD Net Worth, manual exchange rate link, KPI tonal icons, and 300,000 SYP savings goal ring', () => {
  installMockLocalStorage();
  const repo = new LocalStorageRepository('adkar_ui_dash_test');
  const state = repo.load();

  repo.addTransaction(state, { type: 'income', amount: 500, currency: 'USD', date: '2026-12-01', source: 'الراتب', note: '' });
  repo.addTransaction(state, { type: 'income', amount: 10000000, currency: 'SYP', date: '2026-12-02', source: 'الراتب', note: '' });
  repo.updateExchangeRate(state, 15000);

  const html = renderDashboardView({
    state,
    activeMonth: '2026-12',
    focusCurrency: 'SYP',
    dashboardActivityScope: 'month',
    legacyInfo: { hasLegacyRecords: false },
    legacyBackupSaved: false
  });

  assert.equal(html.includes('nw-hero-card'), true);
  assert.equal(html.includes('1,166.67'), true);
  assert.equal(html.includes('1 USD = 15,000 SYP'), true);
  assert.equal(html.includes('data-nav="settings"'), true);
  assert.equal(html.includes('kpi-icon'), true);
  assert.equal(html.includes('300,000'), true);
  assert.equal(html.includes('tx-row-icon'), true);
});
