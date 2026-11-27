/**
 * Immutable audit trail. Tenant administrators see their organisation; platform
 * administrators can review every tenant security event.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { navigate } from '../lib/router.js';
import { currentOrg, getActiveRole } from '../lib/store.js';
import {
  escapeHtml, userCell, pageHeader, emptyTable, pagination, errorState, toast
} from '../components/ui.js';
import { formatDateTime, downloadFile, humanize, timeAgo } from '../lib/format.js';
import { formValues } from '../lib/dom.js';

const ACTION_TONES = {
  LOGIN_FAILED: 'danger', LOGIN_SUCCEEDED: 'success', ROLE_ASSIGNED: 'warning',
  SLA_POLICY_CREATED: 'info', SLA_POLICY_UPDATED: 'info', ORG_APPROVED: 'success',
  ORGANISATION_APPROVED: 'success', ORGANISATION_REJECTED: 'danger', ORGANISATION_SUSPENDED: 'danger',
  SUPPORT_ACCESS_GRANTED: 'warning', SUPPORT_ACCESS_REVOKED: 'neutral', AUDIT_EXPORTED: 'violet',
  SECURITY_EVENT: 'danger'
};

export async function renderAudit({ outlet, query = {} }) {
  const platform = getActiveRole() === 'PLATFORM_SUPER_ADMIN' && window.location.hash.replace(/^#/, '').startsWith('/platform/audit');
  const tz = currentOrg()?.timezone;
  const filters = {
    q: query.q || '',
    action: query.action || '',
    from: query.from || '',
    to: query.to || '',
    page: Number(query.page) || 1
  };

  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:240px;height:22px"></div><div class="skeleton skeleton-card" style="height:480px;margin-top:22px"></div></div>`;

  let result;
  try {
    result = platform
      ? await api.getPlatformAudit({ ...filters, pageSize: 30 })
      : await api.listAudit({ ...filters, pageSize: 25 });
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: platform ? 'Platform security' : 'Governance', title: 'Audit log' })}${errorState(error, { retry: 'retry-audit' })}</div>`;
    outlet.querySelector('[data-action="retry-audit"]')?.addEventListener('click', () => renderAudit({ outlet, query }));
    return;
  }

  function apply(patch = {}) {
    const next = { ...filters, ...patch };
    const params = {};
    for (const key of ['q', 'action', 'from', 'to']) if (next[key]) params[key] = next[key];
    if (next.page > 1) params.page = next.page;
    navigate(platform ? '/platform/audit' : '/audit', { query: params });
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: platform ? 'Platform security' : 'Governance',
        title: platform ? 'Security & audit' : 'Audit log',
        subtitle: platform
          ? 'Cross-tenant security events, administrator actions and support-access records. Entries are append-only.'
          : 'Every privileged action in your organisation. Entries are append-only and cannot be edited from the application.',
        actions: `<button class="btn" type="button" data-action="export">${icon('download', { size: 15 })} Export CSV</button>`
      })}

      <div class="alert alert-info" style="margin-bottom:16px">
        <div>
          <p class="alert-title">Tamper-evident history</p>
          <p class="alert-desc">Audit rows are written by database triggers and RPCs. Tenant isolation is enforced by row-level security, so this view only contains records you are authorised to read.</p>
        </div>
      </div>

      <form class="filter-bar" id="audit-filters">
        <div class="filter-search">
          ${icon('search', { size: 15 })}
          <input class="input" type="search" name="q" value="${escapeHtml(filters.q)}" placeholder="Search actor, target or details…" aria-label="Search audit events">
        </div>
        <select class="select filter-select" name="action" aria-label="Action">
          <option value="">All actions</option>
          ${(result.actions || []).map((action) => `<option value="${escapeHtml(action)}" ${filters.action === action ? 'selected' : ''}>${escapeHtml(humanize(action))}</option>`).join('')}
        </select>
        <label class="filter-date">From <input class="input" type="date" name="from" value="${escapeHtml(filters.from)}"></label>
        <label class="filter-date">To <input class="input" type="date" name="to" value="${escapeHtml(filters.to)}"></label>
        <button class="btn" type="submit">Apply</button>
        <button class="btn btn-ghost" type="reset" data-action="clear-filters">Clear</button>
      </form>

      <div class="card" style="margin-top:12px">
        <div class="table-wrap flush-top">
          <table class="table">
            <thead><tr><th class="nowrap">When</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
            <tbody>
              ${result.items.length ? result.items.map((entry) => `
                <tr>
                  <td class="nowrap"><span class="text-sm">${escapeHtml(formatDateTime(entry.created_at, { timeZone: tz }))}</span><span class="cell-sub">${escapeHtml(timeAgo(entry.created_at))}</span></td>
                  <td>${entry.actor ? userCell(entry.actor) : '<span class="text-subtle">System</span>'}</td>
                  <td><span class="badge badge-${ACTION_TONES[entry.action] || 'neutral'}">${escapeHtml(humanize(entry.action))}</span></td>
                  <td class="text-sm"><span class="mono text-xs">${escapeHtml(entry.target_type || '—')}</span>${entry.target_id ? `<span class="cell-sub mono">${escapeHtml(entry.target_id)}</span>` : ''}</td>
                  <td class="text-xs text-subtle" style="max-width:340px"><span class="audit-details">${escapeHtml(formatMetadata(entry.metadata))}</span></td>
                </tr>`).join('') : emptyTable(5, 'No audit events match', filters.q || filters.action || filters.from || filters.to ? 'Adjust the filters to widen the search.' : 'Events are recorded as people use the workspace.')}
            </tbody>
          </table>
        </div>
        <div class="card-body" style="padding:10px 14px;border-top:1px solid var(--border)">${pagination(result, 'audit-page')}</div>
      </div>
    </div>`;

  outlet.querySelector('#audit-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    const values = formValues(event.target);
    apply({ q: values.q.trim(), action: values.action, from: values.from, to: values.to, page: 1 });
  });
  outlet.querySelector('[data-action="clear-filters"]').addEventListener('click', () => navigate(platform ? '/platform/audit' : '/audit'));
  outlet.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => apply({ page: Number(button.dataset.page) })));
  outlet.querySelector('[data-action="export"]').addEventListener('click', async () => {
    try {
      const csv = await api.exportAudit({ from: filters.from || undefined, to: filters.to || undefined });
      downloadFile(`nexusops-audit-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv;charset=utf-8');
      toast('Audit export generated. The export itself is recorded.');
    } catch (error) {
      toast(error.message || 'Audit export is not available for this role.', { type: 'error' });
    }
  });
}

function formatMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object') return '—';
  return Object.entries(metadata)
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([key, value]) => `${humanize(key)}: ${typeof value === 'object' ? JSON.stringify(value) : value}`)
    .join(' · ') || '—';
}
