/* ===========================
   DATA SOURCES
   - Population: https://raw.githubusercontent.com/georgetaylor3978/Population-Data/main/PopulationDataset.csv
   - HPI (GitHub Pages): https://georgetaylor3978.github.io/crea-hpi-dashboard/data.json
=========================== */

'use strict';

// ── Constants ───────────────────────────────────────────────────────────────

const POP_CSV_URL  = 'https://raw.githubusercontent.com/georgetaylor3978/Population-Data/main/PopulationDataset.csv';
const HPI_JSON_URL = 'https://georgetaylor3978.github.io/crea-hpi-dashboard/data.json';

// Map display province names → HPI data keys
const PROVINCE_TO_HPI_KEY = {
  'Canada (All Provinces)':    'AGGREGATE',
  'British Columbia':          'BRITISH_COLUMBIA',
  'Alberta':                   'ALBERTA',
  'Saskatchewan':              'SASKATCHEWAN',
  'Manitoba':                  'MANITOBA',
  'Ontario':                   'ONTARIO',
  'Quebec':                    'QUEBEC',
  'New Brunswick':             'NEW_BRUNSWICK',
  'Nova Scotia':               'NOVA_SCOTIA',
  'Prince Edward Island':      'PRINCE_EDWARD_ISLAND',
  'Newfoundland and Labrador': 'NEWFOUNDLAND_LABRADOR',
};

// All province GEO names as they appear in the Population CSV
// Used to aggregate a national total by summing across provinces
const ALL_PROVINCES = [
  'Newfoundland and Labrador',
  'Prince Edward Island',
  'Nova Scotia',
  'New Brunswick',
  'Quebec',
  'Ontario',
  'Manitoba',
  'Saskatchewan',
  'Alberta',
  'British Columbia',
];

const IS_NATIONAL = province => province === 'Canada (All Provinces)';

// Colors for each stacked metric — distinct palette
const METRIC_COLORS = {
  'Immigrants':                  '#2f81f7',   // blue
  'Net interprovincial migration':'#3fb950',   // green
  'Births':                      '#bc8cff',   // purple
  'Deaths':                      '#f85149',   // red
  'Net non-permanent residents':  '#f0883e',   // orange
  'Net emigration':              '#ffa657',   // amber
};

const HPI_COLOR = '#e8a838'; // gold for HPI line

const COLORS = {
  hpi:   HPI_COLOR,
  grid:  'rgba(255,255,255,0.06)',
  text:  '#8b949e',
  green: '#3fb950',
  red:   '#f85149',
};

// ── State ────────────────────────────────────────────────────────────────────

let popData      = [];
let hpiData      = {};
let mainChart    = null;
let yoyChart     = null;
let scatterChart = null;

// ── Utility ──────────────────────────────────────────────────────────────────

function parseCSV(text) {
  const lines = text.trim().split('\n');
  const headers = lines[0].split(',').map(h => h.replace(/^"|"$/g, '').trim());
  return lines.slice(1).map(line => {
    const cols = [];
    let current = '', inQuote = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { inQuote = !inQuote; }
      else if (ch === ',' && !inQuote) { cols.push(current.trim()); current = ''; }
      else { current += ch; }
    }
    cols.push(current.trim());
    const row = {};
    headers.forEach((h, i) => { row[h] = cols[i] || ''; });
    return row;
  });
}

function fmt(n, isMoney = false) {
  if (n == null || isNaN(n)) return '—';
  if (isMoney) return '$' + Math.round(n).toLocaleString('en-CA');
  return Math.round(n).toLocaleString('en-CA');
}

function fmtPct(n) {
  if (n == null || isNaN(n)) return '—';
  const sign = n >= 0 ? '+' : '';
  return sign + n.toFixed(1) + '%';
}

function pearsonR(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, denomX = 0, denomY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX, dy = ys[i] - meanY;
    num += dx * dy; denomX += dx * dx; denomY += dy * dy;
  }
  const denom = Math.sqrt(denomX * denomY);
  return denom === 0 ? 0 : num / denom;
}

function interpretR(r) {
  if (r == null) return 'Insufficient data';
  const abs = Math.abs(r);
  const dir = r >= 0 ? 'positive' : 'negative';
  if (abs >= 0.8) return `Very strong ${dir}`;
  if (abs >= 0.6) return `Strong ${dir}`;
  if (abs >= 0.4) return `Moderate ${dir}`;
  if (abs >= 0.2) return `Weak ${dir}`;
  return 'Little to no correlation';
}

// ── Multi-select helpers ──────────────────────────────────────────────────────

function getSelectedMetrics() {
  const checkboxes = document.querySelectorAll('#pop-multiselect-dropdown input[type="checkbox"]:checked');
  return Array.from(checkboxes).map(cb => cb.value);
}

function updateMultiselectLabel() {
  const selected = getSelectedMetrics();
  const label = document.getElementById('pop-multiselect-label');
  if (selected.length === 0) {
    label.textContent = 'Select metrics…';
  } else if (selected.length === 1) {
    // Show short name
    const SHORT = {
      'Immigrants': 'Immigrants',
      'Net interprovincial migration': 'Net Interprovincial',
      'Births': 'Births',
      'Deaths': 'Deaths',
      'Net non-permanent residents': 'Net Non-Perm. Residents',
      'Net emigration': 'Net Emigration',
    };
    label.textContent = SHORT[selected[0]] || selected[0];
  } else {
    label.textContent = `${selected.length} metrics selected`;
  }
}

function initMultiselect() {
  const trigger  = document.getElementById('pop-multiselect-trigger');
  const dropdown = document.getElementById('pop-multiselect-dropdown');

  trigger.addEventListener('click', e => {
    e.stopPropagation();
    const isOpen = dropdown.classList.contains('open');
    dropdown.classList.toggle('open', !isOpen);
    trigger.setAttribute('aria-expanded', String(!isOpen));
  });

  // Close on outside click
  document.addEventListener('click', e => {
    if (!document.getElementById('pop-multiselect').contains(e.target)) {
      dropdown.classList.remove('open');
      trigger.setAttribute('aria-expanded', 'false');
    }
  });

  // Wire checkboxes — enforce at least 1 selected, then update + re-render
  dropdown.querySelectorAll('input[type="checkbox"]').forEach(cb => {
    cb.addEventListener('change', () => {
      const checked = getSelectedMetrics();
      if (checked.length === 0) {
        cb.checked = true; // prevent deselecting all
        return;
      }
      updateMultiselectLabel();
      update();
    });
  });

  updateMultiselectLabel();
}

// ── Data Fetching ─────────────────────────────────────────────────────────────

async function fetchAll() {
  const [popResp, hpiResp] = await Promise.all([
    fetch(POP_CSV_URL),
    fetch(HPI_JSON_URL),
  ]);
  if (!popResp.ok) throw new Error(`Population CSV fetch failed: ${popResp.status}`);
  if (!hpiResp.ok) throw new Error(`HPI JSON fetch failed: ${hpiResp.status}`);
  const popText = await popResp.text();
  popData = parseCSV(popText);
  hpiData = await hpiResp.json();
}

// ── Data Processing ───────────────────────────────────────────────────────────

/**
 * Returns { year, value }[] for one province + one component.
 * When province is 'Canada (All Provinces)', sums across all provinces.
 */
function getPopSeries(province, component) {
  if (IS_NATIONAL(province)) {
    // Sum across all provinces for each year
    const yearTotals = {};
    for (const prov of ALL_PROVINCES) {
      const rows = popData.filter(r =>
        r['GEO'] === prov &&
        r['Components of population growth'] === component &&
        r['VALUE'] !== ''
      );
      for (const r of rows) {
        const year = parseInt(r['REF_DATE'].split('/')[0], 10);
        const val  = parseFloat(r['VALUE']);
        if (!isNaN(val)) yearTotals[year] = (yearTotals[year] || 0) + val;
      }
    }
    return Object.entries(yearTotals)
      .map(([y, v]) => ({ year: parseInt(y, 10), value: v }))
      .sort((a, b) => a.year - b.year);
  }
  // Single province
  return popData
    .filter(r => r['GEO'] === province && r['Components of population growth'] === component && r['VALUE'] !== '')
    .map(r => ({ year: parseInt(r['REF_DATE'].split('/')[0], 10), value: parseFloat(r['VALUE']) }))
    .sort((a, b) => a.year - b.year);
}

/**
 * Returns { year, value }[] for HPI — December value per year.
 */
function getHpiSeries(hpiKey, metric) {
  const region = hpiData[hpiKey];
  if (!region) return [];
  const { headers, rows } = region;
  const dateIdx   = headers.indexOf('Date');
  const metricIdx = headers.indexOf(metric);
  if (dateIdx === -1 || metricIdx === -1) return [];

  const byYear = {}, byYearMonth = {};
  for (const row of rows) {
    const dateStr = row[dateIdx];
    if (!dateStr) continue;
    let year = null, month = null;
    const isoMatch = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) {
      year = parseInt(isoMatch[1], 10); month = parseInt(isoMatch[2], 10);
    } else {
      const MONTHS = {Jan:1,Feb:2,Mar:3,Apr:4,May:5,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12};
      const parts = dateStr.trim().split(' ');
      if (parts.length >= 2) { month = MONTHS[parts[0]] || null; year = parseInt(parts[1], 10); }
    }
    if (!year || !month || isNaN(year)) continue;
    const val = parseFloat(row[metricIdx]);
    if (isNaN(val)) continue;
    if (!byYear[year] || month === 12 || (byYearMonth[year] !== 12 && month > byYearMonth[year])) {
      byYear[year] = val; byYearMonth[year] = month;
    }
  }
  return Object.entries(byYear).map(([y, v]) => ({ year: parseInt(y, 10), value: v })).sort((a, b) => a.year - b.year);
}

/**
 * Merge multiple pop metrics + HPI for overlapping years.
 * Returns { years[], perMetric: { [metric]: number[] }, totals: number[], hpiVals: number[] }
 */
function mergeMultiSeries(province, metrics, hpiKey, hpiMetric, yearStart, yearEnd) {
  const hpiSeries = getHpiSeries(hpiKey, hpiMetric);
  const hpiMap = new Map(hpiSeries.map(d => [d.year, d.value]));

  // Build per-metric maps
  const metricMaps = {};
  for (const m of metrics) {
    const series = getPopSeries(province, m);
    metricMaps[m] = new Map(series.map(d => [d.year, d.value]));
  }

  const years = [], totals = [], hpiVals = [];
  const perMetric = {};
  metrics.forEach(m => { perMetric[m] = []; });

  for (let y = yearStart; y <= yearEnd; y++) {
    const h = hpiMap.get(y);
    if (h == null) continue;
    // All selected metrics must have data for this year
    const vals = {};
    let allPresent = true;
    for (const m of metrics) {
      const v = metricMaps[m].get(y);
      if (v == null) { allPresent = false; break; }
      vals[m] = v;
    }
    if (!allPresent) continue;
    years.push(y);
    hpiVals.push(h);
    let sum = 0;
    for (const m of metrics) { perMetric[m].push(vals[m]); sum += vals[m]; }
    totals.push(sum);
  }

  return { years, perMetric, totals, hpiVals };
}

// ── Chart Helpers ─────────────────────────────────────────────────────────────

function makeChartDefaults() {
  Chart.defaults.color = COLORS.text;
  Chart.defaults.font.family = "'Inter', system-ui, sans-serif";
  Chart.defaults.font.size = 12;
}

function destroyChart(c) {
  if (c) { try { c.destroy(); } catch(e) {} }
  return null;
}

// ── Main Chart (stacked bars + HPI line) ─────────────────────────────────────

function renderMainChart(years, perMetric, totals, hpiVals, metrics, hpiLabel, isMoney) {
  mainChart = destroyChart(mainChart);
  const ctx = document.getElementById('main-chart').getContext('2d');

  const barDatasets = metrics.map((m, i) => ({
    type: 'bar',
    label: m,
    data: perMetric[m],
    backgroundColor: (METRIC_COLORS[m] || '#888') + 'cc',
    borderColor:     METRIC_COLORS[m] || '#888',
    borderWidth: 1.5,
    borderRadius: i === metrics.length - 1 ? 4 : 0,  // round top of last stack
    borderSkipped: false,
    yAxisID: 'y1',
    stack: 'pop',
    order: 2,
  }));

  const lineDataset = {
    type: 'line',
    label: hpiLabel,
    data: hpiVals,
    borderColor: COLORS.hpi,
    backgroundColor: COLORS.hpi + '22',
    borderWidth: 2.5,
    pointRadius: 4,
    pointHoverRadius: 7,
    pointBackgroundColor: COLORS.hpi,
    tension: 0.35,
    yAxisID: 'y2',
    order: 1,
    fill: false,
  };

  mainChart = new Chart(ctx, {
    type: 'bar',
    data: { labels: years.map(String), datasets: [...barDatasets, lineDataset] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1c2230',
          borderColor: '#30363d',
          borderWidth: 1,
          padding: 12,
          titleFont: { weight: '600', size: 13 },
          bodyFont: { size: 12 },
          callbacks: {
            afterBody: (items) => {
              // Show total pop at bottom of tooltip
              const totalIdx = items.findIndex(i => i.datasetIndex < metrics.length);
              if (metrics.length > 1 && items.length > 1) {
                const yr = items[0].label;
                const idx = years.indexOf(parseInt(yr));
                if (idx >= 0) return [`  ─────────────────`, `  Total: ${fmt(totals[idx])}`];
              }
              return [];
            },
            label: ctx => {
              const val = ctx.raw;
              if (ctx.dataset.yAxisID === 'y2') {
                return `  ${hpiLabel}: ${isMoney ? fmt(val, true) : val.toFixed(1)}`;
              }
              return `  ${ctx.dataset.label}: ${fmt(val)}`;
            },
          }
        },
      },
      scales: {
        x: { grid: { color: COLORS.grid }, ticks: { maxRotation: 45 }, stacked: true },
        y1: {
          type: 'linear', position: 'left', stacked: true,
          grid: { color: COLORS.grid },
          title: { display: true, text: metrics.length === 1 ? metrics[0] + ' (Persons)' : 'Combined Population (Persons)', color: '#2f81f7', font: { weight: '600' } },
          ticks: {
            callback: v => {
              if (Math.abs(v) >= 1e6) return (v/1e6).toFixed(1)+'M';
              if (Math.abs(v) >= 1e3) return (v/1e3).toFixed(0)+'K';
              return v;
            }
          }
        },
        y2: {
          type: 'linear', position: 'right',
          grid: { drawOnChartArea: false },
          title: { display: true, text: hpiLabel, color: COLORS.hpi, font: { weight: '600' } },
          ticks: {
            callback: v => isMoney ? '$' + (v >= 1e6 ? (v/1e6).toFixed(2)+'M' : (v/1e3).toFixed(0)+'K') : v.toFixed(0)
          }
        },
      },
    },
  });
}

// ── YoY Chart (total pop + HPI) ───────────────────────────────────────────────

function renderYoyChart(years, totals, hpiVals, popLabel, hpiLabel) {
  yoyChart = destroyChart(yoyChart);
  const ctx = document.getElementById('yoy-chart').getContext('2d');
  const pct = arr => arr.map((v, i) => i === 0 || arr[i-1] === 0 ? null : ((v - arr[i-1]) / Math.abs(arr[i-1])) * 100);

  yoyChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: years.map(String),
      datasets: [
        {
          label: popLabel + ' YoY%',
          data: pct(totals),
          borderColor: '#2f81f7',
          backgroundColor: '#2f81f7' + '22',
          borderWidth: 2, pointRadius: 3, tension: 0.3, fill: true,
        },
        {
          label: hpiLabel + ' YoY%',
          data: pct(hpiVals),
          borderColor: COLORS.hpi,
          backgroundColor: COLORS.hpi + '22',
          borderWidth: 2, pointRadius: 3, tension: 0.3, fill: true,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } },
        tooltip: {
          backgroundColor: '#1c2230', borderColor: '#30363d', borderWidth: 1,
          callbacks: { label: ctx => ctx.raw == null ? null : `  ${ctx.dataset.label}: ${fmtPct(ctx.raw)}` }
        },
      },
      scales: {
        x: { grid: { color: COLORS.grid }, ticks: { maxRotation: 45, font: { size: 10 } } },
        y: {
          grid: { color: COLORS.grid },
          ticks: { callback: v => fmtPct(v), font: { size: 10 } }
        },
      }
    }
  });
}

// ── Scatter Chart (total pop vs HPI) ─────────────────────────────────────────

function renderScatterChart(years, totals, hpiVals, popLabel, hpiLabel, isMoney) {
  scatterChart = destroyChart(scatterChart);
  const ctx = document.getElementById('scatter-chart').getContext('2d');
  const points = years.map((y, i) => ({ x: totals[i], y: hpiVals[i], year: y }));

  scatterChart = new Chart(ctx, {
    type: 'scatter',
    data: {
      datasets: [{
        label: 'Year',
        data: points,
        backgroundColor: years.map((_, i) => {
          const t = i / Math.max(years.length - 1, 1);
          const r = Math.round(47  + (240 - 47)  * t);
          const g = Math.round(129 + (136 - 129) * t);
          const b = Math.round(247 + (62  - 247) * t);
          return `rgba(${r},${g},${b},0.85)`;
        }),
        pointRadius: 6, pointHoverRadius: 9,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1c2230', borderColor: '#30363d', borderWidth: 1,
          callbacks: {
            label: ctx => {
              const d = ctx.raw;
              return [`  Year: ${d.year}`, `  ${popLabel}: ${fmt(d.x)}`, `  ${hpiLabel}: ${isMoney ? fmt(d.y, true) : d.y.toFixed(1)}`];
            }
          }
        },
      },
      scales: {
        x: {
          grid: { color: COLORS.grid },
          title: { display: true, text: popLabel, color: '#2f81f7', font: { size: 11, weight: '600' } },
          ticks: {
            callback: v => Math.abs(v) >= 1e6 ? (v/1e6).toFixed(1)+'M' : Math.abs(v) >= 1e3 ? (v/1e3).toFixed(0)+'K' : v,
            font: { size: 10 }
          }
        },
        y: {
          grid: { color: COLORS.grid },
          title: { display: true, text: hpiLabel, color: COLORS.hpi, font: { size: 11, weight: '600' } },
          ticks: {
            callback: v => isMoney ? '$' + (v >= 1e6 ? (v/1e6).toFixed(2)+'M' : (v/1e3).toFixed(0)+'K') : v.toFixed(0),
            font: { size: 10 }
          }
        },
      }
    }
  });
}

// ── KPI Cards ─────────────────────────────────────────────────────────────────

function updateKpis(years, totals, hpiVals, popLabel, hpiLabel, isMoney) {
  const popLatest = totals[totals.length - 1];
  const popPrev   = totals[totals.length - 2];
  document.getElementById('kpi-pop-val').textContent = fmt(popLatest);
  if (popPrev != null && popPrev !== 0) {
    const chg = ((popLatest - popPrev) / Math.abs(popPrev)) * 100;
    const el = document.getElementById('kpi-pop-chg');
    el.textContent = fmtPct(chg) + ' vs prev year';
    el.className = 'kpi-sub ' + (chg >= 0 ? 'positive' : 'negative');
  } else {
    document.getElementById('kpi-pop-chg').textContent = 'Combined total';
  }

  const hpiLatest = hpiVals[hpiVals.length - 1];
  const hpiPrev   = hpiVals[hpiVals.length - 2];
  document.getElementById('kpi-hpi-val').textContent = isMoney ? fmt(hpiLatest, true) : hpiLatest.toFixed(1);
  if (hpiPrev != null && hpiPrev !== 0) {
    const chg = ((hpiLatest - hpiPrev) / Math.abs(hpiPrev)) * 100;
    const el = document.getElementById('kpi-hpi-chg');
    el.textContent = fmtPct(chg) + ' vs prev year';
    el.className = 'kpi-sub ' + (chg >= 0 ? 'positive' : 'negative');
  } else {
    document.getElementById('kpi-hpi-chg').textContent = 'Latest year';
  }

  document.getElementById('kpi-years-val').textContent = years.length;
  document.getElementById('kpi-years-sub').textContent = `${years[0]}–${years[years.length-1]}`;

  const r = pearsonR(totals, hpiVals);
  const corrEl  = document.getElementById('kpi-corr-val');
  const corrSub = document.getElementById('kpi-corr-sub');
  if (r !== null) {
    corrEl.textContent = r.toFixed(3);
    corrSub.textContent = interpretR(r);
    corrEl.style.color = Math.abs(r) >= 0.6 ? (r >= 0 ? COLORS.green : COLORS.red) : COLORS.text;
  } else {
    corrEl.textContent = '—';
    corrSub.textContent = 'Insufficient data';
    corrEl.style.color = COLORS.text;
  }
}

// ── Legend Pills ──────────────────────────────────────────────────────────────

function updateLegend(metrics, hpiLabel) {
  const pills = metrics.map(m => `
    <div class="legend-pill">
      <span class="legend-dot" style="background:${METRIC_COLORS[m] || '#888'}"></span>
      <span>${m}</span>
    </div>
  `).join('');
  const hpiPill = `
    <div class="legend-pill">
      <span class="legend-dot" style="background:${COLORS.hpi}"></span>
      <span>${hpiLabel}</span>
    </div>
  `;
  document.getElementById('legend-pills').innerHTML = pills + hpiPill;
}

// ── Main Update ───────────────────────────────────────────────────────────────

function update() {
  const province  = document.getElementById('region-select').value;
  const metrics   = getSelectedMetrics();
  const hpiMetric = document.getElementById('hpi-metric-select').value;
  const yearStart = Math.max(2005, Math.min(2024, parseInt(document.getElementById('year-start').value, 10) || 2005));
  const yearEnd   = Math.max(yearStart, Math.min(2024, parseInt(document.getElementById('year-end').value, 10) || 2024));

  if (metrics.length === 0) return; // nothing to render

  const hpiLabelMap = {
    'Composite_Benchmark':    'Composite Benchmark',
    'Composite_HPI':          'Composite HPI',
    'Single_Family_Benchmark':'Single Family Benchmark',
    'Apartment_Benchmark':    'Apartment Benchmark',
    'Townhouse_Benchmark':    'Townhouse Benchmark',
  };
  const hpiLabel = hpiLabelMap[hpiMetric] || hpiMetric;
  const isMoney  = hpiMetric.includes('Benchmark');

  // Chart title
  const popLabel = metrics.length === 1 ? metrics[0] : `${metrics.length} Pop. Metrics (combined)`;
  document.getElementById('main-chart-title').textContent = `${popLabel} vs. ${hpiLabel} — ${province}`;

  // Update chart desc to mention stacking when multi
  document.querySelector('.chart-desc').textContent = metrics.length > 1
    ? `Stacked bars = combined population metrics (left axis) | ${hpiLabel} line (right axis)`
    : `Annual population metric (left axis) overlaid with year-end home price (right axis)`;

  const hpiKey = PROVINCE_TO_HPI_KEY[province];
  const { years, perMetric, totals, hpiVals } = mergeMultiSeries(province, metrics, hpiKey, hpiMetric, yearStart, yearEnd);

  if (years.length === 0) {
    mainChart    = destroyChart(mainChart);
    yoyChart     = destroyChart(yoyChart);
    scatterChart = destroyChart(scatterChart);
    document.getElementById('kpi-pop-val').textContent  = '—';
    document.getElementById('kpi-hpi-val').textContent  = '—';
    document.getElementById('kpi-years-val').textContent = '0';
    document.getElementById('kpi-years-sub').textContent = 'No overlapping data for this region';
    document.getElementById('kpi-corr-val').textContent = '—';
    document.getElementById('kpi-corr-sub').textContent = 'No data available';
    return;
  }

  renderMainChart(years, perMetric, totals, hpiVals, metrics, hpiLabel, isMoney);
  renderYoyChart(years, totals, hpiVals, popLabel, hpiLabel);
  renderScatterChart(years, totals, hpiVals, popLabel, hpiLabel, isMoney);
  updateKpis(years, totals, hpiVals, popLabel, hpiLabel, isMoney);
  updateLegend(metrics, hpiLabel);
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function init() {
  try {
    await fetchAll();
    makeChartDefaults();

    document.getElementById('loading-overlay').style.display = 'none';
    ['controls-section','kpi-section','chart-section','secondary-section','footnote'].forEach(id => {
      document.getElementById(id).style.display = '';
    });

    // Wire province + HPI selects
    ['region-select','hpi-metric-select','year-start','year-end'].forEach(id => {
      document.getElementById(id).addEventListener('change', update);
      document.getElementById(id).addEventListener('input', update);
    });

    // Init multi-select (wires checkboxes internally)
    initMultiselect();

    // Default to Canada (All Provinces)
    document.getElementById('region-select').value = 'Canada (All Provinces)';
    update();

  } catch (err) {
    console.error(err);
    document.getElementById('loading-overlay').innerHTML = `
      <div class="error-box">
        <p style="font-size:1.5rem;margin-bottom:8px">⚠️</p>
        <p style="font-weight:600;margin-bottom:4px">Failed to load data</p>
        <p style="font-size:0.82rem;color:#8b949e">${err.message}</p>
        <p style="font-size:0.78rem;color:#8b949e;margin-top:8px">This may be a CORS issue when running locally. Try deploying to GitHub Pages.</p>
      </div>
    `;
  }
}

document.addEventListener('DOMContentLoaded', init);
