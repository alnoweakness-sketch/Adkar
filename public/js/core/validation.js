import {
  DEBT_DIRECTIONS,
  MAX_AMOUNT,
  MAX_NAME_LENGTH,
  MAX_NOTE_LENGTH,
  SAVING_DIRECTIONS,
  SCHEMA_VERSION,
  SUPPORTED_CURRENCY_CODES,
  TRANSACTION_STATUSES
} from '../config/constants.js';
import { getDebtPaidAmount } from './debts.js';
import { formatNumber } from './format.js';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;
const CURRENCY_CODE_RE = /^[A-Z]{3,5}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function roundAmount(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

export function isValidISODate(value) {
  if (typeof value !== 'string') return false;
  const match = DATE_RE.exec(value.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function isValidMonthKey(value) {
  if (typeof value !== 'string') return false;
  const match = MONTH_RE.exec(value.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  return year >= 1970 && year <= 2100 && month >= 1 && month <= 12;
}

export function isValidCurrencyCode(code) {
  return typeof code === 'string' && CURRENCY_CODE_RE.test(code.trim().toUpperCase());
}

export function isValidId(id) {
  return typeof id === 'string' && SAFE_ID_RE.test(id);
}

function getCurrencyEntry(currencyCode, availableCurrencies = []) {
  if (!currencyCode) return null;
  const code = String(currencyCode).trim().toUpperCase();
  for (const item of availableCurrencies) {
    if (typeof item === 'object' && item && String(item.code).toUpperCase() === code) {
      return item;
    }
  }
  if (code === 'SYP') return { code: 'SYP', decimals: 0 };
  if (code === 'USD') return { code: 'USD', decimals: 2 };
  return null;
}

function getCurrencyCodes(availableCurrencies = []) {
  return availableCurrencies
    .map((c) => (typeof c === 'string' ? c : c?.code))
    .filter(Boolean)
    .map((c) => String(c).trim().toUpperCase());
}

export function cleanNumericString(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return String(raw);
  }
  if (typeof raw === 'string') {
    const cleaned = raw
      .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
      .replace(/,/g, '')
      .replace(/\s+/g, '')
      .trim();
    if (!cleaned || !/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
    return cleaned;
  }
  return null;
}

export function countDecimalPlaces(numStr) {
  const idx = String(numStr).indexOf('.');
  if (idx === -1) return 0;
  const frac = String(numStr).slice(idx + 1).replace(/0+$/, '');
  return frac.length;
}

export function normalizeAmount(raw, decimals = 4) {
  const cleaned = cleanNumericString(raw);
  if (cleaned === null) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  const safeDec = Number.isInteger(decimals) && decimals >= 0 && decimals <= 4 ? decimals : 4;
  const factor = 10 ** safeDec;
  return Math.round((num + Number.EPSILON * Math.sign(num || 1)) * factor) / factor;
}

export function validateAmount(raw, { decimals = 4, strictDecimals = false, currencyCode = '' } = {}) {
  const cleaned = cleanNumericString(raw);
  if (cleaned === null) {
    return { valid: false, error: 'يرجى إدخال مبلغ رقمي صحيح' };
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { valid: false, error: 'يرجى إدخال مبلغ رقمي صحيح' };
  }
  if (num <= 0) {
    return { valid: false, error: 'يجب أن يكون المبلغ أكبر من صفر' };
  }
  if (num > MAX_AMOUNT) {
    return { valid: false, error: 'المبلغ يتجاوز الحد الأقصى المسموح' };
  }

  const safeDec = Number.isInteger(decimals) && decimals >= 0 && decimals <= 4 ? decimals : 4;
  const fracDigits = countDecimalPlaces(cleaned);
  if (strictDecimals && fracDigits > safeDec) {
    const label = currencyCode ? `لعملة ${currencyCode}` : 'لهذه العملة';
    if (safeDec === 0) {
      return { valid: false, error: `المبلغ ${label} يجب أن يكون عدداً صحيحاً دون كسور عشرية` };
    }
    return { valid: false, error: `الحد الأقصى للخانات العشرية ${label} هو ${safeDec} خانات` };
  }

  const value = normalizeAmount(num, safeDec);
  if (value === null || value <= 0) {
    return { valid: false, error: 'يجب أن يكون المبلغ أكبر من صفر' };
  }
  return { valid: true, value };
}

export function validateExchangeRate(raw) {
  const cleaned = cleanNumericString(raw);
  if (cleaned === null) {
    return { valid: false, error: 'يرجى إدخال سعر صرف رقمي صحيح' };
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { valid: false, error: 'يرجى إدخال سعر صرف رقمي صحيح' };
  }
  if (num <= 0) {
    return { valid: false, error: 'يجب أن يكون سعر الصرف أكبر من صفر' };
  }
  if (num > MAX_AMOUNT) {
    return { valid: false, error: 'سعر الصرف يتجاوز الحد الأقصى المسموح' };
  }
  const fracDigits = countDecimalPlaces(cleaned);
  if (fracDigits > 4) {
    return { valid: false, error: 'الحد الأقصى للخانات العشرية هو 4 خانات' };
  }
  const value = normalizeAmount(num, 4);
  if (value === null || value <= 0) {
    return { valid: false, error: 'يجب أن يكون سعر الصرف أكبر من صفر' };
  }
  return { valid: true, value };
}

export function validateTransactionInput(input, availableCurrencies = SUPPORTED_CURRENCY_CODES) {
  const fieldErrors = {};
  const errors = [];
  const addError = (field, message) => {
    if (!fieldErrors[field]) fieldErrors[field] = message;
    errors.push(message);
  };

  const type = input?.type;
  if (type !== 'income' && type !== 'expense') {
    addError('type', 'نوع الحركة غير صالح');
  }

  const status = input?.status === undefined || input?.status === null || input?.status === ''
    ? TRANSACTION_STATUSES.EXECUTED
    : input.status;
  if (status !== TRANSACTION_STATUSES.EXECUTED && status !== TRANSACTION_STATUSES.PLANNED) {
    addError('status', 'حالة الحركة غير صالحة');
  }

  const codes = getCurrencyCodes(availableCurrencies);
  const currency = typeof input?.currency === 'string' ? input.currency.trim().toUpperCase() : '';
  let currencyDecimals = 2;
  let strictDecimals = false;

  if (!isValidCurrencyCode(currency)) {
    addError('currency', 'رمز العملة غير صالح');
  } else if (codes.length > 0 && !codes.includes(currency)) {
    addError('currency', 'العملات المعتمدة حالياً هي SYP و USD فقط');
  } else {
    const meta = getCurrencyEntry(currency, availableCurrencies);
    if (meta && Number.isInteger(meta.decimals)) {
      currencyDecimals = meta.decimals;
      strictDecimals = true;
    }
  }

  const amountCheck = validateAmount(input?.amount, {
    decimals: currencyDecimals,
    strictDecimals,
    currencyCode: currency
  });
  if (!amountCheck.valid) addError('amount', amountCheck.error);

  const date = typeof input?.date === 'string' ? input.date.trim() : '';
  if (!isValidISODate(date)) {
    addError('date', 'يرجى إدخال تاريخ صحيح');
  }

  const labelKey = type === 'income' ? 'source' : 'category';
  const rawLabel = typeof input?.[labelKey] === 'string' ? input[labelKey].trim() : '';
  if (!rawLabel) {
    addError('label', type === 'income' ? 'يرجى اختيار مصدر الدخل' : 'يرجى اختيار التصنيف');
  } else if (rawLabel.length > MAX_NAME_LENGTH) {
    addError('label', `يجب ألا يتجاوز الاسم ${MAX_NAME_LENGTH} حرفاً`);
  }

  const note = typeof input?.note === 'string' ? input.note.trim() : '';
  if (note.length > MAX_NOTE_LENGTH) {
    addError('note', `يجب ألا تتجاوز الملاحظة ${MAX_NOTE_LENGTH} حرفاً`);
  }

  if (errors.length > 0) {
    return { valid: false, errors, fieldErrors };
  }

  const value = {
    type,
    amount: amountCheck.value,
    currency,
    date,
    note,
    status
  };
  if (type === 'income') value.source = rawLabel;
  else value.category = rawLabel;
  return { valid: true, value };
}

export function validateOpeningBalanceInput(input, availableCurrencies = SUPPORTED_CURRENCY_CODES) {
  const fieldErrors = {};
  const errors = [];
  const addError = (field, message) => {
    if (!fieldErrors[field]) fieldErrors[field] = message;
    errors.push(message);
  };
  const codes = getCurrencyCodes(availableCurrencies);
  const currency = typeof input?.currency === 'string' ? input.currency.trim().toUpperCase() : '';
  if (!isValidCurrencyCode(currency)) {
    addError('currency', 'رمز العملة غير صالح');
  } else if (codes.length > 0 && !codes.includes(currency)) {
    addError('currency', 'العملات المعتمدة حالياً هي SYP و USD فقط');
  }
  const meta = getCurrencyEntry(currency, availableCurrencies);
  const decimals = meta?.decimals ?? (currency === 'SYP' ? 0 : 2);
  // Opening balances may be zero or negative (overdraft start); use direct check.
  const cleaned = cleanNumericString(input?.amount);
  let amount = null;
  if (cleaned === null) {
    addError('amount', 'يرجى إدخال مبلغ رصيد افتتاحي رقمي صحيح');
  } else {
    const num = Number(cleaned);
    if (!Number.isFinite(num) || Math.abs(num) > MAX_AMOUNT) {
      addError('amount', 'مبلغ الرصيد الافتتاحي غير صالح');
    } else if (countDecimalPlaces(cleaned) > decimals) {
      addError('amount', `المبلغ لعملة ${currency} يجب أن يكون بدقة ${decimals} خانات عشرية كحد أقصى`);
    } else {
      amount = normalizeAmount(num, decimals);
    }
  }
  const date = typeof input?.date === 'string' ? input.date.trim() : '';
  if (!isValidISODate(date)) addError('date', 'يرجى إدخال تاريخ بداية الرصيد صحيحاً');
  const note = typeof input?.note === 'string' ? input.note.trim() : '';
  if (note.length > MAX_NOTE_LENGTH) addError('note', `يجب ألا تتجاوز الملاحظة ${MAX_NOTE_LENGTH} حرفاً`);
  if (errors.length > 0) return { valid: false, errors, fieldErrors };
  return { valid: true, value: { currency, amount, date, note, active: input?.active !== false } };
}

export function validateSavingInput(input, availableCurrencies = SUPPORTED_CURRENCY_CODES) {
  const fieldErrors = {};
  const errors = [];
  const addError = (field, message) => {
    if (!fieldErrors[field]) fieldErrors[field] = message;
    errors.push(message);
  };

  const codes = getCurrencyCodes(availableCurrencies);
  const currency = typeof input?.currency === 'string' ? input.currency.trim().toUpperCase() : '';
  let currencyDecimals = 2;
  let strictDecimals = false;

  if (!isValidCurrencyCode(currency)) {
    addError('currency', 'رمز العملة غير صالح');
  } else if (codes.length > 0 && !codes.includes(currency)) {
    addError('currency', 'العملات المعتمدة حالياً هي SYP و USD فقط');
  } else {
    const meta = getCurrencyEntry(currency, availableCurrencies);
    if (meta && Number.isInteger(meta.decimals)) {
      currencyDecimals = meta.decimals;
      strictDecimals = true;
    }
  }

  const amountCheck = validateAmount(input?.amount, {
    decimals: currencyDecimals,
    strictDecimals,
    currencyCode: currency
  });
  if (!amountCheck.valid) addError('amount', amountCheck.error);

  const date = typeof input?.date === 'string' ? input.date.trim() : '';
  if (!isValidISODate(date)) {
    addError('date', 'يرجى إدخال تاريخ صحيح');
  }

  const note = typeof input?.note === 'string' ? input.note.trim() : '';
  if (note.length > MAX_NOTE_LENGTH) {
    addError('note', `يجب ألا تتجاوز الملاحظة ${MAX_NOTE_LENGTH} حرفاً`);
  }

  if (errors.length > 0) {
    return { valid: false, errors, fieldErrors };
  }

  const direction = input?.direction === SAVING_DIRECTIONS.WITHDRAW
    ? SAVING_DIRECTIONS.WITHDRAW
    : SAVING_DIRECTIONS.DEPOSIT;

  return {
    valid: true,
    value: {
      direction,
      amount: amountCheck.value,
      currency,
      date,
      note
    }
  };
}

export function validateCurrencyConversionInput(input, availableCurrencies = SUPPORTED_CURRENCY_CODES) {
  const fieldErrors = {};
  const errors = [];
  const addError = (field, message) => {
    if (!fieldErrors[field]) fieldErrors[field] = message;
    errors.push(message);
  };

  const codes = getCurrencyCodes(availableCurrencies);
  const fromCurrency = typeof input?.fromCurrency === 'string' ? input.fromCurrency.trim().toUpperCase() : '';
  const toCurrency = typeof input?.toCurrency === 'string' ? input.toCurrency.trim().toUpperCase() : '';

  if (!SUPPORTED_CURRENCY_CODES.includes(fromCurrency) || (codes.length > 0 && !codes.includes(fromCurrency))) {
    addError('fromCurrency', 'عملة التحويل المصدر غير صالحة');
  }
  if (!SUPPORTED_CURRENCY_CODES.includes(toCurrency) || (codes.length > 0 && !codes.includes(toCurrency))) {
    addError('toCurrency', 'عملة التحويل المستهدف غير صالحة');
  }
  if (fromCurrency && toCurrency && fromCurrency === toCurrency) {
    addError('toCurrency', 'يجب أن تكون عملتا التحويل مختلفتين');
  }

  const fromMeta = getCurrencyEntry(fromCurrency, availableCurrencies);
  const toMeta = getCurrencyEntry(toCurrency, availableCurrencies);
  const fromDecimals = fromMeta?.decimals ?? (fromCurrency === 'SYP' ? 0 : 2);
  const toDecimals = toMeta?.decimals ?? (toCurrency === 'SYP' ? 0 : 2);
  const fromAmountCheck = validateAmount(input?.fromAmount, {
    decimals: fromDecimals,
    strictDecimals: true,
    currencyCode: fromCurrency
  });
  if (!fromAmountCheck.valid) addError('fromAmount', fromAmountCheck.error);
  const toAmountCheck = validateAmount(input?.toAmount, {
    decimals: toDecimals,
    strictDecimals: true,
    currencyCode: toCurrency
  });
  if (!toAmountCheck.valid) addError('toAmount', toAmountCheck.error);

  const date = typeof input?.date === 'string' ? input.date.trim() : '';
  if (!isValidISODate(date)) addError('date', 'يرجى إدخال تاريخ صحيح');

  const note = typeof input?.note === 'string' ? input.note.trim() : '';
  if (note.length > MAX_NOTE_LENGTH) addError('note', `يجب ألا تتجاوز الملاحظة ${MAX_NOTE_LENGTH} حرفاً`);

  if (errors.length > 0) return { valid: false, errors, fieldErrors };

  const exchangeRate = fromCurrency === 'SYP'
    ? fromAmountCheck.value / toAmountCheck.value
    : toAmountCheck.value / fromAmountCheck.value;
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0 || exchangeRate > MAX_AMOUNT) {
    addError('exchangeRate', 'سعر صرف العملية غير صالح');
    return { valid: false, errors, fieldErrors };
  }

  return {
    valid: true,
    value: {
      fromCurrency,
      toCurrency,
      fromAmount: fromAmountCheck.value,
      toAmount: toAmountCheck.value,
      exchangeRate: roundAmount(exchangeRate, 4),
      date,
      note
    },
    fieldErrors
  };
}

export function validateDebtInput(input, allowedCurrencies = SUPPORTED_CURRENCY_CODES, { minAmount = 0 } = {}) {
  const fieldErrors = {};
  const errors = [];
  const addError = (field, message) => {
    if (!fieldErrors[field]) fieldErrors[field] = message;
    errors.push(message);
  };

  const personName = typeof input?.personName === 'string' ? input.personName.trim() : '';
  if (!personName) {
    addError('personName', 'يرجى إدخال اسم الشخص');
  } else if (personName.length > MAX_NAME_LENGTH) {
    addError('personName', `يجب ألا يتجاوز الاسم ${MAX_NAME_LENGTH} حرفاً`);
  }

  const direction = input?.direction;
  if (direction !== DEBT_DIRECTIONS.OWE && direction !== DEBT_DIRECTIONS.OWED_TO_ME) {
    addError('direction', 'يرجى اختيار نوع الدين (عليّ أو لي)');
  }

  const codes = getCurrencyCodes(allowedCurrencies);
  const currency = typeof input?.currency === 'string' ? input.currency.trim().toUpperCase() : '';
  let currencyDecimals = 2;
  let strictDecimals = false;

  if (!isValidCurrencyCode(currency)) {
    addError('currency', 'رمز العملة غير صالح');
  } else if (codes.length > 0 && !codes.includes(currency)) {
    addError('currency', 'العملات المعتمدة حالياً هي SYP و USD فقط');
  } else {
    const meta = getCurrencyEntry(currency, allowedCurrencies);
    if (meta && Number.isInteger(meta.decimals)) {
      currencyDecimals = meta.decimals;
      strictDecimals = true;
    }
  }

  const amountCheck = validateAmount(input?.amount, {
    decimals: currencyDecimals,
    strictDecimals,
    currencyCode: currency
  });
  if (!amountCheck.valid) {
    addError('amount', amountCheck.error);
  } else if (minAmount > 0 && amountCheck.value < minAmount) {
    addError('amount', `لا يمكن أن يكون مبلغ الدين أقل من مجموع الدفعات المسجّلة (${formatNumber(minAmount, currencyDecimals)} ${currency})`);
  }

  const date = typeof input?.date === 'string' ? input.date.trim() : '';
  if (!isValidISODate(date)) {
    addError('date', 'يرجى إدخال تاريخ دين صحيح');
  }

  const dueDate = typeof input?.dueDate === 'string' ? input.dueDate.trim() : '';
  if (dueDate && !isValidISODate(dueDate)) {
    addError('dueDate', 'تاريخ موعد السداد غير صالح');
  }

  const note = typeof input?.note === 'string' ? input.note.trim() : '';
  if (note.length > MAX_NOTE_LENGTH) {
    addError('note', `يجب ألا تتجاوز الملاحظة ${MAX_NOTE_LENGTH} حرفاً`);
  }

  if (errors.length > 0) {
    return { valid: false, errors, fieldErrors };
  }

  const affectsBalance = input?.affectsBalance === undefined ? true : Boolean(input.affectsBalance);

  return {
    valid: true,
    value: {
      personName,
      direction,
      affectsBalance,
      amount: amountCheck.value,
      currency,
      date,
      dueDate,
      note
    }
  };
}

export function validateDebtPaymentInput(input, debt, { excludePaymentId = null, knownCurrencies = [] } = {}) {
  const fieldErrors = {};
  const errors = [];
  const addError = (field, message) => {
    if (!fieldErrors[field]) fieldErrors[field] = message;
    errors.push(message);
  };

  if (!debt || typeof debt !== 'object') {
    return { valid: false, errors: ['سجل الدين غير موجود'], fieldErrors: { amount: 'سجل الدين غير موجود' } };
  }

  const meta = getCurrencyEntry(debt.currency, knownCurrencies) || {
    code: debt.currency,
    decimals: debt.currency === 'SYP' ? 0 : 2
  };
  const dec = meta.decimals;
  const factor = 10 ** dec;

  const amountCheck = validateAmount(input?.amount, {
    decimals: dec,
    strictDecimals: true,
    currencyCode: meta.code
  });
  if (!amountCheck.valid) {
    addError('amount', amountCheck.error);
  } else {
    const alreadyPaid = getDebtPaidAmount(debt, knownCurrencies, { excludePaymentId });
    const debtTotal = Number(debt.amount) || 0;
    const maxRemainingInt = Math.max(0, Math.round(debtTotal * factor) - Math.round(alreadyPaid * factor));
    const payInt = Math.round(amountCheck.value * factor);
    if (payInt > maxRemainingInt) {
      const remainingDisplay = formatNumber(maxRemainingInt / factor, dec);
      addError('amount', `الدفعة تتجاوز المبلغ المتبقي (${remainingDisplay} ${meta.code})`);
    }
  }

  const date = typeof input?.date === 'string' ? input.date.trim() : '';
  if (!isValidISODate(date)) {
    addError('date', 'يرجى إدخال تاريخ دفعة صحيح');
  }

  const note = typeof input?.note === 'string' ? input.note.trim() : '';
  if (note.length > MAX_NOTE_LENGTH) {
    addError('note', `يجب ألا تتجاوز الملاحظة ${MAX_NOTE_LENGTH} حرفاً`);
  }

  if (errors.length > 0) {
    return { valid: false, errors, fieldErrors };
  }

  const affectsBalance = input?.affectsBalance === undefined ? true : Boolean(input.affectsBalance);

  return {
    valid: true,
    value: {
      amount: amountCheck.value,
      date,
      note,
      affectsBalance
    }
  };
}

export function validateCurrencyInput(input, existingCodes = [], { isEdit = false } = {}) {
  const fieldErrors = {};
  const errors = [];
  const addError = (field, message) => {
    if (!fieldErrors[field]) fieldErrors[field] = message;
    errors.push(message);
  };

  const code = typeof input?.code === 'string' ? input.code.trim().toUpperCase() : '';
  if (!SUPPORTED_CURRENCY_CODES.includes(code)) {
    addError('code', 'العملات المعتمدة في التطبيق هي SYP و USD فقط');
  } else if (!isEdit && existingCodes.includes(code)) {
    addError('code', `العملة ${code} مضافة مسبقاً`);
  }

  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH) {
    addError('name', 'يرجى إدخال اسم عملة صالح (1-60 حرفاً)');
  }

  const symbol = typeof input?.symbol === 'string' ? input.symbol.trim() : code;
  if (!symbol || symbol.length > 8) {
    addError('symbol', 'رمز العرض يجب أن يكون بين 1 و 8 محارف');
  }

  const decimalsRaw = Number(input?.decimals);
  if (!Number.isInteger(decimalsRaw) || decimalsRaw < 0 || decimalsRaw > 4) {
    addError('decimals', 'عدد الخانات العشرية يجب أن يكون رقماً صحيحاً بين 0 و 4');
  }

  if (errors.length > 0) {
    return { valid: false, errors, fieldErrors };
  }

  return {
    valid: true,
    value: { code, name, symbol, decimals: decimalsRaw, isDefault: true, active: true }
  };
}

export function validateNamedItem(rawName, existingNames = [], label = 'العنصر') {
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name) {
    return { valid: false, error: `يرجى إدخال اسم ${label}` };
  }
  if (name.length > MAX_NAME_LENGTH) {
    return { valid: false, error: `يجب ألا يتجاوز اسم ${label} ${MAX_NAME_LENGTH} حرفاً` };
  }
  const normalizedExisting = existingNames.map((n) => String(n).trim().toLowerCase());
  if (normalizedExisting.includes(name.toLowerCase())) {
    return { valid: false, error: `${label} "${name}" موجود مسبقاً` };
  }
  return { valid: true, value: name };
}

export function validateBackupPayload(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['الملف لا يحتوي على كائن JSON صالح'] };
  }

  const isWrapped = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data);
  const data = isWrapped ? payload.data : payload;

  if (payload.app !== undefined && payload.app !== 'Adkar Finance') {
    errors.push('ملف النسخة الاحتياطية لا يخص تطبيق Adkar Finance');
  }

  if (payload.schemaVersion !== undefined && (!Number.isInteger(payload.schemaVersion) || payload.schemaVersion < 1 || payload.schemaVersion > SCHEMA_VERSION + 1)) {
    errors.push('إصدار مخطط النسخة الاحتياطية غير مدعوم');
  }

  const requiredArrays = ['transactions', 'savings_entries', 'currencies', 'categories', 'income_sources'];
  for (const key of requiredArrays) {
    if (!Array.isArray(data[key])) {
      errors.push(`القائمة (${key}) مفقودة أو غير صالحة`);
    }
  }

  if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) {
    errors.push('قسم الإعدادات (settings) مفقود في النسخة الاحتياطية');
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  // Validate currencies strictly (keep allowing legacy currencies in backup imports so historical data is never blocked)
  const currencyMap = new Map();
  const currencyList = [];
  for (let i = 0; i < data.currencies.length; i++) {
    const c = data.currencies[i];
    if (!c || typeof c !== 'object') {
      errors.push(`العملة رقم ${i + 1} غير صالحة`);
      break;
    }
    const code = typeof c.code === 'string' ? c.code.trim().toUpperCase() : '';
    const dec = c.decimals === undefined ? (code === 'SYP' ? 0 : 2) : Number(c.decimals);
    if (!isValidCurrencyCode(code) || typeof c.name !== 'string' || !c.name.trim() || c.name.trim().length > MAX_NAME_LENGTH) {
      errors.push(`العملة رقم ${i + 1} غير صالحة`);
      break;
    }
    if (!Number.isInteger(dec) || dec < 0 || dec > 4) {
      errors.push(`عدد الخانات العشرية للعملة ${code} غير صالح`);
      break;
    }
    if (currencyMap.has(code)) {
      errors.push(`رمز العملة ${code} مكرر داخل النسخة الاحتياطية`);
      break;
    }
    const normalizedCur = { ...c, code, decimals: dec };
    currencyMap.set(code, normalizedCur);
    currencyList.push(normalizedCur);
  }

  if (data.currencies.length === 0) {
    errors.push('يجب أن تحتوي النسخة الاحتياطية على عملة واحدة على الأقل');
  }
  if (errors.length > 0) return { valid: false, errors };

  const baseCur = typeof data.settings.baseCurrency === 'string'
    ? data.settings.baseCurrency.trim().toUpperCase()
    : 'SYP';
  if (!currencyMap.has(baseCur)) {
    errors.push(`العملة الأساسية (${baseCur}) غير موجودة في قائمة العملات`);
    return { valid: false, errors };
  }

  const goalCheck = validateAmount(data.settings.monthlySavingsGoal, {
    decimals: currencyMap.get(baseCur).decimals,
    strictDecimals: true,
    currencyCode: baseCur
  });
  if (!goalCheck.valid) {
    errors.push(`هدف الادخار الشهري غير صالح: ${goalCheck.error}`);
    return { valid: false, errors };
  }

  for (const [key, label] of [['categories', 'التصنيف'], ['income_sources', 'مصدر الدخل']]) {
    const seenIds = new Set();
    for (let i = 0; i < data[key].length; i++) {
      const item = data[key][i];
      if (!item || typeof item !== 'object' || typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > MAX_NAME_LENGTH) {
        errors.push(`${label} رقم ${i + 1} غير صالح`);
        break;
      }
      if (!item.id || !isValidId(item.id) || seenIds.has(item.id)) {
        errors.push(`معرّف ${label} رقم ${i + 1} غير صالح أو مكرر`);
        break;
      }
      seenIds.add(item.id);
    }
    if (errors.length > 0) return { valid: false, errors };
  }

  const seenTxIds = new Set();
  const legacyCurrenciesFound = new Set();
  for (let i = 0; i < data.transactions.length; i++) {
    const tx = data.transactions[i];
    const check = validateTransactionInput(tx, currencyList);
    if (!check.valid) {
      errors.push(`الحركة رقم ${i + 1}: ${check.errors.join('، ')}`);
      break;
    }
    if (!tx.id || !isValidId(tx.id) || seenTxIds.has(tx.id)) {
      errors.push(`معرّف الحركة رقم ${i + 1} غير صالح أو مكرر`);
      break;
    }
    seenTxIds.add(tx.id);
    if (!SUPPORTED_CURRENCY_CODES.includes(check.value.currency)) {
      legacyCurrenciesFound.add(check.value.currency);
    }
  }
  if (errors.length > 0) return { valid: false, errors };

  const seenSavIds = new Set();
  for (let i = 0; i < data.savings_entries.length; i++) {
    const sv = data.savings_entries[i];
    const check = validateSavingInput(sv, currencyList);
    if (!check.valid) {
      errors.push(`إدخال الادخار رقم ${i + 1}: ${check.errors.join('، ')}`);
      break;
    }
    if (!sv.id || !isValidId(sv.id) || seenSavIds.has(sv.id)) {
      errors.push(`معرّف إدخال الادخار رقم ${i + 1} غير صالح أو مكرر`);
      break;
    }
    seenSavIds.add(sv.id);
    if (!SUPPORTED_CURRENCY_CODES.includes(check.value.currency)) {
      legacyCurrenciesFound.add(check.value.currency);
    }
  }
  if (errors.length > 0) return { valid: false, errors };

  const conversions = Array.isArray(data.currency_conversions) ? data.currency_conversions : [];
  if (data.currency_conversions !== undefined && !Array.isArray(data.currency_conversions)) {
    return { valid: false, errors: ['قسم التحويلات بين العملات غير صالح'] };
  }
  const seenConversionIds = new Set();
  for (let i = 0; i < conversions.length; i++) {
    const conversion = conversions[i];
    if (!conversion || typeof conversion !== 'object') {
      errors.push(`التحويل رقم ${i + 1} غير صالح`);
      break;
    }
    if (!conversion.id || !isValidId(conversion.id) || seenConversionIds.has(conversion.id)) {
      errors.push(`معرّف التحويل رقم ${i + 1} غير صالح أو مكرر`);
      break;
    }
    const check = validateCurrencyConversionInput(
      {
        fromCurrency: conversion.fromCurrency,
        toCurrency: conversion.toCurrency,
        fromAmount: conversion.fromAmount,
        toAmount: conversion.toAmount,
        date: conversion.date,
        note: conversion.note
      },
      currencyList
    );
    if (!check.valid) {
      errors.push(`التحويل رقم ${i + 1}: ${check.errors.join('، ')}`);
      break;
    }
    if (check.value.exchangeRate !== Number(conversion.exchangeRate)) {
      errors.push(`سعر التحويل رقم ${i + 1} غير صحيح`);
      break;
    }
    seenConversionIds.add(conversion.id);
  }
  if (errors.length > 0) return { valid: false, errors };

  // Validate debts if present (optional for backwards compatibility with schemaVersion 1 backups)
  const debts = Array.isArray(data.debts) ? data.debts : [];
  if (data.debts !== undefined && !Array.isArray(data.debts)) {
    return { valid: false, errors: ['قسم الديون (debts) غير صالح'] };
  }
  const seenDebtIds = new Set();
  for (let i = 0; i < debts.length; i++) {
    const d = debts[i];
    const dCheck = validateDebtInput(d, currencyList);
    if (!dCheck.valid) {
      errors.push(`الدين رقم ${i + 1}: ${dCheck.errors.join('، ')}`);
      break;
    }
    if (!d.id || !isValidId(d.id) || seenDebtIds.has(d.id)) {
      errors.push(`معرّف الدين رقم ${i + 1} غير صالح أو مكرر`);
      break;
    }
    seenDebtIds.add(d.id);
    if (!SUPPORTED_CURRENCY_CODES.includes(dCheck.value.currency)) {
      legacyCurrenciesFound.add(dCheck.value.currency);
    }

    if (d.payments !== undefined && !Array.isArray(d.payments)) {
      errors.push(`قائمة دفعات الدين رقم ${i + 1} غير صالحة`);
      break;
    }
    const payments = Array.isArray(d.payments) ? d.payments : [];
    const seenPayIds = new Set();
    const curMeta = currencyMap.get(dCheck.value.currency);
    const factor = 10 ** curMeta.decimals;
    let paidInt = 0;
    for (let j = 0; j < payments.length; j++) {
      const p = payments[j];
      if (!p || typeof p !== 'object' || !p.id || !isValidId(p.id) || seenPayIds.has(p.id)) {
        errors.push(`معرّف الدفعة رقم ${j + 1} في الدين رقم ${i + 1} غير صالح أو مكرر`);
        break;
      }
      seenPayIds.add(p.id);
      const pAmt = validateAmount(p.amount, { decimals: curMeta.decimals, strictDecimals: true, currencyCode: curMeta.code });
      if (!pAmt.valid || !isValidISODate(String(p.date || '').trim())) {
        errors.push(`بيانات الدفعة رقم ${j + 1} في الدين رقم ${i + 1} غير صالحة`);
        break;
      }
      paidInt += Math.round(pAmt.value * factor);
    }
    if (errors.length > 0) break;
    if (paidInt > Math.round(dCheck.value.amount * factor)) {
      errors.push(`مجموع دفعات الدين رقم ${i + 1} يتجاوز قيمته الأصلية`);
      break;
    }
  }
  if (errors.length > 0) return { valid: false, errors };

  if (data.monthly_reports !== undefined) {
    if (!data.monthly_reports || typeof data.monthly_reports !== 'object' || Array.isArray(data.monthly_reports)) {
      return { valid: false, errors: ['قسم التقارير الشهرية (monthly_reports) غير صالح'] };
    }
    for (const [key, rep] of Object.entries(data.monthly_reports)) {
      if (!isValidMonthKey(key) || !rep || typeof rep !== 'object' || Array.isArray(rep)) {
        return { valid: false, errors: [`تقرير الشهر (${key}) غير صالح`] };
      }
    }
  }

  // v5: opening balances (optional for legacy backups; validated strictly when present)
  const openingBalances = data.opening_balances === undefined ? [] : data.opening_balances;
  if (!Array.isArray(openingBalances)) {
    return { valid: false, errors: ['قسم الأرصدة الافتتاحية (opening_balances) غير صالح'] };
  }
  {
    const seenObIds = new Set();
    const seenObCurrencies = new Set();
    for (let i = 0; i < openingBalances.length; i++) {
      const ob = openingBalances[i];
      const check = validateOpeningBalanceInput(ob, currencyList);
      if (!check.valid) {
        errors.push(`الرصيد الافتتاحي رقم ${i + 1}: ${check.errors.join('، ')}`);
        break;
      }
      if (!ob.id || !isValidId(ob.id) || seenObIds.has(ob.id)) {
        errors.push(`معرّف الرصيد الافتتاحي رقم ${i + 1} غير صالح أو مكرر`);
        break;
      }
      seenObIds.add(ob.id);
      if (seenObCurrencies.has(check.value.currency) && ob.active !== false) {
        errors.push(`يوجد أكثر من رصيد افتتاحي مفعّل للعملة ${check.value.currency}`);
        break;
      }
      if (ob.active !== false) seenObCurrencies.add(check.value.currency);
    }
    if (errors.length > 0) return { valid: false, errors };
  }

  // v5: month closures + per-month savings goals
  const monthClosures = data.month_closures === undefined ? {} : data.month_closures;
  if (!monthClosures || typeof monthClosures !== 'object' || Array.isArray(monthClosures)) {
    return { valid: false, errors: ['قسم إغلاق الأشهر (month_closures) غير صالح'] };
  }
  for (const [key, closure] of Object.entries(monthClosures)) {
    if (!isValidMonthKey(key) || !closure || typeof closure !== 'object' || Array.isArray(closure)) {
      return { valid: false, errors: [`سجل إغلاق الشهر (${key}) غير صالح`] };
    }
    if (closure.month !== undefined && closure.month !== key) {
      return { valid: false, errors: [`شهر سجل الإغلاق (${key}) لا يطابق مفتاحه`] };
    }
    if (closure.status !== 'closed' && closure.status !== 'open') {
      return { valid: false, errors: [`حالة إغلاق الشهر (${key}) غير صالحة`] };
    }
    if (closure.status === 'closed') {
      if (!closure.closureId || !isValidId(String(closure.closureId))) {
        return { valid: false, errors: [`معرّف ترحيل الشهر (${key}) غير صالح`] };
      }
      if (!closure.carriedByCurrency || typeof closure.carriedByCurrency !== 'object' || Array.isArray(closure.carriedByCurrency)) {
        return { valid: false, errors: [`قيم ترحيل الشهر (${key}) غير صالحة`] };
      }
      for (const [code, amt] of Object.entries(closure.carriedByCurrency)) {
        if (!isValidCurrencyCode(code) || !Number.isFinite(Number(amt))) {
          return { valid: false, errors: [`قيمة ترحيل الشهر (${key}) للعملة ${code} غير صالحة`] };
        }
      }
    }
  }
  const savingsGoals = data.savings_goals === undefined ? {} : data.savings_goals;
  if (!savingsGoals || typeof savingsGoals !== 'object' || Array.isArray(savingsGoals)) {
    return { valid: false, errors: ['قسم أهداف الادخار الشهرية (savings_goals) غير صالح'] };
  }
  for (const [key, goal] of Object.entries(savingsGoals)) {
    if (!isValidMonthKey(key) || !goal || typeof goal !== 'object' || Array.isArray(goal)) {
      return { valid: false, errors: [`هدف الادخار للشهر (${key}) غير صالح`] };
    }
    if (!Number.isFinite(Number(goal.goalAmount)) || Number(goal.goalAmount) <= 0) {
      return { valid: false, errors: [`مبلغ هدف الادخار للشهر (${key}) غير صالح`] };
    }
  }

  return {
    valid: true,
    data: { ...data, debts, opening_balances: openingBalances, month_closures: monthClosures, savings_goals: savingsGoals },
    summary: {
      transactions: data.transactions.length,
      savings: data.savings_entries.length,
      currencyConversions: conversions.length,
      debts: debts.length,
      currencies: data.currencies.length,
      categories: data.categories.length,
      sources: data.income_sources.length,
      openingBalances: openingBalances.length,
      closedMonths: Object.values(monthClosures).filter((c) => c?.status === 'closed').length,
      legacyCurrencies: Array.from(legacyCurrenciesFound)
    }
  };
}

export function sanitizeCSVCell(value) {
  const str = String(value ?? '');
  const trimmedStart = str.replace(/^\s+/, '');
  const safe = /^[=+\-@\t\r]/.test(trimmedStart) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}
