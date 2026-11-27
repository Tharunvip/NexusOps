/**
 * Analytics workspace. Every figure is scoped by the backend for the active
 * role; this module only renders the returned aggregates.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { currentOrg } from '../lib/store.js';
import { navigate } from '../lib/router.js';
import { pageHeader, errorState, emptyState, avatar, escapeHtml } from '../components/ui.js';
import { lineChart, barChart, donutChart } from '../components/charts.js';
import { formatNumber, formatPercent, humanize, statusLabel, downloadFile, toCsv } from '../lib/format.js';

const RANGES = [
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' }
];

function statCard(label, value, meta, iconName, tone = 'brand') {
  return `
    <article class="stat-card">
      <div class="stat-card-top"><span class="stat-label">${escapeHtml(label)}</span><span class="stat-icon ${tone}">${icon(iconName, { size: 16 })}</span></div>
      <div class="stat-value">${escapeHtml(String(value))}</div>
      <div class="stat-meta">${escapeHtml(meta)}</div>
    </article>`;
}

export async function renderAnalytics({ outlet, query = {} }) {
  const days = [7, 30, 90].includes(Number(query.days)) ? Number(query.days) : 30;
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:240px;height:22px"></div><div class="stat-grid" style="margin-top:22px">${'<div class="skeleton skeleton-card" style="height:104px"></div>'.repeat(4)}</div><div class="skeleton skeleton-card" style="height:300px;margin-top:16px"></div></div>`;

  let data;
  try {
    data = await api.getAnalytics({ days });
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Insights', title: 'Analytics' })}${errorState(error, { retry: 'retry-analytics' })}</div>`;
    outlet.querySelector('[data-action="retry-analytics"]')?.addEventListener('click', () => renderAnalytics({ outlet, query }));
    return;
  }

  const statusItems = Object.entries(data.status || {}).map(([key, value]) => ({ label: statusLabel(key), value }));
  const priorityRows = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((priority) => ({ name: humanize(priority), count: data.priority?.[priority] || 0 }));
  const sla = data.sla || {};
  const compliance = sla.compliance;
  const resolutionRate = data.total_created ? Math.round((data.total_resolved / data.total_created) * 100) : 0;

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Insights',
        title: 'Service analytics',
        subtitle: `Ticket flow, SLA performance and team workload for the ${days}-day window.`,
        actions: `<button class="btn" type="button" data-action="export">${icon('download', { size: 15 })} Export summary</button>`
      })}

      <div class="segmented" style="margin-bottom:16px">
        ${RANGES.map((range) => `<button class="tab ${days === range.days ? 'active' : ''}" type="button" data-range="${range.days}">${escapeHtml(range.label)}</button>`).join('')}
      </div>

      <div class="stat-grid">
        ${statCard('Tickets created', formatNumber(data.total_created), `In the last ${days} days`, 'ticket')}
        ${statCard('Tickets resolved', formatNumber(data.total_resolved), `${resolutionRate}% of created volume`, 'check-circle', 'success')}
        ${statCard('Average resolution', `${data.avg_resolution_hours || 0}h`, 'Elapsed time, all priorities', 'clock', 'info')}
        ${statCard('SLA compliance', compliance == null ? '—' : formatPercent(compliance, 0), `${sla.breaches || 0} breached · ${sla.tracked || 0} tracked`, 'shield', compliance != null && compliance < 85 ? 'danger' : 'success')}
      </div>

      <div class="dash-grid" style="margin-top:16px">
        <section class="card col-8">
          <div class="card-header">
            <div><h2 class="card-title">Ticket volume</h2><p class="card-subtitle">Created versus resolved tickets per day</p></div>
            <span class="badge badge-neutral">${escapeHtml(RANGES.find((range) => range.days === days)?.label || '')}</span>
          </div>
          <div class="card-body">${lineChart(data.series, { createdLabel: 'Created', resolvedLabel: 'Resolved' })}</div>
        </section>

        <section class="card col-4">
          <div class="card-header"><div><h2 class="card-title">SLA health</h2><p class="card-subtitle">Resolution performance</p></div></div>
          <div class="card-body">
            <div class="sla-hero ${compliance != null && compliance < 85 ? 'danger' : 'ok'}">
              <span class="sla-hero-value">${compliance == null ? '—' : escapeHtml(formatPercent(compliance, 0))}</span>
              <span class="sla-hero-label">compliance</span>
            </div>
            <div class="sla-metric-grid" style="grid-template-columns:1fr 1fr;margin-top:12px">
              <div class="sla-metric"><span class="sla-metric-label">Resolved</span><span class="sla-metric-value">${formatNumber(sla.resolved || 0)}</span></div>
              <div class="sla-metric"><span class="sla-metric-label">Breached</span><span class="sla-metric-value">${formatNumber(sla.breaches || 0)}</span></div>
              <div class="sla-metric"><span class="sla-metric-label">Tracked</span><span class="sla-metric-value">${formatNumber(sla.tracked || 0)}</span></div>
              <div class="sla-metric"><span class="sla-metric-label">Resolution rate</span><span class="sla-metric-value">${resolutionRate}%</span></div>
            </div>
            <a class="btn btn-sm" href="#/tickets?sla=at_risk" style="margin-top:12px;width:100%;justify-content:center">${icon('alert-triangle', { size: 14 })} Review at-risk tickets</a>
          </div>
        </section>

        <section class="card col-4">
          <div class="card-header"><div><h2 class="card-title">Status mix</h2><p class="card-subtitle">All tickets in scope</p></div></div>
          <div class="card-body">${donutChart(statusItems, { totalLabel: 'Tickets' })}</div>
        </section>

        <section class="card col-4">
          <div class="card-header"><div><h2 class="card-title">Priority mix</h2><p class="card-subtitle">Created in this window</p></div></div>
          <div class="card-body">${barChart(priorityRows, { tone: 'var(--warning-600)' })}</div>
        </section>

        <section class="card col-4">
          <div class="card-header"><div><h2 class="card-title">Request type</h2><p class="card-subtitle">Incidents versus service requests</p></div></div>
          <div class="card-body">${donutChart(Object.entries(data.type || {}).map(([key, value]) => ({ label: humanize(key), value })), { totalLabel: 'Created' })}</div>
        </section>

        <section class="card col-6">
          <div class="card-header"><div><h2 class="card-title">Top categories</h2><p class="card-subtitle">Volume by catalogue category</p></div></div>
          <div class="card-body">${barChart((data.categories || []).map((row) => ({ name: row.name, count: row.count })))}</div>
        </section>

        <section class="card col-6">
          <div class="card-header"><div><h2 class="card-title">Team throughput</h2><p class="card-subtitle">Created and resolved by support team</p></div></div>
          <div class="card-body" style="padding-top:0">
            ${data.teams?.length ? `<div class="table-wrap flush-top"><table class="table">
              <thead><tr><th>Team</th><th class="num">Created</th><th class="num">Resolved</th><th class="num">Avg hours</th></tr></thead>
              <tbody>${data.teams.map((team) => `<tr>
                <td class="text-sm" style="font-weight:600">${escapeHtml(team.name)}</td>
                <td class="num">${formatNumber(team.count)}</td>
                <td class="num">${formatNumber(team.resolved)}</td>
                <td class="num">${team.avg_hours == null ? '—' : `${team.avg_hours}h`}</td>
              </tr>`).join('')}</tbody>
            </table></div>` : emptyState({ iconName: 'layers', title: 'No team data', description: 'No tickets were assigned to teams in this window.' })}
          </div>
        </section>

        <section class="card col-6">
          <div class="card-header"><div><h2 class="card-title">Agent performance</h2><p class="card-subtitle">Resolved volume and SLA compliance</p></div></div>
          <div class="card-body" style="padding-top:0">
            ${data.agents?.length ? `<div class="table-wrap flush-top"><table class="table">
              <thead><tr><th>Agent</th><th class="num">Assigned</th><th class="num">Resolved</th><th class="num">SLA</th><th class="num">Avg hours</th></tr></thead>
              <tbody>${data.agents.map((agent) => `<tr>
                <td>${avatar({ id: agent.avatar_seed || agent.id, full_name: agent.name }, 'sm')}<span style="margin-left:8px;font-weight:600">${escapeHtml(agent.name)}</span></td>
                <td class="num">${formatNumber(agent.assigned)}</td>
                <td class="num">${formatNumber(agent.resolved)}</td>
                <td class="num">${agent.sla_compliance == null ? '—' : `<span class="badge badge-${agent.sla_compliance >= 90 ? 'success' : agent.sla_compliance >= 75 ? 'warning' : 'danger'}">${agent.sla_compliance}%</span>`}</td>
                <td class="num">${agent.avg_hours == null ? '—' : `${agent.avg_hours}h`}</td>
              </tr>`).join('')}</tbody>
            </table></div>` : emptyState({ iconName: 'users', title: 'No agent activity', description: 'No tickets were assigned to agents in this window.' })}
          </div>
        </section>

        <section class="card col-12">
          <div class="card-header"><div><h2 class="card-title">Service operations snapshot</h2><p class="card-subtitle">Approvals, assets and knowledge in the same scope</p></div></div>
          <div class="card-body">
            <div class="grid grid-4" style="gap:12px">
              <div class="mini-metric"><span class="mini-metric-label">Approvals pending</span><span class="mini-metric-value">${formatNumber(data.approvals?.pending || 0)}</span><span class="text-xs text-subtle">${formatNumber(data.approvals?.approved || 0)} approved · ${formatNumber(data.approvals?.rejected || 0)} rejected</span></div>
              <div class="mini-metric"><span class="mini-metric-label">Assets tracked</span><span class="mini-metric-value">${formatNumber(data.assets?.total || 0)}</span><span class="text-xs text-subtle">${Object.entries(data.assets?.by_status || {}).map(([key, value]) => `${humanize(key)} ${value}`).join(' · ') || 'No assets recorded'}</span></div>
              <div class="mini-metric"><span class="mini-metric-label">Published articles</span><span class="mini-metric-value">${formatNumber(data.kb?.published || 0)}</span><span class="text-xs text-subtle">${formatNumber(data.kb?.helpful || 0)} helpful votes</span></div>
              <div class="mini-metric"><span class="mini-metric-label">Resolution rate</span><span class="mini-metric-value">${resolutionRate}%</span><span class="text-xs text-subtle">${formatNumber(data.total_resolved)} of ${formatNumber(data.total_created)} created</span></div>
            </div>
          </div>
        </section>
      </div>
    </div>`;

  outlet.querySelectorAll('[data-range]').forEach((button) => button.addEventListener('click', () => navigate('/analytics', { query: Number(button.dataset.range) === 30 ? {} : { days: button.dataset.range } })));
  outlet.querySelector('[data-action="export"]').addEventListener('click', () => {
    const rows = [
      { metric: 'Range (days)', value: String(days) },
      { metric: 'Tickets created', value: data.total_created },
      { metric: 'Tickets resolved', value: data.total_resolved },
      { metric: 'Average resolution hours', value: data.avg_resolution_hours },
      { metric: 'SLA compliance (%)', value: compliance ?? '' },
      { metric: 'SLA breaches', value: sla.breaches ?? 0 },
      { metric: 'SLA tracked', value: sla.tracked ?? 0 },
      ...(data.categories || []).map((row) => ({ metric: `Category: ${row.name}`, value: row.count })),
      ...(data.teams || []).map((row) => ({ metric: `Team: ${row.name}`, value: `${row.count} created / ${row.resolved} resolved` }))
    ];
    downloadFile(`nexusops-analytics-${days}d-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows, [{ label: 'Metric', key: 'metric' }, { label: 'Value', key: 'value' }]), 'text/csv;charset=utf-8');
  });
}
