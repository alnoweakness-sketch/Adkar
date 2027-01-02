export const APP_NAME = 'Adkar Finance';
export const SCHEMA_VERSION = 5;
export const DEFAULT_USER_ID = 'local-user';
export const BASE_SAVINGS_CURRENCY = 'SYP';
export const DEFAULT_MONTHLY_SAVINGS_GOAL = 300000;
export const DEFAULT_THEME = 'dark';
export const MAX_NOTE_LENGTH = 500;
export const MAX_NAME_LENGTH = 60;
export const MAX_AMOUNT = 999999999999;

export const SUPPORTED_CURRENCY_CODES = Object.freeze(['SYP', 'USD']);

export const INITIAL_CURRENCIES = Object.freeze([
  { code: 'SYP', name: 'ليرة سورية', symbol: 'ل.س', decimals: 0, isDefault: true, active: true },
  { code: 'USD', name: 'دولار أمريكي', symbol: '$', decimals: 2, isDefault: true, active: true }
]);

export const INITIAL_EXPENSE_CATEGORIES = Object.freeze([
  { id: 'cat-food', name: 'الطعام', isDefault: true, active: true },
  { id: 'cat-housing', name: 'السكن', isDefault: true, active: true },
  { id: 'cat-transport', name: 'النقل', isDefault: true, active: true },
  { id: 'cat-health', name: 'الصحة', isDefault: true, active: true },
  { id: 'cat-shopping', name: 'التسوق', isDefault: true, active: true },
  { id: 'cat-bills', name: 'الفواتير', isDefault: true, active: true },
  { id: 'cat-entertainment', name: 'الترفيه', isDefault: true, active: true },
  { id: 'cat-other', name: 'أخرى', isDefault: true, active: true }
]);

export const INITIAL_INCOME_SOURCES = Object.freeze([
  { id: 'src-salary', name: 'الراتب', isDefault: true, active: true },
  { id: 'src-freelance', name: 'عمل حر', isDefault: true, active: true },
  { id: 'src-business', name: 'تجارة / مشروع', isDefault: true, active: true },
  { id: 'src-gift', name: 'هدية / منحة', isDefault: true, active: true },
  { id: 'src-other', name: 'أخرى', isDefault: true, active: true }
]);

export const SAVING_DIRECTIONS = Object.freeze({
  DEPOSIT: 'deposit',
  WITHDRAW: 'withdraw'
});

export const DEBT_DIRECTIONS = Object.freeze({
  OWE: 'owe',
  OWED_TO_ME: 'owed_to_me'
});

export const DEBT_STATUSES = Object.freeze({
  UNPAID: 'unpaid',
  PARTIAL: 'partial',
  PAID: 'paid'
});

export const TRANSACTION_STATUSES = Object.freeze({
  EXECUTED: 'executed',
  PLANNED: 'planned'
});

export const STORAGE_KEYS = Object.freeze({
  DATA: 'adkar_finance_mvp_v1',
  RESCUE: 'adkar_finance_corrupted_rescue',
  PRE_IMPORT_BACKUP: 'adkar_finance_pre_import_backup',
  PRE_MIGRATION_BACKUP: 'adkar_finance_pre_v3_migration_backup',
  PRE_FINANCIAL_V4_BACKUP: 'adkar_finance_pre_financial_v4_backup',
  PRE_V5_BACKUP: 'adkar_finance_pre_v5_backup',
  LEGACY_CURRENCY_BACKUP: 'adkar_finance_legacy_currency_backup',
  THEME: 'adkar_finance_theme'
});
