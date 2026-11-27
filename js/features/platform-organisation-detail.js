/**
 * Platform view of a single tenant: identity, people, activity and the history
 * of audited support access.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { navigate } from '../lib/router.js';
import { switchWorkspace } from '../services/session.js';
import {
  escapeHtml, pageHeader, emptyState, errorState, userCell, statusBadge,
  toast, openModal, confirmDialog, formError
} from '../components/ui.js';
import { formatCurrency, formatDate, formatDateTime, formatNumber, humanize, timeAgo } from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';

const STATUS_TONES = { ACTIVE: 'success', PENDING: 'warning', SUSPENDED: 'danger', REJECTED: 'neutral' };

export async function renderPlatformOrganisationDetail({ outlet, params }) {
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:300px;height:24px"></div><div class="skeleton skeleton-card" style="height:420px;margin-top:22px"></div></div>`;

  let data;
  try {
    data = await api.getOrganisationDetail(params.id);
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Platform', title: 'Organisation unavailable' })}${errorState(error)}<a class="btn" href="#/platform/organisations">${icon('arrow-left', { size: 14 })} All organisations</a></div>`;
    return;
  }

  const org = data.organisation;
  const subscription = data.subscription;
  const plan = data.plan;
  const departments = data.departments || [];
  const grants = data.grants || [];
  const activeGrant = grants.find((grant) => !grant.revoked_at && new Date(grant.expires_at).getTime() > Date.now());
  const departmentName = (id) => departments.find((dept) => dept.id === id)?.name || '—';
  const used = data.members?.length || 0;
  const seatPercent = subscription?.seats ? Math.round((used / subscription.seats) * 100) : 0;

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Platform · Tenant',
        title: org.name,
        subtitle: `${org.industry || 'No industry'} · ${org.slug || org.id} · created ${formatDate(org.created_at)}`,
        actions: `<a class="btn" href="#/platform/organisations">${icon('arrow-left', { size: 14 })} All organisations</a>
          ${org.status === 'PENDING' ? `<button class="btn btn-primary" type="button" data-action="review">${icon('check', { size: 14 })} Review registration</button>` : ''}
          ${org.status === 'ACTIVE' ? (activeGrant
            ? `<button class="btn" type="button" data-action="enter">${icon('log-in', { size: 14 })} Enter support session</button>`
            : `<button class="btn" type="button" data-action="support">${icon('key', { size: 14 })} Support access</button>`) : ''}
          ${org.status === 'ACTIVE' ? `<button class="btn btn-danger" type="button" data-action="suspend">${icon('pause', { size: 14 })} Suspend</button>` : ''}
          ${org.status === 'SUSPENDED' ? `<button class="btn btn-success" type="button" data-action="reactivate">${icon('play', { size: 14 })} Reactivate</button>` : ''}`
      })}

      ${org.status === 'SUSPENDED' ? `<div class="alert alert-danger" style="margin-bottom:16px"><div><p class="alert-title">Workspace suspended</p><p class="alert-desc">${escapeHtml(org.suspension_reason || 'No reason recorded.')} · ${escapeHtml(formatDate(org.suspended_at || org.updated_at))}</p></div></div>` : ''}
      ${org.status === 'PENDING' ? `<div class="alert alert-warning" style="margin-bottom:16px"><div><p class="alert-title">Awaiting onboarding review</p><p class="alert-desc">The organisation cannot make changes until a platform administrator approves it.</p></div></div>` : ''}

      <div class="stat-grid" style="margin-bottom:16px">
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Members</span><span class="stat-icon brand">${icon('users', { size: 16 })}</span></div><div class="stat-value">${formatNumber(used)}</div><div class="stat-meta">${subscription?.seats ? `${seatPercent}% of ${subscription.seats} seats` : 'No seat limit'}</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Open tickets</span><span class="stat-icon info">${icon('ticket', { size: 16 })}</span></div><div class="stat-value">${formatNumber(data.tickets?.open || 0)}</div><div class="stat-meta">${formatNumber(data.tickets?.total || 0)} lifetime</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Departments</span><span class="stat-icon violet">${icon('building', { size: 16 })}</span></div><div class="stat-value">${formatNumber(departments.length)}</div><div class="stat-meta">Reporting groups</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Attachment storage</span><span class="stat-icon success">${icon('database', { size: 16 })}</span></div><div class="stat-value">${formatNumber(data.usage?.storage_mb || 0)} MB</div><div class="stat-meta">Private buckets, signed URLs</div></article>
      </div>

      <div class="dash-grid">
        <section class="card col-8">
          <div class="card-header"><div><h2 class="card-title">People</h2><p class="card-subtitle">Memberships and roles in this tenant</p></div><span class="badge badge-neutral">${used} member${used === 1 ? '' : 's'}</span></div>
          <div class="table-wrap flush-top">
            <table class="table">
              <thead><tr><th>Person</th><th>Role</th><th>Department</th><th>Status</th><th>Last sign-in</th></tr></thead>
              <tbody>
                ${data.members?.length ? data.members.map((member) => `
                  <tr>
                    <td>${userCell(member.profile, member.job_title || member.email)}</td>
                    <td class="text-sm">${(member.roles || []).map((role) => `<span class="badge badge-neutral" style="margin-right:4px">${escapeHtml(humanize(role))}</span>`).join('') || '—'}</td>
                    <td class="text-sm">${escapeHtml(departmentName(member.department_id))}</td>
                    <td><span class="badge badge-${member.status === 'ACTIVE' ? 'success' : member.status === 'INVITED' ? 'warning' : 'neutral'}">${escapeHtml(humanize(member.status))}</span></td>
                    <td class="text-xs text-subtle">${member.last_login_at ? escapeHtml(timeAgo(member.last_login_at)) : 'Never'}</td>
                  </tr>`).join('') : `<tr><td colspan="5">${emptyState({ iconName: 'users', title: 'No members', description: 'This tenant has no memberships yet.' })}</td></tr>`}
              </tbody>
            </table>
          </div>
        </section>

        <aside class="col-4">
          <section class="card">
            <div class="card-header"><div><h2 class="card-title">Contract</h2><p class="card-subtitle">${escapeHtml(plan?.name || 'No plan')}</p></div><span class="badge badge-${STATUS_TONES[org.status] || 'neutral'}">${escapeHtml(humanize(org.status))}</span></div>
            <div class="card-body" style="padding-top:4px">
              <div class="info-row"><span class="info-label">Subscription</span><span class="info-value">${escapeHtml(humanize(subscription?.status || 'NONE'))}</span></div>
              <div class="info-row"><span class="info-label">Seats</span><span class="info-value">${formatNumber(used)} / ${formatNumber(subscription?.seats || 0)}</span></div>
              <div class="info-row"><span class="info-label">MRR</span><span class="info-value">${plan ? escapeHtml(formatCurrency(plan.price_monthly)) : '—'}</span></div>
              <div class="info-row"><span class="info-label">Period end</span><span class="info-value">${subscription?.current_period_end ? escapeHtml(formatDate(subscription.current_period_end)) : '—'}</span></div>
              <div class="info-row"><span class="info-label">Support email</span><span class="info-value">${escapeHtml(org.support_email || '—')}</span></div>
              <div class="info-row"><span class="info-label">Timezone</span><span class="info-value">${escapeHtml(org.timezone || 'UTC')}</span></div>
              <a class="btn btn-sm" href="#/platform/subscriptions" style="margin-top:12px;width:100%;justify-content:center">${icon('credit-card', { size: 14 })} Manage subscription</a>
            </div>
          </section>

          <section class="card" style="margin-top:12px">
            <div class="card-header"><div><h2 class="card-title">Recent tickets</h2><p class="card-subtitle">Latest activity in the tenant</p></div></div>
            <div class="card-body" style="padding-top:0">
              ${data.tickets?.recent?.length ? `<div class="row-list">${data.tickets.recent.map((ticket) => `
                <div class="row-list-item" style="cursor:default">
                  <span class="row-list-main">
                    <span class="row-list-title">${escapeHtml(ticket.title)}</span>
                    <span class="row-list-meta mono">${escapeHtml(ticket.ticket_number || ticket.id)} · ${escapeHtml(timeAgo(ticket.created_at))}</span>
                  </span>
                  <span class="row-list-end">${statusBadge(ticket.status)}</span>
                </div>`).join('')}</div>` : '<p class="text-sm text-subtle" style="padding:10px 0">No tickets raised yet.</p>'}
            </div>
          </section>
        </aside>

        <section class="card col-6">
          <div class="card-header"><div><h2 class="card-title">Audit trail</h2><p class="card-subtitle">Most recent privileged events</p></div><a class="btn btn-sm" href="#/platform/audit">Open audit</a></div>
          <div class="card-body" style="padding-top:0">
            ${data.audit?.length ? `<div class="timeline">${data.audit.map((entry) => `
              <div class="timeline-item">
                <span class="timeline-dot"></span>
                <div class="timeline-main">
                  <p class="timeline-title">${escapeHtml(humanize(entry.action))}</p>
                  <p class="timeline-meta">${escapeHtml(entry.actor?.full_name || 'System')} · ${escapeHtml(timeAgo(entry.created_at))}</p>
                </div>
              </div>`).join('')}</div>` : emptyState({ iconName: 'shield', title: 'No audit events', description: 'Privileged actions will appear here.' })}
          </div>
        </section>

        <section class="card col-6">
          <div class="card-header"><div><h2 class="card-title">Support access history</h2><p class="card-subtitle">Grants are read-only and expire automatically</p></div></div>
          <div class="card-body" style="padding-top:0">
            ${grants.length ? `<div class="row-list">${grants.map((grant) => {
              const active = !grant.revoked_at && new Date(grant.expires_at).getTime() > Date.now();
              return `<div class="row-list-item" style="cursor:default">
                <span class="row-list-main">
                  <span class="row-list-title">${escapeHtml(grant.user?.full_name || 'Platform administrator')} <span class="badge badge-${active ? 'warning' : 'neutral'}" style="font-size:9px">${active ? 'Active' : grant.revoked_at ? 'Revoked' : 'Expired'}</span></span>
                  <span class="row-list-meta">${escapeHtml(grant.reason)}</span>
                  <span class="row-list-meta">${escapeHtml(formatDateTime(grant.granted_at))} · expires ${escapeHtml(timeAgo(grant.expires_at))}</span>
                </span>
                ${active ? `<button class="btn btn-sm btn-ghost danger" type="button" data-revoke="${escapeHtml(grant.id)}">Revoke</button>` : ''}
              </div>`;
            }).join('')}</div>` : emptyState({ iconName: 'key', title: 'No support access', description: 'Support grants create an explicit, audited record here.' })}
          </div>
        </section>
      </div>
    </div>`;

  outlet.querySelector('[data-action="review"]')?.addEventListener('click', () => reviewModal());
  outlet.querySelector('[data-action="support"]')?.addEventListener('click', () => supportModal());
  outlet.querySelector('[data-action="enter"]')?.addEventListener('click', async () => {
    if (!activeGrant) { toast('The support grant has expired. Request a new one.', { type: 'error' }); return; }
    try {
      await switchWorkspace(`PLATFORM_SUPER_ADMIN:${org.id}`);
      navigate('/dashboard');
      toast('Support session started in read-only mode.', { type: 'info' });
    } catch (error) { toast(error.message || 'Could not enter the support session.', { type: 'error' }); }
  });
  outlet.querySelector('[data-action="suspend"]')?.addEventListener('click', () => suspendModal());
  outlet.querySelector('[data-action="reactivate"]')?.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Reactivate organisation?',
      message: `${org.name} will regain access immediately and its subscription will return to active.`,
      confirmLabel: 'Reactivate',
      tone: 'primary',
      onConfirm: async () => { await api.reactivateOrganisation(org.id); }
    });
    if (confirmed) { toast('Organisation reactivated.'); renderPlatformOrganisationDetail({ outlet, params }); }
  });
  outlet.querySelectorAll('[data-revoke]').forEach((button) => button.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Revoke support access?',
      message: 'The administrator loses access to this tenant immediately. Existing audit records are kept.',
      confirmLabel: 'Revoke access',
      onConfirm: async () => { await api.revokeSupportAccess(button.dataset.revoke); }
    });
    if (confirmed) { toast('Support access revoked.'); renderPlatformOrganisationDetail({ outlet, params }); }
  }));

  async function reviewModal() {
    let plans = [];
    try { plans = await api.listPlans(); } catch { plans = []; }
    openModal({
      title: `Review ${org.name}`,
      description: 'Approving activates the workspace and creates a baseline support structure.',
      size: 'wide',
      body: `
        <form id="detail-review-form">
          <div class="form-grid">
            <div class="field"><label class="field-label" for="detail-decision">Decision</label><select class="select" id="detail-decision" name="decision"><option value="APPROVED">Approve and activate</option><option value="REJECTED">Reject registration</option></select></div>
            <div class="field"><label class="field-label" for="detail-plan">Plan on approval</label><select class="select" id="detail-plan" name="plan_id">${plans.map((row) => `<option value="${escapeHtml(row.id)}" ${org.plan_id === row.id ? 'selected' : ''}>${escapeHtml(row.name)} — ${escapeHtml(formatCurrency(row.price_monthly))}/mo</option>`).join('')}</select></div>
            <div class="field span-2"><label class="field-label" for="detail-reason">Reason</label><textarea class="textarea" id="detail-reason" name="reason" rows="3" placeholder="Required when rejecting. Stored in the audit log."></textarea></div>
          </div>
          <div id="detail-review-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="detail-review-form" type="submit">Record decision</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#detail-review-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(event.target);
          if (values.decision === 'REJECTED' && values.reason.trim().length < 5) {
            node.querySelector('#detail-review-error').innerHTML = formError({ message: 'Add a reason for rejecting the registration.' });
            return;
          }
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Recording…');
          try {
            await api.decideOrganisation(org.id, { decision: values.decision, reason: values.reason.trim(), plan_id: values.plan_id });
            close();
            toast(values.decision === 'APPROVED' ? 'Organisation approved.' : 'Registration rejected.');
            renderPlatformOrganisationDetail({ outlet, params });
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#detail-review-error').innerHTML = formError(error);
          }
        });
      }
    });
  }

  function suspendModal() {
    openModal({
      title: `Suspend ${org.name}`,
      description: 'Members keep read-only access. Data is preserved until reactivation.',
      body: `
        <form id="detail-suspend-form">
          <div class="field"><label class="field-label" for="detail-suspend-reason">Reason <span class="required">*</span></label><textarea class="textarea" id="detail-suspend-reason" name="reason" rows="3" data-autofocus placeholder="e.g. Non-payment after repeated reminders."></textarea></div>
          <div id="detail-suspend-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-danger" data-submit form="detail-suspend-form" type="submit">Suspend organisation</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#detail-suspend-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const reason = event.target.elements.reason.value.trim();
          if (reason.length < 5) {
            node.querySelector('#detail-suspend-error').innerHTML = formError({ message: 'Record a reason for the suspension.' });
            return;
          }
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Suspending…');
          try {
            await api.suspendOrganisation(org.id, { reason });
            close();
            toast('Organisation suspended.');
            renderPlatformOrganisationDetail({ outlet, params });
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#detail-suspend-error').innerHTML = formError(error);
          }
        });
      }
    });
  }

  function supportModal() {
    openModal({
      title: `Support access · ${org.name}`,
      description: 'Read-only and time-limited. The tenant is notified and every access is audited.',
      body: `
        <form id="detail-support-form">
          <div class="alert alert-warning" style="margin-bottom:14px"><div><p class="alert-title">Read-only authorisation</p><p class="alert-desc">You cannot edit data, change settings or impersonate users. The grant expires automatically.</p></div></div>
          <div class="form-grid">
            <div class="field span-2"><label class="field-label" for="detail-support-reason">Reason <span class="required">*</span></label><textarea class="textarea" id="detail-support-reason" name="reason" rows="3" data-autofocus placeholder="Reference the support case and what you need to inspect."></textarea></div>
            <div class="field"><label class="field-label" for="detail-support-minutes">Duration</label><select class="select" id="detail-support-minutes" name="minutes">${[30, 60, 120, 240].map((minutes) => `<option value="${minutes}" ${minutes === 60 ? 'selected' : ''}>${minutes} minutes</option>`).join('')}</select></div>
          </div>
          <div id="detail-support-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="detail-support-form" type="submit">Grant and enter</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#detail-support-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(event.target);
          if (values.reason.trim().length < 10) {
            node.querySelector('#detail-support-error').innerHTML = formError({ message: 'Describe why you need tenant access (at least 10 characters).' });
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
            node.querySelector('#detail-support-error').innerHTML = formError(error);
          }
        });
      }
    });
  }
}
