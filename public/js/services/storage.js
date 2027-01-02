import {
  BASE_SAVINGS_CURRENCY,
  DEFAULT_MONTHLY_SAVINGS_GOAL,
  DEFAULT_THEME,
  DEFAULT_USER_ID,
  INITIAL_CURRENCIES,
  INITIAL_EXPENSE_CATEGORIES,
  INITIAL_INCOME_SOURCES,
  SAVING_DIRECTIONS,
  SCHEMA_VERSION,
  STORAGE_KEYS,
  SUPPORTED_CURRENCY_CODES,
  TRANSACTION_STATUSES
} from '../config/constants.js';
import { getDebtPaidAmount } from '../core/debts.js';
import { generateId, getMonthBounds } from '../core/format.js';
import { calculateFinancialPosition, calculateMonthlySavingsGoalProgress, buildMonthlyReportSnapshot, roundMoney } from '../core/finance.js';

export function getCanonicalCurrencies() {
  return INITIAL_CURRENCIES.map((c) => ({ ...c, active: true }));
}

export function inspectLegacyCurrencies(raw) {
  const byCurrency = {};
  const bump = (code, field) => {
    const up = String(code || '').trim().toUpperCase();
    if (!up || SUPPORTED_CURRENCY_CODES.includes(up)) return;
    if (!byCurrency[up]) byCurrency[up] = { transactions: 0, savings: 0, debts: 0, total: 0 };
    byCurrency[up][field] += 1;
    byCurrency[up].total += 1;
  };

  for (const tx of Array.isArray(raw?.transactions) ? raw.transactions : []) bump(tx?.currency, 'transactions');
  for (const sv of Array.isArray(raw?.savings_entries) ? raw.savings_entries : []) bump(sv?.currency, 'savings');
  for (const db of Array.isArray(raw?.debts) ? raw.debts : []) bump(db?.currency, 'debts');

  const removedDefinitions = (Array.isArray(raw?.currencies) ? raw.currencies : [])
    .map((c) => String(c?.code || '').trim().toUpperCase())
    .filter((code) => code && !SUPPORTED_CURRENCY_CODES.includes(code));

  const codesWithRecords = Object.keys(byCurrency);
  return {
    hasLegacyRecords: codesWithRecords.length > 0,
    hasLegacyDefinitions: removedDefinitions.length > 0,
    codesWithRecords,
    removedDefinitions,
    recordsByCurrency: byCurrency
  };
}

export function createInitialUserData(userId = DEFAULT_USER_ID) {
  const now = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    userId,
    settings: {
      id: 'profile',
      displayName: 'حسابي الشخصي',
      baseCurrency: BASE_SAVINGS_CURRENCY,
      monthlySavingsGoal: DEFAULT_MONTHLY_SAVINGS_GOAL,
      theme: DEFAULT_THEME,
      storageMode: 'local',
      exchangeRateUsdToSyp: null,
      exchangeRateUpdatedAt: null,
      lastCurrencies: {
        income: BASE_SAVINGS_CURRENCY,
        expense: BASE_SAVINGS_CURRENCY,
        saving: BASE_SAVINGS_CURRENCY,
        debt: BASE_SAVINGS_CURRENCY
      },
      createdAt: now,
      updatedAt: now
    },
    currencies: INITIAL_CURRENCIES.map((c) => ({ ...c, active: true, createdAt: now })),
    categories: INITIAL_EXPENSE_CATEGORIES.map((c) => ({ ...c, active: true, createdAt: now })),
    income_sources: INITIAL_INCOME_SOURCES.map((s) => ({ ...s, active: true, createdAt: now })),
    transactions: [],
    savings_entries: [],
    currency_conversions: [],
    debts: [],
    opening_balances: [],
    month_closures: {},
    savings_goals: {},
    audit_log: [],
    sync_tombstones: [],
    monthly_reports: {}
  };
}

function normalizeUserData(raw) {
  const base = createInitialUserData(raw?.userId || DEFAULT_USER_ID);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;

  const settings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  const goal = Number(settings.monthlySavingsGoal);
  const rawRate = settings.exchangeRateUsdToSyp;
  const parsedRate = rawRate === null || rawRate === undefined || rawRate === '' ? NaN : Number(rawRate);
  const exchangeRateUsdToSyp = Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : null;
  const exchangeRateUpdatedAt = exchangeRateUsdToSyp && typeof settings.exchangeRateUpdatedAt === 'string' && settings.exchangeRateUpdatedAt.trim()
    ? settings.exchangeRateUpdatedAt.trim()
    : null;
  const rawLast = settings.lastCurrencies && typeof settings.lastCurrencies === 'object'
    ? settings.lastCurrencies
    : {};

  // Active currencies are strictly locked to SYP (0 decimals) and USD (2 decimals).
  // Historical transactions/savings/debts in other currencies are NEVER deleted.
  const createdAtBase = settings.createdAt || base.settings.createdAt;
  const currencies = INITIAL_CURRENCIES.map((c) => ({ ...c, active: true, createdAt: createdAtBase }));

  const pickSupportedCurrency = (val) => {
    const up = typeof val === 'string' ? val.trim().toUpperCase() : '';
    return SUPPORTED_CURRENCY_CODES.includes(up) ? up : BASE_SAVINGS_CURRENCY;
  };

  const categories = Array.isArray(raw.categories) && raw.categories.length > 0
    ? raw.categories.map((c) => ({
        id: c.id || generateId('cat'),
        name: String(c.name || '').trim(),
        isDefault: Boolean(c.isDefault),
        active: c.active !== false,
        createdAt: c.createdAt || createdAtBase
      }))
    : base.categories;

  const income_sources = Array.isArray(raw.income_sources) && raw.income_sources.length > 0
    ? raw.income_sources.map((s) => ({
        id: s.id || generateId('src'),
        name: String(s.name || '').trim(),
        isDefault: Boolean(s.isDefault),
        active: s.active !== false,
        createdAt: s.createdAt || createdAtBase
      }))
    : base.income_sources;

  const savings_entries = Array.isArray(raw.savings_entries)
    ? raw.savings_entries.map((sv) => ({
        ...sv,
        id: sv.id || generateId('sav'),
        direction: sv.direction === SAVING_DIRECTIONS.WITHDRAW ? SAVING_DIRECTIONS.WITHDRAW : SAVING_DIRECTIONS.DEPOSIT,
        amount: Number(sv.amount) || 0,
        currency: String(sv.currency || BASE_SAVINGS_CURRENCY).trim().toUpperCase(),
        date: String(sv.date || '').trim(),
        note: typeof sv.note === 'string' ? sv.note : '',
        createdAt: sv.createdAt || createdAtBase,
        updatedAt: sv.updatedAt || sv.createdAt || createdAtBase
      }))
    : [];

  const currency_conversions = Array.isArray(raw.currency_conversions)
    ? raw.currency_conversions
        .map((conversion) => ({
          ...conversion,
          id: conversion.id || generateId('conv'),
          fromCurrency: String(conversion.fromCurrency || '').toUpperCase(),
          toCurrency: String(conversion.toCurrency || '').toUpperCase(),
          fromAmount: Number(conversion.fromAmount) || 0,
          toAmount: Number(conversion.toAmount) || 0,
          exchangeRate: Number(conversion.exchangeRate) || null,
          date: String(conversion.date || '').trim(),
          note: typeof conversion.note === 'string' ? conversion.note : '',
          createdAt: conversion.createdAt || createdAtBase,
          updatedAt: conversion.updatedAt || conversion.createdAt || createdAtBase
        }))
    : [];

  const debts = Array.isArray(raw.debts)
    ? raw.debts.map((d) => ({
        id: d.id || generateId('dbt'),
        personName: String(d.personName || '').trim(),
        direction: d.direction === 'owed_to_me' ? 'owed_to_me' : 'owe',
        // Legacy debts without affectsBalance default to false so historical balances never shift silently
        affectsBalance: d.affectsBalance === true,
        amount: Number(d.amount) || 0,
        currency: String(d.currency || BASE_SAVINGS_CURRENCY).trim().toUpperCase(),
        date: String(d.date || '').trim(),
        dueDate: typeof d.dueDate === 'string' ? d.dueDate.trim() : '',
        note: typeof d.note === 'string' ? d.note : '',
        payments: Array.isArray(d.payments)
          ? d.payments.map((p) => ({
              id: p.id || generateId('pay'),
              amount: Number(p.amount) || 0,
              date: String(p.date || '').trim(),
              note: typeof p.note === 'string' ? p.note : '',
              affectsBalance: p.affectsBalance !== false,
              createdAt: p.createdAt || createdAtBase
            }))
          : [],
        createdAt: d.createdAt || createdAtBase,
        updatedAt: d.updatedAt || createdAtBase
      }))
    : [];

  const opening_balances = Array.isArray(raw.opening_balances)
    ? raw.opening_balances.map((ob) => ({
        id: ob.id || generateId('opn'),
        currency: String(ob.currency || BASE_SAVINGS_CURRENCY).trim().toUpperCase(),
        amount: Number(ob.amount) || 0,
        date: String(ob.date || '').trim(),
        note: typeof ob.note === 'string' ? ob.note : '',
        active: ob.active !== false,
        createdAt: ob.createdAt || createdAtBase,
        updatedAt: ob.updatedAt || ob.createdAt || createdAtBase
      }))
    : [];
  const month_closures = raw.month_closures && typeof raw.month_closures === 'object' && !Array.isArray(raw.month_closures) ? raw.month_closures : {};
  const savings_goals = raw.savings_goals && typeof raw.savings_goals === 'object' && !Array.isArray(raw.savings_goals) ? raw.savings_goals : {};
  const audit_log = Array.isArray(raw.audit_log) ? raw.audit_log.slice(-500) : [];
  const sync_tombstones = Array.isArray(raw.sync_tombstones) ? raw.sync_tombstones : [];
  const transactions = Array.isArray(raw.transactions)
    ? raw.transactions.map((tx) => ({ ...tx, status: tx?.status === TRANSACTION_STATUSES.PLANNED ? TRANSACTION_STATUSES.PLANNED : TRANSACTION_STATUSES.EXECUTED }))
    : [];

  return {
    schemaVersion: SCHEMA_VERSION,
    userId: typeof raw.userId === 'string' && raw.userId.trim() ? raw.userId : DEFAULT_USER_ID,
    settings: {
      id: 'profile',
      displayName: typeof settings.displayName === 'string' && settings.displayName.trim() ? settings.displayName.trim() : base.settings.displayName,
      baseCurrency: BASE_SAVINGS_CURRENCY,
      monthlySavingsGoal: Number.isFinite(goal) && goal > 0 ? goal : DEFAULT_MONTHLY_SAVINGS_GOAL,
      theme: settings.theme === 'light' ? 'light' : 'dark',
      storageMode: settings.storageMode === 'firebase' ? 'firebase' : 'local',
      exchangeRateUsdToSyp,
      exchangeRateUpdatedAt,
      lastCurrencies: {
        income: pickSupportedCurrency(rawLast.income),
        expense: pickSupportedCurrency(rawLast.expense),
        saving: pickSupportedCurrency(rawLast.saving),
        debt: pickSupportedCurrency(rawLast.debt)
      },
      createdAt: createdAtBase,
      updatedAt: settings.updatedAt || base.settings.updatedAt
    },
    currencies,
    categories,
    income_sources,
    transactions,
    savings_entries,
    currency_conversions,
    debts,
    opening_balances,
    month_closures,
    savings_goals,
    audit_log,
    sync_tombstones,
    monthly_reports: raw.monthly_reports && typeof raw.monthly_reports === 'object' && !Array.isArray(raw.monthly_reports) ? raw.monthly_reports : {}
  };
}

export class LocalStorageRepository {
  constructor(storageKey = STORAGE_KEYS.DATA) {
    this.storageKey = storageKey;
    this.rescueKey = storageKey === STORAGE_KEYS.DATA ? STORAGE_KEYS.RESCUE : `${storageKey}_rescue`;
    this.preImportKey = storageKey === STORAGE_KEYS.DATA ? STORAGE_KEYS.PRE_IMPORT_BACKUP : `${storageKey}_pre_import`;
    this.preMigrationKey = storageKey === STORAGE_KEYS.DATA ? STORAGE_KEYS.PRE_MIGRATION_BACKUP : `${storageKey}_pre_v3_migration`;
    this.preFinancialV4Key = storageKey === STORAGE_KEYS.DATA ? STORAGE_KEYS.PRE_FINANCIAL_V4_BACKUP : `${storageKey}_pre_financial_v4`;
    this.preV5Key = storageKey === STORAGE_KEYS.DATA ? STORAGE_KEYS.PRE_V5_BACKUP : `${storageKey}_pre_v5`;
    this.legacyBackupKey = storageKey === STORAGE_KEYS.DATA ? STORAGE_KEYS.LEGACY_CURRENCY_BACKUP : `${storageKey}_legacy_currency_backup`;
    this.isLockedCorrupted = false;
  }

  getStorage() {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    return null;
  }

  loadWithStatus() {
    const store = this.getStorage();
    if (!store) {
      return {
        data: createInitialUserData(),
        corrupted: false,
        rescueSaved: false,
        rawError: null,
        legacyInfo: inspectLegacyCurrencies(null),
        legacyBackupSaved: false
      };
    }

    let raw = null;
    try {
      raw = store.getItem(this.storageKey);
    } catch (err) {
      console.error('Failed to access local storage:', err);
      return {
        data: createInitialUserData(),
        corrupted: false,
        rescueSaved: false,
        rawError: String(err?.message || err),
        legacyInfo: inspectLegacyCurrencies(null),
        legacyBackupSaved: false
      };
    }

    if (raw === null || raw === '') {
      this.isLockedCorrupted = false;
      const fresh = createInitialUserData();
      this.save(fresh);
      return {
        data: fresh,
        corrupted: false,
        rescueSaved: false,
        rawError: null,
        legacyInfo: inspectLegacyCurrencies(null),
        legacyBackupSaved: false
      };
    }

    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('البيانات المخزنة ليست كائن JSON صالحاً');
      }
      this.isLockedCorrupted = false;
      const legacyInfo = inspectLegacyCurrencies(parsed);
      let legacyBackupSaved = Boolean(this.getLegacyCurrencyBackup());

      // Save an untouched pre-migration snapshot before restricting active currencies to SYP & USD
      if ((legacyInfo.hasLegacyRecords || legacyInfo.hasLegacyDefinitions) && !legacyBackupSaved) {
        try {
          store.setItem(
            this.legacyBackupKey,
            JSON.stringify({
              savedAt: new Date().toISOString(),
              reason: 'currency-restriction-to-syp-usd',
              data: parsed
            })
          );
          legacyBackupSaved = true;
        } catch (bakErr) {
          console.warn('Could not save legacy currency backup:', bakErr);
        }
      }

      // Retain the original pre-migration snapshot for older schema versions.
      const parsedVersion = Number(parsed.schemaVersion) || 1;
      let preMigrationBackupSaved = Boolean(this.getPreMigrationBackup());
      let preFinancialV4BackupSaved = Boolean(this.getPreFinancialV4Backup());
      let preV5BackupSaved = Boolean(this.getPreV5Backup());
      if (parsedVersion < 5 && !preV5BackupSaved) {
        try {
          store.setItem(this.preV5Key, JSON.stringify({ savedAt: new Date().toISOString(), fromSchemaVersion: parsedVersion, toSchemaVersion: SCHEMA_VERSION, data: parsed }));
          preV5BackupSaved = true;
        } catch (v5Err) { console.warn('Could not save pre-v5 backup:', v5Err); }
      }
      if (parsedVersion < 4 && !preFinancialV4BackupSaved) {
        try {
          store.setItem(
            this.preFinancialV4Key,
            JSON.stringify({
              savedAt: new Date().toISOString(),
              fromSchemaVersion: parsedVersion,
              toSchemaVersion: SCHEMA_VERSION,
              data: parsed
            })
          );
          preFinancialV4BackupSaved = true;
        } catch (migErr) {
          console.warn('Could not save pre-financial-v4 backup:', migErr);
        }
      }
      if (parsedVersion < SCHEMA_VERSION && !preMigrationBackupSaved) {
        try {
          store.setItem(
            this.preMigrationKey,
            JSON.stringify({
              savedAt: new Date().toISOString(),
              fromSchemaVersion: parsedVersion,
              toSchemaVersion: SCHEMA_VERSION,
              data: parsed
            })
          );
          preMigrationBackupSaved = true;
        } catch (migErr) {
          console.warn('Could not save pre-migration backup:', migErr);
        }
      }

      const normalized = normalizeUserData(parsed);
      return {
        data: normalized,
        corrupted: false,
        rescueSaved: false,
        rawError: null,
        legacyInfo,
        legacyBackupSaved,
        preMigrationBackupSaved,
        preFinancialV4BackupSaved,
        preV5BackupSaved
      };
    } catch (err) {
      console.error('Corrupted local storage state detected:', err);
      let rescueSaved = false;
      try {
        store.setItem(this.rescueKey, raw);
        rescueSaved = true;
      } catch (rescueErr) {
        console.error('Failed to store rescue copy:', rescueErr);
      }
      this.isLockedCorrupted = true;
      return {
        data: createInitialUserData(),
        corrupted: true,
        rescueSaved,
        rawError: String(err?.message || 'تعذرت قراءة البيانات المحلية'),
        legacyInfo: inspectLegacyCurrencies(null),
        legacyBackupSaved: false
      };
    }
  }

  load() {
    return this.loadWithStatus().data;
  }

  getLegacyCurrencyBackup() {
    const store = this.getStorage();
    if (!store) return null;
    try {
      const raw = store.getItem(this.legacyBackupKey);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  getPreMigrationBackup() {
    const store = this.getStorage();
    if (!store) return null;
    try {
      const raw = store.getItem(this.preMigrationKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !parsed.data) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  getPreFinancialV4Backup() {
    const store = this.getStorage();
    if (!store) return null;
    try {
      const raw = store.getItem(this.preFinancialV4Key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && parsed.data ? parsed : null;
    } catch {
      return null;
    }
  }

  restorePreFinancialV4Backup() {
    const backup = this.getPreFinancialV4Backup();
    if (!backup?.data) return null;
    this.isLockedCorrupted = false;
    const restored = normalizeUserData(backup.data);
    this.save(restored, { force: true });
    const store = this.getStorage();
    if (store) {
      try {
        store.removeItem(this.preFinancialV4Key);
      } catch {
        // Keep the backup if cleanup is unavailable.
      }
    }
    return restored;
  }

  getPreV5Backup() {
    const store = this.getStorage();
    if (!store) return null;
    try {
      const raw = store.getItem(this.preV5Key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && parsed.data ? parsed : null;
    } catch { return null; }
  }

  restorePreV5Backup() {
    const backup = this.getPreV5Backup();
    if (!backup?.data) return null;
    this.isLockedCorrupted = false;
    const restored = normalizeUserData(backup.data);
    this.save(restored, { force: true });
    const store = this.getStorage();
    if (store) { try { store.removeItem(this.preV5Key); } catch { /* keep backup */ } }
    return restored;
  }

  appendAudit(state, entry) {
    if (!Array.isArray(state.audit_log)) state.audit_log = [];
    state.audit_log.push({ id: generateId('aud'), at: new Date().toISOString(), ...entry });
    if (state.audit_log.length > 500) state.audit_log = state.audit_log.slice(-500);
  }

  addTombstone(state, collection, id) {
    if (!Array.isArray(state.sync_tombstones)) state.sync_tombstones = [];
    state.sync_tombstones.push({ collection, id, deletedAt: new Date().toISOString() });
    if (state.sync_tombstones.length > 1000) state.sync_tombstones = state.sync_tombstones.slice(-1000);
  }

  upsertOpeningBalance(state, input) {
    if (!Array.isArray(state.opening_balances)) state.opening_balances = [];
    const currency = String(input.currency || '').toUpperCase();
    const now = new Date().toISOString();
    const existing = state.opening_balances.find((ob) => ob.currency === currency && ob.active !== false);
    if (existing) {
      const prev = { ...existing };
      existing.amount = Number(input.amount) || 0;
      existing.date = input.date;
      existing.note = input.note || '';
      existing.updatedAt = now;
      this.appendAudit(state, { type: 'opening_balance_updated', currency, before: prev, after: { amount: existing.amount, date: existing.date } });
      this.save(state);
      return { ok: true, record: existing, created: false };
    }
    const record = { id: generateId('opn'), currency, amount: Number(input.amount) || 0, date: input.date, note: input.note || '', active: true, createdAt: now, updatedAt: now };
    state.opening_balances.push(record);
    this.appendAudit(state, { type: 'opening_balance_created', currency, amount: record.amount, date: record.date });
    this.save(state);
    return { ok: true, record, created: true };
  }

  deleteOpeningBalance(state, id) {
    if (!Array.isArray(state.opening_balances)) return null;
    const idx = state.opening_balances.findIndex((ob) => ob.id === id);
    if (idx === -1) return null;
    const [removed] = state.opening_balances.splice(idx, 1);
    this.addTombstone(state, 'opening_balances', removed.id);
    this.appendAudit(state, { type: 'opening_balance_deleted', currency: removed.currency, amount: removed.amount });
    this.save(state);
    return removed;
  }

  getSavingsGoalForMonth(state, monthKey) {
    const closure = state?.month_closures?.[monthKey];
    if (closure?.status === 'closed') return { goalAmount: closure.goalAmount, goalCurrency: closure.goalCurrency || BASE_SAVINGS_CURRENCY, frozen: true };
    const perMonth = state?.savings_goals?.[monthKey];
    if (perMonth) return { goalAmount: perMonth.goalAmount, goalCurrency: perMonth.goalCurrency || BASE_SAVINGS_CURRENCY, frozen: false };
    return { goalAmount: state?.settings?.monthlySavingsGoal ?? DEFAULT_MONTHLY_SAVINGS_GOAL, goalCurrency: BASE_SAVINGS_CURRENCY, frozen: false };
  }

  setSavingsGoalForMonth(state, monthKey, goalAmount, goalCurrency = BASE_SAVINGS_CURRENCY) {
    if (!state.savings_goals || typeof state.savings_goals !== 'object' || Array.isArray(state.savings_goals)) state.savings_goals = {};
    if (state.month_closures?.[monthKey]?.status === 'closed') return { ok: false, error: 'الشهر مغلق؛ أعد فتحه أولاً قبل تعديل هدفه' };
    const now = new Date().toISOString();
    state.savings_goals[monthKey] = { goalAmount: Number(goalAmount), goalCurrency: String(goalCurrency || BASE_SAVINGS_CURRENCY).toUpperCase(), updatedAt: now };
    this.save(state);
    return { ok: true, goal: state.savings_goals[monthKey] };
  }

  closeMonth(state, monthKey) {
    if (!state.month_closures || typeof state.month_closures !== 'object') state.month_closures = {};
    const existing = state.month_closures[monthKey];
    if (existing?.status === 'closed') return { ok: true, alreadyClosed: true, closure: existing };
    const plannedCount = (state.transactions || []).filter((tx) => tx.status === TRANSACTION_STATUSES.PLANNED && typeof tx.date === 'string' && tx.date.startsWith(monthKey)).length;
    if (plannedCount > 0) return { ok: false, error: `يوجد ${plannedCount} حركة مخططة غير منفذة في هذا الشهر؛ أكّد تنفيذها أو احذفها قبل الإغلاق` };
    let bounds;
    try { bounds = getMonthBounds(monthKey); } catch { return { ok: false, error: 'صيغة الشهر غير صالحة' }; }
    const goalInfo = this.getSavingsGoalForMonth(state, monthKey);
    const netByCurrency = {};
    for (const sv of state.savings_entries || []) {
      if (typeof sv.date !== 'string' || sv.date < bounds.start || sv.date > bounds.end) continue;
      const code = String(sv.currency || '').toUpperCase();
      const dec = code === 'SYP' ? 0 : 2;
      const delta = sv.direction === 'withdraw' ? -(Number(sv.amount) || 0) : (Number(sv.amount) || 0);
      netByCurrency[code] = roundMoney((netByCurrency[code] || 0) + delta, dec);
    }
    const carriedByCurrency = {};
    for (const [code, net] of Object.entries(netByCurrency)) carriedByCurrency[code] = Math.max(0, net);
    const now = new Date().toISOString();
    const closure = {
      month: monthKey, status: 'closed', closureId: generateId('close'),
      goalAmount: goalInfo.goalAmount, goalCurrency: goalInfo.goalCurrency,
      achievedByCurrency: { ...netByCurrency }, carriedByCurrency,
      exchangeRateUsdToSyp: Number(state.settings?.exchangeRateUsdToSyp) > 0 ? Number(state.settings.exchangeRateUsdToSyp) : null,
      exchangeRateUpdatedAt: state.settings?.exchangeRateUpdatedAt || null,
      closedAt: now, updatedAt: now
    };
    state.month_closures[monthKey] = closure;
    const report = buildMonthlyReportSnapshot(state, monthKey);
    if (!state.monthly_reports || typeof state.monthly_reports !== 'object') state.monthly_reports = {};
    state.monthly_reports[monthKey] = report;
    this.appendAudit(state, { type: 'month_closed', month: monthKey, closureId: closure.closureId, carriedByCurrency });
    this.save(state);
    return { ok: true, closure, report };
  }

  reopenMonth(state, monthKey) {
    if (!state.month_closures?.[monthKey] || state.month_closures[monthKey].status !== 'closed') return { ok: false, error: 'الشهر غير مغلق' };
    const laterClosed = Object.keys(state.month_closures).filter((k) => k > monthKey && state.month_closures[k]?.status === 'closed');
    if (laterClosed.length > 0) return { ok: false, error: `لا يمكن إعادة فتح ${monthKey} قبل إعادة فتح الأشهر اللاحقة المغلقة: ${laterClosed.sort().join('، ')}` };
    const prev = state.month_closures[monthKey];
    const now = new Date().toISOString();
    state.month_closures[monthKey] = { ...prev, status: 'open', reopenedAt: now, updatedAt: now };
    if (state.monthly_reports) delete state.monthly_reports[monthKey];
    this.appendAudit(state, { type: 'month_reopened', month: monthKey, closureId: prev.closureId, carriedByCurrency: prev.carriedByCurrency });
    this.save(state);
    return { ok: true, closure: state.month_closures[monthKey] };
  }

  confirmPlannedTransaction(state, id) {
    const tx = (state.transactions || []).find((t) => t.id === id);
    if (!tx) return { ok: false, error: 'الحركة غير موجودة' };
    if (tx.status !== TRANSACTION_STATUSES.PLANNED) return { ok: true, alreadyExecuted: true, record: tx };
    tx.status = TRANSACTION_STATUSES.EXECUTED;
    tx.updatedAt = new Date().toISOString();
    this.appendAudit(state, { type: 'planned_confirmed', transactionId: id, date: tx.date, amount: tx.amount, currency: tx.currency });
    this.save(state);
    return { ok: true, record: tx };
  }

  restorePreMigrationBackup() {
    const backup = this.getPreMigrationBackup();
    if (!backup?.data) return null;
    this.isLockedCorrupted = false;
    const store = this.getStorage();
    if (store) {
      try {
        store.setItem(this.storageKey, JSON.stringify(backup.data));
        store.removeItem(this.preMigrationKey);
      } catch (err) {
        console.error('Failed to restore pre-migration backup:', err);
      }
    }
    return normalizeUserData(backup.data);
  }

  getRescueRaw() {
    const store = this.getStorage();
    if (!store) return null;
    try {
      return store.getItem(this.rescueKey);
    } catch {
      return null;
    }
  }

  clearCorruptedAndReset() {
    const store = this.getStorage();
    this.isLockedCorrupted = false;
    const fresh = createInitialUserData();
    if (store) {
      try {
        store.setItem(this.storageKey, JSON.stringify(fresh));
        store.removeItem(this.rescueKey);
      } catch (err) {
        console.error('Failed to reset storage:', err);
      }
    }
    return fresh;
  }

  save(state, { force = false } = {}) {
    if (this.isLockedCorrupted && !force) {
      return false;
    }
    const store = this.getStorage();
    if (!store) return false;
    try {
      const normalized = normalizeUserData(state);
      store.setItem(this.storageKey, JSON.stringify(normalized));
      return true;
    } catch (err) {
      console.error('Failed to save local storage state:', err);
      return false;
    }
  }

  rememberLastCurrency(state, kind, currencyCode) {
    if (!state.settings) return;
    const code = String(currencyCode || '').trim().toUpperCase();
    if (!SUPPORTED_CURRENCY_CODES.includes(code)) return;
    if (!state.settings.lastCurrencies || typeof state.settings.lastCurrencies !== 'object') {
      state.settings.lastCurrencies = {
        income: BASE_SAVINGS_CURRENCY,
        expense: BASE_SAVINGS_CURRENCY,
        saving: BASE_SAVINGS_CURRENCY,
        debt: BASE_SAVINGS_CURRENCY
      };
    }
    if (kind === 'income' || kind === 'expense' || kind === 'saving' || kind === 'debt') {
      state.settings.lastCurrencies[kind] = code;
    }
  }

  // ---- Transactions ----
  addTransaction(state, input) {
    const now = new Date().toISOString();
    const record = {
      id: generateId(input.type === 'income' ? 'inc' : 'exp'),
      type: input.type,
      amount: Number(input.amount),
      currency: input.currency.toUpperCase(),
      date: input.date,
      note: input.note || '',
      status: input.status === TRANSACTION_STATUSES.PLANNED ? TRANSACTION_STATUSES.PLANNED : TRANSACTION_STATUSES.EXECUTED,
      createdAt: now,
      updatedAt: now
    };
    if (input.type === 'income') record.source = input.source;
    else record.category = input.category;

    state.transactions.push(record);
    this.rememberLastCurrency(state, input.type, record.currency);
    this.save(state);
    return record;
  }

  updateTransaction(state, id, patch) {
    const idx = state.transactions.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const prev = state.transactions[idx];
    const nextType = patch.type === 'income' || patch.type === 'expense' ? patch.type : prev.type;
    const now = new Date().toISOString();
    const updated = {
      id: prev.id,
      type: nextType,
      amount: Number(patch.amount),
      currency: patch.currency.toUpperCase(),
      date: patch.date,
      note: patch.note || '',
      status: patch.status === TRANSACTION_STATUSES.PLANNED ? TRANSACTION_STATUSES.PLANNED : (patch.status === TRANSACTION_STATUSES.EXECUTED ? TRANSACTION_STATUSES.EXECUTED : (prev.status === TRANSACTION_STATUSES.PLANNED ? TRANSACTION_STATUSES.PLANNED : TRANSACTION_STATUSES.EXECUTED)),
      createdAt: prev.createdAt,
      updatedAt: now
    };
    if (nextType === 'income') updated.source = patch.source;
    else updated.category = patch.category;

    state.transactions[idx] = updated;
    this.rememberLastCurrency(state, nextType, updated.currency);
    this.save(state);
    return updated;
  }

  deleteTransaction(state, id) {
    const idx = state.transactions.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const [removed] = state.transactions.splice(idx, 1);
    this.addTombstone(state, 'transactions', removed.id);
    this.save(state);
    return removed;
  }

  restoreTransaction(state, record) {
    if (!record || !record.id) return false;
    if (state.transactions.some((t) => t.id === record.id)) return false;
    state.transactions.push({ ...record });
    this.save(state);
    return true;
  }

  // ---- Savings goal entries (deposit / withdraw) ----
  addSaving(state, input) {
    const now = new Date().toISOString();
    const record = {
      id: generateId('sav'),
      direction: input.direction === SAVING_DIRECTIONS.WITHDRAW ? SAVING_DIRECTIONS.WITHDRAW : SAVING_DIRECTIONS.DEPOSIT,
      amount: Number(input.amount),
      currency: input.currency.toUpperCase(),
      date: input.date,
      note: input.note || '',
      createdAt: now,
      updatedAt: now
    };
    state.savings_entries.push(record);
    this.rememberLastCurrency(state, 'saving', record.currency);
    this.save(state);
    return record;
  }

  addCurrencyConversion(state, input) {
    if (!Array.isArray(state.currency_conversions)) state.currency_conversions = [];
    const position = calculateFinancialPosition(state, input.fromCurrency, state.currencies);
    if (position.availableBalance + 1e-9 < input.fromAmount) {
      return { ok: false, error: 'الرصيد المتاح بالعملة المصدر غير كافٍ للتحويل' };
    }

    const now = new Date().toISOString();
    const record = {
      id: generateId('conv'),
      fromCurrency: input.fromCurrency,
      toCurrency: input.toCurrency,
      fromAmount: Number(input.fromAmount),
      toAmount: Number(input.toAmount),
      exchangeRate: Number(input.exchangeRate),
      date: input.date,
      note: input.note || '',
      createdAt: now,
      updatedAt: now
    };
    state.currency_conversions.push(record);
    this.save(state);
    return { ok: true, record };
  }

  updateCurrencyConversion(state, id, input) {
    if (!Array.isArray(state.currency_conversions)) return { ok: false, error: 'سجل التحويل غير موجود' };
    const idx = state.currency_conversions.findIndex((conversion) => conversion.id === id);
    if (idx === -1) return { ok: false, error: 'سجل التحويل غير موجود' };

    const conversionsWithoutCurrent = state.currency_conversions.filter((conversion) => conversion.id !== id);
    const position = calculateFinancialPosition(
      { ...state, currency_conversions: conversionsWithoutCurrent },
      input.fromCurrency,
      state.currencies
    );
    if (position.availableBalance + 1e-9 < input.fromAmount) {
      return { ok: false, error: 'الرصيد المتاح بالعملة المصدر غير كافٍ للتحويل' };
    }

    const prev = state.currency_conversions[idx];
    const updated = {
      ...prev,
      fromCurrency: input.fromCurrency,
      toCurrency: input.toCurrency,
      fromAmount: Number(input.fromAmount),
      toAmount: Number(input.toAmount),
      exchangeRate: Number(input.exchangeRate),
      date: input.date,
      note: input.note || '',
      updatedAt: new Date().toISOString()
    };
    state.currency_conversions[idx] = updated;
    this.save(state);
    return { ok: true, record: updated };
  }

  deleteCurrencyConversion(state, id) {
    if (!Array.isArray(state.currency_conversions)) return null;
    const idx = state.currency_conversions.findIndex((conversion) => conversion.id === id);
    if (idx === -1) return null;
    const [removed] = state.currency_conversions.splice(idx, 1);
    this.save(state);
    return removed;
  }

  restoreCurrencyConversion(state, record) {
    if (!record?.id) return false;
    if (!Array.isArray(state.currency_conversions)) state.currency_conversions = [];
    if (state.currency_conversions.some((conversion) => conversion.id === record.id)) return false;
    state.currency_conversions.push({ ...record });
    this.save(state);
    return true;
  }

  updateSaving(state, id, patch) {
    const idx = state.savings_entries.findIndex((s) => s.id === id);
    if (idx === -1) return null;
    const prev = state.savings_entries[idx];
    const nextDir = patch.direction === undefined
      ? (prev.direction === SAVING_DIRECTIONS.WITHDRAW ? SAVING_DIRECTIONS.WITHDRAW : SAVING_DIRECTIONS.DEPOSIT)
      : (patch.direction === SAVING_DIRECTIONS.WITHDRAW ? SAVING_DIRECTIONS.WITHDRAW : SAVING_DIRECTIONS.DEPOSIT);
    const updated = {
      id: prev.id,
      direction: nextDir,
      amount: Number(patch.amount),
      currency: patch.currency.toUpperCase(),
      date: patch.date,
      note: patch.note || '',
      createdAt: prev.createdAt,
      updatedAt: new Date().toISOString()
    };
    state.savings_entries[idx] = updated;
    this.rememberLastCurrency(state, 'saving', updated.currency);
    this.save(state);
    return updated;
  }

  deleteSaving(state, id) {
    const idx = state.savings_entries.findIndex((s) => s.id === id);
    if (idx === -1) return null;
    const [removed] = state.savings_entries.splice(idx, 1);
    this.addTombstone(state, 'savings_entries', removed.id);
    this.save(state);
    return removed;
  }

  restoreSaving(state, record) {
    if (!record || !record.id) return false;
    if (state.savings_entries.some((s) => s.id === record.id)) return false;
    state.savings_entries.push({ ...record });
    this.save(state);
    return true;
  }

  // ---- Debts (Explicit cash impact via affectsBalance) ----
  addDebt(state, input) {
    if (!Array.isArray(state.debts)) state.debts = [];
    const now = new Date().toISOString();
    const record = {
      id: generateId('dbt'),
      personName: input.personName.trim(),
      direction: input.direction === 'owed_to_me' ? 'owed_to_me' : 'owe',
      affectsBalance: input.affectsBalance === undefined ? true : Boolean(input.affectsBalance),
      amount: Number(input.amount),
      currency: String(input.currency).toUpperCase(),
      date: input.date,
      dueDate: input.dueDate || '',
      note: input.note || '',
      payments: [],
      createdAt: now,
      updatedAt: now
    };
    state.debts.push(record);
    this.rememberLastCurrency(state, 'debt', record.currency);
    this.save(state);
    return record;
  }

  updateDebt(state, id, patch) {
    if (!Array.isArray(state.debts)) return { ok: false, error: 'سجل الدين غير موجود' };
    const idx = state.debts.findIndex((d) => d.id === id);
    if (idx === -1) return { ok: false, error: 'سجل الدين غير موجود' };
    const prev = state.debts[idx];
    const paid = getDebtPaidAmount(prev, state.currencies);
    const nextCurrency = String(patch.currency || prev.currency).toUpperCase();
    const nextAmount = Number(patch.amount);

    if (paid > 0 && nextCurrency !== prev.currency) {
      return { ok: false, error: 'لا يمكن تغيير عملة الدين بعد تسجيل دفعات عليه' };
    }
    if (nextAmount < paid) {
      return { ok: false, error: `لا يمكن أن يقل مبلغ الدين عن مجموع الدفعات المسجلة (${paid} ${prev.currency})` };
    }

    const updated = {
      ...prev,
      personName: patch.personName.trim(),
      direction: patch.direction === 'owed_to_me' ? 'owed_to_me' : 'owe',
      affectsBalance: patch.affectsBalance === undefined ? (prev.affectsBalance === true) : Boolean(patch.affectsBalance),
      amount: nextAmount,
      currency: nextCurrency,
      date: patch.date,
      dueDate: patch.dueDate || '',
      note: patch.note || '',
      updatedAt: new Date().toISOString()
    };
    if (paid > 0 && updated.direction !== prev.direction) {
      this.appendAudit(state, { type: 'debt_direction_changed', debtId: id, before: prev.direction, after: updated.direction, paidAmount: paid, affectsBalance: updated.affectsBalance });
    }
    state.debts[idx] = updated;
    this.rememberLastCurrency(state, 'debt', updated.currency);
    this.save(state);
    return { ok: true, item: updated };
  }

  deleteDebt(state, id) {
    if (!Array.isArray(state.debts)) return null;
    const idx = state.debts.findIndex((d) => d.id === id);
    if (idx === -1) return null;
    const [removed] = state.debts.splice(idx, 1);
    this.addTombstone(state, 'debts', removed.id);
    this.save(state);
    return removed;
  }

  restoreDebt(state, debt) {
    if (!debt || !debt.id) return false;
    if (!Array.isArray(state.debts)) state.debts = [];
    if (state.debts.some((d) => d.id === debt.id)) return false;
    state.debts.push({ ...debt, payments: Array.isArray(debt.payments) ? debt.payments.map((p) => ({ ...p })) : [] });
    this.save(state);
    return true;
  }

  addDebtPayment(state, debtId, input) {
    if (!Array.isArray(state.debts)) return { ok: false, error: 'سجل الدين غير موجود' };
    const debt = state.debts.find((d) => d.id === debtId);
    if (!debt) return { ok: false, error: 'سجل الدين غير موجود' };
    if (!Array.isArray(debt.payments)) debt.payments = [];

    const dec = debt.currency === 'SYP' ? 0 : 2;
    const factor = 10 ** dec;
    const alreadyPaid = getDebtPaidAmount(debt, state.currencies);
    const maxRemainingInt = Math.max(0, Math.round(Number(debt.amount) * factor) - Math.round(alreadyPaid * factor));
    const payInt = Math.round(Number(input.amount) * factor);
    if (payInt <= 0) {
      return { ok: false, error: 'يجب أن يكون مبلغ الدفعة أكبر من صفر' };
    }
    if (payInt > maxRemainingInt) {
      return { ok: false, error: `الدفعة تتجاوز المبلغ المتبقي (${maxRemainingInt / factor} ${debt.currency})` };
    }

    const payment = {
      id: generateId('pay'),
      amount: payInt / factor,
      date: input.date,
      note: input.note || '',
      affectsBalance: input.affectsBalance !== false,
      createdAt: new Date().toISOString()
    };
    debt.payments.push(payment);
    debt.updatedAt = payment.createdAt;
    this.save(state);
    return { ok: true, payment, debt };
  }

  deleteDebtPayment(state, debtId, paymentId) {
    if (!Array.isArray(state.debts)) return null;
    const debt = state.debts.find((d) => d.id === debtId);
    if (!debt || !Array.isArray(debt.payments)) return null;
    const idx = debt.payments.findIndex((p) => p.id === paymentId);
    if (idx === -1) return null;
    const [removed] = debt.payments.splice(idx, 1);
    debt.updatedAt = new Date().toISOString();
    this.save(state);
    return removed;
  }

  restoreDebtPayment(state, debtId, payment) {
    if (!Array.isArray(state.debts) || !payment?.id) return false;
    const debt = state.debts.find((d) => d.id === debtId);
    if (!debt) return false;
    if (!Array.isArray(debt.payments)) debt.payments = [];
    if (debt.payments.some((p) => p.id === payment.id)) return false;
    debt.payments.push({ ...payment });
    debt.updatedAt = new Date().toISOString();
    this.save(state);
    return true;
  }

  // ---- Usage & Full CRUD: Categories ----
  getCategoryUsageCount(state, name) {
    const target = String(name || '');
    return (state.transactions || []).filter((t) => t.type === 'expense' && t.category === target).length;
  }

  isCategoryInUse(state, name) {
    return this.getCategoryUsageCount(state, name) > 0;
  }

  addCategory(state, name) {
    const now = new Date().toISOString();
    const item = { id: generateId('cat'), name, isDefault: false, active: true, createdAt: now };
    state.categories.push(item);
    this.save(state);
    return item;
  }

  updateCategory(state, id, newName) {
    const item = state.categories.find((c) => c.id === id);
    if (!item) return { ok: false, error: 'التصنيف غير موجود' };
    const oldName = item.name;
    item.name = newName;
    if (oldName !== newName) {
      for (const tx of state.transactions) {
        if (tx.type === 'expense' && tx.category === oldName) {
          tx.category = newName;
          tx.updatedAt = new Date().toISOString();
        }
      }
    }
    this.save(state);
    return { ok: true, item, oldName };
  }

  toggleCategoryActive(state, id) {
    const item = state.categories.find((c) => c.id === id);
    if (!item) return { ok: false, error: 'التصنيف غير موجود' };
    if (item.active !== false) {
      const activeCount = state.categories.filter((c) => c.active !== false).length;
      if (activeCount <= 1) {
        return { ok: false, error: 'يجب إبقاء تصنيف واحد مفعّل على الأقل' };
      }
      item.active = false;
    } else {
      item.active = true;
    }
    this.save(state);
    return { ok: true, item };
  }

  deleteCategory(state, id) {
    const idx = state.categories.findIndex((c) => c.id === id);
    if (idx === -1) return { ok: false, error: 'التصنيف غير موجود' };
    if (state.categories.length <= 1) {
      return { ok: false, error: 'يجب إبقاء تصنيف واحد على الأقل' };
    }
    const item = state.categories[idx];
    const used = this.getCategoryUsageCount(state, item.name);
    // Safe delete: historical transactions keep their original category label untouched.
    state.categories.splice(idx, 1);
    this.save(state);
    return { ok: true, removed: item, affectedTransactions: used };
  }

  restoreCategory(state, item) {
    if (!item || !item.id) return false;
    if (state.categories.some((c) => c.id === item.id)) return false;
    state.categories.push({ ...item });
    this.save(state);
    return true;
  }

  // ---- Usage & Full CRUD: Income Sources ----
  getIncomeSourceUsageCount(state, name) {
    const target = String(name || '');
    return (state.transactions || []).filter((t) => t.type === 'income' && t.source === target).length;
  }

  isIncomeSourceInUse(state, name) {
    return this.getIncomeSourceUsageCount(state, name) > 0;
  }

  addIncomeSource(state, name) {
    const now = new Date().toISOString();
    const item = { id: generateId('src'), name, isDefault: false, active: true, createdAt: now };
    state.income_sources.push(item);
    this.save(state);
    return item;
  }

  updateIncomeSource(state, id, newName) {
    const item = state.income_sources.find((s) => s.id === id);
    if (!item) return { ok: false, error: 'مصدر الدخل غير موجود' };
    const oldName = item.name;
    item.name = newName;
    if (oldName !== newName) {
      for (const tx of state.transactions) {
        if (tx.type === 'income' && tx.source === oldName) {
          tx.source = newName;
          tx.updatedAt = new Date().toISOString();
        }
      }
    }
    this.save(state);
    return { ok: true, item, oldName };
  }

  toggleIncomeSourceActive(state, id) {
    const item = state.income_sources.find((s) => s.id === id);
    if (!item) return { ok: false, error: 'مصدر الدخل غير موجود' };
    if (item.active !== false) {
      const activeCount = state.income_sources.filter((s) => s.active !== false).length;
      if (activeCount <= 1) {
        return { ok: false, error: 'يجب إبقاء مصدر دخل واحد مفعّل على الأقل' };
      }
      item.active = false;
    } else {
      item.active = true;
    }
    this.save(state);
    return { ok: true, item };
  }

  deleteIncomeSource(state, id) {
    const idx = state.income_sources.findIndex((s) => s.id === id);
    if (idx === -1) return { ok: false, error: 'مصدر الدخل غير موجود' };
    if (state.income_sources.length <= 1) {
      return { ok: false, error: 'يجب إبقاء مصدر دخل واحد على الأقل' };
    }
    const item = state.income_sources[idx];
    const used = this.getIncomeSourceUsageCount(state, item.name);
    // Safe delete: historical transactions keep their original income source label untouched.
    state.income_sources.splice(idx, 1);
    this.save(state);
    return { ok: true, removed: item, affectedTransactions: used };
  }

  restoreIncomeSource(state, item) {
    if (!item || !item.id) return false;
    if (state.income_sources.some((s) => s.id === item.id)) return false;
    state.income_sources.push({ ...item });
    this.save(state);
    return true;
  }

  // ---- Currency Usage Inspection (Strictly read-only for SYP & USD) ----
  getCurrencyUsageCount(state, code) {
    const target = String(code || '').toUpperCase();
    const txCount = (state.transactions || []).filter((t) => String(t.currency).toUpperCase() === target).length;
    const svCount = (state.savings_entries || []).filter((s) => String(s.currency).toUpperCase() === target).length;
    const dbCount = (state.debts || []).filter((d) => String(d.currency).toUpperCase() === target).length;
    const conversionCount = (state.currency_conversions || []).filter((conversion) =>
      String(conversion.fromCurrency).toUpperCase() === target || String(conversion.toCurrency).toUpperCase() === target
    ).length;
    return txCount + svCount + dbCount + conversionCount;
  }

  addCurrency() {
    return { ok: false, error: 'تم اعتماد عملتين فقط (SYP و USD) ولا يُسمح بإضافة عملات جديدة.' };
  }

  updateSettings(state, patch) {
    state.settings = {
      ...state.settings,
      ...patch,
      baseCurrency: BASE_SAVINGS_CURRENCY,
      updatedAt: new Date().toISOString()
    };
    this.save(state);
    return state.settings;
  }

  updateExchangeRate(state, rate) {
    const num = Number(rate);
    if (!Number.isFinite(num) || num <= 0) {
      return { ok: false, error: 'يجب أن يكون سعر الصرف أكبر من صفر' };
    }
    const now = new Date().toISOString();
    state.settings = {
      ...state.settings,
      exchangeRateUsdToSyp: num,
      exchangeRateUpdatedAt: now,
      updatedAt: now
    };
    this.save(state);
    return { ok: true, exchangeRateUsdToSyp: num, exchangeRateUpdatedAt: now };
  }

  getPreImportBackup() {
    const store = this.getStorage();
    if (!store) return null;
    try {
      const raw = store.getItem(this.preImportKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !parsed.data) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  restorePreImportBackup() {
    const backup = this.getPreImportBackup();
    if (!backup || !backup.data) return null;
    this.isLockedCorrupted = false;
    const restored = normalizeUserData(backup.data);
    this.save(restored, { force: true });
    const store = this.getStorage();
    if (store) {
      try {
        store.removeItem(this.preImportKey);
      } catch {
        // ignore
      }
    }
    return restored;
  }

  replaceAll(importedData, { preserveBackup = true } = {}) {
    const store = this.getStorage();
    if (preserveBackup && store && !this.isLockedCorrupted) {
      try {
        const currentRaw = store.getItem(this.storageKey);
        if (currentRaw) {
          const parsed = JSON.parse(currentRaw);
          if (parsed && typeof parsed === 'object') {
            store.setItem(
              this.preImportKey,
              JSON.stringify({
                savedAt: new Date().toISOString(),
                data: parsed
              })
            );
          }
        }
      } catch (err) {
        console.warn('Could not save pre-import backup snapshot:', err);
      }
    }

    this.isLockedCorrupted = false;
    const normalized = normalizeUserData(importedData);
    this.save(normalized, { force: true });
    if (store) {
      try {
        store.removeItem(this.rescueKey);
      } catch {
        // ignore
      }
    }
    return normalized;
  }

  saveMonthlyReport(state, report) {
    if (!state.monthly_reports || typeof state.monthly_reports !== 'object') {
      state.monthly_reports = {};
    }
    state.monthly_reports[report.id] = report;
    this.save(state);
    return report;
  }
}
