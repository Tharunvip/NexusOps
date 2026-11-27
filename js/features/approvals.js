/**
 * Approval inbox for service requests.
 *
 * Employees see the progress of their own requests; managers see the steps
 * assigned to them and can record an audited decision.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { navigate } from '../lib/router.js';
import { currentOrg, getActiveRole } from '../lib/store.js';
import { can } from '../lib/store.js';
import { P } from '../permissions/permissions.js';
import {
  escapeHtml, statusBadge, priorityBadge, userCell, pageHeader,
  emptyState, errorState, pagination, toast, openModal, formError
} from '../components/ui.js';
import { formatDateTime, timeAgo, humanize, statusLabel } from '../lib/format.js';

const DECISION_TONES = { APPROVED: 'success', REJECTED: 'danger', PENDING: 'warning', SKIPPED: 'neutral' };

function stepIcon(step) {
  if (step.decision === 'APPROVED') return icon('check', { size: 13 });
  if (step.decision === 'REJECTED') return icon('x', { size: 13 });
  if (step.decision === 'SKIPPED') return icon('minus', { size: 13 });
  return step.step_order;
}

function stepList(steps = []) {
  if (!steps.length) return '';
  return `<div class="approval-steps">${steps.map((step) => `
    <div class="approval-step ${String(step.decision || 'PENDING').toLowerCase()}">
      <span class="approval-index">${stepIcon(step)}</span>
      <div class="approval-main">
        <p class="approval-title">${escapeHtml(step.approver?.full_name || step.approver_label || 'Approver')}
          <span class="badge badge-${DECISION_TONES[step.decision] || 'neutral'}" style="font-size:9px">${escapeHtml(humanize(step.decision))}</span>
        </p>
        <p class="approval-meta">${escapeHtml(step.approver_label || '')}${step.decided_at ? ` · ${escapeHtml(timeAgo(step.decided_at))}` : ''}</p>
        ${step.comment ? `<p class="approval-comment">${escapeHtml(step.comment)}</p>` : ''}
      </div>
    </div>`).join('')}</div>`;
}

export async function renderApprovals({ outlet, query = {} }) {
  const tz = currentOrg()?.timezone;
  const role = getActiveRole();
  const canDecide = can(P.APPROVAL_DECIDE);
  const filters = {
    scope: query.scope === 'all' && canDecide ? 'all' : 'mine',
    status: query.status || 'PENDING',
    page: Number(query.page) || 1
  };

  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:240px;height:22px"></div><div class="skeleton skeleton-card" style="height:420px;margin-top:22px"></div></div>`;

  let result;
  try {
    result = await api.listApprovals({ scope: filters.scope, status: filters.status, page: filters.page, pageSize: 10 });
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Service requests', title: 'Approvals' })}${errorState(error, { retry: 'retry-approvals' })}</div>`;
    outlet.querySelector('[data-action="retry-approvals"]')?.addEventListener('click', () => renderApprovals({ outlet, query }));
    return;
  }

  const counts = result.counts || {};
  const items = result.items || [];

  function apply(patch = {}) {
    const next = { ...filters, ...patch };
    const params = {};
    if (next.scope !== 'mine') params.scope = next.scope;
    if (next.status !== 'PENDING') params.status = next.status;
    if (next.page > 1) params.page = next.page;
    navigate('/approvals', { query: params });
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Service requests',
        title: canDecide ? 'Approvals' : 'My requests',
        subtitle: canDecide
          ? 'Review service requests assigned to you. Every decision is recorded in the audit log and notifies the requester.'
          : 'Track the approval progress of service requests you have raised.',
        actions: canDecide ? `<a class="btn" href="#/tickets">${icon('ticket', { size: 15 })} View tickets</a>` : '<a class="btn btn-primary" href="#/tickets/new">New request</a>'
      })}

      <div class="stat-grid" style="margin-bottom:16px">
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Pending</span><span class="stat-icon warning">${icon('clock', { size: 16 })}</span></div><div class="stat-value">${counts.pending ?? 0}</div><div class="stat-meta">Awaiting a decision</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Awaiting you</span><span class="stat-icon brand">${icon('user-check', { size: 16 })}</span></div><div class="stat-value">${counts.can_decide ?? 0}</div><div class="stat-meta">Your action required</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Approved</span><span class="stat-icon success">${icon('check-circle', { size: 16 })}</span></div><div class="stat-value">${counts.approved ?? 0}</div><div class="stat-meta">In the current scope</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Rejected</span><span class="stat-icon danger">${icon('x-circle', { size: 16 })}</span></div><div class="stat-value">${counts.rejected ?? 0}</div><div class="stat-meta">Declined requests</div></article>
      </div>

      <div class="toolbar" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px">
        <div class="segmented">
          ${canDecide ? `<button class="tab ${filters.scope === 'mine' ? 'active' : ''}" type="button" data-scope="mine">Assigned to me</button>
          <button class="tab ${filters.scope === 'all' ? 'active' : ''}" type="button" data-scope="all">All requests</button>` : ''}
        </div>
        <div style="flex:1"></div>
        <select class="select" data-status aria-label="Approval status">
          ${['PENDING', 'APPROVED', 'REJECTED', 'ALL'].map((status) => `<option value="${status}" ${filters.status === status ? 'selected' : ''}>${status === 'ALL' ? 'All decisions' : escapeHtml(humanize(status))}</option>`).join('')}
        </select>
      </div>

      <div class="approval-grid">
        ${items.length ? items.map((step) => {
          const ticket = step.ticket;
          return `
            <article class="card approval-card">
              <div class="card-body">
                <div class="approval-card-head">
                  <div>
                    <p class="page-eyebrow">${escapeHtml(ticket?.ticket_number || 'Service request')}</p>
                    <h2 class="card-title" style="margin-top:2px">${escapeHtml(ticket?.title || step.request?.request_type || 'Request')}</h2>
                  </div>
                  <span class="badge badge-${DECISION_TONES[step.decision] || 'neutral'}">${escapeHtml(humanize(step.decision))}</span>
                </div>
                <div class="approval-card-meta">
                  ${userCell(step.requester)}
                  <span class="text-xs text-subtle">${escapeHtml(ticket?.category_name || step.request?.request_type || 'Service request')} · ${escapeHtml(timeAgo(step.created_at))}</span>
                  ${ticket ? statusBadge(ticket.status) : ''}
                  ${ticket ? priorityBadge(ticket.priority) : ''}
                </div>
                ${step.request ? `<div class="request-detail-grid" style="margin-top:12px">${Object.entries(step.request.form_data || {}).slice(0, 4).map(([key, value]) => `<div class="request-detail"><span>${escapeHtml(humanize(key))}</span><strong>${escapeHtml(value)}</strong></div>`).join('')}</div>` : ''}
                <div style="margin-top:14px">${stepList(step.steps)}</div>
                <div class="approval-card-actions">
                  <a class="btn btn-sm" href="#/tickets/${escapeHtml(ticket?.id || '')}">Open ticket ${icon('arrow-right', { size: 13 })}</a>
                  ${step.can_decide ? `<button class="btn btn-sm btn-success" type="button" data-approve="${escapeHtml(step.id)}">${icon('check', { size: 14 })} Approve</button>
                  <button class="btn btn-sm btn-danger" type="button" data-reject="${escapeHtml(step.id)}">${icon('x', { size: 14 })} Reject</button>` : step.decision === 'PENDING'
                    ? `<span class="text-xs text-subtle">${step.is_current ? 'Awaiting another approver' : 'A previous step is still open'}</span>` : ''}
                </div>
              </div>
            </article>`;
        }).join('') : `<div class="card">${emptyState({
          iconName: 'check-square',
          title: canDecide ? 'No approvals in this view' : 'No approval activity',
          description: canDecide ? 'When a service request needs your decision it will appear here.' : 'Service requests you raise will show their approval progress here.',
          action: '<a class="btn" href="#/tickets/new">Raise a request</a>'
        })}</div>`}
      </div>

      ${result.pages > 1 ? `<div class="card" style="margin-top:12px"><div class="card-body" style="padding:10px 14px">${pagination(result, 'approval-page')}</div></div>` : ''}
    </div>`;

  outlet.querySelectorAll('[data-scope]').forEach((button) => button.addEventListener('click', () => apply({ scope: button.dataset.scope, page: 1 })));
  outlet.querySelector('[data-status]')?.addEventListener('change', (event) => apply({ status: event.target.value, page: 1 }));
  outlet.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => apply({ page: Number(button.dataset.page) })));
  outlet.querySelectorAll('[data-approve]').forEach((button) => button.addEventListener('click', () => decisionModal(items.find((row) => row.id === button.dataset.approve), 'APPROVED')));
  outlet.querySelectorAll('[data-reject]').forEach((button) => button.addEventListener('click', () => decisionModal(items.find((row) => row.id === button.dataset.reject), 'REJECTED')));

  function decisionModal(step, decision) {
    if (!step) return;
    const ticket = step.ticket;
    openModal({
      title: decision === 'APPROVED' ? 'Approve request' : 'Reject request',
      description: `${ticket?.ticket_number || 'Request'} · ${ticket?.title || ''}`,
      body: `
        <form id="decision-form">
          <div class="alert alert-${decision === 'APPROVED' ? 'info' : 'warning'}" style="margin-bottom:14px">
            <div>
              <p class="alert-title">${decision === 'APPROVED' ? 'This will progress the request' : 'This will decline the request'}</p>
              <p class="alert-desc">${decision === 'APPROVED'
                ? 'If this is the final approval step, the support team is notified and fulfilment can begin.'
                : 'The requester is notified immediately. A reason is required and cannot be edited afterwards.'}</p>
            </div>
          </div>
          <div class="field">
            <label class="field-label" for="decision-comment">${decision === 'REJECTED' ? 'Reason' : 'Comment'} ${decision === 'REJECTED' ? '<span class="required">*</span>' : '<span class="text-subtle">(optional)</span>'}</label>
            <textarea class="textarea" id="decision-comment" name="comment" rows="3" data-autofocus placeholder="${decision === 'REJECTED' ? 'Explain what is missing or why this cannot be approved.' : 'Add context for the requester and auditors.'}"></textarea>
          </div>
          <div id="decision-error"></div>
        </form>`,
      footer: `<button class="btn" data-close>Cancel</button><button class="btn btn-${decision === 'APPROVED' ? 'success' : 'danger'}" data-submit form="decision-form" type="submit">${decision === 'APPROVED' ? 'Approve request' : 'Reject request'}</button>`,
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#decision-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const comment = node.querySelector('#decision-comment').value.trim();
          if (decision === 'REJECTED' && comment.length < 5) {
            node.querySelector('#decision-error').innerHTML = formError({ message: 'Add a short reason for rejecting this request.' });
            return;
          }
          const button = node.querySelector('[data-submit]');
          button.disabled = true;
          button.textContent = 'Recording…';
          try {
            await api.decideApproval(step.id, { decision, comment });
            close();
            toast(decision === 'APPROVED' ? 'Request approved.' : 'Request rejected.');
            navigate('/approvals', { replace: true, query: queryFor(filters) });
          } catch (error) {
            button.disabled = false;
            button.textContent = decision === 'APPROVED' ? 'Approve request' : 'Reject request';
            node.querySelector('#decision-error').innerHTML = formError(error);
          }
        });
      }
    });
  }

  function queryFor(next) {
    const params = {};
    if (next.scope !== 'mine') params.scope = next.scope;
    if (next.status !== 'PENDING') params.status = next.status;
    return params;
  }
}
