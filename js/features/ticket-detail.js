/**
 * Ticket detail workspace: lifecycle actions, assignment, conversation,
 * evidence, approvals and audit-friendly history.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { navigate } from '../lib/router.js';
import { currentUser, currentOrg, getActiveRole, can } from '../lib/store.js';
import { P } from '../permissions/permissions.js';
import {
  escapeHtml, statusBadge, priorityBadge, typeChip, avatar, userCell, pageHeader,
  emptyState, errorState, toast, openModal, confirmDialog, infoRow, formError
} from '../components/ui.js';
import {
  formatDateTime, formatDate, timeAgo, formatBytes, humanize, statusLabel, roleLabel,
  relativeDue, PRIORITY_META
} from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';

const TERMINAL = ['RESOLVED', 'CLOSED', 'CANCELLED'];

function slaBanner(ticket, tz) {
  const sla = ticket.sla;
  const state = ticket.sla_state;
  if (!sla) return `<div class="sla-banner ok"><span class="sla-banner-icon">${icon('clock', { size: 18 })}</span><div class="sla-banner-main"><p class="sla-banner-title">No SLA policy attached</p><p class="sla-banner-sub">This ticket is tracked without a response or resolution target.</p></div></div>`;
  const tone = state?.state === 'breached' ? 'breached' : state?.state === 'warning' ? 'risk' : 'ok';
  const dueText = formatDateTime(state?.dueAt || sla.resolution_due_at, { timeZone: tz });
  return `
    <div class="sla-banner ${tone}">
      <span class="sla-banner-icon">${icon(state?.state === 'breached' ? 'alert-triangle' : 'clock', { size: 18 })}</span>
      <div class="sla-banner-main">
        <p class="sla-banner-title">${escapeHtml(state?.label || 'SLA')} · ${escapeHtml(state?.state === 'breached' ? 'Breached' : state?.state === 'warning' ? 'At risk' : state?.state === 'met' ? 'Met' : 'On track')}</p>
        <p class="sla-banner-sub">${escapeHtml(state?.detail || '')} · target ${escapeHtml(dueText)}</p>
      </div>
      <div class="sla-metric-grid" style="grid-template-columns:auto auto;gap:20px;border:0;padding:0">
        <div class="sla-metric" style="border:0;padding:0"><span class="sla-metric-label">First response</span><span class="sla-metric-value" style="font-size:13px">${sla.responded_at ? 'Responded' : 'Pending'}</span></div>
        <div class="sla-metric" style="border:0;padding:0"><span class="sla-metric-label">Paused</span><span class="sla-metric-value" style="font-size:13px">${sla.paused_minutes ? `${sla.paused_minutes} min` : 'No'}</span></div>
      </div>
    </div>`;
}

function commentHtml(comment, user, tz) {
  const internal = comment.visibility === 'INTERNAL';
  return `
    <article class="comment ${internal ? 'internal' : ''}" data-comment="${escapeHtml(comment.id)}">
      ${avatar(comment.author, 'sm')}
      <div class="comment-main">
        <div class="comment-head">
          <span class="comment-author">${escapeHtml(comment.author?.full_name || 'Unknown')}</span>
          ${comment.author_id === user?.id ? '<span class="badge badge-neutral" style="font-size:9px">You</span>' : ''}
          ${internal ? '<span class="badge badge-warning" style="font-size:9px">Internal note</span>' : ''}
          <span class="comment-time" title="${escapeHtml(formatDateTime(comment.created_at, { timeZone: tz }))}">${escapeHtml(timeAgo(comment.created_at))}</span>
        </div>
        <div class="comment-body">${escapeHtml(comment.body).replaceAll('\n', '<br>')}</div>
      </div>
    </article>`;
}

function historyHtml(history) {
  if (!history.length) return '<p class="text-sm text-subtle">No history yet.</p>';
  const label = (entry) => {
    const map = {
      CREATED: 'created this ticket', STATUS_CHANGED: `changed status to ${statusLabel(entry.new_value)}`,
      ASSIGNED: 'assigned the ticket', ASSIGNED_TEAM: 'changed the support team',
      COMMENT_ADDED: 'replied publicly', INTERNAL_NOTE_CREATED: 'added an internal note',
      ATTACHMENT_ADDED: 'uploaded an attachment', APPROVAL_APPROVED: 'approved the request',
      APPROVAL_REJECTED: 'rejected the request'
    };
    return map[entry.event_type] || humanize(entry.event_type).toLowerCase();
  };
  return `<div class="timeline">${history.slice(0, 20).map((entry) => `
    <div class="timeline-item">
      <span class="timeline-marker">${icon(entry.event_type === 'STATUS_CHANGED' ? 'refresh' : entry.event_type.includes('COMMENT') ? 'message' : 'clock', { size: 12 })}</span>
      <div class="timeline-content">
        <p class="timeline-text"><strong>${escapeHtml(entry.actor?.full_name || 'System')}</strong> ${escapeHtml(label(entry))}${entry.details && entry.event_type !== 'STATUS_CHANGED' ? ` — ${escapeHtml(entry.details)}` : ''}</p>
        <p class="timeline-meta">${escapeHtml(timeAgo(entry.created_at))}</p>
      </div>
    </div>`).join('')}</div>`;
}

function approvalPanel(approvals) {
  if (!approvals?.length) return '';
  return `
    <div class="card" style="margin-top:16px">
      <div class="card-header"><div><h2 class="card-title">Approval chain</h2><p class="card-subtitle">Service request fulfilment</p></div></div>
      <div class="card-body">
        ${approvals.map((step, index) => `
          <div class="approval-step ${step.decision.toLowerCase()}">
            <span class="approval-index">${step.decision === 'APPROVED' ? icon('check', { size: 13 }) : step.decision === 'REJECTED' ? icon('x', { size: 13 }) : index + 1}</span>
            <div class="approval-main">
              <p class="approval-title">${escapeHtml(step.approver?.full_name || step.approver_label || 'Approver')} <span class="badge badge-${step.decision === 'APPROVED' ? 'success' : step.decision === 'REJECTED' ? 'danger' : 'warning'}" style="font-size:9px">${escapeHtml(humanize(step.decision))}</span></p>
              <p class="approval-meta">${escapeHtml(step.approver_label || '')}${step.decided_at ? ` · ${escapeHtml(timeAgo(step.decided_at))}` : ''}</p>
              ${step.comment ? `<p class="approval-comment">${escapeHtml(step.comment)}</p>` : ''}
            </div>
          </div>`).join('')}
        <a class="btn btn-sm" href="#/approvals" style="margin-top:10px">Open approvals ${icon('arrow-right', { size: 14 })}</a>
      </div>
    </div>`;
}

function actionButtons(detail) {
  if (detail.permissions.read_only) return '<span class="badge badge-warning">Read-only support session</span>';
  const buttons = [];
  if (detail.allowed_transitions?.length) {
    buttons.push(`<button class="btn btn-primary" type="button" data-action="transition">${icon('refresh', { size: 15 })} Update status</button>`);
  }
  if (detail.permissions.assign) buttons.push(`<button class="btn" type="button" data-action="assign">${icon('user-check', { size: 15 })} Assign</button>`);
  if (detail.permissions.change_priority) buttons.push(`<button class="btn" type="button" data-action="priority">${icon('flag', { size: 15 })} Priority</button>`);
  if (detail.permissions.reopen && ['RESOLVED', 'CLOSED'].includes(detail.ticket.status)) buttons.push(`<button class="btn" type="button" data-action="reopen">${icon('rotate-ccw', { size: 15 })} Reopen</button>`);
  return buttons.join('');
}

export async function renderTicketDetail({ outlet, params }) {
  const user = currentUser();
  const org = currentOrg();
  const role = getActiveRole();
  const tz = org?.timezone;

  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:260px;height:22px"></div><div class="skeleton skeleton-card" style="height:480px;margin-top:22px"></div></div>`;
  let detail;
  try {
    detail = await api.getTicket(params.id);
  } catch (error) {
    outlet.innerHTML = `
      <div class="page">
        ${pageHeader({ eyebrow: 'Ticket', title: 'Ticket unavailable', actions: '<a class="btn" href="#/tickets">Back to tickets</a>' })}
        ${errorState(error, { retry: 'retry-ticket' })}
      </div>`;
    outlet.querySelector('[data-action="retry-ticket"]')?.addEventListener('click', () => renderTicketDetail({ outlet, params }));
    return;
  }

  render();
  bindActions();

  function render() {
    const ticket = detail.ticket;
    const request = detail.request;
    const canCompose = detail.permissions.add_public_comment || detail.permissions.add_internal_note;
    const publicComments = detail.comments.filter((c) => c.visibility === 'PUBLIC');
    const internalComments = detail.comments.filter((c) => c.visibility === 'INTERNAL');
    const meta = [
      ['Status', statusBadge(ticket.status)],
      ['Priority', priorityBadge(ticket.priority)],
      ['Type', typeChip(ticket.type)],
      ['Requester', userCell(ticket.requester, ticket.requester?.title || '')],
      ['Department', escapeHtml(ticket.department_name || '—')],
      ['Category', escapeHtml(ticket.category_name || '—')],
      ['Assigned team', escapeHtml(ticket.team_name || 'Unassigned')],
      ['Assignee', ticket.assigned_agent ? userCell(ticket.assigned_agent) : '<span class="text-subtle">Team queue</span>'],
      ['Created', escapeHtml(formatDateTime(ticket.created_at, { timeZone: tz }))],
      ['Last updated', escapeHtml(formatDateTime(ticket.updated_at, { timeZone: tz }))],
      ['First response', ticket.first_response_at ? escapeHtml(formatDateTime(ticket.first_response_at, { timeZone: tz })) : '<span class="text-subtle">Pending</span>'],
      ['Resolution', ticket.resolution_summary ? escapeHtml(ticket.resolution_summary) : '<span class="text-subtle">Not recorded</span>'],
      ['Version', `<span class="mono text-xs">v${ticket.version}</span>`]
    ];

    outlet.innerHTML = `
      <div class="page">
        ${pageHeader({
          eyebrow: ticket.ticket_number,
          title: ticket.title,
          subtitle: `${statusLabel(ticket.status)} · raised ${timeAgo(ticket.created_at)} by ${ticket.requester?.full_name || 'Unknown'}${ticket.reopen_count ? ` · reopened ${ticket.reopen_count}×` : ''}`,
          actions: `<a class="btn" href="#/tickets">${icon('arrow-left', { size: 15 })} Back</a>${actionButtons(detail)}`
        })}

        ${detail.permissions.read_only ? `<div class="alert alert-warning"><div><p class="alert-title">Read-only support session</p><p class="alert-desc">You are viewing this tenant under an audited, time-limited grant. Replies, assignments and status changes are disabled.</p></div></div>` : ''}

        ${slaBanner(ticket, tz)}

        <div class="dash-grid" style="margin-top:16px">
          <div class="col-8">
            <section class="card">
              <div class="card-header"><div><h2 class="card-title">Description</h2><p class="card-subtitle">Submitted by ${escapeHtml(ticket.requester?.full_name || 'requester')}</p></div>${ticket.source ? `<span class="badge badge-neutral">${escapeHtml(ticket.source)}</span>` : ''}</div>
              <div class="card-body">
                <div class="ticket-description">${escapeHtml(ticket.description).replaceAll('\n', '<br>')}</div>
                ${(detail.attachments || []).length ? `
                  <div class="attachment-list" style="margin-top:18px">
                    ${detail.attachments.map((file) => `
                      <div class="attachment-item">
                        <span class="attachment-icon">${icon(file.mime_type?.startsWith('image/') ? 'image' : 'file-text', { size: 16 })}</span>
                        <span class="attachment-info"><span class="attachment-name">${escapeHtml(file.file_name)}</span><span class="attachment-meta">${formatBytes(file.size_bytes)} · ${escapeHtml(timeAgo(file.created_at))}</span></span>
                        ${file.data_url ? `<a class="btn btn-sm btn-ghost" href="${escapeHtml(file.data_url)}" download="${escapeHtml(file.file_name)}" target="_blank" rel="noopener">${icon('download', { size: 14 })} Download</a>` : '<span class="text-xs text-subtle">Stored privately</span>'}
                        ${!detail.permissions.read_only && file.uploaded_by === user?.id ? `<button class="btn btn-ghost btn-sm" type="button" data-action="delete-attachment" data-id="${escapeHtml(file.id)}" aria-label="Delete attachment">${icon('trash', { size: 14 })}</button>` : ''}
                      </div>`).join('')}
                  </div>` : ''}
                ${!detail.permissions.read_only ? `
                  <div style="margin-top:14px;display:flex;align-items:center;gap:8px">
                    <label class="btn btn-sm" for="detail-attachment">${icon('paperclip', { size: 14 })} Attach evidence</label>
                    <input id="detail-attachment" type="file" hidden accept="image/*,.pdf,.txt,.log,.csv,.doc,.docx">
                    <span class="text-xs text-subtle">Max 5 MB · private storage</span>
                  </div>` : ''}
              </div>
            </section>

            <section class="card" style="margin-top:16px">
              <div class="card-header"><div><h2 class="card-title">Conversation</h2><p class="card-subtitle">${publicComments.length} public ${publicComments.length === 1 ? 'reply' : 'replies'}${internalComments.length ? ` · ${internalComments.length} internal ${internalComments.length === 1 ? 'note' : 'notes'}` : ''}</p></div></div>
              <div class="card-body">
                ${detail.comments.length ? `<div class="comment-list">${detail.comments.map((c) => commentHtml(c, user, tz)).join('')}</div>` : emptyState({ iconName: 'message', title: 'No replies yet', description: 'Start the conversation below.' })}

                ${canCompose ? `
                  <form class="comment-composer" id="comment-form" style="margin-top:18px">
                    <div style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap">
                      <div class="visibility-toggle" role="tablist" aria-label="Comment visibility">
                        <button class="active" type="button" data-visibility="PUBLIC" role="tab" aria-selected="true">${icon('message', { size: 13 })} Public reply</button>
                        ${detail.permissions.add_internal_note ? `<button type="button" data-visibility="INTERNAL" role="tab" aria-selected="false">${icon('lock', { size: 13 })} Internal note</button>` : ''}
                      </div>
                    </div>
                    <input type="hidden" name="visibility" value="PUBLIC">
                    <textarea class="textarea" name="body" rows="4" placeholder="Write a reply…" aria-label="Comment"></textarea>
                    <div class="comment-toolbar">
                      <span class="text-xs text-subtle" id="visibility-hint">Visible to the requester and support team.</span>
                      <div style="display:flex;gap:6px;align-items:center">
                        <span class="text-xs text-subtle"><span data-comment-count>0</span>/6000</span>
                        <button class="btn btn-primary btn-sm" type="submit">${icon('send', { size: 14 })} Send reply</button>
                      </div>
                    </div>
                  </form>` : `<div class="alert alert-info" style="margin-top:14px"><div><p class="alert-desc">You do not have permission to comment on this ticket.</p></div></div>`}
              </div>
            </section>

            ${approvalPanel(detail.approvals)}

            <section class="card" style="margin-top:16px">
              <div class="card-header"><div><h2 class="card-title">History</h2><p class="card-subtitle">Immutable audit trail for this ticket</p></div></div>
              <div class="card-body">${historyHtml(detail.history)}</div>
            </section>
          </div>

          <aside class="sticky-side col-4">
            <div class="card">
              <div class="card-header"><h2 class="card-title">Details</h2></div>
              <div class="card-body" style="padding-top:4px">${meta.map(([label, value]) => infoRow(label, value)).join('')}</div>
            </div>

            ${request ? `
              <div class="card" style="margin-top:12px">
                <div class="card-header"><h2 class="card-title">Service request</h2></div>
                <div class="card-body" style="padding-top:4px">
                  ${infoRow('Catalogue item', escapeHtml(request.request_type || '—'))}
                  ${Object.entries(request.form_data || {}).map(([key, value]) => infoRow(humanize(key), escapeHtml(value))).join('')}
                  ${infoRow('Fulfilment', `<span class="badge badge-${request.fulfilment_status === 'REJECTED' ? 'danger' : request.fulfilment_status === 'IN_FULFILMENT' ? 'info' : 'warning'}">${escapeHtml(humanize(request.fulfilment_status))}</span>`)}
                </div>
              </div>` : ''}

            ${detail.escalations?.length ? `
              <div class="card" style="margin-top:12px">
                <div class="card-header"><h2 class="card-title">Escalations</h2></div>
                <div class="card-body" style="padding-top:4px">
                  ${detail.escalations.map((esc) => `<div class="approval-step pending" style="display:flex;gap:8px"><span class="approval-index">${esc.level}</span><div class="approval-main"><p class="approval-title">${escapeHtml(esc.reason)}</p><p class="approval-meta">${escapeHtml(timeAgo(esc.created_at))} · ${escapeHtml(esc.previous_owner?.full_name || 'Team queue')}</p></div></div>`).join('')}
                </div>
              </div>` : ''}

            ${detail.related?.length ? `
              <div class="card" style="margin-top:12px">
                <div class="card-header"><h2 class="card-title">Related tickets</h2></div>
                <div class="card-body" style="padding-top:4px">
                  ${detail.related.map((rel) => `<a class="row-list-item" href="#/tickets/${escapeHtml(rel.id)}"><span class="row-list-main"><span class="row-list-title">${escapeHtml(rel.ticket_number)}</span><span class="row-list-meta">${escapeHtml(rel.title)}</span></span>${statusBadge(rel.status)}</a>`).join('')}
                </div>
              </div>` : ''}

            <div class="card" style="margin-top:12px">
              <div class="card-body">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <button class="btn btn-sm" type="button" data-action="copy-link">${icon('link', { size: 14 })} Copy link</button>
                  <button class="btn btn-sm" type="button" data-action="print">${icon('printer', { size: 14 })} Print</button>
                </div>
                <p class="text-xs text-subtle" style="margin-top:10px">Internal notes never appear in employee views or exports.</p>
              </div>
            </div>
          </aside>
        </div>
      </div>`;

    bindCommentForm();
    bindAttachmentUpload();
  }

  function bindActions() {
    outlet.addEventListener('click', async (event) => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      if (!action) return;
      if (action === 'transition') return transitionModal();
      if (action === 'assign') return assignModal();
      if (action === 'priority') return priorityModal();
      if (action === 'reopen') return reopenModal();
      if (action === 'delete-attachment') {
        const id = event.target.closest('[data-id]').dataset.id;
        const confirmed = await confirmDialog({
          title: 'Delete attachment?', message: 'The file will be removed from this ticket. This action is audited.', confirmLabel: 'Delete',
          onConfirm: async () => { await api.deleteAttachment(id); detail = await api.getTicket(params.id); render(); }
        });
        if (confirmed) toast('Attachment deleted.');
        return;
      }
      if (action === 'copy-link') {
        try { await navigator.clipboard.writeText(window.location.href); toast('Ticket link copied.'); }
        catch { toast('Copy failed — select the address bar instead.', { type: 'warning' }); }
        return;
      }
      if (action === 'print') { window.print(); }
    });
  }

  async function refreshDetail() {
    detail = await api.getTicket(params.id);
    render();
  }

  function transitionModal() {
    const transitions = detail.allowed_transitions || [];
    if (!transitions.length) return;
    openModal({
      title: 'Update ticket status',
      description: 'Status changes are recorded in history and may pause or complete the SLA clock.',
      body: `
        <form id="transition-form">
          <div class="field">
            <label class="field-label" for="transition-target">New status</label>
            <select class="select" id="transition-target" name="target" data-autofocus>
              ${transitions.map((t) => `<option value="${escapeHtml(t.status)}">${escapeHtml(t.label)} — ${escapeHtml(t.description || '')}</option>`).join('')}
            </select>
          </div>
          <div class="field" id="reason-field" style="display:none">
            <label class="field-label" for="transition-reason">Reason <span class="required">*</span></label>
            <textarea class="textarea" id="transition-reason" name="reason" rows="3" placeholder="Explain the escalation, cancellation or what you need from the requester."></textarea>
          </div>
          <div class="field" id="resolution-field" style="display:none">
            <label class="field-label" for="transition-resolution">Resolution summary <span class="required">*</span></label>
            <textarea class="textarea" id="transition-resolution" name="resolution" rows="3" placeholder="Record what fixed the issue and what was verified."></textarea>
          </div>
          <div class="field" id="close-field" style="display:none">
            <label class="check"><input type="checkbox" name="confirm_close"> <span>I confirm the requester has accepted the resolution.</span></label>
          </div>
          <div id="transition-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="transition-form" type="submit">Apply change</button>',
      onMount: (node, close) => {
        const form = node.querySelector('#transition-form');
        const target = form.querySelector('#transition-target');
        const sync = () => {
          const value = target.value;
          node.querySelector('#reason-field').style.display = ['ESCALATED', 'CANCELLED', 'WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY'].includes(value) ? '' : 'none';
          node.querySelector('#resolution-field').style.display = value === 'RESOLVED' ? '' : 'none';
          node.querySelector('#close-field').style.display = value === 'CLOSED' ? '' : 'none';
        };
        target.addEventListener('change', sync);
        sync();
        node.querySelector('[data-close]').addEventListener('click', close);
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(form);
          if (values.target === 'RESOLVED' && String(values.resolution || '').trim().length < 5) {
            node.querySelector('#transition-error').innerHTML = formError({ message: 'Add a resolution summary before resolving.' });
            return;
          }
          if (['ESCALATED', 'CANCELLED', 'WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY'].includes(values.target) && String(values.reason || '').trim().length < 3) {
            node.querySelector('#transition-error').innerHTML = formError({ message: 'A short reason is required for this status.' });
            return;
          }
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Updating…');
          try {
            await api.transitionTicket(detail.ticket.id, values.target, {
              reason: values.reason || '', resolution: values.resolution || '', version: detail.ticket.version
            });
            close();
            await refreshDetail();
            toast(`Status changed to ${statusLabel(values.target)}.`);
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#transition-error').innerHTML = formError(error);
          }
        });
      }
    });
  }

  async function assignModal() {
    let suggestions = [];
    try { suggestions = await api.suggestAgent({ ticket_id: detail.ticket.id }); } catch { suggestions = []; }
    openModal({
      title: 'Assign ticket',
      description: `Recommendations are ranked by team match, skills, availability and capacity. Current version v${detail.ticket.version}.`,
      size: 'wide',
      body: `
        <form id="assign-form">
          <div class="field">
            <label class="field-label" for="assign-reason">Assignment note <span class="text-subtle">(optional)</span></label>
            <input class="input" id="assign-reason" name="reason" placeholder="Why this owner?">
          </div>
          <p class="form-section-title" style="margin-top:6px">Suggested owners</p>
          <div class="row-list" id="agent-options">
            ${suggestions.length ? suggestions.map((s, index) => `
              <label class="row-list-item" style="cursor:pointer;width:100%">
                <input type="radio" name="agent_id" value="${escapeHtml(s.user.id)}" ${index === 0 ? 'checked' : ''} style="margin-right:4px">
                ${avatar(s.user, 'sm')}
                <span class="row-list-main"><span class="row-list-title">${escapeHtml(s.user.full_name)} <span class="badge badge-neutral" style="font-size:9px">${escapeHtml(s.user.title || 'Agent')}</span></span><span class="row-list-meta">${escapeHtml((s.reasons || []).join(' · '))}</span></span>
                <span class="row-list-end"><strong>${s.score}</strong><span class="text-xs text-subtle">match</span></span>
              </label>`).join('') : '<p class="text-sm text-subtle">No eligible team members found.</p>'}
          </div>
          <div class="field" style="margin-top:14px">
            <label class="check"><input type="radio" name="agent_id" value="" ${suggestions.length ? '' : 'checked'}> <span>Leave unassigned in the team queue</span></label>
          </div>
          <div id="assign-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="assign-form" type="submit">Assign ticket</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#assign-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(node.querySelector('#assign-form'));
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Assigning…');
          try {
            await api.assignTicket(detail.ticket.id, {
              team_id: detail.ticket.assigned_team_id,
              agent_id: values.agent_id || null,
              reason: values.reason || '',
              version: detail.ticket.version
            });
            close();
            await refreshDetail();
            toast(values.agent_id ? 'Ticket assigned.' : 'Ticket returned to the team queue.');
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#assign-error').innerHTML = formError(error);
          }
        });
      }
    });
  }

  function priorityModal() {
    openModal({
      title: 'Change priority',
      description: 'Priority drives the SLA policy. Existing targets are recalculated by the backend.',
      body: `<form id="priority-form">
        <div class="field"><label class="field-label" for="new-priority">Priority</label>
          <select class="select" id="new-priority" name="priority">
            ${Object.entries(PRIORITY_META).map(([key, meta]) => `<option value="${key}" ${detail.ticket.priority === key ? 'selected' : ''}>${escapeHtml(meta.label)}</option>`).join('')}
          </select>
        </div>
        <div id="priority-error"></div>
      </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="priority-form" type="submit">Update priority</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#priority-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(node.querySelector('#priority-form'));
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Updating…');
          try {
            await api.updateTicket(detail.ticket.id, { priority: values.priority, version: detail.ticket.version });
            close(); await refreshDetail(); toast('Priority updated.');
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#priority-error').innerHTML = formError(error);
          }
        });
      }
    });
  }

  function reopenModal() {
    openModal({
      title: 'Reopen ticket',
      description: 'Reopening returns the ticket to active work and restarts the resolution clock.',
      body: `<form id="reopen-form"><div class="field"><label class="field-label" for="reopen-reason">What is still wrong? <span class="required">*</span></label><textarea class="textarea" id="reopen-reason" name="reason" rows="3" placeholder="Explain why the issue is not resolved."></textarea></div><div id="reopen-error"></div></form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="reopen-form" type="submit">Reopen ticket</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#reopen-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(node.querySelector('#reopen-form'));
          if (String(values.reason || '').trim().length < 5) { node.querySelector('#reopen-error').innerHTML = formError({ message: 'Tell the team why the issue is not resolved.' }); return; }
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Reopening…');
          try { await api.reopenTicket(detail.ticket.id, { reason: values.reason }); close(); await refreshDetail(); toast('Ticket reopened.'); }
          catch (error) { setBusy(button, false); node.querySelector('#reopen-error').innerHTML = formError(error); }
        });
      }
    });
  }

  function bindCommentForm() {
    const form = outlet.querySelector('#comment-form');
    if (!form) return;
    const body = form.querySelector('textarea[name="body"]');
    const visibility = form.querySelector('input[name="visibility"]');
    const hint = form.querySelector('#visibility-hint');
    body?.addEventListener('input', () => { form.querySelector('[data-comment-count]').textContent = body.value.length; });
    form.querySelectorAll('[data-visibility]').forEach((button) => {
      button.addEventListener('click', () => {
        for (const other of form.querySelectorAll('[data-visibility]')) {
          other.classList.toggle('active', other === button);
          other.setAttribute('aria-selected', String(other === button));
        }
        visibility.value = button.dataset.visibility;
        hint.textContent = button.dataset.visibility === 'INTERNAL'
          ? 'Internal only — hidden from the requester and employee exports.'
          : 'Visible to the requester and support team.';
        body.placeholder = button.dataset.visibility === 'INTERNAL' ? 'Add an internal note for the support team…' : 'Write a reply to the requester…';
      });
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = body.value.trim();
      if (text.length < 2) { toast('Write a comment first.', { type: 'warning' }); body.focus(); return; }
      const button = form.querySelector('button[type="submit"]');
      setBusy(button, true, 'Sending…');
      try {
        await api.addComment(detail.ticket.id, { body: text, visibility: visibility.value, version: detail.ticket.version });
        await refreshDetail();
        toast(visibility.value === 'INTERNAL' ? 'Internal note added.' : 'Reply sent.');
      } catch (error) {
        setBusy(button, false);
        toast(error.message || 'The comment could not be added.', { type: 'error' });
      }
    });
  }

  function bindAttachmentUpload() {
    const input = outlet.querySelector('#detail-attachment');
    if (!input) return;
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      if (file.size > 5 * 1024 * 1024) { toast('Attachments must be 5 MB or smaller.', { type: 'warning' }); input.value = ''; return; }
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      try {
        await api.uploadAttachment(detail.ticket.id, { file_name: file.name, mime_type: file.type || 'application/octet-stream', size_bytes: file.size, data_url: dataUrl });
        await refreshDetail();
        toast('Attachment uploaded.');
      } catch (error) {
        toast(error.message || 'Upload failed.', { type: 'error' });
      }
    });
  }
}
