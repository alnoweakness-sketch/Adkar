import { formatShortMonthLabel, formatNumber, getCurrencyMeta } from '../core/format.js';

const chartInstances = new Map();

export function destroyAllCharts() {
  for (const instance of chartInstances.values()) {
    try {
      instance.destroy();
    } catch {
      // ignore chart cleanup error
    }
  }
  chartInstances.clear();
}

function getThemeColors() {
  const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
  return {
    text: isDark ? '#E2E7F0' : '#191C22',
    muted: isDark ? '#9AA4B5' : '#5D6675',
    grid: isDark ? 'rgba(168, 199, 250, 0.08)' : 'rgba(25, 28, 34, 0.07)',
    surface: isDark ? '#1A202B' : '#FFFFFF',
    tooltipBg: isDark ? '#0E1117' : '#191C22',
    income: isDark ? '#6DD58C' : '#146C2E',
    expense: isDark ? '#FF897D' : '#B3261E',
    saving: isDark ? '#5BD6C7' : '#006A60',
    palette: isDark
      ? ['#A8C7FA', '#6DD58C', '#FF897D', '#F5C451', '#5BD6C7', '#CFBCFF', '#9AA4B5']
      : ['#1B5EBE', '#146C2E', '#B3261E', '#8A5A00', '#006A60', '#5E43B3', '#5D6675']
  };
}

export function renderMonthlyComparisonChart(canvasId, series, currencyCode, currencies) {
  if (typeof window === 'undefined' || typeof window.Chart === 'undefined') return;
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;

  if (chartInstances.has(canvasId)) {
    chartInstances.get(canvasId).destroy();
    chartInstances.delete(canvasId);
  }

  const colors = getThemeColors();
  const meta = getCurrencyMeta(currencyCode, currencies);

  const chart = new window.Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: series.map((item) => formatShortMonthLabel(item.monthKey)),
      datasets: [
        {
          label: 'الدخل',
          data: series.map((item) => item.income),
          backgroundColor: colors.income,
          borderRadius: 4,
          maxBarThickness: 22
        },
        {
          label: 'المصاريف',
          data: series.map((item) => item.expenses),
          backgroundColor: colors.expense,
          borderRadius: 4,
          maxBarThickness: 22
        },
        {
          label: 'الادخار',
          data: series.map((item) => Math.max(0, item.savings)),
          backgroundColor: colors.saving,
          borderRadius: 4,
          maxBarThickness: 22
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 150 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'top',
          align: 'start',
          labels: {
            color: colors.text,
            font: { family: "'Tajawal', sans-serif", size: 12, weight: '500' },
            boxWidth: 10,
            boxHeight: 10,
            usePointStyle: true,
            pointStyle: 'circle'
          }
        },
        tooltip: {
          backgroundColor: colors.tooltipBg,
          cornerRadius: 6,
          padding: 10,
          titleFont: { family: "'IBM Plex Mono', monospace", size: 11 },
          bodyFont: { family: "'IBM Plex Mono', monospace", size: 12 },
          callbacks: {
            label: (ctx) => `${ctx.dataset.label}: ${formatNumber(ctx.raw, meta.decimals)} ${meta.code}`
          }
        }
      },
      scales: {
        x: {
          ticks: { color: colors.muted, font: { family: "'IBM Plex Mono', monospace", size: 11 } },
          grid: { display: false }
        },
        y: {
          beginAtZero: true,
          ticks: {
            color: colors.muted,
            font: { family: "'IBM Plex Mono', monospace", size: 11 },
            callback: (val) => formatNumber(val, 0)
          },
          grid: { color: colors.grid }
        }
      }
    }
  });

  chartInstances.set(canvasId, chart);
}

export function renderCategoryDoughnutChart(canvasId, breakdown, currencyCode, currencies) {
  if (typeof window === 'undefined' || typeof window.Chart === 'undefined') return;
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;

  if (chartInstances.has(canvasId)) {
    chartInstances.get(canvasId).destroy();
    chartInstances.delete(canvasId);
  }

  const colors = getThemeColors();
  const meta = getCurrencyMeta(currencyCode, currencies);

  const chart = new window.Chart(canvas.getContext('2d'), {
    type: 'doughnut',
    data: {
      labels: breakdown.map((item) => item.category),
      datasets: [
        {
          data: breakdown.map((item) => item.amount),
          backgroundColor: breakdown.map((_, i) => colors.palette[i % colors.palette.length]),
          borderWidth: 2,
          borderColor: colors.surface
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '70%',
      animation: { duration: 150 },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: colors.tooltipBg,
          cornerRadius: 6,
          padding: 10,
          titleFont: { family: "'Tajawal', sans-serif", size: 12 },
          bodyFont: { family: "'IBM Plex Mono', monospace", size: 12 },
          callbacks: {
            label: (ctx) => `${ctx.label}: ${formatNumber(ctx.raw, meta.decimals)} ${meta.code}`
          }
        }
      }
    }
  });

  chartInstances.set(canvasId, chart);
}
