/**
 * Small, dependency-free SVG charts. They render from arrays already scoped by
 * the server; no charting library is loaded into the browser.
 */

import { escapeHtml, formatNumber } from '../lib/format.js';

const W = 720;
const H = 220;
const PAD = { top: 18, right: 16, bottom: 28, left: 36 };

function niceMax(value) {
  const n = Math.max(1, Number(value) || 1);
  const magnitude = 10 ** Math.floor(Math.log10(n));
  const step = magnitude / 2;
  return Math.ceil(n / step) * step;
}

export function lineChart(series = [], { createdLabel = 'Created', resolvedLabel = 'Resolved' } = {}) {
  if (!series.length) return '<div class="empty-state" style="padding:24px"><p class="empty-desc">No activity in this range.</p></div>';
  const max = niceMax(Math.max(...series.flatMap((d) => [Number(d.created) || 0, Number(d.resolved) || 0])));
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const x = (i) => PAD.left + (series.length === 1 ? innerW / 2 : (i / (series.length - 1)) * innerW);
  const y = (v) => PAD.top + innerH - ((Number(v) || 0) / max) * innerH;
  const line = (key) => series.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(d[key]).toFixed(1)}`).join(' ');
  const area = `${line('created')} L${x(series.length - 1)},${PAD.top + innerH} L${x(0)},${PAD.top + innerH} Z`;
  const grid = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const gy = PAD.top + innerH * t;
    const value = Math.round(max * (1 - t));
    return `<line class="chart-grid-line" x1="${PAD.left}" x2="${W - PAD.right}" y1="${gy}" y2="${gy}"></line>
      <text class="chart-axis-label" x="${PAD.left - 8}" y="${gy + 4}" text-anchor="end">${formatNumber(value)}</text>`;
  }).join('');
  const labelEvery = Math.max(1, Math.ceil(series.length / 7));
  const labels = series.map((d, i) => (i % labelEvery === 0 || i === series.length - 1)
    ? `<text class="chart-axis-label" x="${x(i)}" y="${H - 8}" text-anchor="middle">${escapeHtml(d.label || d.date || '')}</text>`
    : '').join('');
  const dots = series.map((d, i) => `<circle cx="${x(i)}" cy="${y(d.created)}" r="2.4" fill="var(--brand-600)"><title>${escapeHtml(d.label)}: ${d.created} created</title></circle>`).join('');
  return `
    <div class="chart-wrap">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Ticket volume trend">
        <defs><linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--brand-500)" stop-opacity="0.22"/><stop offset="100%" stop-color="var(--brand-500)" stop-opacity="0"/></linearGradient></defs>
        ${grid}
        <path d="${area}" fill="url(#chart-fill)"></path>
        <path d="${line('created')}" fill="none" stroke="var(--brand-600)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"></path>
        <path d="${line('resolved')}" fill="none" stroke="var(--success-600)" stroke-width="1.8" stroke-dasharray="5 4" stroke-linecap="round" stroke-linejoin="round"></path>
        ${dots}${labels}
      </svg>
      <div class="chart-legend">
        <span class="chart-legend-item"><span class="chart-legend-swatch" style="background:var(--brand-600)"></span>${escapeHtml(createdLabel)}</span>
        <span class="chart-legend-item"><span class="chart-legend-swatch" style="background:var(--success-600)"></span>${escapeHtml(resolvedLabel)}</span>
      </div>
    </div>`;
}

export function barChart(rows = [], { valueKey = 'count', labelKey = 'name', tone = 'var(--brand-600)' } = {}) {
  if (!rows.length) return '<div class="empty-state" style="padding:20px"><p class="empty-desc">No data for this period.</p></div>';
  const max = Math.max(...rows.map((r) => Number(r[valueKey]) || 0), 1);
  return `<div class="meter-row">${rows.map((row) => {
    const value = Number(row[valueKey]) || 0;
    return `
      <div class="meter-label"><span>${escapeHtml(row[labelKey] || row.name || '')}</span><span class="meter-value">${formatNumber(value)}</span></div>
      <div class="meter-track"><div class="meter-fill" style="width:${Math.max(2, Math.round((value / max) * 100))}%;background:${tone}"></div></div>`;
  }).join('')}</div>`;
}

export function donutChart(items = [], { totalLabel = 'Total' } = {}) {
  const rows = items.filter((item) => Number(item.value) > 0);
  const total = rows.reduce((sum, item) => sum + Number(item.value), 0);
  if (!total) return '<div class="empty-state" style="padding:20px"><p class="empty-desc">Nothing to chart yet.</p></div>';
  const colors = ['var(--brand-600)', 'var(--success-600)', 'var(--warning-600)', 'var(--danger-600)', 'var(--violet-600)', 'var(--grey-400)'];
  let offset = 25;
  const circumference = 100;
  const segments = rows.map((item, i) => {
    const pct = (Number(item.value) / total) * circumference;
    const seg = `<circle cx="21" cy="21" r="15.9" fill="none" stroke="${colors[i % colors.length]}" stroke-width="5" stroke-dasharray="${pct.toFixed(2)} ${(circumference - pct).toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"></circle>`;
    offset -= pct;
    return seg;
  }).join('');
  return `
    <div class="donut-wrap">
      <div class="donut">
        <svg viewBox="0 0 42 42" role="img" aria-label="${escapeHtml(totalLabel)}">
          <circle cx="21" cy="21" r="15.9" fill="none" stroke="var(--grey-100)" stroke-width="5"></circle>
          ${segments}
        </svg>
        <div class="donut-center"><span class="stat-value">${formatNumber(total)}</span><span class="text-xs text-subtle">${escapeHtml(totalLabel)}</span></div>
      </div>
      <div class="donut-legend">
        ${rows.map((item, i) => `<div class="donut-legend-row"><span class="name"><span class="chart-legend-swatch" style="background:${colors[i % colors.length]}"></span>${escapeHtml(item.label)}</span><span class="value">${formatNumber(item.value)}</span></div>`).join('')}
      </div>
    </div>`;
}

export function sparkline(values = [], tone = 'var(--brand-600)') {
  const data = values.map((v) => Number(v) || 0);
  if (data.length < 2) return '';
  const max = Math.max(...data, 1);
  const min = Math.min(...data, 0);
  const points = data.map((v, i) => `${(i / (data.length - 1)) * 100},${28 - ((v - min) / (max - min || 1)) * 24}`).join(' ');
  return `<svg viewBox="0 0 100 32" preserveAspectRatio="none" width="100%" height="32" aria-hidden="true"><polyline points="${points}" fill="none" stroke="${tone}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></polyline></svg>`;
}
