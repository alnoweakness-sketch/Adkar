import { SUPPORTED_CURRENCY_CODES } from './config/constants.js';
import { enrichDebt } from './core/debts.js';
import {
  escapeHTML,
  formatDateNumeric,
  formatMoney,
  formatMonthLabel,
  getCurrencyMeta,
  getCurrentMonthKey,
  getTodayISO,
  shiftMonthKey
} from './core/format.js';
import { buildMonthlyReportSnapshot } from './core/finance.js';
import {
  isValidMonthKey,
  validateAmount,
  validateCurrencyConversionInput,
  validateDebtInput,
  validateDebtPaymentInput,
  validateExchangeRate,
  validateNamedItem,
  validateOpeningBalanceInput,
  validateSavingInput,
  validateTransactionInput
} from './core/validation.js';
import { LocalStorageRepository } from './services/storage.js';
import {
  downloadCSVExport,
  downloadJSONBackup,
  downloadLegacyBackup,
  parseAndValidateBackupFile
} from './services/backup.js';
import { FirebaseAdapter, mergeCloudState } from './services/firebase-adapter.js';
import {
  buildOptionsHTML,
  closeModal,
  openConfirmModal,
  openModal,
  showToast
} from './ui/components.js';
import { destroyAllCharts } from './ui/charts.js';
import {
  hydrateDashboardCharts,
  hydrateReportCharts,
  renderCurrenciesView,
  renderDashboardView,
  renderDebtsListContent,
  renderDebtsView,
  renderReportsView,
  renderSavingsListContent,
  renderSavingsView,
  renderSettingsView,
  renderTransactionListContent,
  renderTransactionsView
} from './ui/views.js';

const VIEW_TITLES = {
  dashboard: 'الرئيسية',
  income: 'الدخل',
  expenses: 'المصاريف',
  savings: 'الادخار',
  debts: 'الديون',
  reports: 'التقارير',
  currencies: 'العملات',
  settings: 'الإعدادات'
};

const SECONDARY_VIEWS = ['reports', 'currencies', 'settings'];

const TOPBAR_ACTIONS = {
  dashboard: 'تسجيل حركة',
  income: 'إضافة دخل',
  expenses: 'إضافة مصروف',
  savings: 'إضافة ادخار',
  debts: 'إضافة دين',
  reports: 'حفظ لقطة',
  currencies: null,
  settings: null
};

class AdkarApp {
  constructor() {
    this.repo = new LocalStorageRepository();
    this.firebase = new FirebaseAdapter();
    this.corruptionInfo = { corrupted: false, rescueSaved: false, rawError: null };
    const loadResult = this.repo.loadWithStatus();
    this.state = loadResult.data;
    this.legacyInfo = loadResult.legacyInfo;
    this.legacyBackupSaved = loadResult.legacyBackupSaved;
    if (loadResult.corrupted) {
      this.corruptionInfo = {
        corrupted: true,
        rescueSaved: loadResult.rescueSaved,
        rawError: loadResult.rawError
      };
    }

    this.currentView = 'dashboard';
    this.activeMonth = getCurrentMonthKey();
    this.focusCurrency = 'SYP';
    this.dashboardActivityScope = 'month';
    this.firebaseStatus = { mode: 'local', user: null };
    this.filters = {
      income: { search: '', currency: 'ALL', label: 'ALL', scope: 'month', sort: 'date_desc', status: 'ALL' },
      expenses: { search: '', currency: 'ALL', label: 'ALL', scope: 'month', sort: 'date_desc', status: 'ALL' },
      savings: { search: '', currency: 'ALL', scope: 'month', sort: 'date_desc' },
      debts: { search: '', direction: 'ALL', currency: 'ALL', status: 'ALL' }
    };
    this.namedFilters = { category: 'all', source: 'all' };
  }

  async init() {
    this.applyTheme(this.state.settings.theme || 'dark');
    this.bindGlobalEvents();
    this.syncMonthInput();
    this.renderCorruptionBanner();
    this.render();

    const runtime = await this.firebase.detectRuntimeConfig();
    this.firebaseStatus.mode = runtime.mode;
    this.updateStorageLabel();
    if (this.currentView === 'settings') this.render();
  }

  getSupportedCurrencies() {
    return this.state.currencies.filter((c) => SUPPORTED_CURRENCY_CODES.includes(c.code));
  }

  renderCorruptionBanner() {
    const banner = document.getElementById('corruptionBanner');
    if (!banner) return;
    if (!this.corruptionInfo.corrupted) {
      banner.hidden = true;
      banner.innerHTML = '';
      return;
    }

    banner.hidden = false;
    banner.innerHTML = `
      <div class="corruption-copy">
        <div class="corruption-title">تعذّرت قراءة البيانات المحلية السابقة</div>
        <p class="corruption-desc">
          تم إيقاف الحفظ التلقائي لحماية بياناتك من الاستبدال.
          ${this.corruptionInfo.rescueSaved ? 'تم الاحتفاظ بنسخة إنقاذ خام من البيانات التالفة.' : 'يرجى استيراد نسخة احتياطية أو بدء بيانات جديدة يدوياً.'}
        </p>
      </div>
      <div class="corruption-actions">
        <button type="button" class="btn-secondary btn-sm" id="downloadRescueBtn">تنزيل نسخة الإنقاذ</button>
        <button type="button" class="btn-secondary btn-sm" id="rescueImportBtn">استيراد نسخة احتياطية</button>
        <button type="button" class="btn-danger btn-sm" id="resetCorruptedBtn">بدء بيانات جديدة</button>
        <input type="file" id="rescueImportInput" accept=".json,application/json" hidden>
      </div>
    `;

    banner.querySelector('#downloadRescueBtn')?.addEventListener('click', () => {
      const raw = this.repo.getRescueRaw();
      if (!raw) {
        showToast('لا توجد نسخة إنقاذ متاحة للتنزيل', 'error');
        return;
      }
      const blob = new Blob([raw], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `adkar-finance-rescue-${getTodayISO()}.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('تم تنزيل نسخة الإنقاذ الخام', 'success');
    });

    const rescueFileInput = banner.querySelector('#rescueImportInput');
    banner.querySelector('#rescueImportBtn')?.addEventListener('click', () => {
      if (rescueFileInput) {
        rescueFileInput.value = '';
        rescueFileInput.click();
      }
    });
    rescueFileInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      await this.handleImportBackupFile(file, { preserveBackup: false });
    });

    banner.querySelector('#resetCorruptedBtn')?.addEventListener('click', () => {
      openConfirmModal({
        title: 'تأكيد بدء بيانات جديدة',
        message: 'سيتم تجاهل البيانات التالفة والبدء بحساب محلي فارغ جديد. يُفضّل تنزيل نسخة الإنقاذ أولاً.',
        confirmLabel: 'بدء بيانات جديدة',
        danger: true,
        onConfirm: () => {
          this.state = this.repo.clearCorruptedAndReset();
          this.corruptionInfo = { corrupted: false, rescueSaved: false, rawError: null };
          this.focusCurrency = 'SYP';
          this.renderCorruptionBanner();
          this.render();
          showToast('تم بدء بيانات محلية جديدة', 'success');
        }
      });
    });
  }

  ensureWritable() {
    if (this.repo.isLockedCorrupted) {
      showToast('الحفظ موقوف مؤقتاً لحماية البيانات التالفة. استورد نسخة احتياطية أو ابدأ بيانات جديدة.', 'error', 5000);
      return false;
    }
    return true;
  }

  applyTheme(theme) {
    const safeTheme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', safeTheme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', safeTheme === 'dark' ? '#0E1117' : '#F5F7FC');
    }
    const toggle = document.getElementById('themeToggleBtn');
    if (toggle) {
      toggle.textContent = safeTheme === 'dark' ? 'فاتح' : 'داكن';
    }
  }

  updateStorageLabel() {
    const el = document.getElementById('storageModeLabel');
    if (!el) return;
    if (this.corruptionInfo.corrupted) el.textContent = 'وضع الحماية';
    else if (this.firebaseStatus.user) el.textContent = 'سحابي';
    else el.textContent = 'محلي';
  }

  setSidebarMoreOpen(open) {
    const btn = document.getElementById('sidebarMoreBtn');
    const group = document.getElementById('sidebarMoreGroup');
    if (!btn || !group) return;
    const isOpen = Boolean(open);
    btn.setAttribute('aria-expanded', String(isOpen));
    group.hidden = !isOpen;
  }

  syncTopbarAction() {
    const btn = document.getElementById('quickAddBtn');
    if (!btn) return;
    const label = TOPBAR_ACTIONS[this.currentView];
    if (!label) {
      btn.hidden = true;
    } else {
      btn.hidden = false;
      btn.textContent = label;
    }
  }

  syncMonthInput() {
    const input = document.getElementById('activeMonthInput');
    const display = document.getElementById('activeMonthDisplay');
    if (input) input.value = this.activeMonth;
    if (display) display.textContent = formatMonthLabel(this.activeMonth);
  }

  setView(view) {
    if (!VIEW_TITLES[view]) return;
    this.currentView = view;
    this.closeMobileDrawer();
    this.render();
    const container = document.getElementById('viewContainer');
    if (container) container.focus({ preventScroll: true });
  }

  openMobileDrawer() {
    document.getElementById('sidebar')?.classList.add('open');
    document.getElementById('drawerBackdrop')?.classList.add('open');
  }

  closeMobileDrawer() {
    document.getElementById('sidebar')?.classList.remove('open');
    document.getElementById('drawerBackdrop')?.classList.remove('open');
  }

  bindGlobalEvents() {
    document.getElementById('sidebarMoreBtn')?.addEventListener('click', () => {
      const btn = document.getElementById('sidebarMoreBtn');
      const expanded = btn?.getAttribute('aria-expanded') === 'true';
      this.setSidebarMoreOpen(!expanded);
    });

    document.getElementById('sidebarNav')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-nav]');
      if (btn) this.setView(btn.dataset.nav);
    });

    document.querySelector('.brand-wordmark')?.addEventListener('click', (e) => {
      e.preventDefault();
      this.setView('dashboard');
    });

    document.getElementById('mobileBottomNav')?.addEventListener('click', (e) => {
      const drawerBtn = e.target.closest('[data-open-drawer]');
      if (drawerBtn) {
        this.openMobileDrawer();
        return;
      }
      const btn = e.target.closest('[data-nav]');
      if (btn) this.setView(btn.dataset.nav);
    });

    document.getElementById('mobileMenuBtn')?.addEventListener('click', () => this.openMobileDrawer());
    document.getElementById('drawerCloseBtn')?.addEventListener('click', () => this.closeMobileDrawer());
    document.getElementById('drawerBackdrop')?.addEventListener('click', () => this.closeMobileDrawer());

    document.getElementById('themeToggleBtn')?.addEventListener('click', () => {
      const next = this.state.settings.theme === 'dark' ? 'light' : 'dark';
      if (!this.repo.isLockedCorrupted) {
        this.repo.updateSettings(this.state, { theme: next });
      } else {
        this.state.settings.theme = next;
      }
      this.applyTheme(next);
      if (this.currentView === 'reports') hydrateReportCharts(this.getContext());
      if (this.currentView === 'dashboard') hydrateDashboardCharts(this.getContext());
    });

    document.getElementById('prevMonthBtn')?.addEventListener('click', () => {
      this.activeMonth = shiftMonthKey(this.activeMonth, -1);
      this.syncMonthInput();
      this.render();
    });

    document.getElementById('nextMonthBtn')?.addEventListener('click', () => {
      this.activeMonth = shiftMonthKey(this.activeMonth, 1);
      this.syncMonthInput();
      this.render();
    });

    document.getElementById('activeMonthInput')?.addEventListener('change', (e) => {
      const val = e.target.value;
      if (isValidMonthKey(val)) {
        this.activeMonth = val;
        this.syncMonthInput();
        this.render();
      } else {
        this.syncMonthInput();
        showToast('صيغة الشهر غير صالحة', 'error');
      }
    });

    document.getElementById('quickAddBtn')?.addEventListener('click', () => {
      if (this.currentView === 'reports') {
        if (!this.ensureWritable()) return;
        const snapshot = buildMonthlyReportSnapshot(this.state, this.activeMonth);
        this.repo.saveMonthlyReport(this.state, snapshot);
        showToast(`تم حفظ لقطة ${formatMonthLabel(this.activeMonth)}`, 'success');
        this.render();
      } else if (this.currentView === 'debts') this.openDebtModal();
      else if (this.currentView === 'income') this.openEntryModal({ initialType: 'income' });
      else if (this.currentView === 'savings') this.openEntryModal({ initialType: 'saving' });
      else this.openEntryModal({ initialType: 'expense' });
    });

    document.getElementById('modalCloseBtn')?.addEventListener('click', closeModal);
    document.getElementById('modalBackdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'modalBackdrop') closeModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeModal();
        this.closeMobileDrawer();
      }
    });

    const viewEl = document.getElementById('viewContainer');
    viewEl?.addEventListener('click', (e) => this.handleViewClick(e));
    viewEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        const row = e.target.closest('tr.clickable-row');
        if (row) {
          e.preventDefault();
          row.click();
        }
      }
    });
    viewEl?.addEventListener('input', (e) => this.handleViewInput(e));
    viewEl?.addEventListener('change', (e) => this.handleViewChange(e));
    viewEl?.addEventListener('submit', (e) => this.handleViewSubmit(e));
  }

  getContext() {
    return {
      state: this.state,
      activeMonth: this.activeMonth,
      focusCurrency: this.focusCurrency,
      dashboardActivityScope: this.dashboardActivityScope,
      filters: this.filters,
      namedFilters: this.namedFilters,
      firebaseStatus: this.firebaseStatus,
      repo: this.repo,
      preImportBackup: this.repo.getPreImportBackup(),
      preMigrationBackup: this.repo.getPreMigrationBackup(),
      preFinancialV4Backup: this.repo.getPreFinancialV4Backup(),
      legacyInfo: this.legacyInfo,
      legacyBackupSaved: this.legacyBackupSaved
    };
  }

  render() {
    destroyAllCharts();
    const titleEl = document.getElementById('pageTitle');
    if (titleEl) titleEl.textContent = VIEW_TITLES[this.currentView];

    document.querySelectorAll('[data-nav]').forEach((el) => {
      el.classList.toggle('active', el.dataset.nav === this.currentView);
    });

    if (SECONDARY_VIEWS.includes(this.currentView)) {
      this.setSidebarMoreOpen(true);
    }

    const moreBtn = document.querySelector('#mobileBottomNav [data-open-drawer]');
    if (moreBtn) {
      const mobileMoreViews = ['savings', ...SECONDARY_VIEWS];
      moreBtn.classList.toggle('active', mobileMoreViews.includes(this.currentView));
    }

    this.syncTopbarAction();

    const container = document.getElementById('viewContainer');
    if (!container) return;
    const ctx = this.getContext();

    switch (this.currentView) {
      case 'dashboard':
        container.innerHTML = renderDashboardView(ctx);
        hydrateDashboardCharts(ctx);
        break;
      case 'income':
        container.innerHTML = renderTransactionsView(ctx, 'income');
        break;
      case 'expenses':
        container.innerHTML = renderTransactionsView(ctx, 'expense');
        break;
      case 'savings':
        container.innerHTML = renderSavingsView(ctx);
        break;
      case 'debts':
        container.innerHTML = renderDebtsView(ctx);
        break;
      case 'reports':
        container.innerHTML = renderReportsView(ctx);
        hydrateReportCharts(ctx);
        break;
      case 'currencies':
        container.innerHTML = renderCurrenciesView(ctx);
        break;
      case 'settings':
        container.innerHTML = renderSettingsView(ctx);
        break;
    }

    this.updateStorageLabel();
  }

  updateFilteredList(listKey) {
    const f = this.filters[listKey];
    if (!f) return;

    if (listKey === 'debts') {
      const content = renderDebtsListContent(this.state, f);
      const countEl = document.getElementById('debtsCountMeta');
      const hostEl = document.getElementById('debtsListHost');
      if (countEl) countEl.textContent = content.countText;
      if (hostEl) hostEl.innerHTML = content.bodyHTML;
      return;
    }

    let content;
    if (listKey === 'savings') {
      content = renderSavingsListContent(this.state, this.activeMonth, f);
    } else {
      const type = listKey === 'income' ? 'income' : 'expense';
      content = renderTransactionListContent(this.state, type, this.activeMonth, f);
    }
    const countEl = document.getElementById(`${listKey}CountMeta`);
    const summaryEl = document.getElementById(`${listKey}SummaryStrip`);
    const hostEl = document.getElementById(`${listKey}ListHost`);
    if (countEl) countEl.textContent = content.countText;
    if (summaryEl) {
      if (content.summaryHTML) {
        summaryEl.innerHTML = content.summaryHTML;
        summaryEl.hidden = false;
      } else {
        summaryEl.innerHTML = '';
        summaryEl.hidden = true;
      }
    }
    if (hostEl) hostEl.innerHTML = content.bodyHTML;
  }

  handleViewClick(e) {
    const navBtn = e.target.closest('[data-nav]');
    if (navBtn) {
      this.setView(navBtn.dataset.nav);
      return;
    }

    const focusBtn = e.target.closest('[data-focus-currency]');
    if (focusBtn) {
      this.focusCurrency = SUPPORTED_CURRENCY_CODES.includes(focusBtn.dataset.focusCurrency)
        ? focusBtn.dataset.focusCurrency
        : 'SYP';
      this.render();
      return;
    }

    const dashScopeBtn = e.target.closest('[data-dash-scope]');
    if (dashScopeBtn) {
      this.dashboardActivityScope = dashScopeBtn.dataset.dashScope === 'all' ? 'all' : 'month';
      this.render();
      return;
    }

    const debtDirBtn = e.target.closest('[data-debt-filter-dir]');
    if (debtDirBtn) {
      this.filters.debts.direction = debtDirBtn.dataset.debtFilterDir;
      document.querySelectorAll('[data-debt-filter-dir]').forEach((b) => {
        const isActive = b.dataset.debtFilterDir === this.filters.debts.direction;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-selected', String(isActive));
      });
      this.updateFilteredList('debts');
      return;
    }

    const openFormBtn = e.target.closest('[data-open-form]');
    if (openFormBtn) {
      const kind = openFormBtn.dataset.openForm;
      const initialType = kind === 'entry' ? 'expense' : kind;
      this.openEntryModal({ initialType });
      return;
    }

    const openDebtModalBtn = e.target.closest('[data-open-debt-modal]');
    if (openDebtModalBtn) {
      this.openDebtModal();
      return;
    }

    const openDebtBtn = e.target.closest('[data-open-debt]');
    if (openDebtBtn) {
      this.openDebtDetailsModal(openDebtBtn.dataset.openDebt);
      return;
    }

    const activityBtn = e.target.closest('[data-activity-edit]');
    if (activityBtn) {
      const id = activityBtn.dataset.activityEdit;
      const kind = activityBtn.dataset.activityKind;
      if (kind === 'debt' || kind === 'debt_payment') {
        const debtId = activityBtn.dataset.debtId || id;
        if (debtId) this.openDebtDetailsModal(debtId);
      } else if (kind === 'saving') {
        const sv = this.state.savings_entries.find((s) => s.id === id);
        if (sv) this.openEntryModal({ initialType: 'saving', existing: sv, recordKind: 'saving' });
      } else {
        const tx = this.state.transactions.find((t) => t.id === id);
        if (tx) this.openEntryModal({ initialType: tx.type, existing: tx, recordKind: 'transaction' });
      }
      return;
    }

    const openModalBtn = e.target.closest('[data-open-modal]');
    if (openModalBtn) {
      const m = openModalBtn.dataset.openModal;
      if (m === 'category') this.openNamedItemModal('category');
      else if (m === 'source') this.openNamedItemModal('source');
      return;
    }

    const namedFilterBtn = e.target.closest('[data-named-filter-status]');
    if (namedFilterBtn) {
      const kind = namedFilterBtn.dataset.namedFilterKind;
      const status = namedFilterBtn.dataset.namedFilterStatus;
      if ((kind === 'category' || kind === 'source') && ['all', 'active', 'disabled'].includes(status)) {
        this.namedFilters[kind] = status;
        this.render();
      }
      return;
    }

    const namedActionBtn = e.target.closest('[data-named-action]');
    if (namedActionBtn) {
      e.stopPropagation();
      const action = namedActionBtn.dataset.namedAction;
      const kind = namedActionBtn.dataset.namedKind;
      const id = namedActionBtn.dataset.namedId;
      const list = kind === 'category' ? this.state.categories : this.state.income_sources;
      const existing = list.find((x) => x.id === id);
      if (!existing) return;
      if (action === 'edit') this.openNamedItemModal(kind, existing);
      else if (action === 'toggle') this.toggleNamedItem(kind, existing);
      else if (action === 'delete') this.confirmDeleteNamedItem(kind, existing);
      return;
    }

    const openNamedBtn = e.target.closest('[data-open-named]');
    if (openNamedBtn) {
      const kind = openNamedBtn.dataset.namedKind;
      const list = kind === 'category' ? this.state.categories : this.state.income_sources;
      const existing = list.find((x) => x.id === openNamedBtn.dataset.openNamed);
      if (existing) this.openNamedActionMenu(kind, existing);
      return;
    }

    const editTxBtn = e.target.closest('[data-edit-tx]');
    if (editTxBtn) {
      const tx = this.state.transactions.find((t) => t.id === editTxBtn.dataset.editTx);
      if (tx) this.openEntryModal({ initialType: tx.type, existing: tx, recordKind: 'transaction' });
      return;
    }

    const confirmPlannedBtn = e.target.closest('[data-confirm-planned]');
    if (confirmPlannedBtn) {
      if (!this.ensureWritable()) return;
      const res = this.repo.confirmPlannedTransaction(this.state, confirmPlannedBtn.dataset.confirmPlanned);
      if (!res.ok) { showToast(res.error || 'تعذّر تأكيد التنفيذ', 'error'); return; }
      showToast('تم تأكيد تنفيذ الحركة المخططة', 'success');
      this.render();
      return;
    }

    const closeMonthBtn = e.target.closest('[data-close-month]');
    if (closeMonthBtn) {
      if (!this.ensureWritable()) return;
      const monthKey = closeMonthBtn.dataset.closeMonth;
      openConfirmModal({
        title: 'إغلاق الشهر وترحيل الادخار',
        message: `سيتم تجميد هدف ونتائج ${formatMonthLabel(monthKey)}، وإنشاء التقرير الشهري، وترحيل صافي ادخار الشهر إلى صافي الثروة. لن يتغير الرصيد المتاح. لا يمكن التراجع إلا بإعادة فتح الشهر. متابعة؟`,
        confirmLabel: 'إغلاق وترحيل',
        onConfirm: () => {
          const res = this.repo.closeMonth(this.state, monthKey);
          if (!res.ok) { showToast(res.error || 'تعذّر إغلاق الشهر', 'error', 5500); this.render(); return; }
          showToast(res.alreadyClosed ? 'الشهر مغلق مسبقاً؛ لم يتم إنشاء ترحيل مكرر' : 'تم إغلاق الشهر وترحيل الادخار بنجاح', 'success');
          this.render();
        }
      });
      return;
    }

    const reopenMonthBtn = e.target.closest('[data-reopen-month]');
    if (reopenMonthBtn) {
      if (!this.ensureWritable()) return;
      const monthKey = reopenMonthBtn.dataset.reopenMonth;
      openConfirmModal({
        title: 'إعادة فتح الشهر',
        message: `إعادة فتح ${formatMonthLabel(monthKey)} ستزيل أثر ترحيل ادخاره من صافي الثروة وتحذف تقريره المجمّد، مع حفظ سجل تدقيق. الرصيد المتاح لن يتغير. متابعة؟`,
        confirmLabel: 'إعادة الفتح',
        danger: true,
        onConfirm: () => {
          const res = this.repo.reopenMonth(this.state, monthKey);
          if (!res.ok) { showToast(res.error || 'تعذّرت إعادة فتح الشهر', 'error', 5500); this.render(); return; }
          showToast('تمت إعادة فتح الشهر', 'success');
          this.render();
        }
      });
      return;
    }

    const editOpeningBtn = e.target.closest('[data-edit-opening]');
    if (editOpeningBtn) {
      const ob = (this.state.opening_balances || []).find((x) => x.currency === editOpeningBtn.dataset.editOpening && x.active !== false);
      const form = document.getElementById('openingBalanceForm');
      if (ob && form) {
        form.currency.value = ob.currency;
        form.amount.value = ob.amount;
        form.date.value = ob.date;
        form.note.value = ob.note || '';
        form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }

    const deleteOpeningBtn = e.target.closest('[data-delete-opening]');
    if (deleteOpeningBtn) {
      if (!this.ensureWritable()) return;
      const id = deleteOpeningBtn.dataset.deleteOpening;
      openConfirmModal({
        title: 'حذف الرصيد الافتتاحي',
        message: 'سيتم حذف الرصيد الافتتاحي وتعديل الرصيد المتاح وفقاً لذلك. متابعة؟',
        confirmLabel: 'حذف',
        danger: true,
        onConfirm: () => {
          this.repo.deleteOpeningBalance(this.state, id);
          showToast('تم حذف الرصيد الافتتاحي', 'success');
          this.render();
        }
      });
      return;
    }

    const editConversionBtn = e.target.closest('[data-edit-currency-conversion]');
    if (editConversionBtn) {
      const conversion = (this.state.currency_conversions || []).find((item) => item.id === editConversionBtn.dataset.editCurrencyConversion);
      const form = document.getElementById('currencyConversionForm');
      if (!conversion || !form) return;
      form.conversionId.value = conversion.id;
      form.fromCurrency.value = conversion.fromCurrency;
      form.toCurrency.value = conversion.toCurrency;
      form.fromAmount.value = conversion.fromAmount;
      form.toAmount.value = conversion.toAmount;
      form.date.value = conversion.date;
      form.note.value = conversion.note || '';
      form.querySelector('[type="submit"]').textContent = 'حفظ تعديل التحويل';
      form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const deleteConversionBtn = e.target.closest('[data-delete-currency-conversion]');
    if (deleteConversionBtn) {
      const conversion = (this.state.currency_conversions || []).find((item) => item.id === deleteConversionBtn.dataset.deleteCurrencyConversion);
      if (conversion) this.confirmDeleteCurrencyConversion(conversion);
      return;
    }

    const editSavingBtn = e.target.closest('[data-edit-saving]');
    if (editSavingBtn) {
      const sv = this.state.savings_entries.find((s) => s.id === editSavingBtn.dataset.editSaving);
      if (sv) this.openEntryModal({ initialType: 'saving', existing: sv, recordKind: 'saving' });
      return;
    }

    if (e.target.closest('#downloadLegacyBackupBtn')) {
      const bak = this.repo.getLegacyCurrencyBackup();
      if (!bak) {
        showToast('لا توجد نسخة احتياطية قديمة متاحة', 'info');
        return;
      }
      const file = downloadLegacyBackup(bak);
      showToast(`تم تنزيل النسخة القديمة (${file})`, 'success');
      return;
    }

    if (e.target.closest('#exportJsonBtn')) {
      const file = downloadJSONBackup(this.state);
      showToast(`تم تصدير النسخة الاحتياطية (${file})`, 'success');
      return;
    }

    if (e.target.closest('#exportCsvBtn')) {
      const file = downloadCSVExport(this.state);
      showToast(`تم تصدير ملف CSV (${file})`, 'success');
      return;
    }

    if (e.target.closest('#importJsonBtn')) {
      const inp = document.getElementById('importJsonInput');
      if (inp) {
        inp.value = '';
        inp.click();
      }
      return;
    }

    if (e.target.closest('#restorePreImportBtn')) {
      const snap = this.repo.getPreImportBackup();
      if (!snap) {
        showToast('لا توجد نسخة سابقة للاستعادة', 'info');
        return;
      }
      openConfirmModal({
        title: 'استعادة بيانات ما قبل آخر استيراد',
        message: `سيتم استعادة الحالة المحفوظة بتاريخ ${formatDateNumeric(snap.savedAt)}. هل تريد المتابعة؟`,
        confirmLabel: 'استعادة',
        danger: true,
        onConfirm: () => {
          const restored = this.repo.restorePreImportBackup();
          if (restored) {
            this.state = restored;
            this.focusCurrency = 'SYP';
            this.applyTheme(this.state.settings.theme || 'light');
            showToast('تمت استعادة البيانات السابقة بنجاح', 'success');
            this.render();
          }
        }
      });
      return;
    }

    if (e.target.closest('#restorePreMigrationBtn')) {
      const snap = this.repo.getPreMigrationBackup();
      if (!snap) {
        showToast('لا توجد نسخة ما قبل الترقية للاستعادة', 'info');
        return;
      }

      openConfirmModal({
        title: 'استعادة نسخة ما قبل ترقية الحسابات',
        message: `سيتم استعادة الحالة المحفوظة بتاريخ ${formatDateNumeric(snap.savedAt)} قبل ترقية مخطط البيانات. هل تريد المتابعة؟`,
        confirmLabel: 'استعادة',
        danger: true,
        onConfirm: () => {
          const restored = this.repo.restorePreMigrationBackup();
          if (restored) {
            this.state = restored;
            this.focusCurrency = 'SYP';
            this.applyTheme(this.state.settings.theme || 'dark');
            showToast('تمت استعادة نسخة ما قبل الترقية', 'success');
            this.render();
          }
        }
      });
      return;
    }

    if (e.target.closest('#restorePreFinancialV4Btn')) {
      const snap = this.repo.getPreFinancialV4Backup();
      if (!snap) {
        showToast('لا توجد نسخة قبل تصحيح الحسابات متاحة', 'info');
        return;
      }
      openConfirmModal({
        title: 'استعادة نسخة ما قبل تصحيح الحسابات',
        message: `سيتم استعادة البيانات المحفوظة بتاريخ ${formatDateNumeric(snap.savedAt)} قبل تحديث الحسابات. هل تريد المتابعة؟`,
        confirmLabel: 'استعادة',
        danger: true,
        onConfirm: () => {
          const restored = this.repo.restorePreFinancialV4Backup();
          if (restored) {
            this.state = restored;
            showToast('تمت استعادة نسخة ما قبل تصحيح الحسابات', 'success');
            this.render();
          }
        }
      });
      return;
    }

    if (e.target.closest('#cloudSignInBtn')) {
      this.handleCloudSignIn();
      return;
    }
    if (e.target.closest('#cloudSignOutBtn')) {
      this.handleCloudSignOut();
      return;
    }
    if (e.target.closest('#cloudPushBtn')) {
      this.handleCloudPush();
      return;
    }
    if (e.target.closest('#cloudPullBtn')) {
      this.handleCloudPull();
    }
  }

  confirmDeleteTransaction(tx) {
    if (!this.ensureWritable()) return;
    openConfirmModal({
      title: 'تأكيد حذف الحركة',
      message: `هل تريد حذف ${tx.type === 'income' ? 'الدخل' : 'المصروف'} بقيمة ${tx.amount} ${tx.currency} بتاريخ ${formatDateNumeric(tx.date)}؟`,
      onConfirm: () => {
        const removed = this.repo.deleteTransaction(this.state, tx.id);
        this.render();
        if (removed) {
          showToast('تم حذف السجل', 'success', {
            actionLabel: 'تراجع',
            onAction: () => {
              this.repo.restoreTransaction(this.state, removed);
              this.render();
              showToast('تمت استعادة السجل', 'info');
            }
          });
        }
      }
    });
  }

  confirmDeleteSaving(sv) {
    if (!this.ensureWritable()) return;
    openConfirmModal({
      title: 'تأكيد حذف إدخال الادخار',
      message: `هل تريد حذف إدخال الادخار بقيمة ${sv.amount} ${sv.currency} بتاريخ ${formatDateNumeric(sv.date)}؟`,
      onConfirm: () => {
        const removed = this.repo.deleteSaving(this.state, sv.id);
        this.render();
        if (removed) {
          showToast('تم حذف إدخال الادخار', 'success', {
            actionLabel: 'تراجع',
            onAction: () => {
              this.repo.restoreSaving(this.state, removed);
              this.render();
              showToast('تمت استعادة إدخال الادخار', 'info');
            }
          });
        }
      }
    });
  }

  confirmDeleteCurrencyConversion(conversion) {
    if (!this.ensureWritable()) return;
    openConfirmModal({
      title: 'تأكيد حذف تحويل العملة',
      message: `سيتم حذف التحويل ${conversion.fromAmount} ${conversion.fromCurrency} إلى ${conversion.toAmount} ${conversion.toCurrency} بتاريخ ${formatDateNumeric(conversion.date)}، وإلغاء أثره النقدي. هل تريد المتابعة؟`,
      onConfirm: () => {
        const removed = this.repo.deleteCurrencyConversion(this.state, conversion.id);
        this.render();
        if (removed) {
          showToast('تم حذف التحويل', 'success', {
            actionLabel: 'تراجع',
            onAction: () => {
              this.repo.restoreCurrencyConversion(this.state, removed);
              this.render();
              showToast('تمت استعادة التحويل', 'info');
            }
          });
        }
      }
    });
  }

  updateConversionRatePreview(form) {
    const preview = form.querySelector('#conversionRatePreview');
    if (!preview) return;
    const check = validateCurrencyConversionInput(
      {
        fromCurrency: form.fromCurrency.value,
        toCurrency: form.toCurrency.value,
        fromAmount: form.fromAmount.value,
        toAmount: form.toAmount.value,
        date: form.date.value,
        note: form.note.value
      },
      this.state.currencies
    );
    preview.textContent = check.valid
      ? `سعر العملية المحفوظ: 1 USD = ${check.value.exchangeRate} SYP`
      : 'سعر العملية: أدخل العملتين والمبلغين الصحيحين';
  }

  handleViewInput(e) {
    const conversionForm = e.target.closest('#currencyConversionForm');
    if (conversionForm && ['fromAmount', 'toAmount', 'note'].includes(e.target.name)) {
      this.updateConversionRatePreview(conversionForm);
      return;
    }

    const searchInput = e.target.closest('[data-filter-search]');
    if (!searchInput) return;
    const key = searchInput.dataset.filterSearch;
    if (!this.filters[key]) return;
    this.filters[key].search = searchInput.value;
    this.updateFilteredList(key);
  }

  async handleImportBackupFile(file, { preserveBackup = true } = {}) {
    const result = await parseAndValidateBackupFile(file);
    if (!result.valid) {
      showToast(result.errors[0] || 'فشل التحقق من الملف', 'error', 5500);
      return;
    }
    const legacyList = result.summary.legacyCurrencies || [];
    const legacyWarning = legacyList.length > 0
      ? ` يحتوي الملف على عملات سابقة (${legacyList.join('، ')}) وستُحفظ سجلاتها التاريخية دون حذف.`
      : '';
    openConfirmModal({
      title: 'تأكيد استعادة النسخة الاحتياطية',
      message: `الملف صالح ويحتوي على ${result.summary.transactions} حركة، ${result.summary.savings} إدخال هدف، ${result.summary.currencyConversions || 0} تحويل عملة، و${result.summary.debts || 0} دين.${legacyWarning} ${preserveBackup ? 'سيتم حفظ نسخة أمان تلقائية من بياناتك الحالية قبل الاستبدال.' : ''}`,
      confirmLabel: 'استبدال واستعادة البيانات',
      danger: true,
      onConfirm: () => {
        this.state = this.repo.replaceAll(result.data, { preserveBackup });
        const reload = this.repo.loadWithStatus();
        this.legacyInfo = reload.legacyInfo;
        this.legacyBackupSaved = reload.legacyBackupSaved;
        this.corruptionInfo = { corrupted: false, rescueSaved: false, rawError: null };
        this.focusCurrency = 'SYP';
        this.applyTheme(this.state.settings.theme || 'dark');
        this.renderCorruptionBanner();
        showToast('تمت استعادة النسخة الاحتياطية بنجاح', 'success');
        this.render();
      }
    });
  }

  async handleViewChange(e) {
    const conversionForm = e.target.closest('#currencyConversionForm');
    if (conversionForm && ['fromCurrency', 'toCurrency'].includes(e.target.name)) {
      this.updateConversionRatePreview(conversionForm);
      return;
    }

    const scopeSel = e.target.closest('[data-filter-scope]');
    if (scopeSel) {
      const key = scopeSel.dataset.filterScope;
      this.filters[key].scope = scopeSel.value;
      this.updateFilteredList(key);
      return;
    }

    const curSel = e.target.closest('[data-filter-currency]');
    if (curSel) {
      const key = curSel.dataset.filterCurrency;
      this.filters[key].currency = curSel.value;
      this.updateFilteredList(key);
      return;
    }

    const labelSel = e.target.closest('[data-filter-label]');
    if (labelSel) {
      const key = labelSel.dataset.filterLabel;
      this.filters[key].label = labelSel.value;
      this.updateFilteredList(key);
      return;
    }

    const sortSel = e.target.closest('[data-filter-sort]');
    if (sortSel) {
      const key = sortSel.dataset.filterSort;
      this.filters[key].sort = sortSel.value;
      this.updateFilteredList(key);
      return;
    }

    const statusSel = e.target.closest('[data-filter-status]');
    if (statusSel) {
      const key = statusSel.dataset.filterStatus;
      if (this.filters[key]) this.filters[key].status = statusSel.value;
      this.updateFilteredList(key);
      return;
    }

    const debtStatusSel = e.target.closest('[data-debt-filter-status]');
    if (debtStatusSel) {
      this.filters.debts.status = debtStatusSel.value;
      this.updateFilteredList('debts');
      return;
    }

    if (e.target.id === 'importJsonInput') {
      const file = e.target.files?.[0];
      if (!file) return;
      await this.handleImportBackupFile(file, { preserveBackup: true });
    }
  }

  handleViewSubmit(e) {
    if (e.target.id === 'openingBalanceForm') {
      e.preventDefault();
      if (!this.ensureWritable()) return;
      const form = e.target;
      const errEl = document.getElementById('openingBalanceError');
      if (errEl) errEl.textContent = '';
      const check = validateOpeningBalanceInput(
        { currency: form.currency.value, amount: form.amount.value, date: form.date.value, note: form.note.value },
        this.state.currencies
      );
      if (!check.valid) {
        if (errEl) errEl.textContent = check.errors.join('، ');
        return;
      }
      const res = this.repo.upsertOpeningBalance(this.state, check.value);
      showToast(res.created ? 'تم حفظ الرصيد الافتتاحي' : 'تم تحديث الرصيد الافتتاحي (مع سجل تدقيق)', 'success');
      this.render();
      return;
    }

    if (e.target.id === 'monthGoalForm') {
      e.preventDefault();
      if (!this.ensureWritable()) return;
      const form = e.target;
      const errEl = document.getElementById('monthGoalError');
      if (errEl) errEl.textContent = '';
      const check = validateAmount(form.goalAmount.value, { decimals: 0, strictDecimals: true, currencyCode: 'SYP' });
      if (!check.valid) {
        if (errEl) errEl.textContent = check.error;
        return;
      }
      const res = this.repo.setSavingsGoalForMonth(this.state, this.activeMonth, check.value, 'SYP');
      if (!res.ok) {
        if (errEl) errEl.textContent = res.error;
        showToast(res.error, 'error');
        return;
      }
      showToast('تم حفظ هدف ادخار هذا الشهر', 'success');
      this.render();
      return;
    }

    if (e.target.id === 'exchangeRateForm') {
      e.preventDefault();
      if (!this.ensureWritable()) return;
      const form = e.target;
      const rateErr = document.getElementById('settingExchangeRateError');
      if (rateErr) rateErr.textContent = '';
      form.exchangeRate.classList.remove('has-error');

      const check = validateExchangeRate(form.exchangeRate.value);
      if (!check.valid) {
        if (rateErr) rateErr.textContent = check.error;
        form.exchangeRate.classList.add('has-error');
        return;
      }

      const res = this.repo.updateExchangeRate(this.state, check.value);
      if (!res.ok) {
        if (rateErr) rateErr.textContent = res.error;
        form.exchangeRate.classList.add('has-error');
        return;
      }

      showToast('تم حفظ سعر الصرف', 'success');
      this.render();
      return;
    }

    if (e.target.id === 'currencyConversionForm') {
      e.preventDefault();
      if (!this.ensureWritable()) return;
      const form = e.target;
      const errorEl = document.getElementById('currencyConversionError');
      if (errorEl) errorEl.textContent = '';

      const check = validateCurrencyConversionInput(
        {
          fromCurrency: form.fromCurrency.value,
          toCurrency: form.toCurrency.value,
          fromAmount: form.fromAmount.value,
          toAmount: form.toAmount.value,
          date: form.date.value,
          note: form.note.value
        },
        this.state.currencies
      );
      if (!check.valid) {
        if (errorEl) errorEl.textContent = check.errors.join('، ');
        return;
      }

      const conversionId = form.conversionId.value;
      const res = conversionId
        ? this.repo.updateCurrencyConversion(this.state, conversionId, check.value)
        : this.repo.addCurrencyConversion(this.state, check.value);
      if (!res.ok) {
        if (errorEl) errorEl.textContent = res.error;
        return;
      }

      showToast(
        conversionId ? 'تم تعديل التحويل بنجاح' : `تم التحويل: ${check.value.fromAmount} ${check.value.fromCurrency} إلى ${check.value.toAmount} ${check.value.toCurrency}`,
        'success'
      );
      this.render();
      return;
    }

    if (e.target.id !== 'settingsForm') return;
    e.preventDefault();
    if (!this.ensureWritable()) return;
    const form = e.target;
    const nameErr = form.querySelector('#settingDisplayNameError');
    const goalErr = form.querySelector('#settingGoalError');
    if (nameErr) nameErr.textContent = '';
    if (goalErr) goalErr.textContent = '';
    form.displayName.classList.remove('has-error');
    form.monthlySavingsGoal.classList.remove('has-error');

    const displayName = form.displayName.value.trim();
    const goalCheck = validateAmount(form.monthlySavingsGoal.value, {
      decimals: 0,
      strictDecimals: true,
      currencyCode: 'SYP'
    });

    let hasError = false;
    if (!displayName) {
      if (nameErr) nameErr.textContent = 'يرجى إدخال اسم الحساب';
      form.displayName.classList.add('has-error');
      hasError = true;
    }
    if (!goalCheck.valid) {
      if (goalErr) goalErr.textContent = goalCheck.error;
      form.monthlySavingsGoal.classList.add('has-error');
      hasError = true;
    }
    if (hasError) return;

    const theme = form.theme.value === 'light' ? 'light' : 'dark';
    this.repo.updateSettings(this.state, {
      displayName,
      monthlySavingsGoal: goalCheck.value,
      theme
    });
    this.applyTheme(theme);
    showToast('تم حفظ الإعدادات بنجاح', 'success');
    this.render();
  }

  getActiveOptionsForSelect(items, currentValue) {
    const active = items.filter((item) => item.active !== false);
    if (currentValue && !active.some((item) => item.name === currentValue)) {
      const match = items.find((item) => item.name === currentValue);
      if (match) return [match, ...active];
      // Preserve deleted historical label so editing an old transaction never overwrites it
      return [{ name: currentValue, active: false, isDeleted: true }, ...active];
    }
    return active.length > 0 ? active : items;
  }

  getDecimalHintForCurrency(code) {
    const meta = getCurrencyMeta(code, this.getSupportedCurrencies());
    if (meta.decimals === 0) return `SYP: عدد صحيح دون كسور`;
    return `USD: حتى خانتين عشريتين`;
  }

  openEntryModal({ initialType = 'expense', existing = null, recordKind = null } = {}) {
    const supported = this.getSupportedCurrencies();
    const isEdit = Boolean(existing);
    const editKind = recordKind || (initialType === 'saving' ? 'saving' : 'transaction');
    const lastCurrencies = this.state.settings.lastCurrencies || {};

    let currentType = isEdit && editKind === 'saving' ? 'saving' : initialType;
    let savingDirection = existing?.direction === 'withdraw' ? 'withdraw' : 'deposit';
    const defaultDate = existing?.date || getTodayISO();
    const isLegacyRecord = isEdit && !SUPPORTED_CURRENCY_CODES.includes(String(existing.currency).toUpperCase());
    const initialCurrency = isEdit
      ? String(existing.currency).toUpperCase()
      : (SUPPORTED_CURRENCY_CODES.includes(lastCurrencies[currentType]) ? lastCurrencies[currentType] : 'SYP');

    const currencyChoices = isLegacyRecord
      ? [getCurrencyMeta(existing.currency), ...supported]
      : supported;

    const switcherButtons = isEdit && editKind === 'transaction'
      ? `
        <div class="segmented segmented-entry two-up" role="tablist" aria-label="نوع الحركة">
          <button type="button" class="seg-btn${currentType === 'expense' ? ' active' : ''}" data-entry-type="expense">مصروف</button>
          <button type="button" class="seg-btn${currentType === 'income' ? ' active' : ''}" data-entry-type="income">دخل</button>
        </div>
      `
      : (!isEdit
        ? `
          <div class="segmented segmented-entry" role="tablist" aria-label="نوع الحركة">
            <button type="button" class="seg-btn${currentType === 'expense' ? ' active' : ''}" data-entry-type="expense">مصروف</button>
            <button type="button" class="seg-btn${currentType === 'income' ? ' active' : ''}" data-entry-type="income">دخل</button>
            <button type="button" class="seg-btn${currentType === 'saving' ? ' active' : ''}" data-entry-type="saving">ادخار</button>
          </div>
        `
        : '');

    const modalTitle = isEdit
      ? (editKind === 'saving' ? 'تعديل إدخال ادخار' : 'تعديل حركة مالية')
      : 'تسجيل حركة جديدة';

    openModal({
      title: modalTitle,
      contentHTML: `
        ${switcherButtons}
        <form id="entryForm" class="form-grid" novalidate>
          <div class="field-group form-full" id="savingDirGroup" hidden>
            <div class="segmented segmented-entry two-up" id="savingDirSwitcher" role="tablist" aria-label="اتجاه حركة الادخار">
              <button type="button" class="seg-btn${savingDirection === 'deposit' ? ' active' : ''}" data-saving-dir="deposit">إيداع في هدف الادخار</button>
              <button type="button" class="seg-btn${savingDirection === 'withdraw' ? ' active' : ''}" data-saving-dir="withdraw">سحب من الادخار</button>
            </div>
          </div>
          <div class="field-group">
            <label class="field-label" for="entryAmount">المبلغ</label>
            <input class="input num" id="entryAmount" name="amount" type="text" inputmode="decimal" data-autofocus value="${existing ? escapeHTML(existing.amount) : ''}" placeholder="0" required>
            <div class="field-hint" id="entryAmountHint">${escapeHTML(this.getDecimalHintForCurrency(initialCurrency))}</div>
            <div class="field-error" data-error-for="amount"></div>
          </div>
          <div class="field-group">
            <label class="field-label" for="entryCurrency">العملة</label>
            <select class="select" id="entryCurrency" name="currency" required>
              ${buildOptionsHTML(currencyChoices, initialCurrency, (c) => c.code, (c) => `${c.code} — ${c.name}`)}
            </select>
            <div class="field-error" data-error-for="currency"></div>
          </div>
          <div class="field-group" id="entryLabelGroup">
            <label class="field-label" for="entryLabel" id="entryLabelTitle">التصنيف</label>
            <select class="select" id="entryLabel" name="label"></select>
            <div class="field-error" data-error-for="label"></div>
          </div>
          <div class="field-group" id="entryDateGroup">
            <label class="field-label" for="entryDate">التاريخ</label>
            <input class="input num" id="entryDate" name="date" type="date" value="${escapeHTML(defaultDate)}" required>
            <div class="field-error" data-error-for="date"></div>
          </div>
          <div class="field-group form-full">
            <label class="field-label" for="entryNote">ملاحظات (اختياري)</label>
            <textarea class="textarea" id="entryNote" name="note" maxlength="500" placeholder="تفاصيل مختصرة...">${escapeHTML(existing?.note || '')}</textarea>
            <div class="field-error" data-error-for="note"></div>
          </div>
          <div class="field-group form-full" id="entryStatusGroup">
            <label style="display:flex;gap:8px;align-items:center;cursor:pointer;">
              <input type="checkbox" id="entryPlanned" name="planned" ${existing?.status === 'planned' ? 'checked' : ''}>
              <span>حركة مخططة (لا تؤثر في الرصيد والتقارير حتى تأكيد التنفيذ)</span>
            </label>
            <div class="field-error" data-error-for="status"></div>
          </div>
          <div class="form-actions form-full" style="justify-content:${isEdit ? 'space-between' : 'flex-end'};">
            ${isEdit ? '<button type="button" class="btn-ghost btn-link-danger" data-action="delete-current">حذف</button>' : ''}
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn-secondary" data-action="cancel">إلغاء</button>
              <button type="submit" class="btn-primary" id="entrySubmitBtn"></button>
            </div>
          </div>
        </form>
      `,
      onMount: (root, close) => {
        const form = root.querySelector('#entryForm');
        const labelGroup = root.querySelector('#entryLabelGroup');
        const savingDirGroup = root.querySelector('#savingDirGroup');
        const dateGroup = root.querySelector('#entryDateGroup');
        const labelTitle = root.querySelector('#entryLabelTitle');
        const labelSelect = root.querySelector('#entryLabel');
        const currencySelect = root.querySelector('#entryCurrency');
        const amountHint = root.querySelector('#entryAmountHint');
        const submitBtn = root.querySelector('#entrySubmitBtn');

        const clearErrors = () => {
          form.querySelectorAll('.field-error').forEach((el) => { el.textContent = ''; });
          form.querySelectorAll('.has-error').forEach((el) => { el.classList.remove('has-error'); });
        };

        const applyFieldErrors = (fieldErrors = {}) => {
          clearErrors();
          for (const [field, msg] of Object.entries(fieldErrors)) {
            const errEl = form.querySelector(`[data-error-for="${field}"]`);
            if (errEl) errEl.textContent = msg;
            const inputEl = form.querySelector(`[name="${field}"]`);
            if (inputEl) inputEl.classList.add('has-error');
          }
        };

        const syncSavingDirUI = () => {
          root.querySelectorAll('[data-saving-dir]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.savingDir === savingDirection);
          });
          if (currentType === 'saving') {
            submitBtn.textContent = isEdit
              ? 'حفظ التعديل'
              : (savingDirection === 'withdraw' ? 'تسجيل السحب' : 'حفظ الإدخار');
          }
        };

        const syncTypeUI = () => {
          root.querySelectorAll('[data-entry-type]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.entryType === currentType);
          });
          const statusGroup = root.querySelector('#entryStatusGroup');
          if (statusGroup) statusGroup.hidden = currentType === 'saving';

          if (currentType === 'saving') {
            savingDirGroup.hidden = false;
            labelGroup.hidden = true;
            dateGroup.classList.add('form-full');
            syncSavingDirUI();
          } else {
            savingDirGroup.hidden = true;
            labelGroup.hidden = false;
            dateGroup.classList.remove('form-full');
            const isIncome = currentType === 'income';
            labelTitle.textContent = isIncome ? 'مصدر الدخل' : 'التصنيف';
            const sourceList = isIncome ? this.state.income_sources : this.state.categories;
            const existingLabel = existing && existing.type === currentType
              ? (isIncome ? existing.source : existing.category)
              : '';
            const opts = this.getActiveOptionsForSelect(sourceList, existingLabel);
            const selected = existingLabel || opts[0]?.name || '';
            labelSelect.innerHTML = buildOptionsHTML(opts, selected, (o) => o.name, (o) => {
              if (o.isDeleted) return `${o.name} (محذوف)`;
              if (o.active === false) return `${o.name} (معطّل)`;
              return o.name;
            });
            submitBtn.textContent = isEdit ? 'حفظ التعديل' : (isIncome ? 'حفظ الدخل' : 'حفظ المصروف');
          }

          amountHint.textContent = this.getDecimalHintForCurrency(currencySelect.value);
          clearErrors();
        };

        syncTypeUI();

        root.querySelectorAll('[data-entry-type]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (btn.dataset.entryType === currentType) return;
            currentType = btn.dataset.entryType;
            syncTypeUI();
          });
        });

        root.querySelectorAll('[data-saving-dir]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const nextDir = btn.dataset.savingDir === 'withdraw' ? 'withdraw' : 'deposit';
            if (nextDir === savingDirection) return;
            savingDirection = nextDir;
            syncSavingDirUI();
          });
        });

        currencySelect.addEventListener('change', () => {
          amountHint.textContent = this.getDecimalHintForCurrency(currencySelect.value);
        });

        root.querySelector('[data-action="cancel"]')?.addEventListener('click', close);
        root.querySelector('[data-action="delete-current"]')?.addEventListener('click', () => {
          close();
          if (editKind === 'saving') this.confirmDeleteSaving(existing);
          else this.confirmDeleteTransaction(existing);
        });

        form.addEventListener('submit', (e) => {
          e.preventDefault();
          if (!this.ensureWritable()) return;

          if (currentType === 'saving') {
            const check = validateSavingInput(
              {
                amount: form.amount.value,
                currency: form.currency.value,
                date: form.date.value,
                note: form.note.value,
                direction: savingDirection
              },
              currencyChoices
            );
            if (!check.valid) {
              applyFieldErrors(check.fieldErrors);
              return;
            }
            if (isEdit && editKind === 'saving') {
              this.repo.updateSaving(this.state, existing.id, check.value);
              showToast('تم تعديل حركة الادخار', 'success');
            } else {
              this.repo.addSaving(this.state, check.value);
              showToast(
                check.value.direction === 'withdraw' ? 'تم تسجيل السحب من الادخار' : 'تم تسجيل الإيداع في هدف الادخار',
                'success'
              );
            }
          } else {
            const payload = {
              type: currentType,
              amount: form.amount.value,
              currency: form.currency.value,
              date: form.date.value,
              note: form.note.value,
              status: form.planned?.checked ? 'planned' : 'executed'
            };
            if (currentType === 'income') payload.source = form.label.value;
            else payload.category = form.label.value;

            const check = validateTransactionInput(payload, currencyChoices);
            if (!check.valid) {
              applyFieldErrors(check.fieldErrors);
              return;
            }
            if (isEdit && editKind === 'transaction') {
              this.repo.updateTransaction(this.state, existing.id, check.value);
              showToast(check.value.status === 'planned' ? 'تم حفظ الحركة كمخططة' : 'تم تحديث الحركة بنجاح', 'success');
            } else {
              this.repo.addTransaction(this.state, check.value);
              if (check.value.status === 'planned') showToast('تم تسجيل حركة مخططة (لا تؤثر في الرصيد حتى التنفيذ)', 'success');
              else showToast(currentType === 'income' ? 'تم تسجيل الدخل بنجاح' : 'تم تسجيل المصروف بنجاح', 'success');
            }
          }

          close();
          this.render();
        });
      }
    });
  }

  // ---- Debt Modals ----
  openDebtModal(existing = null) {
    const supported = this.getSupportedCurrencies();
    const isEdit = Boolean(existing);
    const enrichedExisting = isEdit ? enrichDebt(existing, supported) : null;
    const hasPayments = Boolean(enrichedExisting && enrichedExisting.paidAmount > 0);
    let direction = existing?.direction || 'owe';
    let affectsBalance = existing ? existing.affectsBalance === true : true;
    const lastDebtCur = this.state.settings.lastCurrencies?.debt;
    const initialCurrency = existing?.currency || (SUPPORTED_CURRENCY_CODES.includes(lastDebtCur) ? lastDebtCur : 'SYP');
    const defaultDate = existing?.date || getTodayISO();

    openModal({
      title: isEdit ? 'تعديل الدين' : 'إضافة دين جديد',
      contentHTML: `
        <div class="segmented segmented-entry two-up" role="tablist" aria-label="نوع الدين">
          <button type="button" class="seg-btn${direction === 'owe' ? ' active' : ''}" data-debt-dir="owe">عليّ</button>
          <button type="button" class="seg-btn${direction === 'owed_to_me' ? ' active' : ''}" data-debt-dir="owed_to_me">لي</button>
        </div>
        <form id="debtForm" class="form-grid" novalidate>
          <div class="field-group form-full">
            <label class="field-label">الأثر على الرصيد المتاح</label>
            <div class="segmented segmented-entry two-up" role="tablist" aria-label="الأثر النقدي للدين">
              <button type="button" class="seg-btn${affectsBalance ? ' active' : ''}" data-debt-cash="true">حركة نقدية الآن</button>
              <button type="button" class="seg-btn${!affectsBalance ? ' active' : ''}" data-debt-cash="false">دين قديم</button>
            </div>
          </div>
          <div class="field-group form-full">
            <label class="field-label" for="debtPerson">اسم الشخص</label>
            <input class="input" id="debtPerson" name="personName" maxlength="60" data-autofocus value="${existing ? escapeHTML(existing.personName) : ''}" placeholder="مثال: أحمد العلي" required>
            <div class="field-error" data-error-for="personName"></div>
          </div>
          <div class="field-group">
            <label class="field-label" for="debtAmount">مبلغ الدين</label>
            <input class="input num" id="debtAmount" name="amount" type="text" inputmode="decimal" value="${existing ? escapeHTML(existing.amount) : ''}" placeholder="0" required>
            <div class="field-hint" id="debtAmountHint">${escapeHTML(this.getDecimalHintForCurrency(initialCurrency))}</div>
            <div class="field-error" data-error-for="amount"></div>
          </div>
          <div class="field-group">
            <label class="field-label" for="debtCurrency">العملة</label>
            <select class="select" id="debtCurrency" name="currency" ${hasPayments ? 'disabled' : ''} required>
              ${buildOptionsHTML(supported, initialCurrency, (c) => c.code, (c) => `${c.code} — ${c.name}`)}
            </select>
            ${hasPayments ? '<div class="field-hint">لا يمكن تغيير العملة بعد تسجيل دفعات</div>' : ''}
            <div class="field-error" data-error-for="currency"></div>
          </div>
          <div class="field-group">
            <label class="field-label" for="debtDate">تاريخ الدين</label>
            <input class="input num" id="debtDate" name="date" type="date" value="${escapeHTML(defaultDate)}" required>
            <div class="field-error" data-error-for="date"></div>
          </div>
          <div class="field-group">
            <label class="field-label" for="debtDueDate">موعد السداد (اختياري)</label>
            <input class="input num" id="debtDueDate" name="dueDate" type="date" value="${escapeHTML(existing?.dueDate || '')}">
            <div class="field-error" data-error-for="dueDate"></div>
          </div>
          <div class="field-group form-full">
            <label class="field-label" for="debtNote">ملاحظة قصيرة (اختياري)</label>
            <textarea class="textarea" id="debtNote" name="note" maxlength="500" placeholder="سبب الدين أو اتفاق السداد...">${escapeHTML(existing?.note || '')}</textarea>
            <div class="field-error" data-error-for="note"></div>
          </div>
          <div class="form-actions form-full">
            <button type="button" class="btn-secondary" data-action="cancel">إلغاء</button>
            <button type="submit" class="btn-primary">${isEdit ? 'حفظ التعديل' : 'حفظ الدين'}</button>
          </div>
        </form>
      `,
      onMount: (root, close) => {
        const form = root.querySelector('#debtForm');
        const currencySelect = root.querySelector('#debtCurrency');
        const amountHint = root.querySelector('#debtAmountHint');

        root.querySelectorAll('[data-debt-dir]').forEach((btn) => {
          btn.addEventListener('click', () => {
            direction = btn.dataset.debtDir;
            root.querySelectorAll('[data-debt-dir]').forEach((b) => {
              b.classList.toggle('active', b.dataset.debtDir === direction);
            });
          });
        });

        root.querySelectorAll('[data-debt-cash]').forEach((btn) => {
          btn.addEventListener('click', () => {
            affectsBalance = btn.dataset.debtCash === 'true';
            root.querySelectorAll('[data-debt-cash]').forEach((b) => {
              b.classList.toggle('active', (b.dataset.debtCash === 'true') === affectsBalance);
            });
          });
        });

        currencySelect?.addEventListener('change', () => {
          amountHint.textContent = this.getDecimalHintForCurrency(currencySelect.value);
        });

        root.querySelector('[data-action="cancel"]')?.addEventListener('click', close);

        form.addEventListener('submit', (e) => {
          e.preventDefault();
          if (!this.ensureWritable()) return;

          form.querySelectorAll('.field-error').forEach((el) => { el.textContent = ''; });
          form.querySelectorAll('.has-error').forEach((el) => { el.classList.remove('has-error'); });

          const check = validateDebtInput(
            {
              personName: form.personName.value,
              direction,
              amount: form.amount.value,
              currency: hasPayments ? existing.currency : form.currency.value,
              date: form.date.value,
              dueDate: form.dueDate.value,
              note: form.note.value,
              affectsBalance
            },
            supported,
            { minAmount: enrichedExisting?.paidAmount || 0 }
          );

          if (!check.valid) {
            for (const [field, msg] of Object.entries(check.fieldErrors || {})) {
              const errEl = form.querySelector(`[data-error-for="${field}"]`);
              if (errEl) errEl.textContent = msg;
              const inputEl = form.querySelector(`[name="${field}"]`);
              if (inputEl) inputEl.classList.add('has-error');
            }
            return;
          }

          if (isEdit) {
            const res = this.repo.updateDebt(this.state, existing.id, check.value);
            if (!res.ok) {
              const errEl = form.querySelector('[data-error-for="amount"]');
              if (errEl) errEl.textContent = res.error;
              return;
            }
            showToast('تم تحديث سجل الدين', 'success');
            close();
            this.render();
            this.openDebtDetailsModal(existing.id);
          } else {
            this.repo.addDebt(this.state, check.value);
            showToast('تم تسجيل الدين بنجاح', 'success');
            close();
            this.render();
          }
        });
      }
    });
  }

  openDebtDetailsModal(debtId) {
    const raw = (this.state.debts || []).find((d) => d.id === debtId);
    if (!raw) return;
    const supported = this.getSupportedCurrencies();
    const debt = enrichDebt(raw, supported);
    const payments = [...(raw.payments || [])].sort((a, b) => b.date.localeCompare(a.date));

    openModal({
      title: 'تفاصيل الدين والسداد',
      contentHTML: `
        <div class="debt-detail-head">
          <div>
            <h3 class="debt-detail-person">${escapeHTML(debt.personName)}</h3>
            <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;">
              <span class="dir-text ${escapeHTML(debt.direction)}">${escapeHTML(debt.direction === 'owe' ? 'عليّ' : 'لي')}</span>
              <span class="status-text ${escapeHTML(debt.status)}">${escapeHTML(debt.status === 'paid' ? 'مسدد' : debt.status === 'partial' ? 'جزئي' : 'غير مسدد')}</span>
              <span class="list-meta">${debt.affectsBalance ? 'حركة نقدية' : 'دين قديم'}</span>
            </div>
          </div>
          <div class="list-meta" style="text-align:end;">
            <div>التاريخ: <span class="num">${escapeHTML(formatDateNumeric(debt.date))}</span></div>
            ${debt.dueDate ? `<div>الاستحقاق: <span class="num">${escapeHTML(formatDateNumeric(debt.dueDate))}</span></div>` : ''}
          </div>
        </div>

        <div class="debt-stats-grid">
          <div class="debt-stat-box">
            <span class="debt-stat-label">قيمة الدين</span>
            <span class="debt-stat-val num">${escapeHTML(formatMoney(debt.originalAmount, debt.currency, supported))}</span>
          </div>
          <div class="debt-stat-box">
            <span class="debt-stat-label">المدفوع</span>
            <span class="debt-stat-val num num-income">${escapeHTML(formatMoney(debt.paidAmount, debt.currency, supported))}</span>
          </div>
          <div class="debt-stat-box">
            <span class="debt-stat-label">المتبقي</span>
            <span class="debt-stat-val num ${debt.remainingAmount === 0 ? 'text-muted' : (debt.direction === 'owe' ? 'num-expense' : 'num-accent')}">${escapeHTML(formatMoney(debt.remainingAmount, debt.currency, supported))}</span>
          </div>
        </div>

        <div class="progress-track" style="margin-bottom:8px;">
          <div class="progress-fill${debt.status === 'paid' ? '' : ' blue'}" style="width:${debt.percentPaid}%"></div>
        </div>
        ${debt.note ? `<p class="info-box" style="margin:10px 0 0;">${escapeHTML(debt.note)}</p>` : ''}

        ${debt.remainingAmount > 0 ? `
          <div class="payment-section">
            <div class="payment-section-head">
              <h4 class="payment-section-title">تسجيل دفعة سداد</h4>
              <button type="button" class="btn-ghost btn-sm btn-link-accent" id="fillFullPaymentBtn">سداد كامل المتبقي</button>
            </div>
            <form id="debtPaymentForm" class="form-grid" novalidate>
              <div class="field-group">
                <label class="field-label" for="payAmount">المبلغ (${escapeHTML(debt.currency)})</label>
                <input class="input num" id="payAmount" name="amount" type="text" inputmode="decimal" placeholder="0" required>
                <div class="field-error" data-error-for="amount"></div>
              </div>
              <div class="field-group">
                <label class="field-label" for="payDate">تاريخ الدفعة</label>
                <input class="input num" id="payDate" name="date" type="date" value="${escapeHTML(getTodayISO())}" required>
                <div class="field-error" data-error-for="date"></div>
              </div>
              <div class="field-group form-full">
                <label class="field-label" for="payNote">ملاحظة (اختياري)</label>
                <input class="input" id="payNote" name="note" maxlength="500" placeholder="دفعة جزئية / تحويل...">
                <div class="field-error" data-error-for="note"></div>
              </div>
              <div class="form-actions form-full">
                <button type="submit" class="btn-primary btn-sm">تسجيل الدفعة</button>
              </div>
            </form>
          </div>
        ` : `<div class="info-box" style="margin-top:14px;">تم سداد هذا الدين بالكامل.</div>`}

        <div class="payment-section">
          <div class="payment-section-head">
            <h4 class="payment-section-title">سجل الدفعات (${escapeHTML(payments.length)})</h4>
          </div>
          ${payments.length === 0
            ? '<p class="list-meta">لا توجد دفعات</p>'
            : `<div class="quiet-list">
                ${payments.map((p) => `
                  <div class="payment-row">
                    <div>
                      <span class="num" style="font-weight:600;">${escapeHTML(formatMoney(p.amount, debt.currency, supported))}</span>
                      <span class="list-meta" style="margin-inline-start:8px;"><span class="num">${escapeHTML(formatDateNumeric(p.date))}</span>${p.note ? ` · ${escapeHTML(p.note)}` : ''}</span>
                    </div>
                    <button type="button" class="btn-ghost btn-sm btn-link-danger" data-delete-payment="${escapeHTML(p.id)}">إزالة</button>
                  </div>
                `).join('')}
              </div>`
          }
        </div>

        <div class="debt-detail-footer">
          <button type="button" class="btn-ghost btn-sm btn-link-danger" id="deleteDebtBtn">حذف الدين</button>
          <button type="button" class="btn-secondary btn-sm" id="editDebtBtn">تعديل الدين</button>
        </div>
      `,
      onMount: (root, close) => {
        const payForm = root.querySelector('#debtPaymentForm');
        const fillFullBtn = root.querySelector('#fillFullPaymentBtn');

        fillFullBtn?.addEventListener('click', () => {
          const amtInput = root.querySelector('#payAmount');
          if (amtInput) {
            amtInput.value = String(debt.remainingAmount);
            amtInput.focus();
          }
        });

        payForm?.addEventListener('submit', (e) => {
          e.preventDefault();
          if (!this.ensureWritable()) return;

          payForm.querySelectorAll('.field-error').forEach((el) => { el.textContent = ''; });
          payForm.querySelectorAll('.has-error').forEach((el) => { el.classList.remove('has-error'); });

          const check = validateDebtPaymentInput(
            {
              amount: payForm.amount.value,
              date: payForm.date.value,
              note: payForm.note.value
            },
            raw,
            { knownCurrencies: supported }
          );
          if (!check.valid) {
            for (const [field, msg] of Object.entries(check.fieldErrors || {})) {
              const errEl = payForm.querySelector(`[data-error-for="${field}"]`);
              if (errEl) errEl.textContent = msg;
              const inputEl = payForm.querySelector(`[name="${field}"]`);
              if (inputEl) inputEl.classList.add('has-error');
            }
            return;
          }

          const res = this.repo.addDebtPayment(this.state, raw.id, check.value);
          if (!res.ok) {
            const errEl = payForm.querySelector('[data-error-for="amount"]');
            if (errEl) errEl.textContent = res.error;
            return;
          }
          showToast(check.value.affectsBalance ? 'تم تسجيل الدفعة (حُدّث الرصيد)' : 'تم تسجيل الدفعة', 'success');
          this.render();
          this.openDebtDetailsModal(raw.id);
        });

        root.querySelectorAll('[data-delete-payment]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (!this.ensureWritable()) return;
            const pid = btn.dataset.deletePayment;
            const removedPay = this.repo.deleteDebtPayment(this.state, raw.id, pid);
            this.render();
            this.openDebtDetailsModal(raw.id);
            if (removedPay) {
              showToast('تمت إزالة الدفعة', 'success', {
                actionLabel: 'تراجع',
                onAction: () => {
                  this.repo.restoreDebtPayment(this.state, raw.id, removedPay);
                  this.render();
                  this.openDebtDetailsModal(raw.id);
                }
              });
            }
          });
        });

        root.querySelector('#editDebtBtn')?.addEventListener('click', () => {
          close();
          this.openDebtModal(raw);
        });

        root.querySelector('#deleteDebtBtn')?.addEventListener('click', () => {
          close();
          openConfirmModal({
            title: 'تأكيد حذف الدين',
            message: `هل تريد حذف دين "${raw.personName}" بقيمة ${raw.amount} ${raw.currency}${payments.length > 0 ? ` مع ${payments.length} دفعة مسجلة` : ''}؟`,
            onConfirm: () => {
              const removed = this.repo.deleteDebt(this.state, raw.id);
              this.render();
              if (removed) {
                showToast('تم حذف الدين', 'success', {
                  actionLabel: 'تراجع',
                  onAction: () => {
                    this.repo.restoreDebt(this.state, removed);
                    this.render();
                    showToast('تمت استعادة الدين', 'info');
                  }
                });
              }
            }
          });
        });
      }
    });
  }

  // ---- Category / Income Source Management (Action Menu, Add, Rename, Toggle, Safe Delete + Undo) ----
  toggleNamedItem(kind, existing) {
    if (!this.ensureWritable()) return false;
    const isCategory = kind === 'category';
    const res = isCategory
      ? this.repo.toggleCategoryActive(this.state, existing.id)
      : this.repo.toggleIncomeSourceActive(this.state, existing.id);
    if (!res.ok) {
      showToast(res.error, 'error', 4000);
      return false;
    }
    showToast(res.item.active ? `تم تفعيل "${res.item.name}"` : `تم تعطيل "${res.item.name}"`, 'success');
    this.render();
    return true;
  }

  confirmDeleteNamedItem(kind, existing) {
    if (!this.ensureWritable()) return;
    const isCategory = kind === 'category';
    const list = isCategory ? this.state.categories : this.state.income_sources;
    if (list.length <= 1) {
      showToast(isCategory ? 'يجب إبقاء تصنيف واحد على الأقل' : 'يجب إبقاء مصدر دخل واحد على الأقل', 'error', 4000);
      return;
    }
    const usage = isCategory
      ? this.repo.getCategoryUsageCount(this.state, existing.name)
      : this.repo.getIncomeSourceUsageCount(this.state, existing.name);

    openConfirmModal({
      title: isCategory ? 'تأكيد حذف التصنيف' : 'تأكيد حذف مصدر الدخل',
      message: usage > 0
        ? `مرتبط بـ ${usage} حركة — سيُحذف من قائمة الخيارات الجديدة وتبقى الحركات القديمة محفوظة باسم "${existing.name}" دون تغيير أي مبلغ أو تاريخ.`
        : `هل تريد حذف "${existing.name}" نهائياً من القائمة؟`,
      confirmLabel: 'حذف نهائي',
      danger: true,
      onConfirm: () => {
        const res = isCategory
          ? this.repo.deleteCategory(this.state, existing.id)
          : this.repo.deleteIncomeSource(this.state, existing.id);
        if (!res.ok) {
          showToast(res.error, 'error', 4500);
          return;
        }
        const removedItem = res.removed || { ...existing };
        this.render();
        showToast(`تم حذف "${existing.name}"`, 'success', {
          actionLabel: 'تراجع',
          onAction: () => {
            if (isCategory) this.repo.restoreCategory(this.state, removedItem);
            else this.repo.restoreIncomeSource(this.state, removedItem);
            this.render();
            showToast(`تمت استعادة "${removedItem.name}"`, 'info');
          }
        });
      }
    });
  }

  openNamedActionMenu(kind, existing) {
    const isCategory = kind === 'category';
    const list = isCategory ? this.state.categories : this.state.income_sources;
    const isDisabled = existing.active === false;
    const usage = isCategory
      ? this.repo.getCategoryUsageCount(this.state, existing.name)
      : this.repo.getIncomeSourceUsageCount(this.state, existing.name);
    const canDelete = list.length > 1;

    openModal({
      title: existing.name,
      contentHTML: `
        <div class="action-menu-meta num">${usage} حركة${isDisabled ? ' · معطّل' : ' · نشط'}</div>
        <div class="action-menu-list">
          <button type="button" class="action-menu-btn" data-menu-action="edit">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
            <span>تعديل الاسم</span>
          </button>
          <button type="button" class="action-menu-btn" data-menu-action="toggle">
            ${isDisabled
              ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5L20 7"/></svg><span>إعادة تفعيل</span>'
              : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6"/></svg><span>تعطيل مؤقت</span>'
            }
          </button>
          <button type="button" class="action-menu-btn danger" data-menu-action="delete" ${canDelete ? '' : 'disabled'}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>
            <span>حذف نهائي</span>
          </button>
        </div>
      `,
      onMount: (root, close) => {
        root.querySelector('[data-menu-action="edit"]')?.addEventListener('click', () => {
          close();
          this.openNamedItemModal(kind, existing);
        });
        root.querySelector('[data-menu-action="toggle"]')?.addEventListener('click', () => {
          close();
          this.toggleNamedItem(kind, existing);
        });
        root.querySelector('[data-menu-action="delete"]')?.addEventListener('click', () => {
          close();
          this.confirmDeleteNamedItem(kind, existing);
        });
      }
    });
  }

  openNamedItemModal(kind, existing = null) {
    const isCategory = kind === 'category';
    const isEdit = Boolean(existing);
    const label = isCategory ? 'تصنيف' : 'مصدر دخل';
    const list = isCategory ? this.state.categories : this.state.income_sources;
    const existingNames = list
      .filter((x) => !isEdit || x.id !== existing.id)
      .map((x) => x.name);
    const usage = isEdit
      ? (isCategory ? this.repo.getCategoryUsageCount(this.state, existing.name) : this.repo.getIncomeSourceUsageCount(this.state, existing.name))
      : 0;
    const isDisabled = Boolean(existing && existing.active === false);

    openModal({
      title: isEdit
        ? (isCategory ? 'إدارة تصنيف المصاريف' : 'إدارة مصدر الدخل')
        : (isCategory ? 'إضافة تصنيف مصاريف' : 'إضافة مصدر دخل'),
      contentHTML: `
        <form id="namedForm" class="form-grid" novalidate>
          <div class="field-group form-full">
            <label class="field-label" for="itemName">اسم ال${label}</label>
            <input class="input" id="itemName" name="name" maxlength="60" data-autofocus value="${existing ? escapeHTML(existing.name) : ''}" placeholder="${isCategory ? 'مثال: التعليم' : 'مثال: عوائد استثمار'}" required>
            <div class="field-error" data-error-for="name"></div>
          </div>
          ${isEdit ? `<div class="form-full list-meta">تحديث الاسم يشمل السجلات المرتبطة (<span class="num">${usage}</span>)</div>` : ''}
          <div class="form-actions form-full" style="justify-content:${isEdit ? 'space-between' : 'flex-end'};flex-wrap:wrap;">
            ${isEdit ? `
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn-secondary btn-sm" id="toggleNamedBtn">${isDisabled ? 'إعادة تفعيل' : 'تعطيل'}</button>
                ${list.length > 1 ? '<button type="button" class="btn-ghost btn-sm btn-link-danger" id="deleteNamedBtn">حذف نهائي</button>' : ''}
              </div>
            ` : ''}
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn-secondary" data-action="cancel">إلغاء</button>
              <button type="submit" class="btn-primary">${isEdit ? 'حفظ' : 'إضافة'}</button>
            </div>
          </div>
        </form>
      `,
      onMount: (root, close) => {
        root.querySelector('[data-action="cancel"]').addEventListener('click', close);
        const form = root.querySelector('#namedForm');
        const errEl = form.querySelector('[data-error-for="name"]');

        root.querySelector('#toggleNamedBtn')?.addEventListener('click', () => {
          close();
          this.toggleNamedItem(kind, existing);
        });

        root.querySelector('#deleteNamedBtn')?.addEventListener('click', () => {
          close();
          this.confirmDeleteNamedItem(kind, existing);
        });

        form.addEventListener('submit', (e) => {
          e.preventDefault();
          if (!this.ensureWritable()) return;
          errEl.textContent = '';
          form.name.classList.remove('has-error');

          const check = validateNamedItem(form.name.value, existingNames, label);
          if (!check.valid) {
            errEl.textContent = check.error;
            form.name.classList.add('has-error');
            return;
          }

          if (isEdit) {
            const res = isCategory
              ? this.repo.updateCategory(this.state, existing.id, check.value)
              : this.repo.updateIncomeSource(this.state, existing.id, check.value);
            if (!res.ok) {
              errEl.textContent = res.error;
              return;
            }
            showToast(`تم تعديل ${label} إلى "${check.value}"`, 'success');
          } else {
            if (isCategory) this.repo.addCategory(this.state, check.value);
            else this.repo.addIncomeSource(this.state, check.value);
            showToast(`تمت إضافة ${label}: ${check.value}`, 'success');
          }
          close();
          this.render();
        });
      }
    });
  }

  async handleCloudSignIn() {
    try {
      const user = await this.firebase.signInWithGoogle();
      this.firebaseStatus.user = user;
      showToast('تم تسجيل الدخول بنجاح', 'success');
      this.render();
    } catch (err) {
      showToast(`تعذّر تسجيل الدخول: ${err.message}`, 'error', 5000);
    }
  }

  async handleCloudSignOut() {
    await this.firebase.signOut();
    this.firebaseStatus.user = null;
    showToast('تم تسجيل الخروج', 'info');
    this.render();
  }

  async handleCloudPush() {
    try {
      await this.firebase.syncStateToCloud(this.state);
      showToast('تم رفع بياناتك إلى السحابة بنجاح', 'success');
    } catch (err) {
      showToast(`فشل الرفع السحابي: ${err.message}`, 'error', 5000);
    }
  }

  async handleCloudPull() {
    try {
      const cloudData = await this.firebase.pullStateFromCloud();
      const collections = {
        currencies: cloudData.currencies,
        categories: cloudData.categories,
        income_sources: cloudData.income_sources,
        transactions: cloudData.transactions,
        savings_entries: cloudData.savings_entries,
        currency_conversions: cloudData.currency_conversions,
        debts: cloudData.debts,
        opening_balances: cloudData.opening_balances,
        month_closures: cloudData.month_closures,
        savings_goals: cloudData.savings_goals,
        monthly_reports: cloudData.monthly_reports,
        settings: cloudData.settings
      };
      const merged = mergeCloudState(this.state, collections, cloudData.sync_tombstones || []);
      openConfirmModal({
        title: 'تأكيد دمج بيانات السحابة',
        message: `تم جلب ${(cloudData.transactions || []).length} حركة، ${(cloudData.savings_entries || []).length} إدخال هدف، و${(cloudData.currency_conversions || []).length} تحويل عملة من السحابة. سيتم الدمج بأحدث تعديل لكل سجل دون حذف بياناتك المحلية الأحدث. متابعة؟`,
        confirmLabel: 'دمج بيانات السحابة',
        onConfirm: () => {
          this.state = this.repo.replaceAll(merged, { preserveBackup: true });
          this.focusCurrency = 'SYP';
          showToast('تم دمج بيانات السحابة بأمان', 'success');
          this.render();
        }
      });
    } catch (err) {
      showToast(`فشل الجلب السحابي: ${err.message}`, 'error', 5000);
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const app = new AdkarApp();
  app.init();
});
