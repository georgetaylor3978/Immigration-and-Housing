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
  'Canada':                    'AGGREGATE',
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

// Population CSV province names → display names (for Canada national row)
const POP_GEO_NATIONAL = 'Canada';

// Chart color scheme
const COLORS = {
  pop:    '#2f81f7',   // blue
  hpi:    '#f0883e',   // orange
  line:   '#bc8cff',   // purple (YoY)
  green:  '#3fb950',
  red:    '#f85149',
  grid:   'rgba(255,255,255,0.06)',
  text:   '#8b949e',
};

// ── State ────────────────────────────────────────────────────────────────────

let popData   = [];   // Array of parsed CSV rows
let hpiData   = {};   // Raw JSON from CREA
let mainChart = null;
let yoyChart  = null;
let scatterChart = null;

// ── Utility ──────────────────────────────────────────────────────────────────

function parseCSV(text) {
  const lines = text.trim().split('\n');
  const headers = lines[0].split(',').map(h => h.replace(/^"|"$/g, '').trim());
  return lines.slice(1).map(line => {
    // Handle quoted fields with commas inside
    const cols = [];
    let current = '';
    let inQuote = false;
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
    num += dx * dy;
    denomX += dx * dx;
    denomY += dy * dy;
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
 * Get annual population metric for a given province + component.
 * Returns { year (number), value (number) }[]
 */
function getPopSeries(province, component) {
  const rows = popData.filter(r =>
    r['GEO'] === province &&
    r['Components of population growth'] === component &&
    r['VALUE'] !== ''
  );
  return rows.map(r => {
    // REF_DATE like "2005/2006" → take first year as the fiscal year
    const year = parseInt(r['REF_DATE'].split('/')[0], 10);
    return { year, value: parseFloat(r['VALUE']) };
  }).sort((a, b) => a.year - b.year);
}

/**
 * Get annual HPI metric for a given HPI key.
 * Uses the December value of each year (most recent).
 * Returns { year (number), value (number) }[]
 */
function getHpiSeries(hpiKey, metric) {
  const region = hpiData[hpiKey];
  if (!region) return [];

  const { headers, rows } = region;
  const dateIdx   = headers.indexOf('Date');
  const metricIdx = headers.indexOf(metric);
  if (dateIdx === -1 || metricIdx === -1) return [];

  // Group by year, pick December (or latest available month)
  const byYear = {};
  const byYearMonth = {}; // track which month we have per year

  for (const row of rows) {
    const dateStr = row[dateIdx];
    if (!dateStr) continue;

    let year = null;
    let month = null; // numeric 1-12

    const isoMatch = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) {
      // Format: "2004-12-31"
      year  = parseInt(isoMatch[1], 10);
      month = parseInt(isoMatch[2], 10);
    } else {
      // Format: "Dec 2023" or "Jan 2005"
      const MONTHS = {Jan:1,Feb:2,Mar:3,Apr:4,May:5,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12};
      const parts = dateStr.trim().split(' ');
      if (parts.length >= 2) {
        month = MONTHS[parts[0]] || null;
        year  = parseInt(parts[1], 10);
      }
    }

    if (!year || !month || isNaN(year)) continue;
    const val = parseFloat(row[metricIdx]);
    if (isNaN(val)) continue;

    // Keep December; otherwise keep the latest month we've seen
    if (!byYear[year] || month === 12 || (byYearMonth[year] !== 12 && month > byYearMonth[year])) {
      byYear[year] = val;
      byYearMonth[year] = month;
    }
  }

  return Object.entries(byYear)
    .map(([y, v]) => ({ year: parseInt(y, 10), value: v }))
    .sort((a, b) => a.year - b.year);
}

/**
 * Merge two series by year, filtering to the selected year range.
 */
function mergeSeries(popSeries, hpiSeries, yearStart, yearEnd) {
  const hpiMap = new Map(hpiSeries.map(d => [d.year, d.value]));
  const popMap = new Map(popSeries.map(d => [d.year, d.value]));

  const years = [];
  const popVals = [];
  const hpiVals = [];

  for (let y = yearStart; y <= yearEnd; y++) {
    const p = popMap.get(y);
    // For population: REF_DATE "2005/2006" is keyed to 2005, but conceptually it spans to 2006
    // HPI Dec 2005 aligns well with pop year 2005
    const h = hpiMap.get(y);
    if (p != null && h != null) {
      years.push(y);
      popVals.push(p);
      hpiVals.push(h);
    }
  }

  return { years, popVals, hpiVals };
}

// ── Chart Rendering ───────────────────────────────────────────────────────────

function makeChartDefaults() {
  Chart.defaults.color = COLORS.text;
  Chart.defaults.font.family = "'Inter', system-ui, sans-serif";
  Chart.defaults.font.size = 12;
}

function destroyChart(chart) {
  if (chart) { try { chart.destroy(); } catch(e) {} }
  return null;
}

function renderMainChart(years, popVals, hpiVals, popLabel, hpiLabel, isMoney) {
  mainChart = destroyChart(mainChart);
  const ctx = document.getElementById('main-chart').getContext('2d');

  mainChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: years.map(String),
      datasets: [
        {
          type: 'bar',
          label: popLabel,
          data: popVals,
          backgroundColor: COLORS.pop + 'cc',
          borderColor: COLORS.pop,
          borderWidth: 1.5,
          borderRadius: 4,
          yAxisID: 'y1',
          order: 2,
        },
        {
          type: 'line',
          label: hpiLabel,
          data: hpiVals,
          borderColor: COLORS.hpi,
          backgroundColor: COLORS.hpi + '22',
          borderWidth: 2.5,
          pointRadius: 4,
          pointHoverRadius: 6,
          pointBackgroundColor: COLORS.hpi,
          tension: 0.35,
          yAxisID: 'y2',
          order: 1,
          fill: false,
        },
      ],
    },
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
            label: ctx => {
              const val = ctx.raw;
              if (ctx.datasetIndex === 0) return `  ${popLabel}: ${fmt(val)}`;
              return `  ${hpiLabel}: ${isMoney ? fmt(val, true) : val.toFixed(1)}`;
            }
          }
        },
      },
      scales: {
        x: {
          grid: { color: COLORS.grid },
          ticks: { maxRotation: 45 },
        },
        y1: {
          type: 'linear',
          position: 'left',
          grid: { color: COLORS.grid },
          title: { display: true, text: popLabel + ' (Persons)', color: COLORS.pop, font: { weight: '600' } },
          ticks: {
            callback: v => {
              if (Math.abs(v) >= 1e6) return (v/1e6).toFixed(1) + 'M';
              if (Math.abs(v) >= 1e3) return (v/1e3).toFixed(0) + 'K';
              return v;
            }
          }
        },
        y2: {
          type: 'linear',
          position: 'right',
          grid: { drawOnChartArea: false },
          title: { display: true, text: hpiLabel, color: COLORS.hpi, font: { weight: '600' } },
          ticks: {
            callback: v => isMoney ? '$' + (v >= 1e6 ? (v/1e6).toFixed(2) + 'M' : (v/1e3).toFixed(0) + 'K') : v.toFixed(0)
          }
        },
      },
    },
  });
}

function renderYoyChart(years, popVals, hpiVals, popLabel, hpiLabel) {
  yoyChart = destroyChart(yoyChart);
  const ctx = document.getElementById('yoy-chart').getContext('2d');

  const pctChange = arr => arr.map((v, i) => {
    if (i === 0 || arr[i-1] === 0) return null;
    return ((v - arr[i-1]) / Math.abs(arr[i-1])) * 100;
  });

  const popPct = pctChange(popVals);
  const hpiPct = pctChange(hpiVals);

  yoyChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: years.map(String),
      datasets: [
        {
          label: popLabel + ' YoY%',
          data: popPct,
          borderColor: COLORS.pop,
          backgroundColor: COLORS.pop + '22',
          borderWidth: 2,
          pointRadius: 3,
          tension: 0.3,
          fill: true,
        },
        {
          label: hpiLabel + ' YoY%',
          data: hpiPct,
          borderColor: COLORS.hpi,
          backgroundColor: COLORS.hpi + '22',
          borderWidth: 2,
          pointRadius: 3,
          tension: 0.3,
          fill: true,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'bottom',
          labels: { boxWidth: 10, font: { size: 11 } },
        },
        tooltip: {
          backgroundColor: '#1c2230',
          borderColor: '#30363d',
          borderWidth: 1,
          callbacks: {
            label: ctx => ctx.raw == null ? null : `  ${ctx.dataset.label}: ${fmtPct(ctx.raw)}`,
          }
        },
      },
      scales: {
        x: { grid: { color: COLORS.grid }, ticks: { maxRotation: 45, font: { size: 10 } } },
        y: {
          grid: { color: COLORS.grid },
          ticks: {
            callback: v => fmtPct(v),
            font: { size: 10 }
          }
        },
      }
    }
  });
}

function renderScatterChart(years, popVals, hpiVals, popLabel, hpiLabel, isMoney) {
  scatterChart = destroyChart(scatterChart);
  const ctx = document.getElementById('scatter-chart').getContext('2d');

  const points = years.map((y, i) => ({ x: popVals[i], y: hpiVals[i], year: y }));

  scatterChart = new Chart(ctx, {
    type: 'scatter',
    data: {
      datasets: [{
        label: 'Year',
        data: points,
        backgroundColor: years.map((_, i) => {
          const t = i / Math.max(years.length - 1, 1);
          // gradient from blue to orange
          const r = Math.round(47 + (240 - 47) * t);
          const g = Math.round(129 + (136 - 129) * t);
          const b = Math.round(247 + (62 - 247) * t);
          return `rgba(${r},${g},${b},0.85)`;
        }),
        pointRadius: 6,
        pointHoverRadius: 9,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1c2230',
          borderColor: '#30363d',
          borderWidth: 1,
          callbacks: {
            label: ctx => {
              const d = ctx.raw;
              return [
                `  Year: ${d.year}`,
                `  ${popLabel}: ${fmt(d.x)}`,
                `  ${hpiLabel}: ${isMoney ? fmt(d.y, true) : d.y.toFixed(1)}`,
              ];
            },
          }
        },
      },
      scales: {
        x: {
          grid: { color: COLORS.grid },
          title: { display: true, text: popLabel, color: COLORS.pop, font: { size: 11, weight: '600' } },
          ticks: {
            callback: v => {
              if (Math.abs(v) >= 1e6) return (v/1e6).toFixed(1)+'M';
              if (Math.abs(v) >= 1e3) return (v/1e3).toFixed(0)+'K';
              return v;
            },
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

// ── KPI Updates ───────────────────────────────────────────────────────────────

function updateKpis(years, popVals, hpiVals, popLabel, hpiLabel, isMoney) {
  // Pop latest
  const popLatest = popVals[popVals.length - 1];
  const popPrev   = popVals[popVals.length - 2];
  document.getElementById('kpi-pop-val').textContent = fmt(popLatest);
  if (popPrev != null && popPrev !== 0) {
    const chg = ((popLatest - popPrev) / Math.abs(popPrev)) * 100;
    const el = document.getElementById('kpi-pop-chg');
    el.textContent = fmtPct(chg) + ' vs prev year';
    el.className = 'kpi-sub ' + (chg >= 0 ? 'positive' : 'negative');
  } else {
    document.getElementById('kpi-pop-chg').textContent = 'Latest year';
  }

  // HPI latest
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

  // Years
  document.getElementById('kpi-years-val').textContent = years.length;
  document.getElementById('kpi-years-sub').textContent = `${years[0]}–${years[years.length-1]}`;

  // Correlation
  const r = pearsonR(popVals, hpiVals);
  const corrEl = document.getElementById('kpi-corr-val');
  const corrSub = document.getElementById('kpi-corr-sub');
  if (r !== null) {
    corrEl.textContent = r.toFixed(3);
    corrSub.textContent = interpretR(r);
    const abs = Math.abs(r);
    corrEl.style.color = abs >= 0.6 ? (r >= 0 ? COLORS.green : COLORS.red) : COLORS.text;
  } else {
    corrEl.textContent = '—';
    corrSub.textContent = 'Insufficient data';
  }
}

function updateLegend(popLabel, hpiLabel) {
  document.getElementById('legend-pills').innerHTML = `
    <div class="legend-pill">
      <span class="legend-dot" style="background:${COLORS.pop}"></span>
      <span>${popLabel}</span>
    </div>
    <div class="legend-pill">
      <span class="legend-dot" style="background:${COLORS.hpi}"></span>
      <span>${hpiLabel}</span>
    </div>
  `;
}

// ── Main Update ───────────────────────────────────────────────────────────────

function update() {
  const province   = document.getElementById('region-select').value;
  const popMetric  = document.getElementById('pop-metric-select').value;
  const hpiMetric  = document.getElementById('hpi-metric-select').value;
  const yearStart  = Math.max(2005, Math.min(2024, parseInt(document.getElementById('year-start').value, 10) || 2005));
  const yearEnd    = Math.max(yearStart, Math.min(2024, parseInt(document.getElementById('year-end').value, 10) || 2024));

  // Population labels
  const popLabel = popMetric.replace('Net ', 'Net\u00A0');

  // HPI label
  const hpiLabelMap = {
    'Composite_Benchmark':    'Composite Benchmark',
    'Composite_HPI':          'Composite HPI',
    'Single_Family_Benchmark':'Single Family Benchmark',
    'Apartment_Benchmark':    'Apartment Benchmark',
    'Townhouse_Benchmark':    'Townhouse Benchmark',
  };
  const hpiLabel = hpiLabelMap[hpiMetric] || hpiMetric;
  const isMoney  = hpiMetric.includes('Benchmark');

  // Update page title
  document.getElementById('main-chart-title').textContent =
    `${popLabel} vs. ${hpiLabel} — ${province}`;

  // Get series
  // The Population CSV uses 'Canada' for the national row;
  // try 'Canada' first, and if no data, try alternate labels.
  const NATIONAL_GEO_CANDIDATES = ['Canada', 'Canada (country)', 'Provinces and territories'];
  let popGeo = province;
  let hpiKey = PROVINCE_TO_HPI_KEY[province];

  let popSeries = getPopSeries(popGeo, popMetric);

  // For national, try all candidate names if first attempt returns nothing
  if (popSeries.length === 0 && province === 'Canada') {
    for (const candidate of NATIONAL_GEO_CANDIDATES) {
      popSeries = getPopSeries(candidate, popMetric);
      if (popSeries.length > 0) { popGeo = candidate; break; }
    }
  }

  const hpiSeries = getHpiSeries(hpiKey, hpiMetric);

  const { years, popVals, hpiVals } = mergeSeries(popSeries, hpiSeries, yearStart, yearEnd);

  if (years.length === 0) {
    // Destroy old charts and show no-data state
    mainChart   = destroyChart(mainChart);
    yoyChart    = destroyChart(yoyChart);
    scatterChart = destroyChart(scatterChart);
    document.getElementById('kpi-pop-val').textContent = '—';
    document.getElementById('kpi-hpi-val').textContent = '—';
    document.getElementById('kpi-years-val').textContent = '0';
    document.getElementById('kpi-years-sub').textContent = 'No overlapping data for this region';
    document.getElementById('kpi-corr-val').textContent = '—';
    document.getElementById('kpi-corr-sub').textContent = popSeries.length === 0 ? 'No population data' : hpiSeries.length === 0 ? 'No HPI data for this region' : 'No overlapping years';
    return;
  }

  // Render
  renderMainChart(years, popVals, hpiVals, popLabel, hpiLabel, isMoney);
  renderYoyChart(years, popVals, hpiVals, popLabel, hpiLabel);
  renderScatterChart(years, popVals, hpiVals, popLabel, hpiLabel, isMoney);
  updateKpis(years, popVals, hpiVals, popLabel, hpiLabel, isMoney);
  updateLegend(popLabel, hpiLabel);
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function init() {
  try {
    await fetchAll();
    makeChartDefaults();

    // Show UI
    document.getElementById('loading-overlay').style.display = 'none';
    ['controls-section','kpi-section','chart-section','secondary-section','footnote'].forEach(id => {
      document.getElementById(id).style.display = '';
    });

    // Wire controls
    ['region-select','pop-metric-select','hpi-metric-select','year-start','year-end'].forEach(id => {
      document.getElementById(id).addEventListener('change', update);
      document.getElementById(id).addEventListener('input', update);
    });

    // Initial render — default to Ontario which has data in both sources
    document.getElementById('region-select').value = 'Ontario';
    update();

  } catch (err) {
    console.error(err);
    document.getElementById('loading-overlay').innerHTML = `
      <div class="error-box">
        <p style="font-size:1.5rem;margin-bottom:8px">⚠️</p>
        <p style="font-weight:600;margin-bottom:4px">Failed to load data</p>
        <p style="font-size:0.82rem;color:#8b949e">${err.message}</p>
        <p style="font-size:0.78rem;color:#8b949e;margin-top:8px">This may be a CORS issue when running locally. Try opening via a local server or deploying to GitHub Pages.</p>
      </div>
    `;
  }
}

document.addEventListener('DOMContentLoaded', init);
