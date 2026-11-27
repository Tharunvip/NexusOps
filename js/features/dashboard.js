/**
 * Role-aware dashboard. The backend returns a scoped summary; this module only
 * decides how to present it.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { store, currentUser, currentOrg, getActiveRole } from '../lib/store.js';
import { dashboardLabel } from '../permissions/permissions.js';
import {
  escapeHtml, statusBadge, priorityBadge, userCell, slaCell, avatar,
  pageHeader, emptyState, errorState, pagination
} from '../components/ui.js';
import { lineChart, donutChart, barChart } from '../components/charts.js';
import { formatDate, formatNumber, formatPercent, timeAgo, statusLabel, roleLabel, initials } from '../lib/format.js';

const STAT_ICONS = { ticket: 'ticket', activity: 'activity', check: 'check-square', inbox: 'inbox', clock: 'clock', users: 'users', building: 'building', checkCircle: 'check-circle' };

function statCard(stat) {
  const tone = stat.tone || 'brand';
  return `
    <article class="stat-card">
      <div class="stat-card-top">
        <span class="stat-label">${escapeHtml(stat.label)}</span>
        <span class="stat-icon ${tone}">${icon(STAT_ICONS[stat.icon] || 'activity', { size: 16 })}</span>
      </div>
      <div class="stat-value">${escapeHtml(formatNumber(stat.value))}</div>
      <div class="stat-meta">${escapeHtml(stat.meta || '')}</div>
    </article>`;
}

function noticeHtml(notice) {
  const map = { warning: 'warning', danger: 'danger', info: 'info', success: 'success' };
  return `<div class="alert alert-${map[notice.tone] || 'info'}" style="margin-bottom:12px"><div><p class="alert-title">${escapeHtml(notice.title)}</p><p class="alert-desc">${escapeHtml(notice.body)}</p></div></div>`;
}

function queueTable(rows, role) {
  if (!rows.length) {
    return emptyState({
      iconName: 'inbox',
      title: 'Your queue is clear',
      description: role === 'EMPLOYEE' ? 'You have no open tickets. Raise a request when you need help.' : 'Nothing needs attention right now.',
      action: role === 'EMPLOYEE' ? '<a class="btn btn-primary" href="#/tickets/new">New ticket</a>' : ''
    });
  }
  return `
    <div class="table-wrap flush-top">
      <table class="table clickable">
        <thead><tr><th>Ticket</th><th>Requester</th><th>Priority</th><th>Status</th><th>SLA</th><th class="nowrap">Updated</th></tr></thead>
        <tbody>
          ${rows.map((ticket) => `
            <tr data-ticket-link="${escapeHtml(ticket.id)}" tabindex="0">
              <td><span class="ticket-number">${escapeHtml(ticket.ticket_number)}</span><span class="cell-sub">${escapeHtml(ticket.title)}</span></td>
              <td>${userCell(ticket.requester)}</td>
              <td>${priorityBadge(ticket.priority)}</td>
              <td>${statusBadge(ticket.status)}</td>
              <td>${slaCell(ticket.sla_state)}</td>
              <td class="nowrap text-xs text-subtle">${escapeHtml(timeAgo(ticket.updated_at))}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function approvalMiniList(approvals) {
  if (!approvals.length) return emptyState({ iconName: 'check-square', title: 'No approvals waiting', description: 'Approval requests appear here when a service request needs a decision.' });
  return `<div class="row-list">${approvals.slice(0, 4).map((step) => {
    const ticket = step.ticket || step.request?.ticket;
    return `<a class="row-list-item" href="#/approvals">
      <span class="row-list-main">
        <span class="row-list-title">${escapeHtml(step.approver_label || step.approver?.full_name || 'Approval')}</span>
        <span class="row-list-meta">${escapeHtml(ticket?.ticket_number || step.ticket_number || 'Request')} · ${escapeHtml(ticket?.title || '')}</span>
      </span>
      <span class="row-list-end">${step.can_decide ? '<span class="badge badge-warning">Your decision</span>' : icon('chevron-right', { size: 14 })}</span>
    </a>`;
  }).join('')}</div>`;
}

function platformQueue(rows) {
  if (!rows.length) return emptyState({ iconName: 'building', title: 'No organisations yet' });
  return `<div class="table-wrap flush-top"><table class="table clickable">
    <thead><tr><th>Organisation</th><th>Status</th><th>Plan</th><th class="num">Users</th><th class="num">Tickets</th><th class="nowrap">Created</th></tr></thead>
    <tbody>${rows.map((org) => `
      <tr data-org-link="${escapeHtml(org.id)}" tabindex="0">
        <td><span class="org-cell"><span class="org-logo">${escapeHtml(initials(org.name))}</span><span><span class="cell-title">${escapeHtml(org.name)}</span><span class="cell-sub">${escapeHtml(org.industry || '')}</span></span></span></td>
        <td>${statusBadge(org.status === 'ACTIVE' ? 'RESOLVED' : org.status)}</td>
        <td class="text-sm">${escapeHtml(org.subscription?.plan_name || org.plan_id || '—')}</td>
        <td class="num">${formatNumber(org.users)}</td>
        <td class="num">${formatNumber(org.tickets)}</td>
        <td class="nowrap text-xs text-subtle">${escapeHtml(formatDate(org.created_at))}</td>
      </tr>`).join('')}</tbody></table></div>`;
}

export async function renderDashboard({ outlet }) {
  const user = currentUser();
  const org = currentOrg();
  const role = getActiveRole();
  const tz = org?.timezone || 'UTC';
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:260px;height:22px"></div><div class="stat-grid" style="margin-top:22px">${'<div class="skeleton skeleton-card" style="height:108px"></div>'.repeat(4)}</div></div>`;
  let data;
  try {
    data = await api.getDashboard();
  } catch (error) {
    outlet.innerHTML = `<div class="page">${errorState(error, { retry: 'reload-dashboard' })}</div>`;
    outlet.querySelector('[data-action="reload-dashboard"]')?.addEventListener('click', () => renderDashboard({ outlet }));
    return;
  }

  const isPlatform = data.role === 'PLATFORM_SUPER_ADMIN' && !data.support_access;
  const firstName = (user?.full_name || 'there').split(' ')[0];
  const created = data.series?.map((d) => d.created) || [];
  const greeting = data.greeting || 'Hello';

  const slaPct = data.sla?.compliance;
  const slaItems = Object.entries(data.status_counts || {}).map(([key, value]) => ({ label: statusLabel(key), value }));
  const statusTotal = Object.values(data.status_counts || {}).reduce((sum, value) => sum + value, 0);

  const quickActions = isPlatform ? `
      <a class="quick-action" href="#/platform/organisations"><span class="quick-action-icon">${icon('building', { size: 18 })}</span><span><strong>Review organisations</strong><span>Approve, suspend or inspect tenants</span></span>${icon('chevron-right', { size: 15 })}</a>
      <a class="quick-action" href="#/platform/subscriptions"><span class="quick-action-icon">${icon('credit-card', { size: 18 })}</span><span><strong>Subscription book</strong><span>Plans, seats and renewals</span></span>${icon('chevron-right', { size: 15 })}</a>
      <a class="quick-action" href="#/platform/health"><span class="quick-action-icon">${icon('activity', { size: 18 })}</span><span><strong>Platform health</strong><span>Jobs, storage and security signals</span></span>${icon('chevron-right', { size: 15 })}</a>` : `
      <a class="quick-action" href="#/tickets/new"><span class="quick-action-icon">${icon('plus', { size: 18 })}</span><span><strong>Raise a ticket</strong><span>Incident or service request</span></span>${icon('chevron-right', { size: 15 })}</a>
      <a class="quick-action" href="#/tickets?status=NEW,OPEN&sla=at_risk"><span class="quick-action-icon">${icon('alert-triangle', { size: 18 })}</span><span><strong>Review SLA risk</strong><span>Tickets approaching breach</span></span>${icon('chevron-right', { size: 15 })}</a>
      <a class="quick-action" href="#/knowledge"><span class="quick-action-icon">${icon('book', { size: 18 })}</span><span><strong>Knowledge base</strong><span>Answers before tickets</span></span>${icon('chevron-right', { size: 15 })}</a>`;

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: dashboardLabel(),
        title: `${greeting}, ${firstName}`,
        subtitle: isPlatform
          ? 'Tenant health, onboarding and commercial signals across the platform.'
          : `${formatDate(new Date(), { timeZone: tz, style: 'long' })} · ${org?.name || 'Workspace'}${data.support_access ? ' · read-only support session' : ''}`,
        actions: isPlatform
          ? '<a class="btn" href="#/platform/audit">Security log</a><a class="btn btn-primary" href="#/platform/organisations">Review tenants</a>'
          : '<a class="btn" href="#/analytics">View analytics</a><a class="btn btn-primary" href="#/tickets/new">New ticket</a>'
      })}

      ${(data.notices || []).map(noticeHtml).join('')}

      <div class="welcome-banner">
        <div class="welcome-copy">
          <p class="welcome-greeting">${icon('sparkle', { size: 14 })} ${escapeHtml(roleLabel(role))} workspace</p>
          <h2 class="welcome-title">${isPlatform ? 'Keep tenants healthy and onboarding moving.' : `${data.common?.open || 0} open ${data.common?.open === 1 ? 'ticket' : 'tickets'}, ${data.common?.unassigned || 0} waiting for an owner.`}</h2>
          <p class="welcome-sub">${isPlatform ? 'Use audited support access only when a tenant asks for help. Every minute is recorded.' : `${data.common?.atRisk || 0} at SLA risk · ${data.common?.breached || 0} breached · ${pendingApprovalsText(data)} `}</p>
        </div>
        <div class="welcome-actions">
          ${isPlatform ? '<a class="btn btn-primary" href="#/platform/organisations?status=PENDING">Review pending</a>' : `<a class="btn btn-primary" href="#/tickets">Open queue</a>`}
          <a class="btn btn-ghost" href="#/notifications">${icon('bell', { size: 15 })} Notifications ${store.get('notifications')?.filter((n) => !n.read_at).length || ''}</a>
        </div>
      </div>

      <div class="stat-grid cols-4" style="margin-top:16px">
        ${data.stats.map(statCard).join('')}
      </div>

      <div class="dash-grid" style="margin-top:16px">
        <section class="card col-8">
          <div class="card-header">
            <div><h2 class="card-title">${isPlatform ? 'Workspace onboarding' : 'Priority queue'}</h2><p class="card-subtitle">${isPlatform ? 'Recent tenants and their operational footprint' : 'Sorted by SLA risk, then oldest update'}</p></div>
            <a class="btn btn-sm btn-ghost" href="${isPlatform ? '#/platform/organisations' : '#/tickets'}">View all ${icon('arrow-right', { size: 14 })}</a>
          </div>
          ${isPlatform ? platformQueue(data.queue || []) : queueTable(data.queue || [], role)}
        </section>

        <aside class="card col-4">
          <div class="card-header"><div><h2 class="card-title">SLA performance</h2><p class="card-subtitle">${isPlatform ? 'Platform-wide signal' : 'Live compliance'}</p></div></div>
          <div class="card-body">
            ${slaPct == null ? `<div class="empty-state" style="padding:16px"><div class="empty-icon">${icon('clock', { size: 20 })}</div><p class="empty-desc">No resolved tickets yet — compliance appears after the first resolution.</p></div>` : `
              <div class="donut-wrap" style="grid-template-columns:1fr">
                <div class="donut" style="margin:0 auto">
                  <svg viewBox="0 0 42 42" role="img" aria-label="SLA compliance ${slaPct}%">
                    <circle cx="21" cy="21" r="15.9" fill="none" stroke="var(--grey-100)" stroke-width="5"></circle>
                    <circle cx="21" cy="21" r="15.9" fill="none" stroke="${slaPct >= 95 ? 'var(--success-600)' : slaPct >= 85 ? 'var(--warning-600)' : 'var(--danger-600)'}" stroke-width="5" stroke-dasharray="${slaPct} 100" stroke-dashoffset="25"></circle>
                  </svg>
                  <div class="donut-center"><span class="stat-value">${formatPercent(slaPct, 0)}</span><span class="text-xs text-subtle">compliance</span></div>
                </div>
              </div>
              <div class="sla-metric-grid" style="grid-template-columns:1fr 1fr;margin-top:16px">
                <div class="sla-metric"><span class="sla-metric-label">Resolved</span><span class="sla-metric-value">${formatNumber(data.sla.resolved)}</span><span class="sla-metric-sub">with SLA tracked</span></div>
                <div class="sla-metric"><span class="sla-metric-label">Breaches</span><span class="sla-metric-value" style="color:${data.sla.breaches ? 'var(--danger-600)' : 'var(--success-600)'}">${formatNumber(data.sla.breaches)}</span><span class="sla-metric-sub">currently overdue</span></div>
              </div>`}
          </div>
        </aside>
      </div>

      <div class="dash-grid" style="margin-top:16px">
        <section class="card col-8">
          <div class="card-header"><div><h2 class="card-title">Volume trend</h2><p class="card-subtitle">Created vs resolved · last 14 days</p></div>${icon('chart', { size: 16, className: 'text-subtle' })}</div>
          <div class="card-body">${lineChart(data.series || [])}</div>
        </section>
        <section class="card col-4">
          <div class="card-header"><div><h2 class="card-title">${isPlatform ? 'Tenant tickets by state' : 'Open tickets by state'}</h2><p class="card-subtitle">${formatNumber(statusTotal)} in view</p></div></div>
          <div class="card-body">${donutChart(slaItems, { totalLabel: 'Open' })}</div>
        </section>
      </div>

      <div class="dash-grid" style="margin-top:16px">
        <section class="card col-5">
          <div class="card-header"><div><h2 class="card-title">${isPlatform ? 'Recent registrations' : 'Pending approvals'}</h2><p class="card-subtitle">${isPlatform ? 'Awaiting platform review' : 'Your decisions and requests in review'}</p></div><a class="btn btn-sm btn-ghost" href="${isPlatform ? '#/platform/organisations?status=PENDING' : '#/approvals'}">Open</a></div>
          <div class="card-body" style="padding-top:8px">
            ${isPlatform
              ? ((data.recent || []).length ? `<div class="row-list">${data.recent.map((org) => `<a class="row-list-item" href="#/platform/organisations/${org.id}"><span class="row-list-main"><span class="row-list-title">${escapeHtml(org.name)}</span><span class="row-list-meta">${escapeHtml(org.industry || 'Organisation')} · ${escapeHtml(formatDate(org.created_at))}</span></span><span class="row-list-end">${icon('chevron-right', { size: 14 })}</span></a>`).join('')}</div>` : emptyState({ iconName: 'check-circle', title: 'No reviews waiting' }))
              : approvalMiniList(data.approvals || [])}
          </div>
        </section>
        <section class="card col-4">
          <div class="card-header"><div><h2 class="card-title">Team workload</h2><p class="card-subtitle">${isPlatform ? 'Operational snapshot' : 'Open and unassigned'}</p></div></div>
          <div class="card-body">
            ${(data.team_workload || []).length ? data.team_workload.map((team) => `
              <div class="meter-row">
                <div class="meter-label"><span>${escapeHtml(team.name)}</span><span class="meter-value">${team.open} open</span></div>
                <div class="meter-track"><div class="meter-fill" style="width:${Math.max(3, Math.min(100, (team.open / Math.max(1, ...(data.team_workload || []).map((t) => t.open))) * 100))}%;background:${team.breached ? 'var(--danger-600)' : 'var(--brand-600)'}"></div></div>
                <div class="text-xs text-subtle" style="margin-top:4px">${team.members} members · ${team.unassigned} unassigned${team.breached ? ` · ${team.breached} breached` : ''}</div>
              </div>`).join('') : emptyState({ iconName: 'users', title: 'No support teams yet', description: 'Set up teams to route work.', action: '<a class="btn btn-sm" href="#/admin/teams">Manage teams</a>' })}
          </div>
        </section>
        <section class="card col-3">
          <div class="card-header"><div><h2 class="card-title">Quick actions</h2></div></div>
          <div class="card-body" style="padding-top:8px">
            <div class="quick-actions" style="grid-template-columns:1fr">${quickActions}</div>
          </div>
        </section>
      </div>

      <section class="card" style="margin-top:16px">
        <div class="card-header"><div><h2 class="card-title">${isPlatform ? 'Platform health' : 'Suggested reading'}</h2><p class="card-subtitle">${isPlatform ? 'Service dependencies and scheduler status' : 'Knowledge that may resolve your issue faster'}</p></div><a class="btn btn-sm btn-ghost" href="${isPlatform ? '#/platform/health' : '#/knowledge'}">${isPlatform ? 'Full health' : 'Browse all'}</a></div>
        <div class="card-body">
          ${isPlatform
            ? `<div class="grid grid-3">${Object.entries(data.health || {}).filter(([key]) => key !== 'scheduler').map(([key, value]) => `<div class="health-row"><span class="status-dot ${value.status === 'operational' ? 'success' : 'warning'}"></span><span style="flex:1;text-transform:capitalize">${escapeHtml(key)}</span><span class="text-xs text-subtle">${escapeHtml(value.status || '')}</span></div>`).join('')}</div>`
            : ((data.articles || []).length ? `<div class="grid grid-4">${data.articles.map((article) => `<a class="kb-suggestion" href="#/knowledge/${article.id}"><span class="kb-suggestion-icon">${icon('book', { size: 17 })}</span><span><span class="kb-suggestion-title">${escapeHtml(article.title)}</span><span class="kb-suggestion-meta">${escapeHtml(article.category || 'Article')}</span></span></a>`).join('')}</div>` : emptyState({ iconName: 'book', title: 'No published articles', description: 'Knowledge suggestions appear once articles are published.', action: '<a class="btn btn-sm" href="#/knowledge">Open knowledge base</a>' }))}
        </div>
      </section>
    </div>`;

  outlet.querySelectorAll('[data-ticket-link]').forEach((row) => {
    const go = () => { window.location.hash = `#/tickets/${row.dataset.ticketLink}`; };
    row.addEventListener('click', go);
    row.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); go(); } });
  });
  outlet.querySelectorAll('[data-org-link]').forEach((row) => {
    row.addEventListener('click', () => { window.location.hash = `#/platform/organisations/${row.dataset.orgLink}`; });
  });
}

function pendingApprovalsText(data) {
  const count = data.approvals?.length || 0;
  if (!count) return 'no approvals pending';
  return `${count} approval${count === 1 ? '' : 's'} pending`;
}
