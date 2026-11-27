/**
 * Tenant directory for platform administrators: onboarding review, lifecycle
 * actions and audited, time-limited support access.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { navigate } from '../lib/router.js';
import { switchWorkspace } from '../services/session.js';
import {
  escapeHtml, pageHeader, emptyTable, pagination, errorState, toast,
  openModal, confirmDialog, formError
} from '../components/ui.js';
import { formatCurrency, formatDate, formatNumber, humanize, timeAgo } from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';

const STATUS_TONES = { ACTIVE: 'success', PENDING: 'warning', SUSPENDED: 'danger', REJECTED: 'neutral' };

export async function renderPlatformOrganisations({ outlet, query = {} }) {
  const filters = {
    q: query.q || '',
    status: query.status || 'ALL',
    plan: query.plan || 'ALL',
    page: Number(query.page) || 1
  };
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:260px;height:22px"></div><div class="skeleton skeleton-card" style="height:520px;margin-top:22px"></div></div>`;

  let result;
  try {
    result = await api.listOrganisations({ ...filters, pageSize: 15 });
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Platform', title: 'Organisations' })}${errorState(error, { retry: 'retry-orgs' })}</div>`;
    outlet.querySelector('[data-action="retry-orgs"]')?.addEventListener('click', () => renderPlatformOrganisations({ outlet, query }));
    return;
  }

  const counts = result.counts || {};

  function apply(patch = {}) {
    const next = { ...filters, ...patch };
    const params = {};
    if (next.q) params.q = next.q;
    if (next.status !== 'ALL') params.status = next.status;
    if (next.plan !== 'ALL') params.plan = next.plan;
    if (next.page > 1) params.page = next.page;
    navigate('/platform/organisations', { query: params });
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Platform',
        title: 'Organisations',
        subtitle: 'Tenant lifecycle, ownership and plan allocation. Support access is explicit, time-limited and audited.'
      })}

      <div class="stat-grid" style="margin-bottom:16px">
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Total tenants</span><span class="stat-icon brand">${icon('building', { size: 16 })}</span></div><div class="stat-value">${formatNumber(counts.all || 0)}</div><div class="stat-meta">${formatNumber(counts.active || 0)} active</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Awaiting review</span><span class="stat-icon warning">${icon('clock', { size: 16 })}</span></div><div class="stat-value">${formatNumber(counts.pending || 0)}</div><div class="stat-meta">Onboarding decisions</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Monthly recurring</span><span class="stat-icon success">${icon('credit-card', { size: 16 })}</span></div><div class="stat-value">${escapeHtml(formatCurrency(counts.mrr || 0))}</div><div class="stat-meta">Across active and trial tenants</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Suspended</span><span class="stat-icon danger">${icon('shield-alert', { size: 16 })}</span></div><div class="stat-value">${formatNumber(counts.suspended || 0)}</div><div class="stat-meta">Changes disabled</div></article>
      </div>

      <form class="filter-bar" id="org-filters">
        <div class="filter-search">${icon('search', { size: 15 })}<input class="input" type="search" name="q" value="${escapeHtml(filters.q)}" placeholder="Search name, slug, industry or email…" aria-label="Search organisations"></div>
        <select class="select filter-select" name="status" aria-label="Status">
          ${['ALL', 'PENDING', 'ACTIVE', 'SUSPENDED', 'REJECTED'].map((status) => `<option value="${status}" ${filters.status === status ? 'selected' : ''}>${status === 'ALL' ? 'All statuses' : escapeHtml(humanize(status))}</option>`).join('')}
        </select>
        <select class="select filter-select" name="plan" aria-label="Plan">
          <option value="ALL">All plans</option>
          ${(result.plans || []).map((plan) => `<option value="${escapeHtml(plan.id)}" ${filters.plan === plan.id ? 'selected' : ''}>${escapeHtml(plan.name)}</option>`).join('')}
        </select>
        <button class="btn" type="submit">Apply</button>
        <button class="btn btn-ghost" type="reset" data-action="clear-filters">Clear</button>
      </form>

      <div class="card" style="margin-top:12px">
        <div class="table-wrap flush-top">
          <table class="table">
            <thead><tr><th>Organisation</th><th>Plan</th><th class="num">Members</th><th class="num">Open</th><th class="num">MRR</th><th>Status</th><th>Created</th><th class="nowrap"></th></tr></thead>
            <tbody>
              ${result.items.length ? result.items.map((org) => `
                <tr>
                  <td>
                    <a class="org-cell" href="#/platform/organisations/${escapeHtml(org.id)}">
                      <span class="org-logo">${escapeHtml(initialsOf(org.name))}</span>
                      <span><span class="cell-title">${escapeHtml(org.name)}</span><span class="cell-sub">${escapeHtml(org.industry || org.slug || '')}</span></span>
                    </a>
                  </td>
                  <td class="text-sm">${escapeHtml(org.plan?.name || '—')}${org.seat_usage != null ? `<span class="cell-sub">${org.seat_usage}% seats used</span>` : ''}</td>
                  <td class="num">${formatNumber(org.member_count || 0)}</td>
                  <td class="num">${formatNumber(org.open_tickets || 0)}</td>
                  <td class="num">${escapeHtml(formatCurrency(org.mrr || 0))}</td>
                  <td><span class="badge badge-${STATUS_TONES[org.status] || 'neutral'}">${escapeHtml(humanize(org.status))}</span></td>
                  <td class="text-xs text-subtle">${escapeHtml(formatDate(org.created_at))}</td>
                  <td class="nowrap">
                    ${org.status === 'PENDING' ? `<button class="btn btn-sm btn-primary" type="button" data-review="${escapeHtml(org.id)}">Review</button>` : ''}
                    ${org.status === 'ACTIVE' ? (org.support_grant
                      ? `<button class="btn btn-sm" type="button" data-enter="${escapeHtml(org.id)}" title="Enter the tenant in a read-only support session">${icon('log-in', { size: 13 })} Enter</button>`
                      : `<button class="btn btn-sm" type="button" data-support="${escapeHtml(org.id)}" title="Request audited support access">${icon('key', { size: 13 })} Support</button>`) : ''}
                    ${org.status === 'SUSPENDED' ? `<button class="btn btn-sm" type="button" data-reactivate="${escapeHtml(org.id)}" title="Reactivate tenant">${icon('play', { size: 13 })} Reactivate</button>` : ''}
                    ${org.status === 'ACTIVE' ? `<button class="btn btn-sm btn-ghost danger" type="button" data-suspend="${escapeHtml(org.id)}" title="Suspend tenant">${icon('pause', { size: 13 })}</button>` : ''}
                  </td>
                </tr>`).join('') : emptyTable(8, 'No organisations match', 'Adjust the filters or search for a different tenant.', '<button class="btn" type="button" data-action="clear-filters">Clear filters</button>')}
            </tbody>
          </table>
        </div>
        <div class="card-body" style="padding:10px 14px;border-top:1px solid var(--border)">${pagination(result, 'org-page')}</div>
      </div>
    </div>`;

  outlet.querySelector('#org-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    const values = formValues(event.target);
    apply({ q: values.q.trim(), status: values.status, plan: values.plan, page: 1 });
  });
  outlet.querySelector('[data-action="clear-filters"]').addEventListener('click', () => navigate('/platform/organisations'));
  outlet.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => apply({ page: Number(button.dataset.page) })));

  outlet.querySelectorAll('[data-review]').forEach((button) => button.addEventListener('click', () => {
    reviewModal(result.items.find((org) => org.id === button.dataset.review), result.plans || []);
  }));
  outlet.querySelectorAll('[data-support]').forEach((button) => button.addEventListener('click', () => {
    supportModal(result.items.find((org) => org.id === button.dataset.support));
  }));
  outlet.querySelectorAll('[data-enter]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await switchWorkspace(`PLATFORM_SUPER_ADMIN:${button.dataset.enter}`);
      navigate('/dashboard');
      toast('Support session started in read-only mode.', { type: 'info' });
    } catch (error) {
      toast(error.message || 'Could not enter the support session.', { type: 'error' });
      button.disabled = false;
    }
  }));
  outlet.querySelectorAll('[data-suspend]').forEach((button) => button.addEventListener('click', () => {
    suspendModal(result.items.find((org) => org.id === button.dataset.suspend));
  }));
  outlet.querySelectorAll('[data-reactivate]').forEach((button) => button.addEventListener('click', async () => {
    const org = result.items.find((row) => row.id === button.dataset.reactivate);
    const confirmed = await confirmDialog({
      title: 'Reactivate organisation?',
      message: `${org?.name} will regain access immediately and its subscription will return to active.`,
      confirmLabel: 'Reactivate',
      tone: 'primary',
      onConfirm: async () => { await api.reactivateOrganisation(org.id); }
    });
    if (confirmed) { toast('Organisation reactivated.'); apply({}); }
  }));

  function reviewModal(org, plans) {
    if (!org) return;
    openModal({
      title: `Review ${org.name}`,
      description: `${org.industry || 'No industry'} · registered ${formatDate(org.created_at)} · ${org.member_count || 0} member${org.member_count === 1 ? '' : 's'}`,
      size: 'wide',
      body: `
        <form id="review-form">
          <div class="form-grid">
            <div class="field"><label class="field-label" for="review-decision">Decision</label>
              <select class="select" id="review-decision" name="decision"><option value="APPROVED">Approve and activate</option><option value="REJECTED">Reject registration</option></select>
            </div>
            <div class="field"><label class="field-label" for="review-plan">Plan on approval</label>
              <select class="select" id="review-plan" name="plan_id">${plans.map((plan) => `<option value="${escapeHtml(plan.id)}" ${org.plan_id === plan.id ? 'selected' : ''}>${escapeHtml(plan.name)} — ${escapeHtml(formatCurrency(plan.price_monthly))}/mo</option>`).join('')}</select>
            </div>
            <div class="field span-2"><label class="field-label" for="review-reason">Reason <span class="text-subtle" data-reason-hint>(required when rejecting)</span></label><textarea class="textarea" id="review-reason" name="reason" rows="3" placeholder="Recorded in the audit log and sent to the organisation admin."></textarea></div>
          </div>
          <div class="alert alert-info"><div><p class="alert-title">What happens next</p><p class="alert-desc">Approving activates the workspace, creates a baseline department, team and category, and notifies the organisation admin. Rejecting cancels the subscription.</p></div></div>
          <div id="review-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="review-form" type="submit">Record decision</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#review-decision').addEventListener('change', (event) => {
          node.querySelector('[data-reason-hint]').textContent = event.target.value === 'REJECTED' ? '(required)' : '(optional)';
        });
        node.querySelector('#review-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(event.target);
          if (values.decision === 'REJECTED' && values.reason.trim().length < 5) {
            node.querySelector('#review-error').innerHTML = formError({ message: 'Add a reason so the organisation understands the decision.' });
            return;
          }
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Recording…');
          try {
            await api.decideOrganisation(org.id, { decision: values.decision, reason: values.reason.trim(), plan_id: values.plan_id });
            close();
            toast(values.decision === 'APPROVED' ? 'Organisation approved.' : 'Registration rejected.');
            apply({});
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#review-error').innerHTML = formError(error);
          }
        });
      }
    });
  }

  function suspendModal(org) {
    if (!org) return;
    openModal({
      title: `Suspend ${org.name}`,
      description: 'The workspace becomes read-only for its members. Data is preserved.',
      body: `
        <form id="suspend-form">
          <div class="field"><label class="field-label" for="suspend-reason">Reason <span class="required">*</span></label><textarea class="textarea" id="suspend-reason" name="reason" rows="3" data-autofocus placeholder="e.g. Non-payment after repeated reminders."></textarea><p class="field-hint">Recorded in the audit log and sent to the organisation admin.</p></div>
          <div id="suspend-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-danger" data-submit form="suspend-form" type="submit">Suspend organisation</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#suspend-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const reason = event.target.elements.reason.value.trim();
          if (reason.length < 5) {
            node.querySelector('#suspend-error').innerHTML = formError({ message: 'Record a reason for the suspension.' });
            return;
          }
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Suspending…');
          try {
            await api.suspendOrganisation(org.id, { reason });
            close();
            toast('Organisation suspended.');
            apply({});
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#suspend-error').innerHTML = formError(error);
          }
        });
      }
    });
  }

  function supportModal(org) {
    if (!org) return;
    openModal({
      title: `Support access · ${org.name}`,
      description: 'Read-only, time-limited and visible to the tenant. Every access is written to the audit log.',
      body: `
        <form id="support-form">
          <div class="alert alert-warning" style="margin-bottom:14px"><div><p class="alert-title">Explicit authorisation required</p><p class="alert-desc">You cannot edit data, change settings or impersonate users. The grant expires automatically and can be revoked at any time.</p></div></div>
          <div class="form-grid">
            <div class="field span-2"><label class="field-label" for="support-reason">Why do you need access? <span class="required">*</span></label><textarea class="textarea" id="support-reason" name="reason" rows="3" data-autofocus placeholder="Reference the support case and what you need to inspect."></textarea></div>
            <div class="field"><label class="field-label" for="support-minutes">Duration</label><select class="select" id="support-minutes" name="minutes">${[30, 60, 120, 240].map((minutes) => `<option value="${minutes}" ${minutes === 60 ? 'selected' : ''}>${minutes} minutes</option>`).join('')}</select></div>
          </div>
          <div id="support-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="support-form" type="submit">Grant and enter</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#support-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(event.target);
          if (values.reason.trim().length < 10) {
            node.querySelector('#support-error').innerHTML = formError({ message: 'Describe why you need tenant access (at least 10 characters).' });
            return;
          }
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Granting…');
          try {
            const grant = await api.requestSupportAccess(org.id, { reason: values.reason.trim(), minutes: Number(values.minutes) });
            await switchWorkspace(grant.workspace_key || `PLATFORM_SUPER_ADMIN:${org.id}`);
            close();
            navigate('/dashboard');
            toast('Support access granted. Session is read-only and audited.', { type: 'info' });
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#support-error').innerHTML = formError(error);
          }
        });
      }
    });
  }
}

function initialsOf(name) {
  return String(name || '?').split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
}
