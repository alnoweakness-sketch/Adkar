import { SAVING_DIRECTIONS, SUPPORTED_CURRENCY_CODES } from '../config/constants.js';
import {
  aggregateDebtsByCurrency,
  enrichDebt,
  summarizeDebtsByPerson
} from '../core/debts.js';
import {
  aggregateByCurrency,
  buildMonthlySeries,
  buildRecentActivity,
  calculateAllFinancialPositions,
  calculateMonthlySavingsGoalProgress,
  calculateUnifiedNetWorthUSD,
  getExpenseBreakdownByCategory,
  isDateInMonth,
  normalizeSavingDirection,
  roundMoney
} from '../core/finance.js';
import {
  escapeHTML,
  formatDateNumeric,
  formatMoney,
  formatMonthLabel,
  formatNumber,
  getCurrencyMeta,
  getTodayISO
} from '../core/format.js';
import { buildOptionsHTML, renderEmptyState } from './components.js';
import { renderCategoryDoughnutChart, renderMonthlyComparisonChart } from './charts.js';

function getSupportedCurrencies(state) {
  return state.currencies.filter((c) => SUPPORTED_CURRENCY_CODES.includes(c.code));
}

function buildUnderlineCurrencyTabs(currencies, activeCurrency, attrName) {
  return `
    <div class="underline-tabs" role="tablist" aria-label="العملة">
      ${currencies.map((c) => `
        <button type="button" class="u-tab${c.code === activeCurrency ? ' active' : ''}" data-${attrName}="${escapeHTML(c.code)}" role="tab" aria-selected="${c.code === activeCurrency}">
          ${escapeHTML(c.code)}
        </button>
      `).join('')}
    </div>
  `;
}

function getFilterLabelOptions(state, type) {
  const isIncome = type === 'income';
  const baseList = isIncome ? state.income_sources : state.categories;
  const knownNames = new Set(baseList.map((item) => item.name));
  const options = baseList.map((o) => ({
    value: o.name,
    label: o.active === false ? `${o.name} (معطّل)` : o.name
  }));

  // Preserve deleted historical labels in filter dropdown so past records remain filterable
  const removedNames = new Set();
  for (const tx of state.transactions || []) {
    if (tx.type !== type) continue;
    const rawName = isIncome ? tx.source : tx.category;
    if (rawName && !knownNames.has(rawName)) removedNames.add(rawName);
  }
  for (const name of Array.from(removedNames).sort()) {
    options.push({ value: name, label: `${name} (محذوف)` });
  }
  return options;
}

function summarizeFilteredByCurrency(records, currencies, toneClass = '') {
  const map = new Map();
  for (const r of records) {
    const meta = getCurrencyMeta(r.currency, currencies);
    const prev = map.get(r.currency) || 0;
    map.set(r.currency, roundMoney(prev + (Number(r.amount) || 0), meta.decimals));
  }
  if (map.size === 0) return '';
  return Array.from(map.entries())
    .map(([code, total]) => `
      <div>
        <span class="summary-figure num${toneClass ? ` ${toneClass}` : ''}">${escapeHTML(formatMoney(total, code, currencies))}</span>
      </div>
    `)
    .join('');
}

function summarizeSavingsFilteredByCurrency(records, currencies) {
  const map = new Map();
  for (const sv of records) {
    const meta = getCurrencyMeta(sv.currency, currencies);
    const prev = map.get(sv.currency) || 0;
    const delta = normalizeSavingDirection(sv) === SAVING_DIRECTIONS.WITHDRAW
      ? -(Number(sv.amount) || 0)
      : (Number(sv.amount) || 0);
    map.set(sv.currency, roundMoney(prev + delta, meta.decimals));
  }
  if (map.size === 0) return '';
  return Array.from(map.entries())
    .map(([code, total]) => `
      <div>
        <span class="summary-figure num ${total < 0 ? 'num-expense' : 'num-saving'}">${escapeHTML(formatMoney(total, code, currencies, { signed: total < 0 }))}</span>
      </div>
    `)
    .join('');
}

function renderLegacyCurrenciesNotice(legacyInfo, legacyBackupSaved) {
  if (!legacyInfo?.hasLegacyRecords) return '';
  const summaryParts = Object.entries(legacyInfo.recordsByCurrency || {}).map(([code, counts]) => {
    const details = [];
    if (counts.transactions > 0) details.push(`${counts.transactions} حركة`);
    if (counts.savings > 0) details.push(`${counts.savings} ادخار`);
    if (counts.debts > 0) details.push(`${counts.debts} دين`);
    return `${escapeHTML(code)} (${escapeHTML(details.join('، '))})`;
  });

  return `
    <div class="legacy-notice" role="status">
      <div>
        <strong>عملات سابقة محفوظة:</strong>
        <span>${summaryParts.join(' · ')}</span>
      </div>
      ${legacyBackupSaved ? '<button type="button" class="btn-secondary btn-sm" id="downloadLegacyBackupBtn">تنزيل النسخة</button>' : ''}
    </div>
  `;
}

function renderGoalRingSVG(progressPercent) {
  const radius = 56;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.min(100, Math.max(0, Number(progressPercent) || 0));
  const offset = circumference - (clamped / 100) * circumference;

  return `
    <svg class="ring-svg" viewBox="0 0 132 132" aria-hidden="true">
      <circle class="ring-track" cx="66" cy="66" r="${radius}"></circle>
      <circle class="ring-fill" cx="66" cy="66" r="${radius}" stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"></circle>
    </svg>
  `;
}

function getActivityPresentation(item) {
  switch (item.type) {
    case 'income':
      return { typeLabel: 'دخل', cls: 'num-income', iconTone: 'income', iconSvg: '<path d="M12 19V5M5 12l7-7 7 7"/>', signedVal: item.amount, showSign: true };
    case 'expense':
      return { typeLabel: 'مصروف', cls: 'num-expense', iconTone: 'expense', iconSvg: '<path d="M12 5v14M19 12l-7 7-7-7"/>', signedVal: -item.amount, showSign: true };
    case 'saving':
      return { typeLabel: 'إيداع في هدف الادخار', cls: 'num-saving', iconTone: 'saving', iconSvg: '<path d="M12 21a9 9 0 1 0-9-9 9 9 0 0 0 9 9Z"/><path d="M12 7v5l3 2"/>', signedVal: item.amount, showSign: false };
    case 'saving_withdraw':
      return { typeLabel: 'سحب من الادخار', cls: 'num-accent', iconTone: 'accent', iconSvg: '<path d="M12 21a9 9 0 1 0-9-9 9 9 0 0 0 9 9Z"/><path d="M9 12h6"/>', signedVal: item.amount, showSign: false };
    case 'debt_owe':
      return { typeLabel: item.affectsBalance ? 'اقتراض نقدي' : 'دين قديم (عليّ)', cls: 'num-expense', iconTone: 'expense', iconSvg: '<path d="M7 17 17 7M17 7H9M17 7v8"/>', signedVal: item.amount, showSign: false };
    case 'debt_owed':
      return { typeLabel: item.affectsBalance ? 'إقراض نقدي' : 'دين قديم (لي)', cls: 'num-income', iconTone: 'income', iconSvg: '<path d="M17 7 7 17M7 17h8M7 17V9"/>', signedVal: item.amount, showSign: false };
    case 'debt_repay':
      return { typeLabel: 'سداد دين', cls: 'num-expense', iconTone: 'expense', iconSvg: '<path d="M5 12h14M13 6l6 6-6 6"/>', signedVal: -item.amount, showSign: true };
    case 'debt_recover':
      return { typeLabel: 'استرداد دين', cls: 'num-income', iconTone: 'income', iconSvg: '<path d="M19 12H5M11 18l-6-6 6-6"/>', signedVal: item.amount, showSign: true };
    default:
      return { typeLabel: 'حركة', cls: '', iconTone: 'accent', iconSvg: '<circle cx="12" cy="12" r="4"/>', signedVal: item.amount, showSign: false };
  }
}

function renderTonalIcon(tone, pathSvg, cls = 'tx-icon') {
  return `<span class="${cls} tone-${tone}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${pathSvg}</svg></span>`;
}

export function renderDashboardView(ctx) {
  const { state, activeMonth, focusCurrency, dashboardActivityScope = 'month', legacyInfo, legacyBackupSaved } = ctx;
  const supported = getSupportedCurrencies(state);
  const effectiveFocus = SUPPORTED_CURRENCY_CODES.includes(focusCurrency) ? focusCurrency : 'SYP';

  const positions = calculateAllFinancialPositions(state, SUPPORTED_CURRENCY_CODES);
  const netWorth = calculateUnifiedNetWorthUSD(state);
  const focusPos = positions[effectiveFocus];
  const byCurrency = aggregateByCurrency(state.transactions, state.savings_entries, {
    monthKey: activeMonth,
    knownCurrencies: supported
  });
  const focusMonth = byCurrency[effectiveFocus] || {
    income: 0,
    expenses: 0,
    savings: 0,
    netFlow: 0
  };
  const series = buildMonthlySeries(state.transactions, state.savings_entries, effectiveFocus, activeMonth, 6, supported);
  const hasSeriesData = series.some((s) => s.income > 0 || s.expenses > 0);

  const goal = calculateMonthlySavingsGoalProgress(
    state.savings_entries,
    activeMonth,
    state.month_closures?.[activeMonth]?.status === 'closed'
      ? state.month_closures[activeMonth].goalAmount
      : (state.savings_goals?.[activeMonth]?.goalAmount ?? state.settings.monthlySavingsGoal),
    'SYP',
    supported,
    state.settings.exchangeRateUsdToSyp
  );

  const recent = buildRecentActivity(
    state.transactions,
    state.savings_entries,
    {
      limit: 8,
      monthKey: dashboardActivityScope === 'month' ? activeMonth : null,
      debts: state.debts || []
    }
  );

  const debtTotals = aggregateDebtsByCurrency(state.debts || [], supported);
  const sypDebts = debtTotals.SYP || { oweRemaining: 0, owedRemaining: 0 };
  const usdDebts = debtTotals.USD || { oweRemaining: 0, owedRemaining: 0 };

  return `
    <div class="dash-stack">
      ${legacyInfo?.hasLegacyRecords ? renderLegacyCurrenciesNotice(legacyInfo, legacyBackupSaved) : ''}

      <!-- M3 Hero Card: Unified Net Worth in USD (Display & Valuation Only) -->
      <section class="nw-hero-card" aria-label="صافي الثروة الموحد بالدولار">
        <div class="nw-hero-top">
          <div class="nw-hero-main">
            <span class="nw-label">صافي الثروة · <span class="num">USD</span></span>
            <div class="nw-figure num ${netWorth.hasRate && netWorth.netWorthUsd < 0 ? 'num-expense' : ''}">
              ${netWorth.hasRate
                ? escapeHTML(formatMoney(netWorth.netWorthUsd, 'USD', supported, { signed: netWorth.netWorthUsd < 0 }))
                : '—'
              }
            </div>
          </div>

          <div class="nw-rate-block">
            <div class="nw-rate-text num">
              ${netWorth.hasRate
                ? `1 USD = ${escapeHTML(formatNumber(netWorth.exchangeRate, netWorth.exchangeRate % 1 === 0 ? 0 : 2))} SYP`
                : 'سعر الصرف غير محدد'
              }
            </div>
            <button type="button" class="nw-rate-link" data-nav="settings">${netWorth.hasRate ? 'تعديل السعر' : 'تحديد السعر'}</button>
          </div>
        </div>

        <div class="nw-breakdown-grid">
          <div class="nw-metric">
            <span class="nw-metric-label">نقد SYP المكافئ USD</span>
            <span class="nw-metric-val num ${netWorth.hasRate && netWorth.sypPosition.availableBalance < 0 ? 'num-expense' : ''}">
              ${netWorth.hasRate ? escapeHTML(formatMoney(netWorth.sypPosition.availableBalance / netWorth.exchangeRate, 'USD', supported)) : '—'}
            </span>
          </div>
          <div class="nw-metric">
            <span class="nw-metric-label">نقد USD</span>
            <span class="nw-metric-val num">${escapeHTML(formatMoney(netWorth.usdPosition.availableBalance, 'USD', supported))}</span>
          </div>
          <div class="nw-metric">
            <span class="nw-metric-label">ديون لي</span>
            <span class="nw-metric-val num num-income">
              ${netWorth.hasRate ? escapeHTML(formatMoney(netWorth.debtsOwedToMeUsdEquiv, 'USD', supported)) : '—'}
            </span>
          </div>
          <div class="nw-metric">
            <span class="nw-metric-label">ديون عليّ</span>
            <span class="nw-metric-val num num-expense">
              ${netWorth.hasRate ? escapeHTML(formatMoney(netWorth.debtsOweUsdEquiv, 'USD', supported)) : '—'}
            </span>
          </div>
        </div>

        <div class="nw-contrib-row">
          <div class="nw-contrib-item">
            <span class="nw-contrib-code num">USD</span>
            <span class="nw-contrib-val num ${netWorth.netUsd < 0 ? 'num-expense' : ''}">${escapeHTML(formatMoney(netWorth.netUsd, 'USD', supported))}</span>
          </div>
          <span class="nw-contrib-sep" aria-hidden="true">+</span>
          <div class="nw-contrib-item">
            <span class="nw-contrib-code num">SYP</span>
            <span class="nw-contrib-val num ${netWorth.netSyp < 0 ? 'num-expense' : ''}">${escapeHTML(formatMoney(netWorth.netSyp, 'SYP', supported))}</span>
            ${netWorth.hasRate
              ? `<span class="nw-contrib-eq num">(${escapeHTML(formatMoney(netWorth.sypInUsd, 'USD', supported))})</span>`
              : ''
            }
          </div>
        </div>
      </section>

      <!-- Dual Independent Currency Strip (SYP & USD never combined) -->
      <section class="cur-strip" aria-label="ملخص العملات المستقل">
        ${SUPPORTED_CURRENCY_CODES.map((code) => {
          const p = positions[code];
          const isActive = code === effectiveFocus;
          return `
            <button type="button" class="cur-switch-card${isActive ? ' active' : ''}" data-focus-currency="${escapeHTML(code)}" aria-pressed="${isActive}">
              <div class="cur-switch-meta">
                <span class="cur-code">${escapeHTML(code)}</span>
                <span class="kicker">${code === 'SYP' ? 'ليرة سورية' : 'دولار أمريكي'}</span>
              </div>
              <div class="cur-switch-stats">
                <div class="cur-mini">
                  <span class="kicker">المتاح</span>
                  <span class="cur-mini-val num ${p.availableBalance < 0 ? 'num-expense' : ''}">${escapeHTML(formatMoney(p.availableBalance, code, supported))}</span>
                </div>
                <div class="cur-mini">
                  <span class="kicker">الصافي المالي</span>
                  <span class="cur-mini-val num ${p.netFinancialPosition < 0 ? 'num-expense' : ''}">${escapeHTML(formatMoney(p.netFinancialPosition, code, supported))}</span>
                </div>
              </div>
            </button>
          `;
        }).join('')}
      </section>

      <!-- 4 Primary KPI Cards for Selected Currency -->
      <section class="kpi-grid" aria-label="مؤشرات العملة المحددة">
        <article class="kpi-card hero">
          <div class="kpi-head-row">
            <span class="kicker">الرصيد المتاح · <span class="num">${escapeHTML(effectiveFocus)}</span></span>
            ${renderTonalIcon('accent', '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2"/>', 'kpi-icon')}
          </div>
          <div class="kpi-value num">${escapeHTML(formatMoney(focusPos.availableBalance, effectiveFocus, supported))}</div>
          <span class="kpi-sub">النقد الفعلي</span>
        </article>

        <article class="kpi-card">
          <div class="kpi-head-row">
            <span class="kicker">تقدم هدف الادخار · <span class="num">SYP</span></span>
            ${renderTonalIcon('saving', '<path d="M12 21a9 9 0 1 0-9-9 9 9 0 0 0 9 9Z"/><path d="M12 7v5l3 2"/>', 'kpi-icon')}
          </div>
          <div class="kpi-value num num-saving">${escapeHTML(formatMoney(goal.savedAmount, 'SYP', supported))} / ${escapeHTML(formatMoney(goal.target, 'SYP', supported))}</div>
          <span class="kpi-sub">${escapeHTML(goal.percentage.toFixed(1))}% من الهدف الشهري · ليس رصيداً نقدياً</span>
        </article>

        <article class="kpi-card">
          <div class="kpi-head-row">
            <span class="kicker">الدخل الشهري · <span class="num">${escapeHTML(formatMonthLabel(activeMonth))}</span></span>
            ${renderTonalIcon('income', '<path d="M12 19V5M5 12l7-7 7 7"/>', 'kpi-icon')}
          </div>
          <div class="kpi-value num num-income">${escapeHTML(formatMoney(focusMonth.income, effectiveFocus, supported))}</div>
          <span class="kpi-sub">تشغيلي</span>
        </article>

        <article class="kpi-card">
          <div class="kpi-head-row">
            <span class="kicker">المصاريف الشهرية · <span class="num">${escapeHTML(formatMonthLabel(activeMonth))}</span></span>
            ${renderTonalIcon('expense', '<path d="M12 5v14M19 12l-7 7-7-7"/>', 'kpi-icon')}
          </div>
          <div class="kpi-value num num-expense">${escapeHTML(formatMoney(focusMonth.expenses, effectiveFocus, supported))}</div>
          <span class="kpi-sub">تشغيلي</span>
        </article>
      </section>

      <!-- Chart + Circular Savings Goal Ring -->
      <section class="dash-visual-grid">
        <article class="card">
          <div class="card-head">
            <h2 class="card-title">الدخل والمصاريف · <span class="num">${escapeHTML(effectiveFocus)}</span></h2>
            <button type="button" class="text-link" data-nav="reports">التقارير</button>
          </div>
          ${hasSeriesData
            ? `<div class="chart-wrap"><canvas id="dashboardMonthlyChart"></canvas></div>`
            : renderEmptyState({ title: 'لا توجد بيانات كافية للرسم البياني' })
          }
        </article>

        <article class="card goal-card">
          <div class="card-head">
            <h2 class="card-title">هدف الادخار · SYP</h2>
            <button type="button" class="text-link" data-nav="savings">الادخار</button>
          </div>
          <div class="goal-ring-layout">
            <div class="ring-wrap" role="progressbar" aria-valuenow="${escapeHTML(goal.progressBarPercent)}" aria-valuemin="0" aria-valuemax="100">
              ${renderGoalRingSVG(goal.progressBarPercent)}
              <div class="ring-center">
                <span class="ring-pct num">${escapeHTML(goal.percentage.toFixed(1))}%</span>
                <span class="kicker">${goal.achieved ? 'مكتمل' : 'منجز'}</span>
              </div>
            </div>
            <div class="goal-stats-row">
              <div class="goal-stat">
                <span class="kicker">المدخر</span>
                <span class="goal-stat-val num num-saving">${escapeHTML(formatMoney(goal.savedAmount, 'SYP', supported))}</span>
              </div>
              <div class="goal-stat">
                <span class="kicker">${goal.achieved ? 'الفائض' : 'المتبقي'}</span>
                <span class="goal-stat-val num">${escapeHTML(formatMoney(goal.achieved ? goal.surplus : goal.remaining, 'SYP', supported))}</span>
              </div>
            </div>
            <div class="goal-dates num">${escapeHTML(formatDateNumeric(goal.periodStart))} — ${escapeHTML(formatDateNumeric(goal.periodEnd))} · ${escapeHTML(formatMoney(goal.target, 'SYP', supported))}</div>
          </div>
        </article>
      </section>

      <!-- Net Financial Position + Debts Summary -->
      <section class="two-col-grid">
        <article class="card">
          <div class="card-head">
            <h2 class="card-title">صافي الوضع المالي · <span class="num">${escapeHTML(effectiveFocus)}</span></h2>
          </div>
          <div class="pos-rows">
            <div class="pos-row">
              <span>الرصيد المتاح</span>
              <span class="pos-val num ${focusPos.availableBalance < 0 ? 'num-expense' : ''}">${escapeHTML(formatMoney(focusPos.availableBalance, effectiveFocus, supported))}</span>
            </div>
            <div class="pos-row subtotal">
              <span>الرصيد النقدي</span>
              <span class="pos-val num">${escapeHTML(formatMoney(focusPos.totalFunds, effectiveFocus, supported))}</span>
            </div>
            <div class="pos-row">
              <span>+ ديون لي</span>
              <span class="pos-val num num-income">${escapeHTML(formatMoney(focusPos.debtsOwedToMe, effectiveFocus, supported))}</span>
            </div>
            <div class="pos-row">
              <span>− ديون عليّ</span>
              <span class="pos-val num num-expense">${escapeHTML(formatMoney(focusPos.debtsOwe, effectiveFocus, supported))}</span>
            </div>
            <div class="pos-row total">
              <span>صافي الوضع المالي</span>
              <span class="pos-val num ${focusPos.netFinancialPosition < 0 ? 'num-expense' : 'num-accent'}">${escapeHTML(formatMoney(focusPos.netFinancialPosition, effectiveFocus, supported))}</span>
            </div>
          </div>
        </article>

        <article class="card">
          <div class="card-head">
            <h2 class="card-title">ملخص الديون</h2>
            <button type="button" class="text-link" data-nav="debts">إدارة الديون</button>
          </div>
          <div class="debt-split-cards">
            <div class="debt-side-panel">
              <span class="debt-side-head owed">ديون لي</span>
              <div class="debt-side-line">
                <span class="kicker num">SYP</span>
                <span class="debt-side-num num num-income">${escapeHTML(formatMoney(sypDebts.owedRemaining, 'SYP', supported))}</span>
              </div>
              <div class="debt-side-line">
                <span class="kicker num">USD</span>
                <span class="debt-side-num num num-income">${escapeHTML(formatMoney(usdDebts.owedRemaining, 'USD', supported))}</span>
              </div>
            </div>

            <div class="debt-side-panel">
              <span class="debt-side-head owe">ديون عليّ</span>
              <div class="debt-side-line">
                <span class="kicker num">SYP</span>
                <span class="debt-side-num num num-expense">${escapeHTML(formatMoney(sypDebts.oweRemaining, 'SYP', supported))}</span>
              </div>
              <div class="debt-side-line">
                <span class="kicker num">USD</span>
                <span class="debt-side-num num num-expense">${escapeHTML(formatMoney(usdDebts.oweRemaining, 'USD', supported))}</span>
              </div>
            </div>
          </div>
        </article>
      </section>

      <!-- Recent Activity (Transactions, Savings Transfers & Debt Movements) -->
      <section class="card">
        <div class="card-head">
          <h2 class="card-title">آخر الحركات</h2>
          <div class="underline-tabs" role="tablist" aria-label="نطاق الحركات">
            <button type="button" class="u-tab${dashboardActivityScope === 'month' ? ' active' : ''}" data-dash-scope="month" role="tab" aria-selected="${dashboardActivityScope === 'month'}">الشهر</button>
            <button type="button" class="u-tab${dashboardActivityScope === 'all' ? ' active' : ''}" data-dash-scope="all" role="tab" aria-selected="${dashboardActivityScope === 'all'}">الكل</button>
          </div>
        </div>

        ${recent.length === 0
          ? renderEmptyState({ title: 'لا توجد حركات' })
          : `<div class="row-list">
              ${recent.map((item) => {
                const p = getActivityPresentation(item);
                const debtAttr = item.debtId ? ` data-debt-id="${escapeHTML(item.debtId)}"` : '';
                return `
                  <button type="button" class="tx-row tx-row-icon" data-activity-edit="${escapeHTML(item.id)}" data-activity-kind="${escapeHTML(item.recordKind)}" data-activity-type="${escapeHTML(item.type)}"${debtAttr}>
                    ${renderTonalIcon(p.iconTone, p.iconSvg)}
                    <div class="r-main">
                      <span class="r-label">${escapeHTML(item.label)}</span>
                      <span class="r-sub"><span class="num">${escapeHTML(formatDateNumeric(item.date))}</span>${item.note ? ` · ${escapeHTML(item.note)}` : ''}</span>
                    </div>
                    <div class="r-amount-col">
                      <span class="r-amount num ${p.cls}">${escapeHTML(formatMoney(p.signedVal, item.currency, supported, { signed: p.showSign }))}</span>
                      <span class="r-type">${escapeHTML(p.typeLabel)}</span>
                    </div>
                  </button>
                `;
              }).join('')}
            </div>`
        }
      </section>
    </div>
  `;
}

export function hydrateDashboardCharts(ctx) {
  const { state, activeMonth, focusCurrency } = ctx;
  const supported = getSupportedCurrencies(state);
  const effectiveFocus = SUPPORTED_CURRENCY_CODES.includes(focusCurrency) ? focusCurrency : 'SYP';
  const series = buildMonthlySeries(state.transactions, state.savings_entries, effectiveFocus, activeMonth, 6, supported);
  if (series.some((s) => s.income > 0 || s.expenses > 0)) {
    renderMonthlyComparisonChart('dashboardMonthlyChart', series, effectiveFocus, supported);
  }
}

function compareRecords(a, b, sort = 'date_desc') {
  switch (sort) {
    case 'date_asc':
      return a.date !== b.date ? a.date.localeCompare(b.date) : String(a.createdAt).localeCompare(String(b.createdAt));
    case 'amount_desc':
      return (Number(b.amount) || 0) - (Number(a.amount) || 0);
    case 'amount_asc':
      return (Number(a.amount) || 0) - (Number(b.amount) || 0);
    case 'date_desc':
    default:
      return a.date !== b.date ? b.date.localeCompare(a.date) : String(b.createdAt).localeCompare(String(a.createdAt));
  }
}

export function filterAndSortTransactions(state, type, activeMonth, f) {
  const isIncome = type === 'income';
  const q = String(f.search || '').trim().toLowerCase();
  return state.transactions
    .filter((tx) => tx.type === type)
    .filter((tx) => (f.scope === 'all' ? true : isDateInMonth(tx.date, activeMonth)))
    .filter((tx) => {
      const wanted = f.status || 'ALL';
      if (wanted === 'ALL') return true;
      const current = tx.status === 'planned' ? 'planned' : 'executed';
      return current === wanted;
    })
    .filter((tx) => (f.currency === 'ALL' ? true : tx.currency === f.currency))
    .filter((tx) => {
      if (f.label === 'ALL') return true;
      return (isIncome ? tx.source : tx.category) === f.label;
    })
    .filter((tx) => {
      if (!q) return true;
      const label = String(isIncome ? tx.source : tx.category).toLowerCase();
      const note = String(tx.note || '').toLowerCase();
      const dateDisp = formatDateNumeric(tx.date);
      return label.includes(q) || note.includes(q) || String(tx.currency).toLowerCase().includes(q) || dateDisp.includes(q) || String(tx.date).includes(q) || String(tx.amount).includes(q);
    })
    .sort((a, b) => compareRecords(a, b, f.sort));
}

export function renderTransactionListContent(state, type, activeMonth, f) {
  const isIncome = type === 'income';
  const toneClass = isIncome ? 'num-income' : 'num-expense';
  const filtered = filterAndSortTransactions(state, type, activeMonth, f);
  const summaryHTML = summarizeFilteredByCurrency(filtered, state.currencies, toneClass);

  const bodyHTML = filtered.length === 0
    ? renderEmptyState({ title: isIncome ? 'لا توجد سجلات دخل' : 'لا توجد مصاريف' })
    : `
      <div class="row-list">
        ${filtered.map((tx) => {
          const isPlanned = tx.status === 'planned';
          return `
          <div class="tx-row-wrap">
            <button type="button" class="tx-row tx-row-icon" data-edit-tx="${escapeHTML(tx.id)}">
              ${renderTonalIcon(isIncome ? 'income' : 'expense', isIncome ? '<path d="M12 19V5M5 12l7-7 7 7"/>' : '<path d="M12 5v14M19 12l-7 7-7-7"/>')}
              <div class="r-main">
                <span class="r-label">${escapeHTML((isIncome ? tx.source : tx.category) || (isIncome ? 'بدون مصدر' : 'بدون تصنيف'))}${isPlanned ? ' <span class="kicker">· مخطط</span>' : ''}</span>
                <span class="r-sub"><span class="num">${escapeHTML(formatDateNumeric(tx.date))}</span>${tx.note ? ` · ${escapeHTML(tx.note)}` : ''}</span>
              </div>
              <span class="r-amount num ${toneClass}">${escapeHTML(formatMoney(tx.amount, tx.currency, state.currencies))}</span>
            </button>
            ${isPlanned ? `<button type="button" class="btn-secondary btn-sm" data-confirm-planned="${escapeHTML(tx.id)}">تأكيد التنفيذ</button>` : ''}
          </div>
        `;
        }).join('')}
      </div>
    `;

  return {
    countText: `${filtered.length} · ${f.scope === 'all' ? 'الكل' : formatMonthLabel(activeMonth)}`,
    summaryHTML,
    bodyHTML
  };
}

export function renderTransactionsView(ctx, type) {
  const { state, activeMonth, filters } = ctx;
  const supported = getSupportedCurrencies(state);
  const isIncome = type === 'income';
  const listKey = isIncome ? 'income' : 'expenses';
  const f = filters[listKey];
  const fieldLabel = isIncome ? 'المصدر' : 'التصنيف';
  const filterOptions = getFilterLabelOptions(state, type);
  const content = renderTransactionListContent(state, type, activeMonth, f);

  return `
    <div class="card">
      <div class="summary-row">
        <div id="${listKey}SummaryStrip" class="summary-totals"${content.summaryHTML ? '' : ' hidden'}>${content.summaryHTML}</div>
        <span class="kicker num" id="${listKey}CountMeta">${escapeHTML(content.countText)}</span>
      </div>

      <div class="filter-bar">
        <input type="search" class="filter-search" data-filter-search="${listKey}" value="${escapeHTML(f.search)}" placeholder="بحث..." aria-label="بحث">
        <select class="filter-select" data-filter-scope="${listKey}" aria-label="النطاق">
          <option value="month"${f.scope === 'month' ? ' selected' : ''}>الشهر</option>
          <option value="all"${f.scope === 'all' ? ' selected' : ''}>الكل</option>
        </select>
        <select class="filter-select" data-filter-currency="${listKey}" aria-label="العملة">
          <option value="ALL"${f.currency === 'ALL' ? ' selected' : ''}>كل العملات</option>
          ${buildOptionsHTML(supported, f.currency, (c) => c.code, (c) => c.code)}
        </select>
        <select class="filter-select" data-filter-label="${listKey}" aria-label="${escapeHTML(fieldLabel)}">
          <option value="ALL"${f.label === 'ALL' ? ' selected' : ''}>${escapeHTML(fieldLabel)}: الكل</option>
          ${buildOptionsHTML(filterOptions, f.label, (o) => o.value, (o) => o.label)}
        </select>
        <select class="filter-select" data-filter-sort="${listKey}" aria-label="الترتيب">
          <option value="date_desc"${(f.sort || 'date_desc') === 'date_desc' ? ' selected' : ''}>الأحدث</option>
          <option value="date_asc"${(f.sort || 'date_asc') === 'date_asc' ? ' selected' : ''}>الأقدم</option>
          <option value="amount_desc"${(f.sort || 'amount_desc') === 'amount_desc' ? ' selected' : ''}>الأعلى</option>
          <option value="amount_asc"${(f.sort || 'amount_asc') === 'amount_asc' ? ' selected' : ''}>الأقل</option>
        </select>
        <select class="filter-select" data-filter-status="${listKey}" aria-label="الحالة">
          <option value="ALL"${(f.status || 'ALL') === 'ALL' ? ' selected' : ''}>الحالة: الكل</option>
          <option value="executed"${f.status === 'executed' ? ' selected' : ''}>منفذ</option>
          <option value="planned"${f.status === 'planned' ? ' selected' : ''}>مخطط</option>
        </select>
      </div>

      <div id="${listKey}ListHost">${content.bodyHTML}</div>
    </div>
  `;
}

export function filterAndSortSavings(state, activeMonth, f) {
  const q = String(f.search || '').trim().toLowerCase();
  return state.savings_entries
    .filter((sv) => (f.scope === 'all' ? true : isDateInMonth(sv.date, activeMonth)))
    .filter((sv) => (f.currency === 'ALL' ? true : sv.currency === f.currency))
    .filter((sv) => {
      if (!q) return true;
      const dateDisp = formatDateNumeric(sv.date);
      const dirText = normalizeSavingDirection(sv) === SAVING_DIRECTIONS.WITHDRAW ? 'سحب' : 'إيداع هدف';
      return String(sv.note || '').toLowerCase().includes(q) || dirText.includes(q) || String(sv.currency).toLowerCase().includes(q) || dateDisp.includes(q) || String(sv.date).includes(q) || String(sv.amount).includes(q);
    })
    .sort((a, b) => compareRecords(a, b, f.sort));
}

export function renderSavingsListContent(state, activeMonth, f) {
  const filtered = filterAndSortSavings(state, activeMonth, f);
  const summaryHTML = summarizeSavingsFilteredByCurrency(filtered, state.currencies);

  const bodyHTML = filtered.length === 0
    ? renderEmptyState({ title: 'لا توجد حركات ادخار' })
    : `
      <div class="row-list">
        ${filtered.map((sv) => {
          const isWithdraw = normalizeSavingDirection(sv) === SAVING_DIRECTIONS.WITHDRAW;
          return `
            <button type="button" class="tx-row tx-row-icon" data-edit-saving="${escapeHTML(sv.id)}">
              ${renderTonalIcon(isWithdraw ? 'accent' : 'saving', isWithdraw ? '<path d="M12 21a9 9 0 1 0-9-9 9 9 0 0 0 9 9Z"/><path d="M9 12h6"/>' : '<path d="M12 21a9 9 0 1 0-9-9 9 9 0 0 0 9 9Z"/><path d="M12 7v5l3 2"/>')}
              <div class="r-main">
                <span class="r-label">${isWithdraw ? 'سحب من الادخار' : 'إيداع في هدف الادخار'}</span>
                <span class="r-sub"><span class="num">${escapeHTML(formatDateNumeric(sv.date))}</span>${sv.note ? ` · ${escapeHTML(sv.note)}` : ''}</span>
              </div>
              <div class="r-amount-col">
                <span class="r-amount num ${isWithdraw ? 'num-accent' : 'num-saving'}">${escapeHTML(formatMoney(isWithdraw ? -sv.amount : sv.amount, sv.currency, state.currencies, { signed: true }))}</span>
                <span class="r-type num">${escapeHTML(sv.currency)}</span>
              </div>
            </button>
          `;
        }).join('')}
      </div>
    `;

  return {
    countText: `${filtered.length} · ${f.scope === 'all' ? 'الكل' : formatMonthLabel(activeMonth)}`,
    summaryHTML,
    bodyHTML
  };
}

export function renderSavingsView(ctx) {
  const { state, activeMonth, filters, repo } = ctx;
  const supported = getSupportedCurrencies(state);
  const f = filters.savings;
  const closure = state.month_closures?.[activeMonth];
  const isClosed = closure?.status === 'closed';
  const goalInfo = repo?.getSavingsGoalForMonth
    ? repo.getSavingsGoalForMonth(state, activeMonth)
    : { goalAmount: state.settings.monthlySavingsGoal, goalCurrency: 'SYP', frozen: isClosed };
  const goal = calculateMonthlySavingsGoalProgress(
    state.savings_entries,
    activeMonth,
    goalInfo.goalAmount,
    'SYP',
    supported,
    state.settings.exchangeRateUsdToSyp
  );
  const content = renderSavingsListContent(state, activeMonth, f);

  return `
    <div class="dash-stack">
      <section class="kpi-grid" style="grid-template-columns: minmax(0, 1fr);">
        <article class="kpi-card">
          <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;">
            <span class="kicker">هدف <span class="num">${escapeHTML(formatMonthLabel(activeMonth))}</span> · SYP</span>
            <span class="num num-saving" style="font-weight:700;font-size:0.9rem;">${escapeHTML(goal.percentage.toFixed(1))}%</span>
          </div>
          <div class="kpi-value num" style="font-size:1.22rem;">${escapeHTML(formatMoney(goal.savedAmount, 'SYP', supported))} <span class="kicker">/ ${escapeHTML(formatMoney(goal.target, 'SYP', supported))}</span></div>
          <span class="kpi-sub">مؤشر تقدم فقط؛ لا يغيّر الأرصدة النقدية أو صافي الثروة</span>
          <div class="progress-track"><div class="progress-fill" style="width:${goal.progressBarPercent}%"></div></div>
          ${isClosed
            ? `<div class="pos-row" style="margin-top:10px;"><span>حالة الشهر</span><span class="num num-accent">مغلق · المرحّل: <strong class="num">${escapeHTML(formatMoney(closure.carriedByCurrency?.SYP || 0, 'SYP', supported))} SYP</strong>${closure.carriedByCurrency?.USD ? ` · <strong class="num">${escapeHTML(formatMoney(closure.carriedByCurrency.USD, 'USD', supported))} USD</strong>` : ''}</span></div>
               <button type="button" class="btn-secondary btn-sm" data-reopen-month="${escapeHTML(activeMonth)}" style="margin-top:8px;">إعادة فتح الشهر</button>`
            : `<form id="monthGoalForm" class="rate-form" style="margin-top:10px;" novalidate>
                 <input class="input num" id="monthGoalInput" name="goalAmount" type="text" inputmode="numeric" value="${escapeHTML(goalInfo.goalAmount)}" aria-label="هدف ادخار هذا الشهر">
                 <button type="submit" class="btn-secondary btn-sm">حفظ هدف الشهر</button>
               </form>
               <div class="field-error" id="monthGoalError"></div>
               <button type="button" class="btn-primary btn-sm" data-close-month="${escapeHTML(activeMonth)}" style="margin-top:8px;">إغلاق الشهر وترحيل الادخار</button>
               <span class="kicker" style="display:block;margin-top:6px;">الإغلاق يجمّد الهدف والتقرير ويضيف الادخار المرحّل إلى صافي الثروة دون تغيير الرصيد المتاح. لا يمكن الإغلاق مع حركات مخططة في الشهر.</span>`}
        </article>
      </section>

      <section class="card">
        <div class="summary-row">
          <div id="savingsSummaryStrip" class="summary-totals"${content.summaryHTML ? '' : ' hidden'}>${content.summaryHTML}</div>
          <span class="kicker num" id="savingsCountMeta">${escapeHTML(content.countText)}</span>
        </div>

        <div class="filter-bar">
          <input type="search" class="filter-search" data-filter-search="savings" value="${escapeHTML(f.search)}" placeholder="بحث..." aria-label="بحث">
          <select class="filter-select" data-filter-scope="savings" aria-label="النطاق">
            <option value="month"${f.scope === 'month' ? ' selected' : ''}>الشهر</option>
            <option value="all"${f.scope === 'all' ? ' selected' : ''}>الكل</option>
          </select>
          <select class="filter-select" data-filter-currency="savings" aria-label="العملة">
            <option value="ALL"${f.currency === 'ALL' ? ' selected' : ''}>كل العملات</option>
            ${buildOptionsHTML(supported, f.currency, (c) => c.code, (c) => c.code)}
          </select>
          <select class="filter-select" data-filter-sort="savings" aria-label="الترتيب">
            <option value="date_desc"${(f.sort || 'date_desc') === 'date_desc' ? ' selected' : ''}>الأحدث</option>
            <option value="date_asc"${f.sort === 'date_asc' ? ' selected' : ''}>الأقدم</option>
            <option value="amount_desc"${f.sort === 'amount_desc' ? ' selected' : ''}>الأعلى</option>
            <option value="amount_asc"${f.sort === 'amount_asc' ? ' selected' : ''}>الأقل</option>
          </select>
        </div>

        <div id="savingsListHost">${content.bodyHTML}</div>
      </section>
    </div>
  `;
}

// ---- Debts View ----
export function filterAndSortDebts(state, f) {
  const supported = getSupportedCurrencies(state);
  const q = String(f.search || '').trim().toLowerCase();
  return (state.debts || [])
    .map((d) => enrichDebt(d, supported))
    .filter((d) => (f.direction === 'ALL' ? true : d.direction === f.direction))
    .filter((d) => (f.currency === 'ALL' ? true : d.currency === f.currency))
    .filter((d) => (f.status === 'ALL' ? true : d.status === f.status))
    .filter((d) => {
      if (!q) return true;
      const dateDisp = formatDateNumeric(d.date);
      const dueDisp = d.dueDate ? formatDateNumeric(d.dueDate) : '';
      return (
        String(d.personName || '').toLowerCase().includes(q) ||
        String(d.note || '').toLowerCase().includes(q) ||
        String(d.currency).toLowerCase().includes(q) ||
        dateDisp.includes(q) ||
        dueDisp.includes(q) ||
        String(d.amount).includes(q)
      );
    })
    .sort((a, b) => {
      const aDone = a.status === 'paid' ? 1 : 0;
      const bDone = b.status === 'paid' ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;
      return b.date.localeCompare(a.date);
    });
}

function getShortDebtStatusLabel(status) {
  if (status === 'paid') return 'مسدد';
  if (status === 'partial') return 'جزئي';
  return 'غير مسدد';
}

export function renderDebtsListContent(state, f) {
  const supported = getSupportedCurrencies(state);
  const filtered = filterAndSortDebts(state, f);

  const bodyHTML = filtered.length === 0
    ? renderEmptyState({ title: 'لا توجد ديون' })
    : `
      <div class="row-list">
        ${filtered.map((d) => {
          const shortStatus = getShortDebtStatusLabel(d.status);
          const remainingClass = d.remainingAmount === 0
            ? 'text-muted'
            : (d.direction === 'owe' ? 'num-expense' : 'num-income');
          const modeLabel = d.affectsBalance === true ? 'نقدي' : 'قديم';
          return `
            <button type="button" class="debt-row" data-open-debt="${escapeHTML(d.id)}">
              <span class="r-date num">${escapeHTML(formatDateNumeric(d.date))}</span>
              <div class="r-main">
                <span class="r-label">${escapeHTML(d.personName)}</span>
                <span class="r-sub">
                  <span class="dir-text ${escapeHTML(d.direction)}">${d.direction === 'owe' ? 'عليّ' : 'لي'}</span> · ${escapeHTML(modeLabel)}${d.dueDate ? ` · <span class="num">${escapeHTML(formatDateNumeric(d.dueDate))}</span>` : ''}
                </span>
              </div>
              <span class="status-text ${escapeHTML(d.status)}">${escapeHTML(shortStatus)}</span>
              <div class="r-amount-col">
                <span class="r-amount num ${remainingClass}">${escapeHTML(formatMoney(d.remainingAmount, d.currency, supported))}</span>
                ${d.paidAmount > 0 ? `<span class="r-type num">${escapeHTML(formatMoney(d.originalAmount, d.currency, supported))}</span>` : ''}
              </div>
            </button>
          `;
        }).join('')}
      </div>
    `;

  return {
    countText: `${filtered.length}`,
    bodyHTML
  };
}

export function renderDebtsView(ctx) {
  const { state, filters } = ctx;
  const supported = getSupportedCurrencies(state);
  const f = filters.debts;
  const totals = aggregateDebtsByCurrency(state.debts || [], supported);
  const syp = totals.SYP || { oweRemaining: 0, owedRemaining: 0 };
  const usd = totals.USD || { oweRemaining: 0, owedRemaining: 0 };
  const byPerson = summarizeDebtsByPerson(state.debts || [], supported);
  const content = renderDebtsListContent(state, f);

  return `
    <div class="dash-stack">
      <section class="two-col-grid">
        <article class="card">
          <span class="debt-side-head owe">عليّ</span>
          <div style="margin-top:10px;display:flex;flex-direction:column;gap:8px;">
            <div class="debt-side-line">
              <span class="kicker num">SYP</span>
              <span class="kpi-value num num-expense" style="font-size:1.35rem;">${escapeHTML(formatMoney(syp.oweRemaining, 'SYP', supported))}</span>
            </div>
            <div class="debt-side-line">
              <span class="kicker num">USD</span>
              <span class="kpi-value num num-expense" style="font-size:1.35rem;">${escapeHTML(formatMoney(usd.oweRemaining, 'USD', supported))}</span>
            </div>
          </div>
        </article>

        <article class="card">
          <span class="debt-side-head owed">لي</span>
          <div style="margin-top:10px;display:flex;flex-direction:column;gap:8px;">
            <div class="debt-side-line">
              <span class="kicker num">SYP</span>
              <span class="kpi-value num num-income" style="font-size:1.35rem;">${escapeHTML(formatMoney(syp.owedRemaining, 'SYP', supported))}</span>
            </div>
            <div class="debt-side-line">
              <span class="kicker num">USD</span>
              <span class="kpi-value num num-income" style="font-size:1.35rem;">${escapeHTML(formatMoney(usd.owedRemaining, 'USD', supported))}</span>
            </div>
          </div>
        </article>
      </section>

      <section class="card">
        <div class="filter-bar" style="justify-content:space-between;">
          <input type="search" class="filter-search" data-filter-search="debts" value="${escapeHTML(f.search)}" placeholder="بحث..." aria-label="بحث">
          <div class="underline-tabs" role="tablist" aria-label="اتجاه الدين">
            <button type="button" class="u-tab${f.direction === 'ALL' ? ' active' : ''}" data-debt-filter-dir="ALL" role="tab" aria-selected="${f.direction === 'ALL'}">الكل</button>
            <button type="button" class="u-tab${f.direction === 'owe' ? ' active' : ''}" data-debt-filter-dir="owe" role="tab" aria-selected="${f.direction === 'owe'}">عليّ</button>
            <button type="button" class="u-tab${f.direction === 'owed_to_me' ? ' active' : ''}" data-debt-filter-dir="owed_to_me" role="tab" aria-selected="${f.direction === 'owed_to_me'}">لي</button>
          </div>
          <select class="filter-select" data-filter-currency="debts" aria-label="العملة">
            <option value="ALL"${f.currency === 'ALL' ? ' selected' : ''}>كل العملات</option>
            ${buildOptionsHTML(supported, f.currency, (c) => c.code, (c) => c.code)}
          </select>
          <select class="filter-select" data-debt-filter-status="debts" aria-label="الحالة">
            <option value="ALL"${f.status === 'ALL' ? ' selected' : ''}>كل الحالات</option>
            <option value="unpaid"${f.status === 'unpaid' ? ' selected' : ''}>غير مسدد</option>
            <option value="partial"${f.status === 'partial' ? ' selected' : ''}>جزئي</option>
            <option value="paid"${f.status === 'paid' ? ' selected' : ''}>مسدد</option>
          </select>
          <span class="kicker num" id="debtsCountMeta">${escapeHTML(content.countText)}</span>
        </div>

        <div id="debtsListHost">${content.bodyHTML}</div>
      </section>

      ${byPerson.length > 0 ? `
        <section class="card">
          <div class="card-head">
            <h2 class="card-title">حسب الشخص</h2>
          </div>
          <div class="breakdown-list" style="margin-top:0;">
            ${byPerson.map((p) => `
              <div class="breakdown-item">
                <span>
                  ${escapeHTML(p.personName)}
                  <span class="dir-text ${escapeHTML(p.direction)}" style="margin-inline-start:8px;">${p.direction === 'owe' ? 'عليّ' : 'لي'}</span>
                </span>
                <span class="num ${p.direction === 'owe' ? 'num-expense' : 'num-income'}" style="font-weight:600;">${escapeHTML(formatMoney(p.remainingAmount, p.currency, supported))}</span>
              </div>
            `).join('')}
          </div>
        </section>
      ` : ''}
    </div>
  `;
}

// ---- Reports View (Includes Complete Net Financial Position per Currency) ----
export function renderReportsView(ctx) {
  const { state, activeMonth, focusCurrency } = ctx;
  const supported = getSupportedCurrencies(state);
  const effectiveFocus = SUPPORTED_CURRENCY_CODES.includes(focusCurrency) ? focusCurrency : 'SYP';

  const positions = calculateAllFinancialPositions(state, SUPPORTED_CURRENCY_CODES);
  const netWorth = calculateUnifiedNetWorthUSD(state);
  const byCurrency = aggregateByCurrency(state.transactions, state.savings_entries, {
    monthKey: activeMonth,
    knownCurrencies: supported
  });
  const series = buildMonthlySeries(state.transactions, state.savings_entries, effectiveFocus, activeMonth, 6, supported);
  const categoryBreakdown = getExpenseBreakdownByCategory(state.transactions, effectiveFocus, activeMonth, supported);
  const goal = calculateMonthlySavingsGoalProgress(
    state.savings_entries,
    activeMonth,
    state.month_closures?.[activeMonth]?.status === 'closed'
      ? state.month_closures[activeMonth].goalAmount
      : (state.savings_goals?.[activeMonth]?.goalAmount ?? state.settings.monthlySavingsGoal),
    'SYP',
    supported,
    state.settings.exchangeRateUsdToSyp
  );
  const hasSeriesData = series.some((s) => s.income > 0 || s.expenses > 0);
  const savedSnapshots = Object.values(state.monthly_reports || {}).sort((a, b) => b.month.localeCompare(a.month));
  const monthlyConversions = (state.currency_conversions || [])
    .filter((conversion) => isDateInMonth(conversion.date, activeMonth))
    .sort((a, b) => b.date.localeCompare(a.date));

  return `
    <div class="dash-stack">
      <section class="card nw-report-card" aria-label="صافي الثروة الموحد بالدولار">
        <div class="card-head">
          <h2 class="card-title">صافي الثروة الموحد · <span class="num">USD</span></h2>
          <button type="button" class="text-link" data-nav="settings">${netWorth.hasRate ? 'تعديل السعر' : 'تحديد السعر'}</button>
        </div>
        <div class="nw-report-grid">
          <div class="nw-report-total">
            <span class="kicker">القيمة التقييمية</span>
            <div class="nw-figure num ${netWorth.hasRate && netWorth.netWorthUsd < 0 ? 'num-expense' : 'num-accent'}" style="font-size:1.9rem;">
              ${netWorth.hasRate ? escapeHTML(formatMoney(netWorth.netWorthUsd, 'USD', supported, { signed: netWorth.netWorthUsd < 0 })) : '—'}
            </div>
            <span class="kicker num">
              ${netWorth.hasRate
                ? `1 USD = ${escapeHTML(formatNumber(netWorth.exchangeRate, netWorth.exchangeRate % 1 === 0 ? 0 : 2))} SYP`
                : 'سعر الصرف غير محدد'
              }
            </span>
          </div>
          <div class="nw-report-parts">
            <div class="pos-row">
              <span>صافي <span class="num">USD</span></span>
              <span class="pos-val num ${netWorth.netUsd < 0 ? 'num-expense' : ''}">${escapeHTML(formatMoney(netWorth.netUsd, 'USD', supported))}</span>
            </div>
            <div class="pos-row">
              <span>صافي <span class="num">SYP</span></span>
              <span class="pos-val num ${netWorth.netSyp < 0 ? 'num-expense' : ''}">${escapeHTML(formatMoney(netWorth.netSyp, 'SYP', supported))}</span>
            </div>
            <div class="pos-row">
              <span>معادل <span class="num">SYP</span> بالدولار</span>
              <span class="pos-val num ${netWorth.hasRate && netWorth.sypInUsd < 0 ? 'num-expense' : ''}">${netWorth.hasRate ? escapeHTML(formatMoney(netWorth.sypInUsd, 'USD', supported)) : '—'}</span>
            </div>
            ${(netWorth.carriedSyp || 0) !== 0 || (netWorth.carriedUsd || 0) !== 0 ? `
            <div class="pos-row">
              <span>مدخرات مرحّلة من أشهر مغلقة</span>
              <span class="pos-val num num-saving">${escapeHTML(formatMoney(netWorth.carriedSyp || 0, 'SYP', supported))} SYP${(netWorth.carriedUsd || 0) !== 0 ? ` · ${escapeHTML(formatMoney(netWorth.carriedUsd, 'USD', supported))} USD` : ''}</span>
            </div>` : ''}
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">الوضع المالي</h2>
          ${buildUnderlineCurrencyTabs(supported, effectiveFocus, 'focus-currency')}
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>العملة</th>
                <th class="th-num">الرصيد النقدي الفعلي</th>
                <th class="th-num">ديون لي</th>
                <th class="th-num">ديون عليّ</th>
                <th class="th-num">صافي الوضع المالي</th>
              </tr>
            </thead>
            <tbody>
              ${SUPPORTED_CURRENCY_CODES.map((code) => {
                const p = positions[code];
                return `
                  <tr>
                    <td><strong class="num">${escapeHTML(code)}</strong></td>
                    <td class="td-num"><span class="num ${p.availableBalance < 0 ? 'num-expense' : ''}">${escapeHTML(formatMoney(p.availableBalance, code, supported))}</span></td>
                    <td class="td-num"><span class="num num-income">${escapeHTML(formatMoney(p.debtsOwedToMe, code, supported))}</span></td>
                    <td class="td-num"><span class="num num-expense">${escapeHTML(formatMoney(p.debtsOwe, code, supported))}</span></td>
                    <td class="td-num"><strong class="num ${p.netFinancialPosition < 0 ? 'num-expense' : 'num-accent'}">${escapeHTML(formatMoney(p.netFinancialPosition, code, supported))}</strong></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">الأداء الشهري · <span class="num">${escapeHTML(formatMonthLabel(activeMonth))}</span></h2>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>العملة</th>
                <th class="th-num">الدخل</th>
                <th class="th-num">المصاريف</th>
                <th class="th-num">الصافي التشغيلي</th>
              </tr>
            </thead>
            <tbody>
              ${SUPPORTED_CURRENCY_CODES.map((code) => {
                const b = byCurrency[code] || { income: 0, expenses: 0, savings: 0, netFlow: 0 };
                return `
                  <tr>
                    <td><strong class="num">${escapeHTML(code)}</strong></td>
                    <td class="td-num"><span class="num num-income">${escapeHTML(formatMoney(b.income, code, supported))}</span></td>
                    <td class="td-num"><span class="num num-expense">${escapeHTML(formatMoney(b.expenses, code, supported))}</span></td>
                    <td class="td-num"><span class="num ${b.netFlow < 0 ? 'num-expense' : ''}">${escapeHTML(formatMoney(b.netFlow, code, supported, { signed: true }))}</span></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>

        <div style="margin-top:16px;display:flex;flex-direction:column;gap:6px;">
          <div style="display:flex;align-items:baseline;justify-content:space-between;">
            <span class="kicker">هدف الادخار · SYP</span>
            <span class="num" style="font-size:0.88rem;"><strong class="num-saving">${escapeHTML(formatMoney(goal.savedAmount, 'SYP', supported))}</strong> <span class="text-muted">/ ${escapeHTML(formatMoney(goal.target, 'SYP', supported))} · ${escapeHTML(goal.percentage.toFixed(1))}%</span></span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${goal.progressBarPercent}%"></div></div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">تحويلات العملات · <span class="num">${escapeHTML(formatMonthLabel(activeMonth))}</span></h2>
        </div>
        ${monthlyConversions.length
          ? `<div class="breakdown-list">
              ${monthlyConversions.map((conversion) => `
                <div class="breakdown-item">
                  <span class="num">${escapeHTML(formatDateNumeric(conversion.date))}: ${escapeHTML(formatMoney(conversion.fromAmount, conversion.fromCurrency, supported))} → ${escapeHTML(formatMoney(conversion.toAmount, conversion.toCurrency, supported))}</span>
                  <span class="text-muted num">1 USD = ${escapeHTML(formatNumber(conversion.exchangeRate, 4))} SYP</span>
                </div>
              `).join('')}
            </div>`
          : renderEmptyState({ title: 'لا توجد تحويلات في هذا الشهر' })
        }
      </section>

      ${hasSeriesData || categoryBreakdown.length > 0 ? `
        <div class="${hasSeriesData && categoryBreakdown.length > 0 ? 'two-col-grid' : ''}">
          ${hasSeriesData ? `
            <section class="card">
              <div class="card-head">
                <h2 class="card-title">آخر 6 أشهر · <span class="num">${escapeHTML(effectiveFocus)}</span></h2>
              </div>
              <div class="chart-wrap"><canvas id="monthlyComparisonChart"></canvas></div>
            </section>
          ` : ''}

          ${categoryBreakdown.length > 0 ? `
            <section class="card">
              <div class="card-head">
                <h2 class="card-title">توزيع المصاريف · <span class="num">${escapeHTML(effectiveFocus)}</span></h2>
              </div>
              <div class="chart-wrap-sm"><canvas id="categoryBreakdownChart"></canvas></div>
              <div class="breakdown-list">
                ${categoryBreakdown.map((item) => `
                  <div class="breakdown-item">
                    <span>${escapeHTML(item.category)}</span>
                    <span class="num">${escapeHTML(formatMoney(item.amount, effectiveFocus, supported))} <span class="text-muted">${escapeHTML(item.share.toFixed(1))}%</span></span>
                  </div>
                `).join('')}
              </div>
            </section>
          ` : ''}
        </div>
      ` : `<section class="card">${renderEmptyState({ title: 'لا توجد بيانات كافية' })}</section>`}

      ${savedSnapshots.length > 0 ? `
        <section class="card">
          <div class="card-head">
            <h2 class="card-title">لقطات محفوظة</h2>
            <span class="kicker num">${escapeHTML(savedSnapshots.length)}</span>
          </div>
          <div class="breakdown-list" style="margin-top:0;">
            ${savedSnapshots.map((rep) => {
              const snapRate = Number(rep.exchangeRateUsdToSyp);
              const hasSnapRate = Number.isFinite(snapRate) && snapRate > 0;
              const snapNw = rep.unifiedNetWorth?.netWorthUsd;
              return `
                <div class="breakdown-item">
                  <div class="snap-main">
                    <strong class="num">${escapeHTML(formatMonthLabel(rep.month))}</strong>
                    ${hasSnapRate && Number.isFinite(snapNw)
                      ? `<span class="num ${snapNw < 0 ? 'num-expense' : 'num-accent'}" style="font-weight:600;margin-inline-start:10px;">${escapeHTML(formatMoney(snapNw, 'USD', supported, { signed: snapNw < 0 }))}</span>
                         <span class="text-muted num" style="margin-inline-start:8px;font-size:0.78rem;">1 USD = ${escapeHTML(formatNumber(snapRate, snapRate % 1 === 0 ? 0 : 2))} SYP</span>`
                      : `<span class="text-muted num" style="margin-inline-start:10px;font-size:0.82rem;">${escapeHTML(formatMoney(rep.goalProgress.savedAmount, rep.goalProgress.currency, supported))} / ${escapeHTML(formatMoney(rep.goalProgress.target, rep.goalProgress.currency, supported))}</span>`
                    }
                  </div>
                  <span class="text-muted num" style="font-size:0.8rem;">${escapeHTML(formatDateNumeric(rep.generatedAt))}</span>
                </div>
              `;
            }).join('')}
          </div>
        </section>
      ` : ''}
    </div>
  `;
}

export function hydrateReportCharts(ctx) {
  const { state, activeMonth, focusCurrency } = ctx;
  const supported = getSupportedCurrencies(state);
  const effectiveFocus = SUPPORTED_CURRENCY_CODES.includes(focusCurrency) ? focusCurrency : 'SYP';
  const series = buildMonthlySeries(state.transactions, state.savings_entries, effectiveFocus, activeMonth, 6, supported);
  const categoryBreakdown = getExpenseBreakdownByCategory(state.transactions, effectiveFocus, activeMonth, supported);
  if (series.some((s) => s.income > 0 || s.expenses > 0 || Math.abs(s.savings) > 0)) {
    renderMonthlyComparisonChart('monthlyComparisonChart', series, effectiveFocus, supported);
  }
  if (categoryBreakdown.length > 0) {
    renderCategoryDoughnutChart('categoryBreakdownChart', categoryBreakdown, effectiveFocus, supported);
  }
}

export function renderCurrenciesView(ctx) {
  const { state, activeMonth, repo, legacyInfo, legacyBackupSaved } = ctx;
  const supported = getSupportedCurrencies(state);
  const positions = calculateAllFinancialPositions(state, SUPPORTED_CURRENCY_CODES);
  const monthly = aggregateByCurrency(state.transactions, state.savings_entries, {
    monthKey: activeMonth,
    knownCurrencies: supported
  });

  return `
    <div class="dash-stack">
      ${legacyInfo?.hasLegacyRecords ? renderLegacyCurrenciesNotice(legacyInfo, legacyBackupSaved) : ''}

      <section class="two-col-grid">
        ${supported.map((c) => {
          const p = positions[c.code];
          const m = monthly[c.code] || { income: 0, expenses: 0, savings: 0 };
          const usage = repo ? repo.getCurrencyUsageCount(state, c.code) : 0;
          return `
            <article class="card">
              <div class="card-head">
                <span class="cur-code" style="font-size:1.3rem;">${escapeHTML(c.code)}</span>
                <span class="kicker">${escapeHTML(c.name)} · <span class="num">${escapeHTML(c.decimals)}</span></span>
              </div>
              <div class="pos-rows">
                <div class="pos-row"><span>الرصيد المتاح</span><span class="pos-val num ${p.availableBalance < 0 ? 'num-expense' : ''}">${escapeHTML(formatMoney(p.availableBalance, c.code, supported))}</span></div>
                <div class="pos-row subtotal"><span>الرصيد النقدي</span><span class="pos-val num">${escapeHTML(formatMoney(p.totalFunds, c.code, supported))}</span></div>
                <div class="pos-row"><span>ديون لي</span><span class="pos-val num num-income">${escapeHTML(formatMoney(p.debtsOwedToMe, c.code, supported))}</span></div>
                <div class="pos-row"><span>ديون عليّ</span><span class="pos-val num num-expense">${escapeHTML(formatMoney(p.debtsOwe, c.code, supported))}</span></div>
                <div class="pos-row total"><span>صافي الوضع المالي</span><span class="pos-val num ${p.netFinancialPosition < 0 ? 'num-expense' : 'num-accent'}">${escapeHTML(formatMoney(p.netFinancialPosition, c.code, supported))}</span></div>
                <div class="pos-row"><span class="kicker">دخل <span class="num">${escapeHTML(formatMonthLabel(activeMonth))}</span></span><span class="num num-income">${escapeHTML(formatMoney(m.income, c.code, supported))}</span></div>
                <div class="pos-row"><span class="kicker">مصاريف <span class="num">${escapeHTML(formatMonthLabel(activeMonth))}</span></span><span class="num num-expense">${escapeHTML(formatMoney(m.expenses, c.code, supported))}</span></div>
                <div class="pos-row"><span class="kicker">السجلات</span><span class="num kicker">${escapeHTML(usage)}</span></div>
              </div>
            </article>
          `;
        }).join('')}
      </section>
    </div>
  `;
}

function renderManagedSectionHTML({ title, kind, items, statusFilter, getUsageCount }) {
  const safeStatus = statusFilter === 'active' || statusFilter === 'disabled' ? statusFilter : 'all';
  const activeCount = items.filter((item) => item.active !== false).length;
  const disabledCount = items.length - activeCount;
  const filtered = items.filter((item) => {
    if (safeStatus === 'active') return item.active !== false;
    if (safeStatus === 'disabled') return item.active === false;
    return true;
  });
  const canDelete = items.length > 1;

  return `
    <section class="card" data-managed-section="${escapeHTML(kind)}">
      <div class="card-head">
        <div>
          <h2 class="card-title">${escapeHTML(title)}</h2>
          <span class="kicker num">${activeCount} نشط · ${disabledCount} معطّل</span>
        </div>
        <button type="button" class="btn-primary btn-sm" data-open-modal="${escapeHTML(kind)}">+ إضافة</button>
      </div>

      <div class="underline-tabs manage-tabs" role="tablist" aria-label="تصفية ${escapeHTML(title)}">
        <button type="button" class="u-tab${safeStatus === 'all' ? ' active' : ''}" data-named-filter-kind="${escapeHTML(kind)}" data-named-filter-status="all" role="tab" aria-selected="${safeStatus === 'all'}">الكل (${items.length})</button>
        <button type="button" class="u-tab${safeStatus === 'active' ? ' active' : ''}" data-named-filter-kind="${escapeHTML(kind)}" data-named-filter-status="active" role="tab" aria-selected="${safeStatus === 'active'}">النشطة (${activeCount})</button>
        <button type="button" class="u-tab${safeStatus === 'disabled' ? ' active' : ''}" data-named-filter-kind="${escapeHTML(kind)}" data-named-filter-status="disabled" role="tab" aria-selected="${safeStatus === 'disabled'}">المعطّلة (${disabledCount})</button>
      </div>

      ${filtered.length === 0
        ? renderEmptyState({ title: safeStatus === 'disabled' ? 'لا توجد عناصر معطّلة' : 'لا توجد عناصر' })
        : `<div class="manage-list">
            ${filtered.map((item) => {
              const usage = getUsageCount(item.name);
              const isDisabled = item.active === false;
              return `
                <div class="manage-item${isDisabled ? ' is-disabled' : ''}" data-managed-item="${escapeHTML(item.id)}">
                  <button type="button" class="manage-item-main" data-open-named="${escapeHTML(item.id)}" data-named-kind="${escapeHTML(kind)}" aria-label="إدارة ${escapeHTML(item.name)}">
                    <span class="manage-name">${escapeHTML(item.name)}</span>
                    <span class="manage-meta num">${usage} حركة${isDisabled ? ' · معطّل' : ''}</span>
                  </button>
                  <div class="manage-actions">
                    <button type="button" class="manage-action-btn" data-named-action="edit" data-named-id="${escapeHTML(item.id)}" data-named-kind="${escapeHTML(kind)}" title="تعديل الاسم" aria-label="تعديل ${escapeHTML(item.name)}">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                    </button>
                    <button type="button" class="manage-action-btn${isDisabled ? ' is-enable' : ''}" data-named-action="toggle" data-named-id="${escapeHTML(item.id)}" data-named-kind="${escapeHTML(kind)}" title="${isDisabled ? 'إعادة تفعيل' : 'تعطيل'}" aria-label="${isDisabled ? 'تفعيل' : 'تعطيل'} ${escapeHTML(item.name)}">
                      ${isDisabled
                        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5L20 7"/></svg>'
                        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6"/></svg>'
                      }
                    </button>
                    <button type="button" class="manage-action-btn danger" data-named-action="delete" data-named-id="${escapeHTML(item.id)}" data-named-kind="${escapeHTML(kind)}" title="حذف نهائي" aria-label="حذف ${escapeHTML(item.name)}" ${canDelete ? '' : 'disabled'}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>
                    </button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>`
      }
    </section>
  `;
}

export function renderSettingsView(ctx) {
  const { state, firebaseStatus, repo, preImportBackup, preMigrationBackup, preFinancialV4Backup, legacyInfo, legacyBackupSaved } = ctx;
  const isFirebaseReady = firebaseStatus.mode === 'firebase-ready';
  const currentUser = firebaseStatus.user;

  return `
    <div class="dash-stack">
      ${legacyInfo?.hasLegacyRecords ? renderLegacyCurrenciesNotice(legacyInfo, legacyBackupSaved) : ''}

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">سعر الصرف · <span class="num">USD / SYP</span></h2>
          <span class="kicker num">
            ${state.settings.exchangeRateUpdatedAt
              ? `آخر تحديث: ${escapeHTML(formatDateNumeric(state.settings.exchangeRateUpdatedAt))}`
              : 'غير محدد'
            }
          </span>
        </div>
        <form id="exchangeRateForm" class="rate-form" novalidate>
          <div class="rate-formula num" aria-hidden="true">1 USD =</div>
          <div class="rate-input-wrap">
            <input
              class="input num"
              id="settingExchangeRate"
              name="exchangeRate"
              type="text"
              inputmode="decimal"
              value="${state.settings.exchangeRateUsdToSyp ? escapeHTML(state.settings.exchangeRateUsdToSyp) : ''}"
              placeholder="15000"
              aria-label="سعر صرف الدولار مقابل الليرة السورية"
              required
            >
            <span class="rate-unit num">SYP</span>
          </div>
          <button type="submit" class="btn-primary btn-sm">حفظ السعر</button>
        </form>
        <div class="field-error" id="settingExchangeRateError" style="margin-top:6px;"></div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">الأرصدة الافتتاحية</h2>
          <span class="kicker">تُضاف للرصيد المتاح فقط؛ ليست دخلاً ولا تظهر في تقارير الدخل</span>
        </div>
        <form id="openingBalanceForm" class="form-grid" novalidate>
          <div class="field-group">
            <label class="field-label" for="openingCurrency">العملة</label>
            <select class="select" id="openingCurrency" name="currency">
              <option value="SYP">SYP</option>
              <option value="USD">USD</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="openingAmount">المبلغ الافتتاحي</label>
            <input class="input num" id="openingAmount" name="amount" type="text" inputmode="decimal" placeholder="0" required>
          </div>
          <div class="field-group">
            <label class="field-label" for="openingDate">تاريخ البداية</label>
            <input class="input num" id="openingDate" name="date" type="date" value="${escapeHTML(getTodayISO())}" required>
          </div>
          <div class="field-group form-full">
            <label class="field-label" for="openingNote">ملاحظة (اختياري)</label>
            <input class="input" id="openingNote" name="note" maxlength="500" placeholder="رصيد بداية الفترة">
          </div>
          <div class="field-group form-full">
            <div class="field-error" id="openingBalanceError"></div>
            <button type="submit" class="btn-primary btn-sm">حفظ الرصيد الافتتاحي</button>
          </div>
        </form>
        <div class="breakdown-list" style="margin-top:12px;">
          ${(state.opening_balances || []).filter((ob) => ob.active !== false).map((ob) => `
            <div class="breakdown-item">
              <span><strong class="num">${escapeHTML(ob.currency)}</strong> · <span class="num">${escapeHTML(formatMoney(ob.amount, ob.currency, supported))}</span> <span class="text-muted num">${escapeHTML(formatDateNumeric(ob.date))}</span>${ob.note ? ` <span class="text-muted">${escapeHTML(ob.note)}</span>` : ''}</span>
              <span style="display:flex;gap:8px;">
                <button type="button" class="text-link" data-edit-opening="${escapeHTML(ob.currency)}">تعديل</button>
                <button type="button" class="text-link btn-link-danger" data-delete-opening="${escapeHTML(ob.id)}">حذف</button>
              </span>
            </div>
          `).join('') || `<p class="muted">لا توجد أرصدة افتتاحية. الرصيد المتاح يعتمد على الحركات المسجلة فقط.</p>`}
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h2 class="card-title">تحويل فعلي بين العملات</h2>
          <span class="kicker">سعر العملية يحسب من المبلغين ولا يتغير مع سعر التقييم العام</span>
        </div>
        <form id="currencyConversionForm" class="form-grid" novalidate>
              <input type="hidden" name="conversionId" value="">
              <div class="field-group">
                <label class="field-label" for="conversionFrom">من</label>
                <select class="select" id="conversionFrom" name="fromCurrency">
                  <option value="SYP">SYP - ليرة سورية</option>
                  <option value="USD">USD - دولار أمريكي</option>
                </select>
              </div>
              <div class="field-group">
                <label class="field-label" for="conversionTo">إلى</label>
                <select class="select" id="conversionTo" name="toCurrency">
                  <option value="USD">USD - دولار أمريكي</option>
                  <option value="SYP">SYP - ليرة سورية</option>
                </select>
              </div>
              <div class="field-group">
                <label class="field-label" for="conversionFromAmount">المبلغ المدفوع</label>
                <input class="input num" id="conversionFromAmount" name="fromAmount" type="text" inputmode="decimal" placeholder="3000000" required>
              </div>
              <div class="field-group">
                <label class="field-label" for="conversionToAmount">المبلغ المستلم</label>
                <input class="input num" id="conversionToAmount" name="toAmount" type="text" inputmode="decimal" placeholder="200" required>
              </div>
              <div class="field-group">
                <label class="field-label" for="conversionDate">التاريخ</label>
                <input class="input" id="conversionDate" name="date" type="date" value="${escapeHTML(getTodayISO())}" required>
              </div>
              <div class="field-group form-full">
                <span class="kicker" id="conversionRatePreview" aria-live="polite">سعر العملية: أدخل المبلغين</span>
              </div>
              <div class="field-group form-full">
                <label class="field-label" for="conversionNote">ملاحظة</label>
                <input class="input" id="conversionNote" name="note" maxlength="500" placeholder="تحويل نقدي فعلي">
              </div>
              <div class="field-group form-full">
                <div class="field-error" id="currencyConversionError"></div>
                <button type="submit" class="btn-primary">تنفيذ التحويل</button>
              </div>
            </form>

        <div class="breakdown-list" style="margin-top:16px;">
          ${(state.currency_conversions || []).slice().sort((a, b) => b.date.localeCompare(a.date)).map((conversion) => `
            <div class="breakdown-item">
              <span>
                <strong class="num">${escapeHTML(conversion.fromAmount)} ${escapeHTML(conversion.fromCurrency)}</strong>
                ← <strong class="num">${escapeHTML(conversion.toAmount)} ${escapeHTML(conversion.toCurrency)}</strong>
                <span class="text-muted num">${escapeHTML(formatDateNumeric(conversion.date))} · 1 USD = ${escapeHTML(formatNumber(conversion.exchangeRate, 4))} SYP</span>
                ${conversion.note ? `<span class="text-muted">${escapeHTML(conversion.note)}</span>` : ''}
              </span>
              <span style="display:flex;gap:8px;">
                <button type="button" class="text-link" data-edit-currency-conversion="${escapeHTML(conversion.id)}">تعديل</button>
                <button type="button" class="text-link btn-link-danger" data-delete-currency-conversion="${escapeHTML(conversion.id)}">حذف</button>
              </span>
            </div>
          `).join('') || `<p class="muted">لا توجد تحويلات عملة مسجلة.</p>`}
        </div>
      </section>

      <div class="two-col-grid">
        <section class="card">
          <div class="card-head">
            <h2 class="card-title">الحساب</h2>
          </div>
          <form id="settingsForm" class="form-grid" novalidate>
            <div class="field-group form-full">
              <label class="field-label" for="settingDisplayName">الاسم</label>
              <input class="input" id="settingDisplayName" name="displayName" value="${escapeHTML(state.settings.displayName)}" maxlength="60" required>
              <div class="field-error" id="settingDisplayNameError"></div>
            </div>
            <div class="field-group">
              <label class="field-label" for="settingGoal">هدف الادخار (SYP)</label>
              <input class="input num" id="settingGoal" name="monthlySavingsGoal" type="text" inputmode="numeric" value="${escapeHTML(state.settings.monthlySavingsGoal)}" required>
              <div class="field-error" id="settingGoalError"></div>
            </div>
            <div class="field-group">
              <label class="field-label" for="settingTheme">المظهر</label>
              <select class="select" id="settingTheme" name="theme">
                <option value="dark"${state.settings.theme !== 'light' ? ' selected' : ''}>داكن</option>
                <option value="light"${state.settings.theme === 'light' ? ' selected' : ''}>فاتح</option>
              </select>
            </div>
            <div class="form-actions form-full">
              <button type="submit" class="btn-primary btn-sm">حفظ</button>
            </div>
          </form>
        </section>

        <section class="card">
          <div class="card-head">
            <h2 class="card-title">النسخ الاحتياطي</h2>
            <span class="kicker num">${escapeHTML(state.transactions.length)} / ${escapeHTML(state.savings_entries.length)} / ${escapeHTML((state.debts || []).length)}</span>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
            <button type="button" class="btn-primary btn-sm" id="exportJsonBtn">تصدير JSON</button>
            <button type="button" class="btn-secondary btn-sm" id="exportCsvBtn">تصدير CSV</button>
            <button type="button" class="btn-secondary btn-sm" id="importJsonBtn">استيراد JSON</button>
            <input type="file" id="importJsonInput" accept=".json,application/json" hidden>
          </div>
          ${preImportBackup ? `
            <div class="pos-row" style="font-size:0.84rem;">
              <span class="text-secondary">نسخة قبل الاستيراد <span class="num">${escapeHTML(formatDateNumeric(preImportBackup.savedAt))}</span></span>
              <button type="button" class="text-link" id="restorePreImportBtn">استعادة</button>
            </div>
          ` : ''}
          ${preMigrationBackup ? `
            <div class="pos-row" style="font-size:0.84rem;">
              <span class="text-secondary">نسخة قبل الترقية <span class="num">${escapeHTML(formatDateNumeric(preMigrationBackup.savedAt))}</span></span>
              <button type="button" class="text-link" id="restorePreMigrationBtn">استعادة</button>
            </div>
          ` : ''}
          ${preFinancialV4Backup ? `
            <div class="pos-row" style="font-size:0.84rem;">
              <span class="text-secondary">نسخة ما قبل التصحيح (السجلات القديمة محفوظة دون تعديل) <span class="num">${escapeHTML(formatDateNumeric(preFinancialV4Backup.savedAt))}</span></span>
              <button type="button" class="text-link" id="restorePreFinancialV4Btn">استعادة</button>
            </div>
          ` : ''}
        </section>
      </div>

      <div class="two-col-grid">
        ${renderManagedSectionHTML({
          title: 'التصنيفات',
          kind: 'category',
          items: state.categories,
          statusFilter: ctx.namedFilters?.category || 'all',
          getUsageCount: (name) => repo ? repo.getCategoryUsageCount(state, name) : 0
        })}

        ${renderManagedSectionHTML({
          title: 'مصادر الدخل',
          kind: 'source',
          items: state.income_sources,
          statusFilter: ctx.namedFilters?.source || 'all',
          getUsageCount: (name) => repo ? repo.getIncomeSourceUsageCount(state, name) : 0
        })}
      </div>

      <section class="card">
        <div class="card-head" style="margin-bottom:${isFirebaseReady ? '12px' : '0'};">
          <h2 class="card-title">التخزين</h2>
          <span class="kicker">${isFirebaseReady ? 'Firebase' : 'محلي · LocalStorage'}</span>
        </div>
        ${isFirebaseReady
          ? `
            <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
              ${currentUser
                ? `
                  <span class="list-meta">${escapeHTML(currentUser.email || currentUser.displayName || 'مستخدم')}</span>
                  <button type="button" class="btn-primary btn-sm" id="cloudPushBtn">رفع</button>
                  <button type="button" class="btn-secondary btn-sm" id="cloudPullBtn">جلب</button>
                  <button type="button" class="btn-ghost btn-sm" id="cloudSignOutBtn">خروج</button>
                `
                : `<button type="button" class="btn-primary btn-sm" id="cloudSignInBtn">تسجيل الدخول</button>`
              }
            </div>
          `
          : ''
        }
      </section>
    </div>
  `;
}
