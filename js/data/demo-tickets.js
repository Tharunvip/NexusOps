/**
 * Ticket, dashboard, search and analytics operations for the demo backend.
 */

import { P, TRANSITIONS, TRANSITION_LABELS, PAUSING_STATUSES } from '../permissions/permissions.js';
import { computeSlaDeadlines, slaSummary, addBusinessMinutes } from '../lib/sla.js';
import { addDays, addMinutes, isoNow, uid, toCsv } from '../lib/format.js';
import { AppError } from '../lib/errors.js';

function fail(code, message, status = 400) {
  throw new AppError(code, message, { status });
}

const TERMINAL = ['RESOLVED', 'CLOSED', 'CANCELLED'];

function paginate(rows, page = 1, pageSize = 20) {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, Number(page) || 1), pages);
  return {
    items: rows.slice((safePage - 1) * pageSize, safePage * pageSize),
    total,
    page: safePage,
    pages,
    pageSize
  };
}

function asArray(value) {
  if (value == null || value === '') return [];
  return Array.isArray(value) ? value : String(value).split(',').filter(Boolean);
}

function timeDeltaHours(a, b) {
  return (new Date(b).getTime() - new Date(a).getTime()) / 3_600_000;
}

export const ticketMethods = {
  // -------------------------------------------------------------------------
  // Tickets
  // -------------------------------------------------------------------------
  async listTickets(params = {}) {
    const ctx = this._context();
    const {
      q = '', status, priority, type, categoryId, teamId, agentId, mine,
      sla, page = 1, pageSize = 20, sort = 'updated_desc', requesterId
    } = params;
    let rows = this._visibleTickets(ctx);
    const statuses = asArray(status);
    const priorities = asArray(priority);
    const types = asArray(type);

    if (statuses.length) rows = rows.filter((t) => statuses.includes(t.status));
    if (priorities.length) rows = rows.filter((t) => priorities.includes(t.priority));
    if (types.length) rows = rows.filter((t) => types.includes(t.type));
    if (categoryId) rows = rows.filter((t) => t.category_id === categoryId);
    if (teamId) rows = rows.filter((t) => t.assigned_team_id === teamId);
    if (agentId === 'unassigned') rows = rows.filter((t) => !t.assigned_agent_id);
    else if (agentId) rows = rows.filter((t) => t.assigned_agent_id === agentId);
    if (requesterId) rows = rows.filter((t) => t.requester_id === requesterId);
    if (mine === true || mine === 'true') rows = rows.filter((t) => t.assigned_agent_id === ctx.user.id || t.requester_id === ctx.user.id);
    if (q) {
      const needle = String(q).toLowerCase();
      rows = rows.filter((t) => [t.ticket_number, t.title, t.description].some((v) => String(v || '').toLowerCase().includes(needle)));
    }

    const enriched = rows.map((t) => this._enrichTicket(t, ctx, { includeInternal: false }));
    let filtered = enriched;
    if (sla === 'risk') filtered = enriched.filter((t) => t.sla_state?.state === 'warning');
    else if (sla === 'breached') filtered = enriched.filter((t) => t.sla_state?.state === 'breached');
    else if (sla === 'at_risk') filtered = enriched.filter((t) => ['warning', 'breached'].includes(t.sla_state?.state));

    const sorters = {
      updated_desc: (a, b) => new Date(b.updated_at) - new Date(a.updated_at),
      created_desc: (a, b) => new Date(b.created_at) - new Date(a.created_at),
      created_asc: (a, b) => new Date(a.created_at) - new Date(b.created_at),
      priority: (a, b) => ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].indexOf(a.priority) - ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].indexOf(b.priority),
      sla: (a, b) => new Date(a.sla_state?.dueAt || 8.64e15) - new Date(b.sla_state?.dueAt || 8.64e15)
    };
    filtered.sort(sorters[sort] || sorters.updated_desc);

    const result = paginate(filtered, page, pageSize);
    const facets = {
      status: this._countBy(rows, (t) => t.status),
      priority: this._countBy(rows, (t) => t.priority),
      type: this._countBy(rows, (t) => t.type)
    };
    return { ...result, facets, viewer: { id: ctx.user.id, can_view_all: this._canSeeAllTickets(ctx) } };
  },

  _countBy(rows, fn) {
    return rows.reduce((acc, row) => {
      const key = fn(row);
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});
  },

  _ticket(id) {
    const ticket = this.db.tickets.find((t) => t.id === id);
    if (!ticket) fail('NOT_FOUND', 'Ticket not found.', 404);
    return ticket;
  },

  _visibleOrThrow(id, ctx) {
    const ticket = this._ticket(id);
    if (!this._visibleTickets(ctx).some((t) => t.id === id)) {
      fail('FORBIDDEN', 'You do not have access to this ticket.', 403);
    }
    return ticket;
  },

  async getTicket(id) {
    const ctx = this._context();
    const ticket = this._visibleOrThrow(id, ctx);
    const canInternal = ctx.permissions.has(P.TICKET_ADD_INTERNAL_NOTE);
    const comments = this.db.ticket_comments
      .filter((c) => c.ticket_id === id && (canInternal || c.visibility === 'PUBLIC'))
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
      .map((c) => ({ ...c, author: this._enrichProfile(c.author_id) }));
    const history = this.db.ticket_history
      .filter((h) => h.ticket_id === id)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .map((h) => ({ ...h, actor: this._enrichProfile(h.actor_id) }));
    const attachments = this.db.ticket_attachments
      .filter((a) => a.ticket_id === id)
      .map((a) => ({ ...a, uploaded_by_profile: this._enrichProfile(a.uploaded_by) }));
    const request = this.db.service_requests.find((r) => r.ticket_id === id) || null;
    const approvals = request
      ? this.db.approval_steps
        .filter((s) => s.request_id === request.id)
        .sort((a, b) => a.step_order - b.step_order)
        .map((s) => ({ ...s, approver: this._enrichProfile(s.approver_user_id) }))
      : [];
    const escalations = this.db.ticket_escalations
      .filter((e) => e.ticket_id === id)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .map((e) => ({ ...e, previous_owner: e.previous_owner_id ? this._enrichProfile(e.previous_owner_id) : null }));
    const enriched = this._enrichTicket(ticket, ctx, { includeInternal: canInternal });
    const allowed = this._allowedTransitions(ticket, ctx)
      .map((status) => ({ status, ...(TRANSITION_LABELS[status] || {}) }));
    return {
      ticket: enriched,
      comments,
      history,
      attachments,
      request: request ? { ...request, approvals } : null,
      approvals,
      escalations,
      allowed_transitions: allowed,
      permissions: {
        add_internal_note: canInternal,
        add_public_comment: ctx.permissions.has(P.TICKET_ADD_PUBLIC_COMMENT) || ticket.requester_id === ctx.user.id,
        assign: ctx.permissions.has(P.TICKET_ASSIGN) || ctx.permissions.has(P.TICKET_REASSIGN),
        change_priority: ctx.permissions.has(P.TICKET_CHANGE_PRIORITY),
        edit: this._canEdit(ticket, ctx),
        reopen: ctx.permissions.has(P.TICKET_REOPEN),
        read_only: Boolean(ctx.option.support)
      },
      team_members: ticket.assigned_team_id
        ? this.db.team_members.filter((tm) => tm.team_id === ticket.assigned_team_id).map((tm) => ({ ...tm, user: this._enrichProfile(tm.user_id) }))
        : [],
      related: this.db.tickets
        .filter((t) => t.id !== id && t.organisation_id === ticket.organisation_id && t.requester_id === ticket.requester_id)
        .slice(0, 4)
        .map((t) => ({ id: t.id, ticket_number: t.ticket_number, title: t.title, status: t.status }))
    };
  },

  _canEdit(ticket, ctx) {
    if (ctx.option.support) return false;
    if (TERMINAL.includes(ticket.status)) return false;
    return ctx.permissions.has(P.TICKET_VIEW_ORG) || ctx.permissions.has(P.TICKET_UPDATE_STATUS);
  },

  _allowedTransitions(ticket, ctx) {
    const targets = TRANSITIONS[ticket.status] || [];
    const userId = ctx.user.id;
    const isRequester = ticket.requester_id === userId;
    return targets.filter((target) => {
      if (ctx.option.support) return false;
      if (target === 'CANCELLED' || target === 'CLOSED') return isRequester || ctx.permissions.has(P.TICKET_UPDATE_STATUS);
      if (target === 'RESOLVED') return ctx.permissions.has(P.TICKET_RESOLVE);
      if (['IN_PROGRESS', 'OPEN', 'WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY', 'ESCALATED'].includes(target)) {
        if (ticket.status === 'RESOLVED' || ticket.status === 'CLOSED') return ctx.permissions.has(P.TICKET_REOPEN) && (isRequester || ctx.permissions.has(P.TICKET_UPDATE_STATUS));
        return ctx.permissions.has(P.TICKET_UPDATE_STATUS) || (target === 'IN_PROGRESS' && ticket.assigned_agent_id === userId);
      }
      return ctx.permissions.has(P.TICKET_UPDATE_STATUS);
    });
  },

  _nextTicketNumber(orgId) {
    const org = this.db.organisations.find((o) => o.id === orgId);
    const year = new Date().getUTCFullYear();
    let counter = this.db.org_ticket_counters.find((c) => c.organisation_id === orgId && c.year === year);
    if (!counter) {
      counter = { organisation_id: orgId, year, last_number: 0 };
      this.db.org_ticket_counters.push(counter);
    }
    counter.last_number += 1;
    const prefix = org?.settings?.ticket_prefix || 'NX';
    return `${prefix}-${year}-${String(counter.last_number).padStart(6, '0')}`;
  },

  async createTicket(payload = {}) {
    const ctx = this._context();
    const org = this._requireWrite(ctx);
    if (!ctx.permissions.has(P.TICKET_CREATE)) fail('FORBIDDEN', 'You do not have permission to create tickets.', 403);

    const title = String(payload.title || '').trim();
    const description = String(payload.description || '').trim();
    if (title.length < 6) fail('VALIDATION', 'Give the ticket a title of at least 6 characters.', 400);
    if (title.length > 160) fail('VALIDATION', 'Ticket titles must be 160 characters or fewer.', 400);
    if (description.length < 15) fail('VALIDATION', 'Describe the issue in at least 15 characters.', 400);
    if (description.length > 8000) fail('VALIDATION', 'Descriptions are limited to 8,000 characters.', 400);

    const category = this.db.ticket_categories.find((c) => c.id === payload.category_id && c.organisation_id === org.id && c.active);
    if (!category) fail('VALIDATION', 'Choose an active category for this ticket.', 400);

    const staff = ctx.permissions.has(P.TICKET_VIEW_ORG) || ctx.permissions.has(P.TICKET_UPDATE_STATUS);
    let requesterId = ctx.user.id;
    if (payload.requester_id && payload.requester_id !== ctx.user.id) {
      if (!staff) fail('FORBIDDEN', 'You can only raise tickets for yourself.', 403);
      this._requireSameOrg(payload.requester_id, org.id);
      requesterId = payload.requester_id;
    }

    const membership = this._membership(requesterId, org.id);
    const departmentId = payload.department_id || membership?.department_id || null;
    const type = payload.type === 'SERVICE_REQUEST' || category.kind === 'SERVICE_REQUEST' ? 'SERVICE_REQUEST' : 'INCIDENT';
    let priority = String(payload.priority || category.default_priority || 'MEDIUM').toUpperCase();
    if (!['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(priority)) priority = 'MEDIUM';
    if (requesterId === ctx.user.id && !staff && !org.settings?.allow_employee_priority) priority = category.default_priority || 'MEDIUM';
    if (priority === 'CRITICAL' && !staff) priority = 'HIGH';

    const catalog = payload.catalog_id
      ? this.db.request_catalog.find((r) => r.id === payload.catalog_id && r.organisation_id === org.id && r.active)
      : null;
    if (type === 'SERVICE_REQUEST' && catalog) {
      const missing = (catalog.form_fields || []).filter((f) => f.required && !String(payload.form_data?.[f.key] || '').trim());
      if (missing.length) fail('VALIDATION', `Complete the required request fields: ${missing.map((f) => f.label).join(', ')}.`, 400);
    }

    const now = isoNow();
    const id = uid('tkt');
    const teamId = payload.assigned_team_id || catalog?.default_team_id || category.default_team_id || null;
    const ticket = {
      id,
      organisation_id: org.id,
      ticket_number: this._nextTicketNumber(org.id),
      type,
      title,
      description,
      category_id: category.id,
      subcategory: payload.subcategory || null,
      requester_id: requesterId,
      department_id: departmentId,
      assigned_team_id: teamId,
      assigned_agent_id: null,
      priority,
      impact: String(payload.impact || (priority === 'CRITICAL' ? 'HIGH' : category.default_priority) || 'MEDIUM').toUpperCase(),
      urgency: String(payload.urgency || 'MEDIUM').toUpperCase(),
      status: 'NEW',
      source: payload.source || 'WEB',
      affected_service: payload.affected_service || null,
      asset_id: payload.asset_id || null,
      contact: payload.contact || null,
      version: 1,
      created_at: now,
      updated_at: now,
      first_response_at: null,
      resolved_at: null,
      closed_at: null,
      resolution_summary: null,
      cancellation_reason: null,
      reopen_count: 0,
      sla_policy_id: null,
      parent_ticket_id: null,
      created_by: ctx.user.id,
      updated_by: ctx.user.id,
      support_access: false
    };

    const policy = this.db.sla_policies.find((p) => p.id === category.sla_policy_id && p.active)
      || this.db.sla_policies.find((p) => p.organisation_id === org.id && p.priority === priority && p.active)
      || this.db.sla_policies.find((p) => p.organisation_id === org.id && p.active);
    const calendar = this.db.business_calendars.find((c) => c.id === policy?.calendar_id)
      || this.db.business_calendars.find((c) => c.organisation_id === org.id && c.is_default)
      || this.db.business_calendars.find((c) => c.organisation_id === org.id);
    if (policy) {
      ticket.sla_policy_id = policy.id;
      const deadlines = computeSlaDeadlines(now, policy, calendar);
      this.db.sla_tracking.push({
        id: uid('sla'),
        organisation_id: org.id,
        ticket_id: id,
        policy_id: policy.id,
        response_due_at: deadlines.response_due_at,
        resolution_due_at: deadlines.resolution_due_at,
        warning_at: deadlines.warning_at,
        responded_at: null,
        resolved_at: null,
        paused_at: null,
        paused_minutes: 0,
        response_breached_at: null,
        resolution_breached_at: null,
        created_at: now
      });
    }

    this.db.tickets.push(ticket);
    this.db.ticket_history.push({
      id: uid('th'), organisation_id: org.id, ticket_id: id, actor_id: ctx.user.id,
      event_type: 'CREATED', old_value: null, new_value: 'NEW', details: 'Ticket submitted', created_at: now
    });

    if (type === 'SERVICE_REQUEST' && catalog) {
      const requestId = uid('sr');
      this.db.service_requests.push({
        id: requestId,
        organisation_id: org.id,
        ticket_id: id,
        request_type: catalog.name,
        catalog_id: catalog.id,
        form_data: payload.form_data || {},
        fulfilment_status: 'PENDING_APPROVAL',
        created_at: now,
        completed_at: null
      });
      let order = 0;
      for (const rule of catalog.approval_chain || []) {
        order += 1;
        const approver = this._resolveApprover(rule.rule, org.id, requesterId, departmentId, teamId);
        if (approver && approver.id === requesterId) continue;
        this.db.approval_steps.push({
          id: uid('ap'),
          organisation_id: org.id,
          request_id: requestId,
          step_order: order,
          approver_rule: rule.rule,
          approver_user_id: approver?.id || null,
          approver_label: approver ? `${approver.full_name} — ${rule.label}` : `${rule.label} (no approver configured)`,
          decision: 'PENDING',
          decided_by: null,
          decided_at: null,
          comment: null,
          created_at: now
        });
      }
      const pending = this.db.approval_steps.filter((s) => s.request_id === requestId && s.decision === 'PENDING');
      if (!pending.length) {
        const request = this.db.service_requests.find((r) => r.id === requestId);
        request.fulfilment_status = 'IN_FULFILMENT';
      } else {
        for (const step of pending.slice(0, 1)) {
          this._notify({
            organisation_id: org.id, recipient_id: step.approver_user_id, event_type: 'APPROVAL_REQUIRED',
            title: `Approval required: ${catalog.name}`, body: `${this._enrichProfile(requesterId).full_name} submitted ${ticket.ticket_number}.`,
            link: '#/approvals'
          });
        }
      }
    }

    if (payload.attachments?.length) {
      for (const file of payload.attachments.slice(0, 5)) {
        if (!file?.data_url) continue;
        if (Number(file.size_bytes) > 5 * 1024 * 1024) fail('VALIDATION', 'Attachments must be 5 MB or smaller.', 400);
        this.db.ticket_attachments.push({
          id: uid('ta'), organisation_id: org.id, ticket_id: id, comment_id: null,
          uploaded_by: ctx.user.id, object_key: `${org.id}/tickets/${id}/${file.file_name}`,
          file_name: file.file_name || 'attachment', mime_type: file.mime_type || 'application/octet-stream',
          size_bytes: Number(file.size_bytes) || 0, data_url: file.data_url, created_at: now
        });
      }
    }

    if (requesterId !== ctx.user.id) {
      this._notify({
        organisation_id: org.id, recipient_id: requesterId, event_type: 'TICKET_CREATED',
        title: `Ticket raised: ${ticket.ticket_number}`, body: `${ctx.user.full_name} raised this on your behalf.`,
        link: `#/tickets/${id}`
      });
    }
    if (teamId) {
      const leaders = this.db.team_members.filter((tm) => tm.team_id === teamId && tm.is_leader);
      for (const leader of leaders) {
        if (leader.user_id === ctx.user.id) continue;
        this._notify({
          organisation_id: org.id, recipient_id: leader.user_id, event_type: 'TICKET_UNASSIGNED',
          title: `New ${priority.toLowerCase()} ticket in your queue`, body: `${ticket.ticket_number} — ${title}`,
          link: `#/tickets/${id}`
        });
      }
    }
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'TICKET_CREATED', target_type: 'ticket', target_id: id, metadata: { ticket_number: ticket.ticket_number, type, priority } });
    this.db.outbox_events.push({
      id: uid('ob'), aggregate_type: 'ticket', aggregate_id: id, event_type: 'TicketCreated',
      payload: { ticket_id: id, requester_id: requesterId, organisation_id: org.id }, created_at: now, published_at: now
    });
    this._persist();
    const enriched = this._enrichTicket(ticket, this._context(), { includeInternal: true });
    return { ticket: enriched, id, ticket_number: ticket.ticket_number };
  },

  _resolveApprover(rule, orgId, requesterId, departmentId, teamId) {
    if (rule === 'DEPARTMENT_MANAGER') {
      const dept = this.db.departments.find((d) => d.id === departmentId && d.organisation_id === orgId);
      if (dept?.manager_user_id) return this._enrichProfile(dept.manager_user_id);
      return this._usersWithRole(orgId, 'DEPARTMENT_MANAGER')[0] || this._usersWithRole(orgId, 'IT_MANAGER')[0] || null;
    }
    if (rule === 'IT_MANAGER') return this._usersWithRole(orgId, 'IT_MANAGER')[0] || this._usersWithRole(orgId, 'ORGANISATION_ADMIN')[0] || null;
    if (rule === 'TEAM_LEADER') {
      const leader = this.db.team_members.find((tm) => tm.team_id === teamId && tm.is_leader);
      return leader ? this._enrichProfile(leader.user_id) : this._usersWithRole(orgId, 'TEAM_LEADER')[0] || null;
    }
    if (rule === 'ORGANISATION_ADMIN') return this._usersWithRole(orgId, 'ORGANISATION_ADMIN')[0] || null;
    return this._usersWithRole(orgId, 'IT_MANAGER')[0] || null;
  },

  async updateTicket(id, patch = {}) {
    const ctx = this._context();
    const ticket = this._visibleOrThrow(id, ctx);
    if (ctx.option.support) fail('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
    if (!this._canEdit(ticket, ctx)) fail('FORBIDDEN', 'This ticket can no longer be edited.', 403);
    if (patch.version != null && Number(patch.version) !== ticket.version) {
      fail('CONFLICT', 'This ticket changed since you loaded it. Refresh and try again.', 409);
    }

    const changes = {};
    if (patch.title != null) {
      const title = String(patch.title).trim();
      if (title.length < 6 || title.length > 160) fail('VALIDATION', 'Ticket titles must be between 6 and 160 characters.', 400);
      if (title !== ticket.title) changes.title = [ticket.title, title];
    }
    if (patch.description != null) {
      const description = String(patch.description).trim();
      if (description.length < 15) fail('VALIDATION', 'Describe the issue in at least 15 characters.', 400);
      if (description !== ticket.description) changes.description = [ticket.description, description];
    }
    if (patch.priority != null && patch.priority !== ticket.priority) {
      if (!ctx.permissions.has(P.TICKET_CHANGE_PRIORITY)) fail('FORBIDDEN', 'You cannot change ticket priority.', 403);
      const priority = String(patch.priority).toUpperCase();
      if (!['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(priority)) fail('VALIDATION', 'Invalid priority.', 400);
      changes.priority = [ticket.priority, priority];
    }
    if (patch.category_id != null && patch.category_id !== ticket.category_id) {
      const category = this.db.ticket_categories.find((c) => c.id === patch.category_id && c.organisation_id === ticket.organisation_id && c.active);
      if (!category) fail('VALIDATION', 'Choose an active category.', 400);
      changes.category_id = [ticket.category_id, category.id];
    }
    if (patch.impact != null && patch.impact !== ticket.impact) changes.impact = [ticket.impact, String(patch.impact).toUpperCase()];
    if (patch.urgency != null && patch.urgency !== ticket.urgency) changes.urgency = [ticket.urgency, String(patch.urgency).toUpperCase()];
    if (patch.asset_id !== undefined && patch.asset_id !== ticket.asset_id) {
      if (patch.asset_id) {
        const asset = this.db.assets.find((a) => a.id === patch.asset_id && a.organisation_id === ticket.organisation_id);
        if (!asset) fail('VALIDATION', 'Asset not found in this organisation.', 400);
      }
      changes.asset_id = [ticket.asset_id, patch.asset_id || null];
    }
    if (patch.affected_service !== undefined && patch.affected_service !== ticket.affected_service) {
      changes.affected_service = [ticket.affected_service, patch.affected_service || null];
    }

    for (const [field, [from, to]] of Object.entries(changes)) {
      ticket[field] = to;
      this.db.ticket_history.push({
        id: uid('th'), organisation_id: ticket.organisation_id, ticket_id: ticket.id, actor_id: ctx.user.id,
        event_type: 'FIELD_UPDATED', old_value: `${field}:${from ?? ''}`, new_value: `${field}:${to ?? ''}`,
        details: `${field.replaceAll('_', ' ')} updated`, created_at: isoNow()
      });
    }
    if (!Object.keys(changes).length) return (await this.getTicket(id)).ticket;

    ticket.version += 1;
    ticket.updated_at = isoNow();
    ticket.updated_by = ctx.user.id;
    if (changes.priority) {
      const policy = this.db.sla_policies.find((p) => p.organisation_id === ticket.organisation_id && p.priority === ticket.priority && p.active);
      if (policy) ticket.sla_policy_id = policy.id;
    }
    if (ticket.requester_id !== ctx.user.id) {
      this._notify({
        organisation_id: ticket.organisation_id, recipient_id: ticket.requester_id, event_type: 'TICKET_UPDATED',
        title: `${ticket.ticket_number} was updated`, body: `${ctx.user.full_name} updated ${Object.keys(changes).map((c) => c.replaceAll('_', ' ')).join(', ')}.`,
        link: `#/tickets/${ticket.id}`
      });
    }
    this._audit({ organisation_id: ticket.organisation_id, actor_id: ctx.user.id, action: 'TICKET_UPDATED', target_type: 'ticket', target_id: ticket.id, metadata: { fields: Object.keys(changes) } });
    this._persist();
    return (await this.getTicket(id)).ticket;
  },

  async transitionTicket(id, target, { reason = '', resolution = '', version } = {}) {
    const ctx = this._context();
    const ticket = this._visibleOrThrow(id, ctx);
    if (ctx.option.support) fail('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
    if (version != null && Number(version) !== ticket.version) fail('CONFLICT', 'This ticket changed since you loaded it. Refresh and try again.', 409);
    if (!(TRANSITIONS[ticket.status] || []).includes(target)) {
      fail('INVALID_TRANSITION', `A ticket cannot move from ${ticket.status} to ${target}.`, 409);
    }
    if (!this._allowedTransitions(ticket, ctx).includes(target)) fail('FORBIDDEN', 'You cannot perform that status change.', 403);
    if (['ESCALATED', 'CANCELLED', 'WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY'].includes(target) && String(reason).trim().length < 3) {
      fail('VALIDATION', 'A short reason is required for this status change.', 400);
    }
    if (target === 'RESOLVED' && String(resolution).trim().length < 5) {
      fail('VALIDATION', 'Add a resolution summary before resolving.', 400);
    }
    if ((ticket.status === 'RESOLVED' || ticket.status === 'CLOSED') && target === 'IN_PROGRESS') {
      const org = this.db.organisations.find((o) => o.id === ticket.organisation_id);
      const windowDays = Number(org?.settings?.reopen_window_days ?? 7);
      const resolvedAt = ticket.resolved_at || ticket.closed_at;
      if (ticket.requester_id === ctx.user.id && resolvedAt && new Date(resolvedAt).getTime() < Date.now() - windowDays * 86_400_000) {
        fail('REOPEN_WINDOW', `The ${windowDays}-day reopen window has passed. Please create a new ticket.`, 409);
      }
      ticket.reopen_count += 1;
    }

    const now = isoNow();
    const from = ticket.status;
    const sla = this.db.sla_tracking.find((s) => s.ticket_id === ticket.id);
    const actorIsStaff = ctx.permissions.has(P.TICKET_ADD_PUBLIC_COMMENT) && ticket.requester_id !== ctx.user.id;

    if (PAUSING_STATUSES.includes(target) && sla && !sla.paused_at) sla.paused_at = now;
    if (sla?.paused_at && !PAUSING_STATUSES.includes(target)) {
      const pausedMinutes = Math.max(0, Math.round((Date.now() - new Date(sla.paused_at).getTime()) / 60_000));
      sla.paused_minutes = (sla.paused_minutes || 0) + pausedMinutes;
      sla.paused_at = null;
      sla.resolution_due_at = addMinutes(sla.resolution_due_at, pausedMinutes).toISOString();
      if (sla.warning_at) sla.warning_at = addMinutes(sla.warning_at, pausedMinutes).toISOString();
    }
    if (sla && !sla.responded_at && actorIsStaff) {
      sla.responded_at = now;
      ticket.first_response_at = now;
      if (new Date(now) > new Date(sla.response_due_at)) sla.response_breached_at = now;
    }
    if (target === 'RESOLVED') {
      ticket.resolved_at = now;
      ticket.resolution_summary = String(resolution).trim();
      if (sla) {
        sla.resolved_at = now;
        if (new Date(now) > new Date(sla.resolution_due_at)) sla.resolution_breached_at = now;
        if (sla.paused_at) sla.paused_at = null;
      }
    }
    if (target === 'CLOSED') ticket.closed_at = now;
    if (target === 'CANCELLED') ticket.cancellation_reason = String(reason).trim();
    if (target === 'ESCALATED') {
      this.db.ticket_escalations.unshift({
        id: uid('esc'),
        organisation_id: ticket.organisation_id,
        ticket_id: ticket.id,
        level: (this.db.ticket_escalations.filter((e) => e.ticket_id === ticket.id).length || 0) + 1,
        reason: String(reason).trim(),
        previous_owner_id: ticket.assigned_agent_id,
        new_owner_id: ctx.user.id,
        escalation_team_id: ticket.assigned_team_id,
        acknowledged_at: null,
        due_at: sla?.resolution_due_at || null,
        outcome: null,
        created_at: now
      });
    }

    ticket.status = target;
    ticket.version += 1;
    ticket.updated_at = now;
    ticket.updated_by = ctx.user.id;
    this.db.ticket_history.push({
      id: uid('th'), organisation_id: ticket.organisation_id, ticket_id: ticket.id, actor_id: ctx.user.id,
      event_type: 'STATUS_CHANGED', old_value: from, new_value: target, details: reason || resolution || null, created_at: now
    });
    this._audit({
      organisation_id: ticket.organisation_id, actor_id: ctx.user.id,
      action: 'TICKET_STATUS_CHANGED', target_type: 'ticket', target_id: ticket.id,
      metadata: { from, to: target, reason: reason || resolution || null }
    });

    const recipients = new Set([ticket.requester_id]);
    if (ticket.assigned_agent_id) recipients.add(ticket.assigned_agent_id);
    recipients.delete(ctx.user.id);
    const titles = {
      RESOLVED: `${ticket.ticket_number} was resolved`,
      CLOSED: `${ticket.ticket_number} was closed`,
      ESCALATED: `${ticket.ticket_number} was escalated`,
      CANCELLED: `${ticket.ticket_number} was cancelled`,
      IN_PROGRESS: `${ticket.ticket_number} is in progress`
    };
    for (const recipient of recipients) {
      this._notify({
        organisation_id: ticket.organisation_id, recipient_id: recipient,
        event_type: target === 'RESOLVED' ? 'TICKET_RESOLVED' : target === 'ESCALATED' ? 'TICKET_ESCALATED' : 'TICKET_UPDATED',
        title: titles[target] || `${ticket.ticket_number} is now ${target.replaceAll('_', ' ').toLowerCase()}`,
        body: (resolution || reason || `Status changed from ${from} to ${target}.`).slice(0, 180),
        link: `#/tickets/${ticket.id}`
      });
    }
    this.db.outbox_events.push({
      id: uid('ob'), aggregate_type: 'ticket', aggregate_id: ticket.id, event_type: 'TicketStatusChanged',
      payload: { ticket_id: ticket.id, from, to: target, actor_id: ctx.user.id }, created_at: now, published_at: now
    });
    this._persist();
    return (await this.getTicket(id)).ticket;
  },

  async assignTicket(id, { team_id, agent_id = null, reason = '', version } = {}) {
    const ctx = this._context();
    const ticket = this._visibleOrThrow(id, ctx);
    if (ctx.option.support) fail('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
    if (!ctx.permissions.has(P.TICKET_ASSIGN) && !ctx.permissions.has(P.TICKET_REASSIGN)) fail('FORBIDDEN', 'You cannot assign tickets.', 403);
    if (version != null && Number(version) !== ticket.version) fail('CONFLICT', 'This ticket changed since you loaded it. Refresh and try again.', 409);
    const teamId = team_id || ticket.assigned_team_id;
    const team = this.db.teams.find((t) => t.id === teamId && t.organisation_id === ticket.organisation_id && t.active);
    if (!team) fail('VALIDATION', 'Choose an active support team.', 400);
    let agent = null;
    if (agent_id) {
      const membership = this.db.team_members.find((tm) => tm.team_id === teamId && tm.user_id === agent_id && tm.organisation_id === ticket.organisation_id);
      if (!membership) fail('VALIDATION', 'The agent must belong to the selected support team.', 400);
      agent = this._enrichProfile(agent_id);
      if (agent.status !== 'ACTIVE') fail('VALIDATION', 'The selected agent is inactive.', 400);
    }
    if (ticket.assigned_agent_id && ctx.permissions.has(P.TICKET_ASSIGN) && !ctx.permissions.has(P.TICKET_REASSIGN) && ticket.assigned_agent_id !== agent_id) {
      fail('FORBIDDEN', 'Only a manager can reassign an already assigned ticket.', 403);
    }

    const now = isoNow();
    const changes = [];
    if (ticket.assigned_team_id !== teamId) {
      this.db.ticket_history.push({
        id: uid('th'), organisation_id: ticket.organisation_id, ticket_id: ticket.id, actor_id: ctx.user.id,
        event_type: 'ASSIGNED_TEAM', old_value: ticket.assigned_team_id, new_value: teamId,
        details: reason || `Routed to ${team.name}`, created_at: now
      });
      changes.push(`team ${team.name}`);
      ticket.assigned_team_id = teamId;
    }
    if (ticket.assigned_agent_id !== (agent_id || null)) {
      this.db.ticket_history.push({
        id: uid('th'), organisation_id: ticket.organisation_id, ticket_id: ticket.id, actor_id: ctx.user.id,
        event_type: 'ASSIGNED', old_value: ticket.assigned_agent_id, new_value: agent_id || null,
        details: reason || (agent ? `Assigned to ${agent.full_name}` : 'Returned to the team queue'), created_at: now
      });
      changes.push(agent ? `agent ${agent.full_name}` : 'unassigned');
      ticket.assigned_agent_id = agent_id || null;
    }
    if (ticket.status === 'NEW' && agent_id) {
      this.db.ticket_history.push({
        id: uid('th'), organisation_id: ticket.organisation_id, ticket_id: ticket.id, actor_id: ctx.user.id,
        event_type: 'STATUS_CHANGED', old_value: 'NEW', new_value: 'OPEN', details: 'Assignment accepted', created_at: now
      });
      ticket.status = 'OPEN';
    }
    ticket.version += 1;
    ticket.updated_at = now;
    ticket.updated_by = ctx.user.id;
    if (agent && agent.id !== ctx.user.id) {
      this._notify({
        organisation_id: ticket.organisation_id, recipient_id: agent.id, event_type: 'TICKET_ASSIGNED',
        title: `New assignment: ${ticket.ticket_number}`, body: `${ticket.title} — ${ticket.priority} priority.`, link: `#/tickets/${ticket.id}`
      });
    }
    if (changes.length) {
      this._notify({
        organisation_id: ticket.organisation_id, recipient_id: ticket.requester_id, event_type: 'TICKET_UPDATED',
        title: `${ticket.ticket_number} assignment updated`, body: `${agent ? `${agent.full_name} is now handling your ticket.` : 'Your ticket is back in the support queue.'}`,
        link: `#/tickets/${ticket.id}`
      });
    }
    this._audit({ organisation_id: ticket.organisation_id, actor_id: ctx.user.id, action: ticket.assigned_agent_id ? 'TICKET_ASSIGNED' : 'TICKET_UNASSIGNED', target_type: 'ticket', target_id: ticket.id, metadata: { team: team.name, agent: agent?.full_name || null, changes } });
    this._persist();
    return (await this.getTicket(id)).ticket;
  },

  async reopenTicket(id, { reason = '' } = {}) {
    const ctx = this._context();
    const ticket = this._visibleOrThrow(id, ctx);
    if (!ctx.permissions.has(P.TICKET_REOPEN)) fail('FORBIDDEN', 'You cannot reopen tickets.', 403);
    if (!['RESOLVED', 'CLOSED'].includes(ticket.status)) fail('VALIDATION', 'Only resolved or closed tickets can be reopened.', 400);
    if (!reason || reason.trim().length < 5) fail('VALIDATION', 'Tell the team why the issue is not resolved.', 400);
    return this.transitionTicket(id, 'IN_PROGRESS', { reason, version: ticket.version });
  },

  async addComment(id, { body, visibility = 'PUBLIC', version } = {}) {
    const ctx = this._context();
    const ticket = this._visibleOrThrow(id, ctx);
    if (ctx.option.support) fail('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
    const text = String(body || '').trim();
    if (text.length < 2) fail('VALIDATION', 'Write a comment before sending.', 400);
    if (text.length > 6000) fail('VALIDATION', 'Comments are limited to 6,000 characters.', 400);
    if (visibility === 'INTERNAL' && !ctx.permissions.has(P.TICKET_ADD_INTERNAL_NOTE)) {
      fail('FORBIDDEN', 'Only support staff can add internal notes.', 403);
    }
    if (visibility === 'PUBLIC' && ticket.requester_id !== ctx.user.id && !ctx.permissions.has(P.TICKET_ADD_PUBLIC_COMMENT)) {
      fail('FORBIDDEN', 'You cannot comment on this ticket.', 403);
    }
    if (version != null && Number(version) !== ticket.version) fail('CONFLICT', 'This ticket changed since you loaded it. Refresh and try again.', 409);

    const now = isoNow();
    const comment = {
      id: uid('tc'), organisation_id: ticket.organisation_id, ticket_id: ticket.id,
      author_id: ctx.user.id, visibility: visibility === 'INTERNAL' ? 'INTERNAL' : 'PUBLIC',
      body: text, created_at: now
    };
    this.db.ticket_comments.push(comment);
    ticket.version += 1;
    ticket.updated_at = now;
    ticket.updated_by = ctx.user.id;

    const sla = this.db.sla_tracking.find((s) => s.ticket_id === ticket.id);
    const staffReply = visibility === 'PUBLIC' && ticket.requester_id !== ctx.user.id;
    if (staffReply && sla && !sla.responded_at) {
      sla.responded_at = now;
      ticket.first_response_at = now;
      if (new Date(now) > new Date(sla.response_due_at)) sla.response_breached_at = now;
    }
    this.db.ticket_history.push({
      id: uid('th'), organisation_id: ticket.organisation_id, ticket_id: ticket.id, actor_id: ctx.user.id,
      event_type: visibility === 'INTERNAL' ? 'INTERNAL_NOTE_CREATED' : 'COMMENT_ADDED',
      old_value: null, new_value: null, details: visibility === 'INTERNAL' ? 'Internal note added' : 'Public reply added', created_at: now
    });

    const recipients = new Set();
    if (ticket.requester_id !== ctx.user.id) recipients.add(ticket.requester_id);
    if (ticket.assigned_agent_id && ticket.assigned_agent_id !== ctx.user.id) recipients.add(ticket.assigned_agent_id);
    if (visibility === 'INTERNAL') {
      const leaders = this.db.team_members.filter((tm) => tm.team_id === ticket.assigned_team_id && tm.is_leader);
      for (const leader of leaders) if (leader.user_id !== ctx.user.id) recipients.add(leader.user_id);
    }
    for (const recipient of recipients) {
      this._notify({
        organisation_id: ticket.organisation_id, recipient_id: recipient,
        event_type: visibility === 'INTERNAL' ? 'TICKET_INTERNAL_NOTE' : 'TICKET_REPLIED',
        title: `${ctx.user.full_name} replied on ${ticket.ticket_number}`,
        body: text.slice(0, 180), link: `#/tickets/${ticket.id}`
      });
    }
    this._audit({ organisation_id: ticket.organisation_id, actor_id: ctx.user.id, action: visibility === 'INTERNAL' ? 'INTERNAL_NOTE_CREATED' : 'COMMENT_ADDED', target_type: 'ticket', target_id: ticket.id, metadata: { visibility } });
    this._persist();
    return { ...comment, author: this._enrichProfile(ctx.user.id) };
  },

  async uploadAttachment(id, file) {
    const ctx = this._context();
    const ticket = this._visibleOrThrow(id, ctx);
    if (ctx.option.support) fail('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
    if (!file?.data_url) fail('VALIDATION', 'Choose a file to upload.', 400);
    if (Number(file.size_bytes) > 5 * 1024 * 1024) fail('VALIDATION', 'Attachments must be 5 MB or smaller.', 400);
    const existing = this.db.ticket_attachments.filter((a) => a.ticket_id === id);
    if (existing.length >= 8) fail('VALIDATION', 'A ticket can have at most 8 attachments.', 400);
    const attachment = {
      id: uid('ta'), organisation_id: ticket.organisation_id, ticket_id: id, comment_id: null,
      uploaded_by: ctx.user.id, object_key: `${ticket.organisation_id}/tickets/${id}/${Date.now()}-${file.file_name}`,
      file_name: file.file_name || 'attachment', mime_type: file.mime_type || 'application/octet-stream',
      size_bytes: Number(file.size_bytes) || 0, data_url: file.data_url, created_at: isoNow()
    };
    this.db.ticket_attachments.push(attachment);
    this.db.ticket_history.push({
      id: uid('th'), organisation_id: ticket.organisation_id, ticket_id: id, actor_id: ctx.user.id,
      event_type: 'ATTACHMENT_ADDED', old_value: null, new_value: attachment.file_name, details: 'Attachment uploaded', created_at: isoNow()
    });
    this._audit({ organisation_id: ticket.organisation_id, actor_id: ctx.user.id, action: 'ATTACHMENT_UPLOADED', target_type: 'ticket', target_id: id, metadata: { file: attachment.file_name } });
    this._persist();
    return { ...attachment, uploaded_by_profile: this._enrichProfile(ctx.user.id) };
  },

  async deleteAttachment(id) {
    const ctx = this._context();
    const attachment = this.db.ticket_attachments.find((a) => a.id === id);
    if (!attachment) fail('NOT_FOUND', 'Attachment not found.', 404);
    this._visibleOrThrow(attachment.ticket_id, ctx);
    if (ctx.option.support) fail('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
    if (attachment.uploaded_by !== ctx.user.id && !ctx.permissions.has(P.TICKET_VIEW_ORG)) fail('FORBIDDEN', 'You cannot delete this attachment.', 403);
    this.db.ticket_attachments = this.db.ticket_attachments.filter((a) => a.id !== id);
    this._audit({ organisation_id: attachment.organisation_id, actor_id: ctx.user.id, action: 'ATTACHMENT_DELETED', target_type: 'ticket', target_id: attachment.ticket_id, metadata: { file: attachment.file_name } });
    this._persist();
    return { ok: true };
  },

  async suggestAgent({ ticket_id, team_id, category_id } = {}) {
    const ctx = this._context();
    let teamId = team_id;
    let categoryId = category_id;
    let ticket = null;
    if (ticket_id) {
      ticket = this._visibleOrThrow(ticket_id, ctx);
      teamId = ticket.assigned_team_id;
      categoryId = ticket.category_id;
    }
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    if (!orgId) return [];
    if (!teamId && categoryId) {
      teamId = this.db.ticket_categories.find((c) => c.id === categoryId)?.default_team_id;
    }
    const candidates = this.db.team_members
      .filter((tm) => tm.organisation_id === orgId && (!teamId || tm.team_id === teamId))
      .map((tm) => ({ ...tm, profile: this._enrichProfile(tm.user_id) }))
      .filter((tm) => tm.profile.status === 'ACTIVE');
    const category = categoryId ? this.db.ticket_categories.find((c) => c.id === categoryId) : null;
    const keywords = String(category?.name || '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2);
    const now = Date.now();
    const ranked = candidates.map((candidate) => {
      const open = this.db.tickets.filter((t) => t.assigned_agent_id === candidate.user_id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status));
      const active = open.filter((t) => {
        const sla = this.db.sla_tracking.find((s) => s.ticket_id === t.id);
        return sla && now < new Date(sla.resolution_due_at).getTime() + 3 * 86_400_000;
      }).length;
      const remaining = Math.max(0, (candidate.capacity || 10) - active);
      let score = 0;
      const reasons = [];
      if (candidate.team_id === teamId) { score += 35; reasons.push('team match'); }
      const skills = (candidate.skills || []).map((s) => String(s).toLowerCase());
      const skillMatch = keywords.filter((k) => skills.some((s) => s.includes(k) || k.includes(s)));
      if (skillMatch.length) { score += Math.min(24, skillMatch.length * 12); reasons.push(`skills: ${skillMatch.slice(0, 2).join(', ')}`); }
      if (candidate.availability_status === 'AVAILABLE') { score += 18; reasons.push('available'); }
      else if (candidate.availability_status === 'BUSY') score += 6;
      score += Math.min(15, remaining * 2);
      if (remaining) reasons.push(`${remaining} slots free`);
      if (candidate.is_leader) score += 3;
      return {
        user: candidate.profile,
        user_id: candidate.user_id,
        team_id: candidate.team_id,
        score: Math.round(score),
        reasons,
        open_tickets: open.length,
        availability_status: candidate.availability_status,
        capacity: candidate.capacity
      };
    }).sort((a, b) => b.score - a.score);
    return ranked.slice(0, 5);
  },

  async runSlaSweep() {
    const ctx = this._context({ required: false });
    if (ctx?.user && !ctx.permissions.has(P.PLATFORM_MANAGE) && !ctx.permissions.has(P.SLA_VIEW)) {
      fail('FORBIDDEN', 'You do not have permission to run the SLA sweep.', 403);
    }
    const now = Date.now();
    const results = { checked: 0, warnings: 0, breached: 0 };
    for (const ticket of this.db.tickets) {
      if (['RESOLVED', 'CLOSED', 'CANCELLED'].includes(ticket.status)) continue;
      const sla = this.db.sla_tracking.find((s) => s.ticket_id === ticket.id);
      if (!sla) continue;
      results.checked += 1;
      const state = slaSummary({ ...ticket, sla }, now);
      if (state?.state === 'warning') {
        results.warnings += 1;
        const leaders = this.db.team_members.filter((tm) => tm.team_id === ticket.assigned_team_id && tm.is_leader);
        for (const leader of leaders) {
          const existing = this.db.notifications.find((n) => n.recipient_id === leader.user_id && n.event_type === 'SLA_APPROACHING' && n.link === `#/tickets/${ticket.id}` && !n.read_at && new Date(n.created_at).getTime() > now - 6 * 3_600_000);
          if (!existing) this._notify({
            organisation_id: ticket.organisation_id, recipient_id: leader.user_id, event_type: 'SLA_APPROACHING',
            title: `SLA approaching: ${ticket.ticket_number}`, body: state.detail, link: `#/tickets/${ticket.id}`
          });
        }
      }
      if (state?.state === 'breached' && !sla.resolution_breached_at) {
        results.breached += 1;
        sla.resolution_breached_at = new Date(now).toISOString();
        const managers = this._usersWithRole(ticket.organisation_id, 'IT_MANAGER');
        for (const manager of managers) this._notify({
          organisation_id: ticket.organisation_id, recipient_id: manager.id, event_type: 'SLA_BREACHED',
          title: `SLA breached: ${ticket.ticket_number}`, body: state.detail, link: `#/tickets/${ticket.id}`
        });
        this._audit({ organisation_id: ticket.organisation_id, actor_id: null, action: 'SLA_BREACHED', target_type: 'ticket', target_id: ticket.id, metadata: { detail: state.detail } });
      }
    }
    this._audit({
      organisation_id: null,
      actor_id: ctx?.user?.id || null,
      action: 'SLA_SWEEP',
      target_type: 'scheduler',
      target_id: 'sla-sweep',
      metadata: { ...results }
    });
    this._persist();
    return results;
  },

  // -------------------------------------------------------------------------
  // Dashboard
  // -------------------------------------------------------------------------
  async getDashboard() {
    const ctx = this._context();
    const role = ctx.option.code;
    if (role === 'PLATFORM_SUPER_ADMIN' && !ctx.option.support) return this._platformDashboard(ctx);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation.id;
    const org = this.db.organisations.find((o) => o.id === orgId);
    const visible = this._visibleTickets(ctx);
    const open = visible.filter((t) => !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status));
    const now = Date.now();
    const enriched = visible.map((t) => this._enrichTicket(t, ctx));
    const breached = enriched.filter((t) => t.sla_state?.state === 'breached' && !TERMINAL.includes(t.status));
    const atRisk = enriched.filter((t) => t.sla_state?.state === 'warning' && !TERMINAL.includes(t.status));
    const unassigned = open.filter((t) => !t.assigned_agent_id);
    const myTickets = open.filter((t) => t.assigned_agent_id === ctx.user.id || t.requester_id === ctx.user.id);
    const pendingApprovals = this._pendingApprovalsFor(ctx);
    const recent = [...enriched].sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)).slice(0, 6);
    const stats = [];
    const common = { open: open.length, unassigned: unassigned.length, atRisk: atRisk.length, breached: breached.length };

    if (role === 'EMPLOYEE') {
      stats.push(
        { key: 'mine', label: 'My open tickets', value: myTickets.filter((t) => t.requester_id === ctx.user.id).length, icon: 'ticket', tone: 'brand', meta: 'Everything you have raised' },
        { key: 'waiting', label: 'Waiting for you', value: visible.filter((t) => t.requester_id === ctx.user.id && t.status === 'WAITING_FOR_EMPLOYEE').length, icon: 'message', tone: 'warning', meta: 'Support needs a reply' },
        { key: 'resolved', label: 'Resolved', value: visible.filter((t) => t.requester_id === ctx.user.id && ['RESOLVED', 'CLOSED'].includes(t.status)).length, icon: 'check-circle', tone: 'success', meta: 'Across your history' },
        { key: 'approvals', label: 'Pending approvals', value: pendingApprovals.filter((a) => a.request?.ticket?.requester_id === ctx.user.id).length, icon: 'check-square', tone: 'violet', meta: 'Requests in review' }
      );
    } else if (role === 'SUPPORT_AGENT') {
      stats.push(
        { key: 'assigned', label: 'Assigned to me', value: open.filter((t) => t.assigned_agent_id === ctx.user.id).length, icon: 'inbox', tone: 'brand', meta: 'Active workload' },
        { key: 'queue', label: 'Team queue', value: unassigned.length, icon: 'clock', tone: 'warning', meta: 'Waiting for an owner' },
        { key: 'risk', label: 'SLA at risk', value: atRisk.length + breached.length, icon: 'activity', tone: 'danger', meta: 'Needs attention now' },
        { key: 'resolved', label: 'Resolved (30d)', value: visible.filter((t) => t.resolved_at && new Date(t.resolved_at).getTime() > now - 30 * 86_400_000).length, icon: 'check-circle', tone: 'success', meta: 'Your resolutions' }
      );
    } else if (role === 'DEPARTMENT_MANAGER') {
      stats.push(
        { key: 'dept', label: 'Department tickets', value: visible.length, icon: 'ticket', tone: 'brand', meta: 'Visible to your department' },
        { key: 'open', label: 'Open', value: open.length, icon: 'inbox', tone: 'warning', meta: 'In flight' },
        { key: 'approvals', label: 'Awaiting my decision', value: pendingApprovals.filter((a) => a.approver_user_id === ctx.user.id).length, icon: 'check-square', tone: 'violet', meta: 'Service requests' },
        { key: 'risk', label: 'SLA at risk', value: atRisk.length + breached.length, icon: 'activity', tone: 'danger', meta: 'Department impact' }
      );
    } else {
      stats.push(
        { key: 'open', label: 'Open tickets', value: open.length, icon: 'ticket', tone: 'brand', meta: `${unassigned.length} unassigned` },
        { key: 'risk', label: 'SLA at risk', value: atRisk.length, icon: 'activity', tone: 'warning', meta: `${breached.length} already breached` },
        { key: 'approvals', label: 'Pending approvals', value: pendingApprovals.length, icon: 'check-square', tone: 'violet', meta: 'Across all requests' },
        { key: 'resolved', label: 'Resolved (30d)', value: visible.filter((t) => t.resolved_at && new Date(t.resolved_at).getTime() > now - 30 * 86_400_000).length, icon: 'check-circle', tone: 'success', meta: 'Resolution throughput' }
      );
    }

    const queue = role === 'EMPLOYEE'
      ? enriched.filter((t) => t.requester_id === ctx.user.id).sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)).slice(0, 6)
      : enriched.filter((t) => !TERMINAL.includes(t.status)).sort((a, b) => {
        const rank = { breached: 0, warning: 1, ok: 2 };
        return (rank[a.sla_state?.state] ?? 3) - (rank[b.sla_state?.state] ?? 3) || new Date(a.updated_at) - new Date(b.updated_at);
      }).slice(0, 7);

    const series = this._series(visible, 14);
    const statusCounts = this._countBy(visible.filter((t) => !TERMINAL.includes(t.status)), (t) => t.status);

    return {
      role,
      organisation: org,
      support_access: Boolean(ctx.option.support),
      greeting: this._greeting(),
      user: ctx.user,
      stats,
      common,
      queue,
      recent,
      approvals: pendingApprovals.slice(0, 5),
      series,
      status_counts: statusCounts,
      sla: this._slaSummaryFor(visible),
      team_workload: this._teamWorkload(orgId),
      articles: this.db.knowledge_articles
        .filter((a) => a.organisation_id === orgId && a.status === 'PUBLISHED' && a.visibility === 'ALL')
        .slice(0, 4)
        .map((a) => ({ id: a.id, title: a.title, summary: a.summary, category: a.category })),
      notices: this._dashboardNotices(org, ctx)
    };
  },

  _greeting() {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 18) return 'Good afternoon';
    return 'Good evening';
  },

  _slaSummaryFor(tickets) {
    const relevant = tickets.filter((t) => !['CANCELLED'].includes(t.status));
    const tracked = relevant.map((t) => this._slaFor(t)).filter(Boolean);
    const resolved = tracked.filter((s) => s.resolved_at);
    const met = resolved.filter((s) => !s.resolution_breached_at).length;
    const compliance = resolved.length ? Math.round((met / resolved.length) * 100) : null;
    const breaches = tracked.filter((s) => !s.resolved_at && new Date(s.resolution_due_at).getTime() < Date.now()).length;
    return { compliance, resolved: resolved.length, breaches, tracked: tracked.length };
  },

  _series(tickets, days = 14) {
    const out = [];
    for (let i = days - 1; i >= 0; i -= 1) {
      const day = new Date();
      day.setHours(0, 0, 0, 0);
      day.setDate(day.getDate() - i);
      const next = new Date(day.getTime() + 86_400_000);
      const created = tickets.filter((t) => new Date(t.created_at) >= day && new Date(t.created_at) < next).length;
      const resolved = tickets.filter((t) => t.resolved_at && new Date(t.resolved_at) >= day && new Date(t.resolved_at) < next).length;
      out.push({ date: day.toISOString().slice(0, 10), label: day.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }), created, resolved });
    }
    return out;
  },

  _teamWorkload(orgId) {
    return this.db.teams.filter((t) => t.organisation_id === orgId && t.active).map((team) => {
      const open = this.db.tickets.filter((t) => t.assigned_team_id === team.id && !TERMINAL.includes(t.status));
      const members = this.db.team_members.filter((tm) => tm.team_id === team.id).length;
      return {
        id: team.id, name: team.name, members,
        open: open.length,
        unassigned: open.filter((t) => !t.assigned_agent_id).length,
        breached: open.filter((t) => {
          const sla = this.db.sla_tracking.find((s) => s.ticket_id === t.id);
          return sla && new Date(sla.resolution_due_at).getTime() < Date.now();
        }).length
      };
    });
  },

  _dashboardNotices(org, ctx) {
    const notices = [];
    if (!org) return notices;
    if (org.status === 'PENDING') notices.push({ tone: 'warning', title: 'Organisation awaiting approval', body: 'Platform administrators must approve the workspace before changes can be saved.' });
    if (org.status === 'SUSPENDED') notices.push({ tone: 'danger', title: 'Workspace suspended', body: 'Your data is safe but changes and new tickets are disabled.' });
    if (ctx.option.support) notices.push({ tone: 'info', title: 'Audited support session', body: `Read-only access expires ${new Date(ctx.grant?.expires_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}. Every action is logged.` });
    return notices;
  },

  _platformDashboard(ctx) {
    const orgs = this.db.organisations;
    const active = orgs.filter((o) => o.status === 'ACTIVE');
    const pending = orgs.filter((o) => o.status === 'PENDING');
    const suspended = orgs.filter((o) => o.status === 'SUSPENDED');
    const allTickets = this.db.tickets;
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const mrr = this.db.subscriptions
      .filter((s) => ['ACTIVE', 'TRIAL'].includes(s.status))
      .reduce((total, sub) => total + (this.db.plans.find((p) => p.id === sub.plan_id)?.price_monthly || 0), 0);
    return {
      role: 'PLATFORM_SUPER_ADMIN',
      organisation: null,
      user: this._enrichProfile(ctx.user.id),
      greeting: this._greeting(),
      support_access: false,
      stats: [
        { key: 'orgs', label: 'Active organisations', value: active.length, icon: 'building', tone: 'brand', meta: `${orgs.length} total workspaces` },
        { key: 'pending', label: 'Pending approval', value: pending.length, icon: 'clock', tone: 'warning', meta: pending.length ? 'Review registrations' : 'Queue is clear' },
        { key: 'users', label: 'Platform users', value: this.db.profiles.filter((p) => p.status === 'ACTIVE').length, icon: 'users', tone: 'violet', meta: `${suspended.length} suspended orgs` },
        { key: 'tickets', label: 'Tickets this month', value: allTickets.filter((t) => new Date(t.created_at) >= monthStart).length, icon: 'ticket', tone: 'success', meta: 'Across all tenants' }
      ],
      common: { open: allTickets.filter((t) => !TERMINAL.includes(t.status)).length, unassigned: 0, atRisk: 0, breached: 0 },
      queue: this.db.organisations.map((org) => ({
        id: org.id, name: org.name, status: org.status, plan_id: org.plan_id, created_at: org.created_at,
        tickets: allTickets.filter((t) => t.organisation_id === org.id).length,
        users: this.db.memberships.filter((m) => m.organisation_id === org.id && m.status === 'ACTIVE').length,
        subscription: this.db.subscriptions.find((s) => s.organisation_id === org.id)
      })).slice(0, 6),
      recent: pending.map((org) => ({ id: org.id, name: org.name, created_at: org.created_at, industry: org.industry, status: org.status })),
      approvals: [],
      series: this._platformSeries(),
      status_counts: this._countBy(allTickets, (t) => t.status),
      sla: { compliance: 96, resolved: allTickets.filter((t) => t.resolved_at).length, breaches: 0, tracked: allTickets.length, platform: true },
      mrr,
      health: this._healthSnapshot(),
      notices: pending.length ? [{ tone: 'warning', title: `${pending.length} organisation${pending.length === 1 ? '' : 's'} awaiting review`, body: 'Approve or reject registrations to keep onboarding moving.' }] : []
    };
  },

  _platformSeries() {
    const out = [];
    for (let i = 13; i >= 0; i -= 1) {
      const day = new Date();
      day.setHours(0, 0, 0, 0);
      day.setDate(day.getDate() - i);
      const next = new Date(day.getTime() + 86_400_000);
      const created = this.db.tickets.filter((t) => new Date(t.created_at) >= day && new Date(t.created_at) < next).length;
      const resolved = this.db.tickets.filter((t) => t.resolved_at && new Date(t.resolved_at) >= day && new Date(t.resolved_at) < next).length;
      out.push({ date: day.toISOString().slice(0, 10), label: day.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }), created, resolved });
    }
    return out;
  },

  _healthSnapshot() {
    const now = Date.now();
    const pendingOrgs = this.db.organisations.filter((o) => o.status === 'PENDING').length;
    const failedLogins = this.db.audit_logs.filter((a) => a.action === 'LOGIN_FAILED' && new Date(a.created_at).getTime() > now - 24 * 3_600_000).length;
    const overdueSla = this.db.tickets.filter((t) => {
      if (TERMINAL.includes(t.status)) return false;
      const sla = this.db.sla_tracking.find((s) => s.ticket_id === t.id);
      return sla && new Date(sla.resolution_due_at).getTime() < now;
    }).length;
    return {
      api: { status: 'operational', latency_ms: 42, uptime: 99.98 },
      database: { status: 'operational', storage_mb: 184, connections: 12 },
      storage: { status: 'operational', used_gb: 2.4, objects: this.db.ticket_attachments.length + this.db.knowledge_articles.length },
      scheduler: { status: 'operational', last_run: this.db.audit_logs.find((a) => a.action === 'SLA_SWEEP')?.created_at || new Date(now - 15 * 60_000).toISOString(), next_run: new Date(now + 45 * 60_000).toISOString() },
      security: { status: failedLogins > 5 ? 'attention' : 'operational', failed_logins_24h: failedLogins, pending_orgs: pendingOrgs },
      sla: { status: overdueSla > 5 ? 'attention' : 'operational', overdue: overdueSla }
    };
  },

  // -------------------------------------------------------------------------
  // Analytics
  // -------------------------------------------------------------------------
  async getAnalytics({ days = 30 } = {}) {
    const ctx = this._context();
    const range = [7, 30, 90].includes(Number(days)) ? Number(days) : 30;
    const platform = ctx.option.code === 'PLATFORM_SUPER_ADMIN' && !ctx.option.support;
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    const scoped = platform
      ? this.db.tickets
      : this._visibleTickets(ctx);
    const since = Date.now() - range * 86_400_000;
    const inRange = scoped.filter((t) => new Date(t.created_at).getTime() >= since);
    const resolved = scoped.filter((t) => t.resolved_at && new Date(t.resolved_at).getTime() >= since);
    const sla = this._slaSummaryFor(scoped);
    const resolutionHours = resolved
      .filter((t) => t.resolved_at && t.created_at)
      .map((t) => timeDeltaHours(t.created_at, t.resolved_at));
    const avgResolution = resolutionHours.length ? resolutionHours.reduce((a, b) => a + b, 0) / resolutionHours.length : 0;

    const categories = this.db.ticket_categories.filter((c) => (platform ? true : c.organisation_id === orgId));
    const byCategory = categories.map((c) => {
      const tickets = inRange.filter((t) => t.category_id === c.id);
      const done = tickets.filter((t) => t.resolved_at);
      return { id: c.id, name: c.name, count: tickets.length, resolved: done.length };
    }).filter((c) => c.count > 0).sort((a, b) => b.count - a.count);

    const teams = this.db.teams.filter((t) => (platform ? true : t.organisation_id === orgId));
    const byTeam = teams.map((team) => {
      const tickets = inRange.filter((t) => t.assigned_team_id === team.id);
      const done = tickets.filter((t) => t.resolved_at);
      const hours = done.map((t) => timeDeltaHours(t.created_at, t.resolved_at));
      return {
        id: team.id, name: team.name, count: tickets.length, resolved: done.length,
        avg_hours: hours.length ? Math.round((hours.reduce((a, b) => a + b, 0) / hours.length) * 10) / 10 : null
      };
    }).filter((t) => t.count > 0);

    const agents = this.db.profiles
      .filter((p) => p.status === 'ACTIVE')
      .map((profile) => {
        const tickets = inRange.filter((t) => t.assigned_agent_id === profile.id);
        if (!tickets.length) return null;
        const done = tickets.filter((t) => t.resolved_at);
        const slaRows = tickets.map((t) => this._slaFor(t)).filter((s) => s?.resolved_at);
        const met = slaRows.filter((s) => !s.resolution_breached_at).length;
        return {
          id: profile.id, name: profile.full_name, avatar_seed: profile.id,
          assigned: tickets.length, resolved: done.length,
          sla_compliance: slaRows.length ? Math.round((met / slaRows.length) * 100) : null,
          avg_hours: done.length ? Math.round((done.reduce((sum, t) => sum + timeDeltaHours(t.created_at, t.resolved_at), 0) / done.length) * 10) / 10 : null
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.resolved - a.resolved)
      .slice(0, 8);

    const series = [];
    for (let i = range - 1; i >= 0; i -= 1) {
      const day = new Date();
      day.setHours(0, 0, 0, 0);
      day.setDate(day.getDate() - i);
      const next = new Date(day.getTime() + 86_400_000);
      series.push({
        date: day.toISOString().slice(0, 10),
        label: day.toLocaleDateString('en-GB', range > 30 ? { day: '2-digit', month: 'short' } : { day: '2-digit', month: 'short' }),
        created: inRange.filter((t) => new Date(t.created_at) >= day && new Date(t.created_at) < next).length,
        resolved: scoped.filter((t) => t.resolved_at && new Date(t.resolved_at) >= day && new Date(t.resolved_at) < next).length
      });
    }

    return {
      range,
      platform,
      total_created: inRange.length,
      total_resolved: resolved.length,
      avg_resolution_hours: Math.round(avgResolution * 10) / 10,
      sla,
      series,
      status: this._countBy(scoped, (t) => t.status),
      priority: this._countBy(inRange, (t) => t.priority),
      type: this._countBy(inRange, (t) => t.type),
      categories: byCategory.slice(0, 8),
      teams: byTeam,
      agents,
      approvals: {
        pending: this.db.approval_steps.filter((s) => s.decision === 'PENDING' && (platform || s.organisation_id === orgId)).length,
        approved: this.db.approval_steps.filter((s) => s.decision === 'APPROVED' && (platform || s.organisation_id === orgId)).length,
        rejected: this.db.approval_steps.filter((s) => s.decision === 'REJECTED' && (platform || s.organisation_id === orgId)).length
      },
      assets: {
        total: this.db.assets.filter((a) => (platform || a.organisation_id === orgId)).length,
        by_status: this._countBy(this.db.assets.filter((a) => (platform || a.organisation_id === orgId)), (a) => a.status)
      },
      kb: {
        published: this.db.knowledge_articles.filter((a) => a.status === 'PUBLISHED' && (platform || a.organisation_id === orgId)).length,
        helpful: this.db.knowledge_articles.filter((a) => platform || a.organisation_id === orgId).reduce((sum, a) => sum + (a.helpful_count || 0), 0)
      }
    };
  },

  // -------------------------------------------------------------------------
  // Global search
  // -------------------------------------------------------------------------
  async search(query) {
    const ctx = this._context();
    const q = String(query || '').trim().toLowerCase();
    if (q.length < 2) return { tickets: [], articles: [], assets: [], users: [], organisations: [] };
    const tickets = this._visibleTickets(ctx)
      .filter((t) => [t.ticket_number, t.title, t.description].some((v) => String(v || '').toLowerCase().includes(q)))
      .slice(0, 6)
      .map((t) => ({ id: t.id, ticket_number: t.ticket_number, title: t.title, status: t.status, priority: t.priority }));
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    const articles = this.db.knowledge_articles
      .filter((a) => a.organisation_id === orgId && a.status === 'PUBLISHED' && (a.title + a.summary + a.body).toLowerCase().includes(q))
      .slice(0, 4)
      .map((a) => ({ id: a.id, title: a.title, category: a.category }));
    const assets = ctx.permissions.has(P.ASSET_VIEW)
      ? this.db.assets.filter((a) => a.organisation_id === orgId && [a.name, a.asset_tag, a.serial_number].some((v) => String(v || '').toLowerCase().includes(q))).slice(0, 4)
      : [];
    const users = ctx.permissions.has(P.USER_MANAGE)
      ? this._orgMembers(orgId).filter((p) => [p.full_name, p.email, p.title].some((v) => String(v || '').toLowerCase().includes(q))).slice(0, 4)
      : [];
    const organisations = ctx.permissions.has(P.PLATFORM_MANAGE)
      ? this.db.organisations.filter((o) => [o.name, o.slug, o.industry].some((v) => String(v || '').toLowerCase().includes(q))).slice(0, 4)
      : [];
    return { tickets, articles, assets, users, organisations };
  },

  // -------------------------------------------------------------------------
  // Ticket export
  // -------------------------------------------------------------------------
  async exportTickets({ format = 'csv' } = {}) {
    const ctx = this._context();
    if (!ctx.permissions.has(P.REPORT_VIEW)) fail('FORBIDDEN', 'You cannot export ticket data.', 403);
    if (ctx.option.support) fail('READ_ONLY_SUPPORT', 'Exports are disabled during support access sessions.', 403);
    const rows = this._visibleTickets(ctx).map((t) => this._enrichTicket(t, ctx));
    const columns = [
      { label: 'Ticket', value: (r) => r.ticket_number },
      { label: 'Type', value: (r) => r.type },
      { label: 'Title', value: (r) => r.title },
      { label: 'Status', value: (r) => r.status },
      { label: 'Priority', value: (r) => r.priority },
      { label: 'Requester', value: (r) => r.requester_name },
      { label: 'Team', value: (r) => r.team_name || '' },
      { label: 'Agent', value: (r) => r.assigned_agent_name || '' },
      { label: 'Category', value: (r) => r.category_name || '' },
      { label: 'SLA state', value: (r) => r.sla_state?.state || '' },
      { label: 'Created (UTC)', value: (r) => r.created_at },
      { label: 'Resolved (UTC)', value: (r) => r.resolved_at || '' }
    ];
    this._audit({ organisation_id: ctx.organisation?.id || null, actor_id: ctx.user.id, action: 'TICKETS_EXPORTED', target_type: 'ticket', target_id: null, metadata: { format, rows: rows.length } });
    this._persist();
    if (format === 'json') return rows;
    return toCsv(rows, columns);
  }
};
