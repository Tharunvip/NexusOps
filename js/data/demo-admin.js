/**
 * Approvals, assets, knowledge, notifications, audit and administration
 * operations for the demo backend.
 */

import { P, ROLE_PERMISSIONS } from '../permissions/permissions.js';
import { ROLE_META, toCsv, isoNow, uid } from '../lib/format.js';
import { validateCalendar } from '../lib/sla.js';
import { isEmail } from '../lib/validation.js';
import { AppError } from '../lib/errors.js';

function fail(code, message, status = 400) {
  throw new AppError(code, message, { status });
}

function paginate(rows, page = 1, pageSize = 20) {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, Number(page) || 1), pages);
  return { items: rows.slice((safePage - 1) * pageSize, safePage * pageSize), total, page: safePage, pages, pageSize };
}

const ALL_ROLE_CODES = ['ORGANISATION_ADMIN', 'IT_MANAGER', 'DEPARTMENT_MANAGER', 'TEAM_LEADER', 'SUPPORT_AGENT', 'EMPLOYEE'];

export const adminMethods = {
  // -------------------------------------------------------------------------
  // Approvals
  // -------------------------------------------------------------------------
  _approvalRows(ctx, { mine = true, status = 'PENDING' } = {}) {
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    if (!orgId) return [];
    const steps = this.db.approval_steps.filter((s) => s.organisation_id === orgId);
    const canDecide = ctx.permissions.has(P.APPROVAL_DECIDE);
    let scoped = steps;
    if (mine && canDecide) scoped = steps.filter((s) => s.approver_user_id === ctx.user.id);
    else if (!canDecide) {
      const ownRequests = new Set(
        this.db.service_requests
          .filter((r) => this.db.tickets.find((t) => t.id === r.ticket_id)?.requester_id === ctx.user.id)
          .map((r) => r.id)
      );
      scoped = steps.filter((s) => ownRequests.has(s.request_id));
    }
    if (status && status !== 'ALL') scoped = scoped.filter((s) => s.decision === status);

    return scoped.map((step) => {
      const request = this.db.service_requests.find((r) => r.id === step.request_id);
      const ticket = request ? this.db.tickets.find((t) => t.id === request.ticket_id) : null;
      const allSteps = this.db.approval_steps.filter((s) => s.request_id === step.request_id).sort((a, b) => a.step_order - b.step_order);
      const priorPending = allSteps.some((s) => s.step_order < step.step_order && s.decision !== 'APPROVED');
      const canDecideThis = step.decision === 'PENDING' && step.approver_user_id === ctx.user.id
        && ctx.permissions.has(P.APPROVAL_DECIDE) && !priorPending && !ctx.option.support;
      return {
        ...step,
        approver: step.approver_user_id ? this._enrichProfile(step.approver_user_id) : null,
        request,
        ticket: ticket ? this._enrichTicket(ticket, ctx) : null,
        requester: ticket ? this._enrichProfile(ticket.requester_id) : null,
        steps: allSteps.map((s) => ({ ...s, approver: s.approver_user_id ? this._enrichProfile(s.approver_user_id) : null })),
        can_decide: canDecideThis,
        is_current: !priorPending && step.decision === 'PENDING'
      };
    }).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  },

  _pendingApprovalsFor(ctx) {
    if (ctx.option.support) return [];
    const orgId = ctx.organisation?.id;
    if (!orgId) return [];
    if (ctx.permissions.has(P.APPROVAL_DECIDE)) {
      return this.db.approval_steps.filter((s) => s.organisation_id === orgId && s.decision === 'PENDING' && s.approver_user_id === ctx.user.id);
    }
    const ownRequests = new Set(
      this.db.service_requests
        .filter((r) => this.db.tickets.find((t) => t.id === r.ticket_id)?.requester_id === ctx.user.id)
        .map((r) => r.id)
    );
    return this.db.approval_steps.filter((s) => s.organisation_id === orgId && s.decision === 'PENDING' && ownRequests.has(s.request_id));
  },

  async listApprovals({ scope = 'mine', status = 'ALL', page = 1, pageSize = 20 } = {}) {
    const ctx = this._require(P.APPROVAL_VIEW);
    const mine = scope !== 'all' || !ctx.permissions.has(P.APPROVAL_VIEW);
    let rows = this._approvalRows(ctx, { mine, status });
    const counts = {
      pending: rows.filter((r) => r.decision === 'PENDING').length,
      approved: rows.filter((r) => r.decision === 'APPROVED').length,
      rejected: rows.filter((r) => r.decision === 'REJECTED').length,
      can_decide: rows.filter((r) => r.can_decide).length
    };
    const result = paginate(rows, page, pageSize);
    return { ...result, counts };
  },

  async decideApproval(stepId, { decision, comment = '' } = {}) {
    const ctx = this._require(P.APPROVAL_DECIDE);
    const org = this._requireWrite(ctx);
    if (!['APPROVED', 'REJECTED'].includes(decision)) fail('VALIDATION', 'Choose approve or reject.', 400);
    if (decision === 'REJECTED' && String(comment).trim().length < 5) fail('VALIDATION', 'Add a short reason when rejecting a request.', 400);
    const step = this.db.approval_steps.find((s) => s.id === stepId && s.organisation_id === org.id);
    if (!step) fail('NOT_FOUND', 'Approval step not found.', 404);
    if (step.approver_user_id !== ctx.user.id) fail('FORBIDDEN', 'This approval is assigned to another approver.', 403);
    if (step.decision !== 'PENDING') fail('CONFLICT', 'This approval has already been decided.', 409);
    const allSteps = this.db.approval_steps.filter((s) => s.request_id === step.request_id).sort((a, b) => a.step_order - b.step_order);
    const priorPending = allSteps.some((s) => s.step_order < step.step_order && s.decision !== 'APPROVED');
    if (priorPending) fail('CONFLICT', 'An earlier approval step must be completed first.', 409);
    const request = this.db.service_requests.find((r) => r.id === step.request_id);
    const ticket = request ? this.db.tickets.find((t) => t.id === request.ticket_id) : null;
    if (!request || !ticket) fail('NOT_FOUND', 'Linked service request was not found.', 404);

    const now = isoNow();
    step.decision = decision;
    step.decided_by = ctx.user.id;
    step.decided_at = now;
    step.comment = String(comment).trim() || null;

    if (decision === 'REJECTED') {
      request.fulfilment_status = 'REJECTED';
      for (const later of allSteps.filter((s) => s.step_order > step.step_order && s.decision === 'PENDING')) {
        later.decision = 'SKIPPED';
      }
      this._notify({
        organisation_id: org.id, recipient_id: ticket.requester_id, event_type: 'REQUEST_REJECTED',
        title: `Request rejected: ${ticket.ticket_number}`,
        body: `${ctx.user.full_name} rejected this request. ${step.comment || ''}`.trim(),
        link: `#/tickets/${ticket.id}`
      });
    } else {
      const next = allSteps.find((s) => s.step_order > step.step_order && s.decision === 'PENDING');
      if (next) {
        this._notify({
          organisation_id: org.id, recipient_id: next.approver_user_id, event_type: 'APPROVAL_REQUIRED',
          title: `Approval required: ${ticket.ticket_number}`,
          body: `${ctx.user.full_name} approved the previous step. Your decision is now required.`,
          link: '#/approvals'
        });
      } else {
        request.fulfilment_status = 'IN_FULFILMENT';
        this._notify({
          organisation_id: org.id, recipient_id: ticket.requester_id, event_type: 'REQUEST_APPROVED',
          title: `Request approved: ${ticket.ticket_number}`,
          body: 'All approvals are complete. The support team will now fulfil your request.',
          link: `#/tickets/${ticket.id}`
        });
      }
    }

    this.db.ticket_history.push({
      id: uid('th'), organisation_id: org.id, ticket_id: ticket.id, actor_id: ctx.user.id,
      event_type: decision === 'APPROVED' ? 'APPROVAL_APPROVED' : 'APPROVAL_REJECTED',
      old_value: null, new_value: decision,
      details: step.comment || `${step.approver_label} ${decision.toLowerCase()}`,
      created_at: now
    });
    this._audit({
      organisation_id: org.id, actor_id: ctx.user.id,
      action: decision === 'APPROVED' ? 'APPROVAL_APPROVED' : 'APPROVAL_REJECTED',
      target_type: 'approval_step', target_id: step.id,
      metadata: { request_id: request.id, ticket_id: ticket.id, comment: step.comment }
    });
    this._persist();
    return { ok: true, request: { ...request }, ticket: ticket.id };
  },

  // -------------------------------------------------------------------------
  // Assets
  // -------------------------------------------------------------------------
  async listAssets({ q = '', status, type, assignedTo, page = 1, pageSize = 20 } = {}) {
    const ctx = this._require(P.ASSET_VIEW);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    const canManage = ctx.permissions.has(P.ASSET_MANAGE) && !ctx.option.support;
    let rows = this.db.assets.filter((a) => a.organisation_id === orgId);
    if (!canManage && !ctx.permissions.has(P.TICKET_VIEW_ORG)) rows = rows.filter((a) => a.assigned_user_id === ctx.user.id);
    if (q) {
      const needle = String(q).toLowerCase();
      rows = rows.filter((a) => [a.name, a.asset_tag, a.serial_number, a.model].some((v) => String(v || '').toLowerCase().includes(needle)));
    }
    if (status && status !== 'ALL') rows = rows.filter((a) => a.status === status);
    if (type && type !== 'ALL') rows = rows.filter((a) => a.type === type);
    if (assignedTo) rows = rows.filter((a) => a.assigned_user_id === assignedTo);
    rows = rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const result = paginate(rows.map((a) => ({
      ...a,
      assigned_user: a.assigned_user_id ? this._enrichProfile(a.assigned_user_id) : null,
      department: a.department_id ? this.db.departments.find((d) => d.id === a.department_id) : null,
      open_tickets: this.db.tickets.filter((t) => t.asset_id === a.id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status)).length
    })), page, pageSize);
    return {
      ...result,
      can_manage: canManage,
      counts: {
        total: rows.length,
        assigned: rows.filter((a) => a.status === 'ASSIGNED').length,
        repair: rows.filter((a) => a.status === 'REPAIR').length,
        available: rows.filter((a) => a.status === 'AVAILABLE').length,
        warranty_expiring: rows.filter((a) => a.warranty_until && new Date(a.warranty_until).getTime() < Date.now() + 90 * 86_400_000 && new Date(a.warranty_until).getTime() > Date.now()).length
      }
    };
  },

  async saveAsset(payload = {}) {
    const ctx = this._require(P.ASSET_MANAGE);
    const org = this._requireWrite(ctx);
    const name = String(payload.name || '').trim();
    if (name.length < 2) fail('VALIDATION', 'Enter an asset name.', 400);
    const assetTag = String(payload.asset_tag || '').trim().toUpperCase();
    if (!assetTag) fail('VALIDATION', 'Enter a unique asset tag.', 400);
    if (this.db.assets.some((a) => a.organisation_id === org.id && a.asset_tag.toLowerCase() === assetTag.toLowerCase() && a.id !== payload.id)) {
      fail('DUPLICATE_ASSET_TAG', 'That asset tag is already in use.', 409);
    }
    const assignedUserId = payload.assigned_user_id || null;
    if (assignedUserId) this._requireSameOrg(assignedUserId, org.id);
    const data = {
      name,
      asset_tag: assetTag,
      serial_number: String(payload.serial_number || '').trim(),
      type: String(payload.type || 'LAPTOP').toUpperCase(),
      model: String(payload.model || '').trim(),
      status: String(payload.status || 'AVAILABLE').toUpperCase(),
      assigned_user_id: assignedUserId,
      department_id: payload.department_id || null,
      purchase_date: payload.purchase_date || null,
      warranty_until: payload.warranty_until || null,
      notes: String(payload.notes || '').trim()
    };
    let asset;
    if (payload.id) {
      asset = this.db.assets.find((a) => a.id === payload.id && a.organisation_id === org.id);
      if (!asset) fail('NOT_FOUND', 'Asset not found.', 404);
      Object.assign(asset, data);
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'ASSET_UPDATED', target_type: 'asset', target_id: asset.id, metadata: { asset_tag: asset.asset_tag } });
    } else {
      asset = { id: uid('ast'), organisation_id: org.id, ...data, created_at: isoNow() };
      this.db.assets.push(asset);
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'ASSET_CREATED', target_type: 'asset', target_id: asset.id, metadata: { asset_tag: asset.asset_tag } });
    }
    if (asset.assigned_user_id) {
      this._notify({
        organisation_id: org.id, recipient_id: asset.assigned_user_id, event_type: 'ASSET_ASSIGNED',
        title: `Asset assigned: ${asset.asset_tag}`, body: `${asset.name} is now assigned to you.`, link: '#/assets'
      });
    }
    this._persist();
    return asset;
  },

  async retireAsset(id) {
    const ctx = this._require(P.ASSET_MANAGE);
    const org = this._requireWrite(ctx);
    const asset = this.db.assets.find((a) => a.id === id && a.organisation_id === org.id);
    if (!asset) fail('NOT_FOUND', 'Asset not found.', 404);
    const open = this.db.tickets.filter((t) => t.asset_id === id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status));
    if (open.length) fail('ASSET_IN_USE', 'Close or unlink the open tickets linked to this asset first.', 409);
    asset.status = 'RETIRED';
    asset.assigned_user_id = null;
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'ASSET_RETIRED', target_type: 'asset', target_id: id, metadata: { asset_tag: asset.asset_tag } });
    this._persist();
    return asset;
  },

  // -------------------------------------------------------------------------
  // Knowledge base
  // -------------------------------------------------------------------------
  async listArticles({ q = '', category, status = 'ALL', page = 1, pageSize = 12, mine = false } = {}) {
    const ctx = this._require(P.KB_VIEW);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    const manage = ctx.permissions.has(P.KB_MANAGE) && !ctx.option.support;
    let rows = this.db.knowledge_articles.filter((a) => a.organisation_id === orgId);
    if (!manage) rows = rows.filter((a) => a.status === 'PUBLISHED' && a.visibility === 'ALL');
    if (q) {
      const needle = String(q).toLowerCase();
      rows = rows.filter((a) => [a.title, a.summary, a.body, a.category].some((v) => String(v || '').toLowerCase().includes(needle)));
    }
    if (category && category !== 'ALL') rows = rows.filter((a) => a.category === category);
    if (status && status !== 'ALL') rows = rows.filter((a) => a.status === status);
    if (mine) rows = rows.filter((a) => a.author_id === ctx.user.id);
    rows = rows.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
    const categories = [...new Set(this.db.knowledge_articles.filter((a) => a.organisation_id === orgId && (manage || a.status === 'PUBLISHED')).map((a) => a.category))];
    const result = paginate(rows.map((a) => ({ ...a, author: this._enrichProfile(a.author_id) })), page, pageSize);
    return { ...result, categories, can_manage: manage };
  },

  async getArticle(id) {
    const ctx = this._require(P.KB_VIEW);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    const article = this.db.knowledge_articles.find((a) => a.id === id && a.organisation_id === orgId);
    if (!article) fail('NOT_FOUND', 'Article not found.', 404);
    const manage = ctx.permissions.has(P.KB_MANAGE);
    if (!manage && (article.status !== 'PUBLISHED' || article.visibility === 'STAFF')) {
      fail('FORBIDDEN', 'This article is not published.', 403);
    }
    const related = this.db.knowledge_articles
      .filter((a) => a.id !== id && a.organisation_id === orgId && a.status === 'PUBLISHED' && a.category === article.category)
      .slice(0, 4)
      .map((a) => ({ id: a.id, title: a.title, summary: a.summary }));
    return { article: { ...article, author: this._enrichProfile(article.author_id) }, related, can_manage: manage };
  },

  async saveArticle(payload = {}) {
    const ctx = this._require(P.KB_MANAGE);
    const org = this._requireWrite(ctx);
    const title = String(payload.title || '').trim();
    const body = String(payload.body || '').trim();
    if (title.length < 6) fail('VALIDATION', 'Give the article a title of at least 6 characters.', 400);
    if (body.length < 40) fail('VALIDATION', 'Add at least 40 characters of guidance.', 400);
    const data = {
      title,
      summary: String(payload.summary || '').trim() || `${body.slice(0, 130)}…`,
      category: String(payload.category || 'General').trim(),
      body,
      visibility: payload.visibility === 'STAFF' ? 'STAFF' : 'ALL',
      status: ['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(payload.status) ? payload.status : 'DRAFT'
    };
    let article;
    if (payload.id) {
      article = this.db.knowledge_articles.find((a) => a.id === payload.id && a.organisation_id === org.id);
      if (!article) fail('NOT_FOUND', 'Article not found.', 404);
      Object.assign(article, data, { updated_at: isoNow() });
      if (data.status === 'PUBLISHED' && !article.published_at) article.published_at = isoNow();
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'KB_ARTICLE_UPDATED', target_type: 'knowledge_article', target_id: article.id, metadata: { title } });
    } else {
      article = {
        id: uid('kb'), organisation_id: org.id, ...data, author_id: ctx.user.id,
        published_at: data.status === 'PUBLISHED' ? isoNow() : null,
        updated_at: isoNow(), created_at: isoNow(), helpful_count: 0, not_helpful_count: 0
      };
      this.db.knowledge_articles.push(article);
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'KB_ARTICLE_CREATED', target_type: 'knowledge_article', target_id: article.id, metadata: { title } });
    }
    this._persist();
    return article;
  },

  async deleteArticle(id) {
    const ctx = this._require(P.KB_MANAGE);
    const org = this._requireWrite(ctx);
    const article = this.db.knowledge_articles.find((a) => a.id === id && a.organisation_id === org.id);
    if (!article) fail('NOT_FOUND', 'Article not found.', 404);
    this.db.knowledge_articles = this.db.knowledge_articles.filter((a) => a.id !== id);
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'KB_ARTICLE_DELETED', target_type: 'knowledge_article', target_id: id, metadata: { title: article.title } });
    this._persist();
    return { ok: true };
  },

  async rateArticle(id, { helpful } = {}) {
    const ctx = this._require(P.KB_VIEW);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    const article = this.db.knowledge_articles.find((a) => a.id === id && a.organisation_id === orgId);
    if (!article) fail('NOT_FOUND', 'Article not found.', 404);
    const existing = this.db.knowledge_feedback.find((f) => f.article_id === id && f.user_id === ctx.user.id);
    if (existing) {
      if (existing.helpful === Boolean(helpful)) return { ok: true, already: true };
      if (existing.helpful) article.helpful_count = Math.max(0, article.helpful_count - 1);
      else article.not_helpful_count = Math.max(0, article.not_helpful_count - 1);
    }
    const feedback = existing || { id: uid('kf'), organisation_id: orgId, article_id: id, user_id: ctx.user.id, created_at: isoNow() };
    feedback.helpful = Boolean(helpful);
    if (!existing) this.db.knowledge_feedback.push(feedback);
    if (helpful) article.helpful_count += 1; else article.not_helpful_count += 1;
    this._persist();
    return { ok: true };
  },

  // -------------------------------------------------------------------------
  // Notifications & preferences
  // -------------------------------------------------------------------------
  async listNotifications({ unread = false, page = 1, pageSize = 20 } = {}) {
    const ctx = this._context();
    let rows = this.db.notifications.filter((n) => n.recipient_id === ctx.user.id);
    if (unread) rows = rows.filter((n) => !n.read_at);
    rows = rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const result = paginate(rows, page, pageSize);
    return {
      ...result,
      unread: this.db.notifications.filter((n) => n.recipient_id === ctx.user.id && !n.read_at).length,
      groups: {
        today: rows.filter((n) => new Date(n.created_at).toDateString() === new Date().toDateString()).length,
        week: rows.filter((n) => new Date(n.created_at).getTime() > Date.now() - 7 * 86_400_000).length
      }
    };
  },

  async markNotificationRead(id) {
    const ctx = this._context();
    const notification = this.db.notifications.find((n) => n.id === id && n.recipient_id === ctx.user.id);
    if (!notification) fail('NOT_FOUND', 'Notification not found.', 404);
    if (!notification.read_at) notification.read_at = isoNow();
    this._persist();
    return { ok: true };
  },

  async markAllNotificationsRead() {
    const ctx = this._context();
    const now = isoNow();
    let count = 0;
    for (const notification of this.db.notifications) {
      if (notification.recipient_id === ctx.user.id && !notification.read_at) { notification.read_at = now; count += 1; }
    }
    this._persist();
    return { ok: true, count };
  },

  async dismissNotification(id) {
    const ctx = this._context();
    const before = this.db.notifications.length;
    this.db.notifications = this.db.notifications.filter((n) => !(n.id === id && n.recipient_id === ctx.user.id));
    if (before === this.db.notifications.length) fail('NOT_FOUND', 'Notification not found.', 404);
    this._persist();
    return { ok: true };
  },

  async getNotificationPreferences() {
    const ctx = this._context();
    let prefs = this.db.notification_preferences.find((p) => p.user_id === ctx.user.id && p.organisation_id === (ctx.organisation?.id || null));
    if (!prefs) {
      prefs = this.db.notification_preferences.find((p) => p.user_id === ctx.user.id);
    }
    if (!prefs) {
      prefs = {
        user_id: ctx.user.id, organisation_id: ctx.organisation?.id || null, in_app_enabled: true,
        email_enabled: true, sla_alerts: true, assignment_alerts: true, approval_alerts: true, digest_frequency: 'INSTANT'
      };
      this.db.notification_preferences.push(prefs);
    }
    return { ...prefs };
  },

  async updateNotificationPreferences(patch = {}) {
    const ctx = this._context();
    const prefs = await this.getNotificationPreferences();
    for (const key of ['in_app_enabled', 'email_enabled', 'sla_alerts', 'assignment_alerts', 'approval_alerts']) {
      if (key in patch) prefs[key] = Boolean(patch[key]);
    }
    if (['INSTANT', 'DAILY', 'WEEKLY', 'NEVER'].includes(patch.digest_frequency)) prefs.digest_frequency = patch.digest_frequency;
    this._audit({ organisation_id: ctx.organisation?.id || null, actor_id: ctx.user.id, action: 'NOTIFICATION_PREFERENCES_UPDATED', target_type: 'user', target_id: ctx.user.id });
    this._persist();
    return { ...prefs };
  },

  // -------------------------------------------------------------------------
  // Audit
  // -------------------------------------------------------------------------
  async listAudit({ q = '', action, actorId, from, to, page = 1, pageSize = 25 } = {}) {
    const ctx = this._require(P.AUDIT_VIEW);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    const platform = ctx.option.code === 'PLATFORM_SUPER_ADMIN' && !ctx.option.support;
    let rows = this.db.audit_logs.filter((a) => (platform || ctx.option.support ? true : a.organisation_id === orgId || a.organisation_id === null));
    if (ctx.option.support) rows = rows.filter((a) => a.organisation_id === orgId);
    if (q) {
      const needle = String(q).toLowerCase();
      rows = rows.filter((a) => [a.action, a.target_type, a.target_id, this._enrichProfile(a.actor_id).full_name, JSON.stringify(a.metadata || {})].some((v) => String(v || '').toLowerCase().includes(needle)));
    }
    if (action && action !== 'ALL') rows = rows.filter((a) => a.action === action);
    if (actorId) rows = rows.filter((a) => a.actor_id === actorId);
    if (from) rows = rows.filter((a) => new Date(a.created_at) >= new Date(from));
    if (to) rows = rows.filter((a) => new Date(a.created_at) <= new Date(`${to}T23:59:59Z`));
    rows = rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const result = paginate(rows.map((a) => ({ ...a, actor: this._enrichProfile(a.actor_id) })), page, pageSize);
    const actions = [...new Set(this.db.audit_logs.map((a) => a.action))].sort();
    const actors = [...new Map(rows.filter((a) => a.actor_id).map((a) => [a.actor_id, { id: a.actor_id, name: this._enrichProfile(a.actor_id).full_name }])).values()];
    return { ...result, actions, actors };
  },

  async exportAudit({ from, to } = {}) {
    const ctx = this._require(P.AUDIT_VIEW);
    if (ctx.option.support) fail('READ_ONLY_SUPPORT', 'Audit exports are disabled during support access sessions.', 403);
    const { items } = await this.listAudit({ from, to, page: 1, pageSize: 100000 });
    const rows = items.map((a) => ({
      timestamp: a.created_at,
      actor: a.actor?.full_name || 'System',
      action: a.action,
      target_type: a.target_type || '',
      target_id: a.target_id || '',
      organisation_id: a.organisation_id || 'platform',
      details: a.metadata ? JSON.stringify(a.metadata) : ''
    }));
    this._audit({ organisation_id: ctx.organisation?.id || null, actor_id: ctx.user.id, action: 'AUDIT_EXPORTED', target_type: 'audit_log', target_id: null, metadata: { rows: rows.length, from, to } });
    this._persist();
    return toCsv(rows, [
      { label: 'Timestamp (UTC)', key: 'timestamp' },
      { label: 'Actor', key: 'actor' },
      { label: 'Action', key: 'action' },
      { label: 'Target type', key: 'target_type' },
      { label: 'Target id', key: 'target_id' },
      { label: 'Organisation', key: 'organisation_id' },
      { label: 'Details', key: 'details' }
    ]);
  },

  // -------------------------------------------------------------------------
  // Users & roles
  // -------------------------------------------------------------------------
  async listMembers({ q = '', status = 'ALL', role, departmentId, page = 1, pageSize = 20 } = {}) {
    const ctx = this._require(P.USER_MANAGE);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    const memberships = this.db.memberships.filter((m) => m.organisation_id === orgId);
    let rows = memberships.map((membership) => {
      const profile = this._enrichProfile(membership.user_id);
      const roles = this.db.user_roles
        .filter((ur) => ur.user_id === membership.user_id && ur.organisation_id === orgId)
        .map((ur) => this.db.roles.find((r) => r.id === ur.role_id))
        .filter(Boolean)
        .map((r) => ({ id: r.id, code: r.code, name: r.name, label: ROLE_META[r.code]?.label || r.name }));
      const department = membership.department_id ? this.db.departments.find((d) => d.id === membership.department_id) : null;
      return {
        ...membership,
        id: membership.id,
        membership_id: membership.id,
        profile,
        full_name: profile.full_name,
        email: profile.email,
        last_login_at: profile.last_login_at,
        profile_status: profile.status,
        roles,
        role_code: roles[0]?.code || null,
        role_name: roles[0]?.label || 'No role',
        department,
        open_tickets: this.db.tickets.filter((t) => t.assigned_agent_id === profile.id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status)).length
      };
    });
    if (q) {
      const needle = String(q).toLowerCase();
      rows = rows.filter((r) => [r.full_name, r.email, r.job_title, r.department?.name].some((v) => String(v || '').toLowerCase().includes(needle)));
    }
    if (status && status !== 'ALL') rows = rows.filter((r) => r.status === status);
    if (role && role !== 'ALL') rows = rows.filter((r) => r.role_code === role);
    if (departmentId) rows = rows.filter((r) => r.department_id === departmentId);
    rows.sort((a, b) => a.full_name.localeCompare(b.full_name));
    const result = paginate(rows, page, pageSize);
    return {
      ...result,
      counts: {
        total: rows.length,
        active: rows.filter((r) => r.status === 'ACTIVE').length,
        invited: rows.filter((r) => r.status === 'INVITED').length,
        inactive: rows.filter((r) => r.status === 'INACTIVE').length,
        seats: this.db.subscriptions.find((s) => s.organisation_id === orgId)?.seats || 0
      },
      roles: this._rolesForOrg(orgId).map((r) => ({ code: r.code, name: r.name, id: r.id })),
      departments: this.db.departments.filter((d) => d.organisation_id === orgId)
    };
  },

  _rolesForOrg(orgId) {
    const existing = this.db.roles.filter((r) => r.organisation_id === orgId);
    const byCode = new Map(existing.map((r) => [r.code, r]));
    return ALL_ROLE_CODES.map((code) => byCode.get(code) || { id: null, code, name: ROLE_META[code]?.label || code });
  },

  _ensureRole(orgId, code) {
    let role = this.db.roles.find((r) => r.organisation_id === orgId && r.code === code);
    if (role) return role;
    role = {
      id: uid('role'), organisation_id: orgId, code,
      name: ROLE_META[code]?.label || code, description: `${ROLE_META[code]?.label || code} role`, is_system: true,
      level: { ORGANISATION_ADMIN: 90, IT_MANAGER: 80, DEPARTMENT_MANAGER: 70, TEAM_LEADER: 60, SUPPORT_AGENT: 50, EMPLOYEE: 10 }[code] || 10
    };
    this.db.roles.push(role);
    for (const permissionCode of ROLE_PERMISSIONS[code] || []) {
      const permission = this.db.permissions.find((p) => p.code === permissionCode);
      if (permission) this.db.role_permissions.push({ role_id: role.id, permission_id: permission.id });
    }
    return role;
  },

  async inviteUser(payload = {}) {
    const ctx = this._require(P.USER_MANAGE);
    const org = this._requireWrite(ctx);
    if (!ctx.permissions.has(P.ROLE_MANAGE) && payload.role_code && payload.role_code !== 'EMPLOYEE') {
      fail('FORBIDDEN', 'Only administrators who can manage roles may invite privileged users.', 403);
    }
    const email = String(payload.email || '').trim().toLowerCase();
    const fullName = String(payload.full_name || '').trim();
    if (!isEmail(email)) fail('VALIDATION', 'Enter a valid email address.', 400);
    if (fullName.length < 2) fail('VALIDATION', 'Enter the person’s full name.', 400);
    const requestedRole = String(payload.role_code || 'EMPLOYEE').trim().toUpperCase();
    if (requestedRole === 'PLATFORM_SUPER_ADMIN') fail('FORBIDDEN', 'Platform roles cannot be assigned from a tenant workspace.', 403);
    if (!ALL_ROLE_CODES.includes(requestedRole)) fail('VALIDATION', 'Choose a valid team role.', 400);
    const roleCode = requestedRole;
    if (this.db.memberships.some((m) => m.organisation_id === org.id && this.db.profiles.find((p) => p.id === m.user_id)?.email.toLowerCase() === email)) {
      fail('DUPLICATE_MEMBER', 'That person is already a member of this organisation.', 409);
    }
    const subscription = this.db.subscriptions.find((s) => s.organisation_id === org.id);
    const plan = this.db.plans.find((p) => p.id === subscription?.plan_id);
    const memberCount = this.db.memberships.filter((m) => m.organisation_id === org.id && m.status !== 'INACTIVE').length;
    if (plan && memberCount >= plan.user_limit) fail('SEAT_LIMIT', `Your ${plan.name} plan allows ${plan.user_limit} users. Upgrade the plan to add more.`, 409);
    if (payload.department_id) {
      const dept = this.db.departments.find((d) => d.id === payload.department_id && d.organisation_id === org.id);
      if (!dept) fail('VALIDATION', 'Choose a department in this organisation.', 400);
    }
    let profile = this.db.profiles.find((p) => p.email.toLowerCase() === email);
    if (!profile) {
      profile = {
        id: uid('usr'), email, full_name: fullName, title: String(payload.job_title || '').trim(),
        phone: '', status: 'ACTIVE', last_login_at: null, created_at: isoNow()
      };
      this.db.profiles.push(profile);
    }
    const membership = {
      id: uid('mem'), organisation_id: org.id, user_id: profile.id, status: payload.send_invite === false ? 'ACTIVE' : 'INVITED',
      department_id: payload.department_id || null, job_title: String(payload.job_title || '').trim(), created_at: isoNow()
    };
    this.db.memberships.push(membership);
    const role = this._ensureRole(org.id, roleCode);
    this.db.user_roles.push({ id: uid('ur'), user_id: profile.id, organisation_id: org.id, role_id: role.id });
    this.db.notification_preferences.push({
      user_id: profile.id, organisation_id: org.id, in_app_enabled: true, email_enabled: true,
      sla_alerts: true, assignment_alerts: true, approval_alerts: true, digest_frequency: 'INSTANT'
    });
    if (payload.send_invite !== false) {
      this._notify({
        organisation_id: org.id, recipient_id: profile.id, event_type: 'WELCOME',
        title: `Welcome to ${org.name}`, body: 'Your workspace account is ready. Sign in with the demo password to get started.', link: '#/dashboard'
      });
    }
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'USER_INVITED', target_type: 'membership', target_id: membership.id, metadata: { email, role: roleCode, department: payload.department_id || null } });
    this._persist();
    return { membership, profile, role: roleCode, invite: { email, demo_password_hint: 'NexusOps#2026' } };
  },

  async updateMember(membershipId, payload = {}) {
    const ctx = this._require(P.USER_MANAGE);
    const org = this._requireWrite(ctx);
    const membership = this.db.memberships.find((m) => m.id === membershipId && m.organisation_id === org.id);
    if (!membership) fail('NOT_FOUND', 'Membership not found.', 404);
    const profile = this._enrichProfile(membership.user_id);
    if (payload.department_id) {
      const dept = this.db.departments.find((d) => d.id === payload.department_id && d.organisation_id === org.id);
      if (!dept) fail('VALIDATION', 'Choose a department in this organisation.', 400);
      membership.department_id = dept.id;
    } else if (payload.department_id === null) membership.department_id = null;
    if (payload.job_title != null) membership.job_title = String(payload.job_title).trim();
    if (payload.status && ['ACTIVE', 'INACTIVE', 'INVITED'].includes(payload.status)) {
      if (payload.status === 'INACTIVE' && membership.user_id === ctx.user.id) fail('VALIDATION', 'You cannot deactivate your own membership.', 400);
      if (payload.status === 'INACTIVE' && this._isLastOrgAdmin(org.id, membership.user_id)) {
        fail('LAST_ADMIN', 'Promote another organisation admin before deactivating this one.', 409);
      }
      membership.status = payload.status;
      if (payload.status === 'INACTIVE') {
        this.db.team_members = this.db.team_members.filter((tm) => !(tm.user_id === membership.user_id && tm.organisation_id === org.id));
        for (const ticket of this.db.tickets) {
          if (ticket.organisation_id === org.id && ticket.assigned_agent_id === membership.user_id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(ticket.status)) {
            ticket.assigned_agent_id = null;
            ticket.updated_at = isoNow();
            ticket.version += 1;
          }
        }
      }
    }
    if (payload.role_code) {
      if (!ctx.permissions.has(P.ROLE_MANAGE)) fail('FORBIDDEN', 'You cannot change roles.', 403);
      if (!ALL_ROLE_CODES.includes(payload.role_code)) fail('VALIDATION', 'Invalid role.', 400);
      if (membership.user_id === ctx.user.id && payload.role_code !== 'ORGANISATION_ADMIN' && this._isLastOrgAdmin(org.id, ctx.user.id)) {
        fail('LAST_ADMIN', 'You are the last organisation admin. Promote another admin first.', 409);
      }
      const role = this._ensureRole(org.id, payload.role_code);
      this.db.user_roles = this.db.user_roles.filter((ur) => !(ur.user_id === membership.user_id && ur.organisation_id === org.id));
      this.db.user_roles.push({ id: uid('ur'), user_id: membership.user_id, organisation_id: org.id, role_id: role.id });
      if (!['SUPPORT_AGENT', 'TEAM_LEADER'].includes(payload.role_code)) {
        this.db.team_members = this.db.team_members.filter((tm) => !(tm.user_id === membership.user_id && tm.organisation_id === org.id));
      }
    }
    this._audit({
      organisation_id: org.id, actor_id: ctx.user.id, action: payload.role_code ? 'ROLE_ASSIGNED' : 'MEMBER_UPDATED',
      target_type: 'membership', target_id: membership.id,
      metadata: { user: profile.full_name, role: payload.role_code || undefined, status: membership.status, department: membership.department_id }
    });
    this._notify({
      organisation_id: org.id, recipient_id: membership.user_id, event_type: 'MEMBERSHIP_UPDATED',
      title: 'Your workspace profile was updated', body: `${ctx.user.full_name} updated your membership details.`, link: '#/settings'
    });
    this._persist();
    return membership;
  },

  _isLastOrgAdmin(orgId, userId) {
    const adminRoleIds = new Set(this.db.roles.filter((r) => r.organisation_id === orgId && r.code === 'ORGANISATION_ADMIN').map((r) => r.id));
    const admins = this.db.user_roles.filter((ur) => ur.organisation_id === orgId && adminRoleIds.has(ur.role_id) && ur.user_id !== userId);
    return admins.length === 0;
  },

  async resendInvite(membershipId) {
    const ctx = this._require(P.USER_MANAGE);
    const org = this._requireWrite(ctx);
    const membership = this.db.memberships.find((m) => m.id === membershipId && m.organisation_id === org.id);
    if (!membership) fail('NOT_FOUND', 'Membership not found.', 404);
    membership.status = membership.status === 'INVITED' ? 'INVITED' : membership.status;
    this._notify({
      organisation_id: org.id, recipient_id: membership.user_id, event_type: 'INVITE_RESENT',
      title: `Invitation to ${org.name}`, body: 'Your workspace invitation was resent. Demo password: NexusOps#2026.', link: '#/login'
    });
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'INVITE_RESENT', target_type: 'membership', target_id: membership.id });
    this._persist();
    return { ok: true };
  },

  // -------------------------------------------------------------------------
  // Departments
  // -------------------------------------------------------------------------
  async listDepartments() {
    const ctx = this._require(P.TEAM_MANAGE);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    return this.db.departments.filter((d) => d.organisation_id === orgId).map((d) => ({
      ...d,
      manager: d.manager_user_id ? this._enrichProfile(d.manager_user_id) : null,
      members: this.db.memberships.filter((m) => m.organisation_id === orgId && m.department_id === d.id && m.status !== 'INACTIVE').length,
      open_tickets: this.db.tickets.filter((t) => t.organisation_id === orgId && t.department_id === d.id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status)).length,
      teams: this.db.teams.filter((t) => t.department_id === d.id).length
    }));
  },

  async saveDepartment(payload = {}) {
    const ctx = this._require(P.TEAM_MANAGE);
    const org = this._requireWrite(ctx);
    const name = String(payload.name || '').trim();
    if (name.length < 2) fail('VALIDATION', 'Enter a department name.', 400);
    if (this.db.departments.some((d) => d.organisation_id === org.id && d.name.toLowerCase() === name.toLowerCase() && d.id !== payload.id)) {
      fail('DUPLICATE_DEPARTMENT', 'A department with that name already exists.', 409);
    }
    if (payload.manager_user_id) this._requireSameOrg(payload.manager_user_id, org.id);
    let department;
    if (payload.id) {
      department = this.db.departments.find((d) => d.id === payload.id && d.organisation_id === org.id);
      if (!department) fail('NOT_FOUND', 'Department not found.', 404);
      Object.assign(department, { name, description: String(payload.description || '').trim(), manager_user_id: payload.manager_user_id || null });
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'DEPARTMENT_UPDATED', target_type: 'department', target_id: department.id, metadata: { name } });
    } else {
      department = {
        id: uid('dep'), organisation_id: org.id, name, description: String(payload.description || '').trim(),
        manager_user_id: payload.manager_user_id || null, created_at: isoNow()
      };
      this.db.departments.push(department);
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'DEPARTMENT_CREATED', target_type: 'department', target_id: department.id, metadata: { name } });
    }
    this._persist();
    return department;
  },

  async deleteDepartment(id) {
    const ctx = this._require(P.TEAM_MANAGE);
    const org = this._requireWrite(ctx);
    const department = this.db.departments.find((d) => d.id === id && d.organisation_id === org.id);
    if (!department) fail('NOT_FOUND', 'Department not found.', 404);
    const members = this.db.memberships.filter((m) => m.department_id === id && m.status !== 'INACTIVE');
    if (members.length) fail('DEPARTMENT_IN_USE', `Move ${members.length} member${members.length === 1 ? '' : 's'} to another department first.`, 409);
    const teams = this.db.teams.filter((t) => t.department_id === id);
    if (teams.length) fail('DEPARTMENT_IN_USE', 'Delete or reassign the teams in this department first.', 409);
    this.db.departments = this.db.departments.filter((d) => d.id !== id);
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'DEPARTMENT_DELETED', target_type: 'department', target_id: id, metadata: { name: department.name } });
    this._persist();
    return { ok: true };
  },

  // -------------------------------------------------------------------------
  // Teams
  // -------------------------------------------------------------------------
  async listTeams() {
    const ctx = this._require(P.TEAM_MANAGE);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    return this.db.teams.filter((t) => t.organisation_id === orgId).map((team) => {
      const members = this.db.team_members.filter((tm) => tm.team_id === team.id).map((tm) => ({
        ...tm, user: this._enrichProfile(tm.user_id)
      }));
      const open = this.db.tickets.filter((t) => t.assigned_team_id === team.id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status));
      return {
        ...team,
        department: this.db.departments.find((d) => d.id === team.department_id) || null,
        members,
        member_count: members.length,
        open_tickets: open.length,
        unassigned: open.filter((t) => !t.assigned_agent_id).length
      };
    });
  },

  async saveTeam(payload = {}) {
    const ctx = this._require(P.TEAM_MANAGE);
    const org = this._requireWrite(ctx);
    const name = String(payload.name || '').trim();
    if (name.length < 2) fail('VALIDATION', 'Enter a team name.', 400);
    if (payload.department_id) {
      const dept = this.db.departments.find((d) => d.id === payload.department_id && d.organisation_id === org.id);
      if (!dept) fail('VALIDATION', 'Choose a department in this organisation.', 400);
    }
    let team;
    if (payload.id) {
      team = this.db.teams.find((t) => t.id === payload.id && t.organisation_id === org.id);
      if (!team) fail('NOT_FOUND', 'Team not found.', 404);
      Object.assign(team, {
        name, description: String(payload.description || '').trim(),
        department_id: payload.department_id || null,
        active: payload.active !== false, auto_assign: Boolean(payload.auto_assign)
      });
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'TEAM_UPDATED', target_type: 'team', target_id: team.id, metadata: { name } });
    } else {
      team = {
        id: uid('team'), organisation_id: org.id, department_id: payload.department_id || null, name,
        description: String(payload.description || '').trim(), active: true,
        auto_assign: Boolean(payload.auto_assign), created_at: isoNow()
      };
      this.db.teams.push(team);
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'TEAM_CREATED', target_type: 'team', target_id: team.id, metadata: { name } });
    }
    this._persist();
    return team;
  },

  async deleteTeam(id) {
    const ctx = this._require(P.TEAM_MANAGE);
    const org = this._requireWrite(ctx);
    const team = this.db.teams.find((t) => t.id === id && t.organisation_id === org.id);
    if (!team) fail('NOT_FOUND', 'Team not found.', 404);
    const open = this.db.tickets.filter((t) => t.assigned_team_id === id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status));
    if (open.length) fail('TEAM_IN_USE', 'Reassign the open tickets owned by this team first.', 409);
    this.db.teams = this.db.teams.filter((t) => t.id !== id);
    this.db.team_members = this.db.team_members.filter((tm) => tm.team_id !== id);
    for (const category of this.db.ticket_categories) if (category.default_team_id === id) category.default_team_id = null;
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'TEAM_DELETED', target_type: 'team', target_id: id, metadata: { name: team.name } });
    this._persist();
    return { ok: true };
  },

  async addTeamMember(teamId, { user_id, is_leader = false, skills = [], capacity = 10, availability_status = 'AVAILABLE' } = {}) {
    const ctx = this._require(P.TEAM_MANAGE);
    const org = this._requireWrite(ctx);
    const team = this.db.teams.find((t) => t.id === teamId && t.organisation_id === org.id);
    if (!team) fail('NOT_FOUND', 'Team not found.', 404);
    this._requireSameOrg(user_id, org.id);
    if (this.db.team_members.some((tm) => tm.team_id === teamId && tm.user_id === user_id)) fail('DUPLICATE_MEMBER', 'That person is already in this team.', 409);
    const member = {
      id: uid('tm'), team_id: teamId, user_id, organisation_id: org.id,
      is_leader: Boolean(is_leader), skills: Array.isArray(skills) ? skills : String(skills || '').split(',').map((s) => s.trim()).filter(Boolean),
      availability_status, capacity: Math.max(1, Number(capacity) || 10), created_at: isoNow()
    };
    this.db.team_members.push(member);
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'TEAM_MEMBER_ADDED', target_type: 'team', target_id: teamId, metadata: { user_id, is_leader: member.is_leader } });
    this._persist();
    return { ...member, user: this._enrichProfile(user_id) };
  },

  async updateTeamMember(teamMemberId, payload = {}) {
    const ctx = this._require(P.TEAM_MANAGE);
    const org = this._requireWrite(ctx);
    const member = this.db.team_members.find((tm) => tm.id === teamMemberId && tm.organisation_id === org.id);
    if (!member) fail('NOT_FOUND', 'Team member not found.', 404);
    if ('is_leader' in payload) member.is_leader = Boolean(payload.is_leader);
    if ('skills' in payload) member.skills = Array.isArray(payload.skills) ? payload.skills : String(payload.skills || '').split(',').map((s) => s.trim()).filter(Boolean);
    if ('capacity' in payload) member.capacity = Math.max(1, Number(payload.capacity) || 10);
    if (['AVAILABLE', 'BUSY', 'AWAY'].includes(payload.availability_status)) member.availability_status = payload.availability_status;
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'TEAM_MEMBER_UPDATED', target_type: 'team_member', target_id: member.id });
    this._persist();
    return member;
  },

  async removeTeamMember(teamMemberId) {
    const ctx = this._require(P.TEAM_MANAGE);
    const org = this._requireWrite(ctx);
    const member = this.db.team_members.find((tm) => tm.id === teamMemberId && tm.organisation_id === org.id);
    if (!member) fail('NOT_FOUND', 'Team member not found.', 404);
    const open = this.db.tickets.filter((t) => t.assigned_agent_id === member.user_id && t.assigned_team_id === member.team_id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status));
    if (open.length) fail('MEMBER_IN_USE', 'Reassign this person’s open tickets before removing them from the team.', 409);
    this.db.team_members = this.db.team_members.filter((tm) => tm.id !== teamMemberId);
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'TEAM_MEMBER_REMOVED', target_type: 'team', target_id: member.team_id, metadata: { user_id: member.user_id } });
    this._persist();
    return { ok: true };
  },

  // -------------------------------------------------------------------------
  // Categories & service catalogue
  // -------------------------------------------------------------------------
  async listCategories() {
    const ctx = this._requireAny([P.CATEGORY_MANAGE, P.TICKET_CREATE, P.TICKET_VIEW_ORG, P.KB_MANAGE]);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    return {
      categories: this.db.ticket_categories.filter((c) => c.organisation_id === orgId).map((c) => ({
        ...c,
        default_team: this.db.teams.find((t) => t.id === c.default_team_id) || null,
        sla_policy: this.db.sla_policies.find((p) => p.id === c.sla_policy_id) || null,
        open_tickets: this.db.tickets.filter((t) => t.category_id === c.id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status)).length
      })),
      teams: this.db.teams.filter((t) => t.organisation_id === orgId && t.active),
      policies: this.db.sla_policies.filter((p) => p.organisation_id === orgId && p.active)
    };
  },

  async saveCategory(payload = {}) {
    const ctx = this._require(P.CATEGORY_MANAGE);
    const org = this._requireWrite(ctx);
    const name = String(payload.name || '').trim();
    if (name.length < 2) fail('VALIDATION', 'Enter a category name.', 400);
    if (this.db.ticket_categories.some((c) => c.organisation_id === org.id && c.name.toLowerCase() === name.toLowerCase() && c.id !== payload.id)) {
      fail('DUPLICATE_CATEGORY', 'A category with that name already exists.', 409);
    }
    let teamId = payload.default_team_id || null;
    if (teamId) {
      const team = this.db.teams.find((t) => t.id === teamId && t.organisation_id === org.id);
      if (!team) fail('VALIDATION', 'Choose a team in this organisation.', 400);
    }
    let policyId = payload.sla_policy_id || null;
    if (policyId) {
      const policy = this.db.sla_policies.find((p) => p.id === policyId && p.organisation_id === org.id && p.active);
      if (!policy) fail('VALIDATION', 'Choose an active SLA policy.', 400);
    }
    const data = {
      name,
      description: String(payload.description || '').trim(),
      default_team_id: teamId,
      kind: payload.kind === 'SERVICE_REQUEST' ? 'SERVICE_REQUEST' : 'INCIDENT',
      default_priority: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(payload.default_priority) ? payload.default_priority : 'MEDIUM',
      active: payload.active !== false,
      sla_policy_id: policyId
    };
    let category;
    if (payload.id) {
      category = this.db.ticket_categories.find((c) => c.id === payload.id && c.organisation_id === org.id);
      if (!category) fail('NOT_FOUND', 'Category not found.', 404);
      Object.assign(category, data);
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'CATEGORY_UPDATED', target_type: 'ticket_category', target_id: category.id, metadata: { name } });
    } else {
      category = { id: uid('cat'), organisation_id: org.id, ...data };
      this.db.ticket_categories.push(category);
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'CATEGORY_CREATED', target_type: 'ticket_category', target_id: category.id, metadata: { name } });
    }
    this._persist();
    return category;
  },

  async deleteCategory(id) {
    const ctx = this._require(P.CATEGORY_MANAGE);
    const org = this._requireWrite(ctx);
    const category = this.db.ticket_categories.find((c) => c.id === id && c.organisation_id === org.id);
    if (!category) fail('NOT_FOUND', 'Category not found.', 404);
    const open = this.db.tickets.filter((t) => t.category_id === id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status));
    if (open.length) fail('CATEGORY_IN_USE', 'Reassign or deactivate instead: open tickets still use this category.', 409);
    this.db.ticket_categories = this.db.ticket_categories.filter((c) => c.id !== id);
    this.db.request_catalog = this.db.request_catalog.filter((r) => r.category_id !== id);
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'CATEGORY_DELETED', target_type: 'ticket_category', target_id: id, metadata: { name: category.name } });
    this._persist();
    return { ok: true };
  },

  async getRequestCatalog() {
    const ctx = this._context();
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    const categories = this.db.ticket_categories.filter((c) => c.organisation_id === orgId && c.active);
    const catalog = this.db.request_catalog.filter((r) => r.organisation_id === orgId && r.active);
    return {
      categories: categories.map((c) => ({ ...c, default_team: this.db.teams.find((t) => t.id === c.default_team_id) || null })),
      catalog,
      teams: this.db.teams.filter((t) => t.organisation_id === orgId && t.active)
    };
  },

  // -------------------------------------------------------------------------
  // SLA policies & calendars
  // -------------------------------------------------------------------------
  async listSlaPolicies() {
    const ctx = this._require(P.SLA_CONFIGURE);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    const calendar = this.db.business_calendars.find((c) => c.organisation_id === orgId && c.is_default)
      || this.db.business_calendars.find((c) => c.organisation_id === orgId);
    return {
      policies: this.db.sla_policies.filter((p) => p.organisation_id === orgId).map((p) => ({
        ...p,
        calendar: this.db.business_calendars.find((c) => c.id === p.calendar_id) || calendar,
        open_tickets: this.db.tickets.filter((t) => t.sla_policy_id === p.id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status)).length
      })),
      calendars: this.db.business_calendars.filter((c) => c.organisation_id === orgId),
      calendar
    };
  },

  async saveSlaPolicy(payload = {}) {
    const ctx = this._require(P.SLA_CONFIGURE);
    const org = this._requireWrite(ctx);
    const name = String(payload.name || '').trim();
    if (name.length < 2) fail('VALIDATION', 'Enter a policy name.', 400);
    if (!['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(payload.priority)) fail('VALIDATION', 'Choose a priority.', 400);
    const response = Math.max(5, Number(payload.response_minutes) || 60);
    const resolution = Math.max(response, Number(payload.resolution_minutes) || 480);
    const wantsActive = payload.active !== false;
    if (wantsActive && this.db.sla_policies.some((p) => p.organisation_id === org.id && p.priority === payload.priority && p.active && p.id !== payload.id)) {
      fail('DUPLICATE_SLA', 'An active policy already exists for that priority. Deactivate it first.', 409);
    }
    const calendar = this.db.business_calendars.find((c) => c.id === payload.calendar_id && c.organisation_id === org.id)
      || this.db.business_calendars.find((c) => c.organisation_id === org.id && c.is_default);
    const data = {
      name, priority: payload.priority, response_minutes: response, resolution_minutes: resolution,
      calendar_id: calendar?.id || null,
      warning_percent: Math.min(90, Math.max(10, Number(payload.warning_percent) || 25)),
      active: payload.active !== false
    };
    let policy;
    if (payload.id) {
      policy = this.db.sla_policies.find((p) => p.id === payload.id && p.organisation_id === org.id);
      if (!policy) fail('NOT_FOUND', 'SLA policy not found.', 404);
      Object.assign(policy, data);
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'SLA_POLICY_UPDATED', target_type: 'sla_policy', target_id: policy.id, metadata: { priority: policy.priority, response_minutes: response, resolution_minutes: resolution } });
    } else {
      policy = { id: uid('sla'), organisation_id: org.id, ...data, created_at: isoNow() };
      this.db.sla_policies.push(policy);
      this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'SLA_POLICY_CREATED', target_type: 'sla_policy', target_id: policy.id, metadata: { priority: policy.priority, response_minutes: response, resolution_minutes: resolution } });
    }
    this._persist();
    return policy;
  },

  async saveBusinessCalendar(payload = {}) {
    const ctx = this._require(P.SLA_CONFIGURE);
    const org = this._requireWrite(ctx);
    let calendar = payload.id
      ? this.db.business_calendars.find((c) => c.id === payload.id && c.organisation_id === org.id)
      : this.db.business_calendars.find((c) => c.organisation_id === org.id && c.is_default);
    if (!calendar) fail('NOT_FOUND', 'Business calendar not found.', 404);
    const next = {
      timezone: payload.timezone || calendar.timezone,
      working_hours: payload.working_hours || calendar.working_hours,
      holidays: payload.holidays || calendar.holidays,
      name: payload.name || calendar.name
    };
    const errors = validateCalendar(next);
    if (errors.length) fail('VALIDATION', errors.join('. '), 400);
    Object.assign(calendar, next);
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'CALENDAR_UPDATED', target_type: 'business_calendar', target_id: calendar.id, metadata: { timezone: calendar.timezone } });
    this._persist();
    return calendar;
  },

  // -------------------------------------------------------------------------
  // Organisation settings
  // -------------------------------------------------------------------------
  async getOrganisation() {
    const ctx = this._context();
    if (ctx.option.support) fail('FORBIDDEN', 'Organisation settings are not available in a support session.', 403);
    const orgId = ctx.organisation?.id;
    const org = this.db.organisations.find((o) => o.id === orgId);
    if (!org) fail('NOT_FOUND', 'Organisation not found.', 404);
    const subscription = this.db.subscriptions.find((s) => s.organisation_id === org.id);
    return {
      organisation: org,
      subscription,
      plan: this.db.plans.find((p) => p.id === subscription?.plan_id) || null,
      plans: this.db.plans,
      usage: {
        members: this.db.memberships.filter((m) => m.organisation_id === org.id && m.status !== 'INACTIVE').length,
        departments: this.db.departments.filter((d) => d.organisation_id === org.id).length,
        teams: this.db.teams.filter((t) => t.organisation_id === org.id).length,
        tickets: this.db.tickets.filter((t) => t.organisation_id === org.id).length,
        storage_mb: Math.round(this.db.ticket_attachments.filter((a) => a.organisation_id === org.id).reduce((s, a) => s + (a.size_bytes || 0), 0) / 1048576 * 10) / 10
      }
    };
  },

  async updateOrganisation(payload = {}) {
    const ctx = this._require(P.ORG_MANAGE);
    const org = this._requireWrite(ctx);
    const name = payload.name != null ? String(payload.name).trim() : org.name;
    if (name.length < 2) fail('VALIDATION', 'Enter an organisation name.', 400);
    const supportEmail = payload.support_email != null ? String(payload.support_email).trim().toLowerCase() : org.support_email;
    if (supportEmail && !isEmail(supportEmail)) fail('VALIDATION', 'Enter a valid support email address.', 400);
    if (payload.timezone) {
      try { new Intl.DateTimeFormat('en-GB', { timeZone: payload.timezone }); }
      catch { fail('VALIDATION', 'Choose a valid IANA timezone.', 400); }
    }
    const prefix = String(payload.ticket_prefix ?? org.settings?.ticket_prefix ?? 'NX').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'NX';
    const autoClose = Math.max(1, Math.min(60, Number(payload.auto_close_days ?? org.settings?.auto_close_days ?? 7)));
    const reopen = Math.max(1, Math.min(60, Number(payload.reopen_window_days ?? org.settings?.reopen_window_days ?? 7)));
    Object.assign(org, {
      name,
      industry: payload.industry != null ? String(payload.industry).trim() : org.industry,
      website: payload.website != null ? String(payload.website).trim() : org.website,
      support_email: supportEmail,
      phone: payload.phone != null ? String(payload.phone).trim() : org.phone,
      address: payload.address != null ? String(payload.address).trim() : org.address,
      timezone: payload.timezone || org.timezone,
      settings: {
        ...org.settings,
        ticket_prefix: prefix,
        auto_close_days: autoClose,
        reopen_window_days: reopen,
        allow_employee_priority: payload.allow_employee_priority != null ? Boolean(payload.allow_employee_priority) : Boolean(org.settings?.allow_employee_priority)
      }
    });
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'ORGANISATION_UPDATED', target_type: 'organisation', target_id: org.id, metadata: { name, timezone: org.timezone, prefix } });
    this._persist();
    return org;
  },

  // -------------------------------------------------------------------------
  // Workflow rules
  // -------------------------------------------------------------------------
  async listWorkflowRules() {
    const ctx = this._require(P.WORKFLOW_MANAGE);
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    const teams = this.db.teams.filter((t) => t.organisation_id === orgId);
    return {
      rules: this.db.workflow_rules.filter((r) => r.organisation_id === orgId).map((r) => ({ ...r, team: teams.find((t) => t.id === r.actions?.assign_team) || null })),
      teams
    };
  },

  async saveWorkflowRule(payload = {}) {
    const ctx = this._require(P.WORKFLOW_MANAGE);
    const org = this._requireWrite(ctx);
    const name = String(payload.name || '').trim();
    if (name.length < 3) fail('VALIDATION', 'Give the rule a name.', 400);
    const trigger = ['TICKET_CREATED', 'SLA_APPROACHING', 'TICKET_ESCALATED'].includes(payload.trigger_type) ? payload.trigger_type : 'TICKET_CREATED';
    const data = {
      name,
      trigger_type: trigger,
      conditions: payload.conditions && typeof payload.conditions === 'object' ? payload.conditions : {},
      actions: payload.actions && typeof payload.actions === 'object' ? payload.actions : {},
      active: payload.active !== false
    };
    let rule;
    if (payload.id) {
      rule = this.db.workflow_rules.find((r) => r.id === payload.id && r.organisation_id === org.id);
      if (!rule) fail('NOT_FOUND', 'Workflow rule not found.', 404);
      Object.assign(rule, data);
    } else {
      rule = { id: uid('wf'), organisation_id: org.id, ...data, created_at: isoNow(), last_run_at: null };
      this.db.workflow_rules.push(rule);
    }
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'WORKFLOW_RULE_SAVED', target_type: 'workflow_rule', target_id: rule.id, metadata: { name, trigger } });
    this._persist();
    return rule;
  },

  async toggleWorkflowRule(id) {
    const ctx = this._require(P.WORKFLOW_MANAGE);
    const org = this._requireWrite(ctx);
    const rule = this.db.workflow_rules.find((r) => r.id === id && r.organisation_id === org.id);
    if (!rule) fail('NOT_FOUND', 'Workflow rule not found.', 404);
    rule.active = !rule.active;
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'WORKFLOW_RULE_TOGGLED', target_type: 'workflow_rule', target_id: rule.id, metadata: { active: rule.active } });
    this._persist();
    return rule;
  },

  async deleteWorkflowRule(id) {
    const ctx = this._require(P.WORKFLOW_MANAGE);
    const org = this._requireWrite(ctx);
    this.db.workflow_rules = this.db.workflow_rules.filter((r) => !(r.id === id && r.organisation_id === org.id));
    this._audit({ organisation_id: org.id, actor_id: ctx.user.id, action: 'WORKFLOW_RULE_DELETED', target_type: 'workflow_rule', target_id: id });
    this._persist();
    return { ok: true };
  }
};
