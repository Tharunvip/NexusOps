/**
 * Platform administration operations for the demo backend.
 */

import { P } from '../permissions/permissions.js';
import { isoNow, uid, formatCurrency } from '../lib/format.js';
import { AppError } from '../lib/errors.js';

function fail(code, message, status = 400) {
  throw new AppError(code, message, { status });
}

const ORG_STATUSES = ['PENDING', 'ACTIVE', 'SUSPENDED', 'REJECTED'];

export const platformMethods = {
  _requirePlatform(permission = P.PLATFORM_MANAGE) {
    const ctx = this._context();
    if (ctx.option.support) fail('READ_ONLY_SUPPORT', 'This action is not available in a support session.', 403);
    if (ctx.option.code !== 'PLATFORM_SUPER_ADMIN' || ctx.option.organisation_id) {
      fail('FORBIDDEN', 'Platform administrator access is required.', 403);
    }
    if (permission && !ctx.permissions.has(permission)) fail('FORBIDDEN', 'You do not have permission to perform this action.', 403);
    return ctx;
  },

  async listOrganisations({ q = '', status = 'ALL', plan, page = 1, pageSize = 20 } = {}) {
    const ctx = this._requirePlatform();
    let rows = this.db.organisations.map((org) => {
      const subscription = this.db.subscriptions.find((s) => s.organisation_id === org.id) || null;
      const planRow = subscription ? this.db.plans.find((p) => p.id === subscription.plan_id) : null;
      const members = this.db.memberships.filter((m) => m.organisation_id === org.id && m.status !== 'INACTIVE');
      const tickets = this.db.tickets.filter((t) => t.organisation_id === org.id);
      const open = tickets.filter((t) => !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status));
      const grant = this._activeGrants(ctx.user.id).find((g) => g.organisation_id === org.id) || null;
      return {
        ...org,
        subscription,
        plan: planRow,
        member_count: members.length,
        seat_usage: subscription?.seats ? Math.round((members.length / subscription.seats) * 100) : null,
        ticket_count: tickets.length,
        open_tickets: open.length,
        mrr: planRow && ['ACTIVE', 'TRIAL'].includes(subscription.status) ? planRow.price_monthly : 0,
        support_grant: grant
      };
    });
    if (q) {
      const needle = String(q).toLowerCase();
      rows = rows.filter((o) => [o.name, o.slug, o.industry, o.support_email].some((v) => String(v || '').toLowerCase().includes(needle)));
    }
    if (status && status !== 'ALL') rows = rows.filter((o) => o.status === status);
    if (plan && plan !== 'ALL') rows = rows.filter((o) => o.plan_id === plan);
    rows.sort((a, b) => {
      const rank = { PENDING: 0, ACTIVE: 1, SUSPENDED: 2, REJECTED: 3 };
      return (rank[a.status] ?? 4) - (rank[b.status] ?? 4) || new Date(b.created_at) - new Date(a.created_at);
    });
    const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
    const safePage = Math.min(Math.max(1, Number(page) || 1), pageCount);
    return {
      items: rows.slice((safePage - 1) * pageSize, safePage * pageSize),
      total: rows.length,
      page: safePage,
      pages: pageCount,
      pageSize,
      counts: {
        all: rows.length,
        pending: rows.filter((o) => o.status === 'PENDING').length,
        active: rows.filter((o) => o.status === 'ACTIVE').length,
        suspended: rows.filter((o) => o.status === 'SUSPENDED').length,
        rejected: rows.filter((o) => o.status === 'REJECTED').length,
        mrr: rows.reduce((sum, o) => sum + o.mrr, 0)
      },
      plans: this.db.plans
    };
  },

  async getOrganisationDetail(id) {
    this._requirePlatform();
    const org = this.db.organisations.find((o) => o.id === id);
    if (!org) fail('NOT_FOUND', 'Organisation not found.', 404);
    const subscription = this.db.subscriptions.find((s) => s.organisation_id === id) || null;
    const members = this.db.memberships
      .filter((m) => m.organisation_id === id)
      .map((m) => ({
        ...m,
        profile: this._enrichProfile(m.user_id),
        roles: this.db.user_roles
          .filter((ur) => ur.user_id === m.user_id && ur.organisation_id === id)
          .map((ur) => this.db.roles.find((r) => r.id === ur.role_id)?.code)
          .filter(Boolean)
      }));
    const audit = this.db.audit_logs
      .filter((a) => a.organisation_id === id || a.target_id === id)
      .slice(0, 10)
      .map((a) => ({ ...a, actor: this._enrichProfile(a.actor_id) }));
    return {
      organisation: org,
      subscription,
      plan: subscription ? this.db.plans.find((p) => p.id === subscription.plan_id) : null,
      members,
      departments: this.db.departments.filter((d) => d.organisation_id === id),
      tickets: {
        total: this.db.tickets.filter((t) => t.organisation_id === id).length,
        open: this.db.tickets.filter((t) => t.organisation_id === id && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status)).length,
        recent: this.db.tickets.filter((t) => t.organisation_id === id).sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 5)
      },
      audit,
      grants: this.db.support_access_grants.filter((g) => g.organisation_id === id).sort((a, b) => new Date(b.granted_at) - new Date(a.granted_at)).slice(0, 10),
      usage: {
        members: members.length,
        plans: this.db.plans.length,
        storage_mb: Math.round(this.db.ticket_attachments.filter((a) => a.organisation_id === id).reduce((s, a) => s + (a.size_bytes || 0), 0) / 1048576 * 10) / 10
      }
    };
  },

  async decideOrganisation(id, { decision, reason = '', plan_id } = {}) {
    const ctx = this._requirePlatform(P.ORG_APPROVE);
    const org = this.db.organisations.find((o) => o.id === id);
    if (!org) fail('NOT_FOUND', 'Organisation not found.', 404);
    if (!['APPROVED', 'REJECTED'].includes(decision)) fail('VALIDATION', 'Choose approve or reject.', 400);
    if (decision === 'REJECTED' && String(reason).trim().length < 5) fail('VALIDATION', 'Add a short reason for rejecting the registration.', 400);
    if (org.status !== 'PENDING') fail('CONFLICT', 'Only pending registrations can be reviewed.', 409);
    const now = isoNow();
    const subscription = this.db.subscriptions.find((s) => s.organisation_id === id);
    const admins = this._usersWithRole(id, 'ORGANISATION_ADMIN');

    if (decision === 'APPROVED') {
      org.status = 'ACTIVE';
      org.approved_at = now;
      org.approved_by = ctx.user.id;
      if (plan_id && this.db.plans.some((p) => p.id === plan_id && p.active)) {
        org.plan_id = plan_id;
        if (subscription) {
          subscription.plan_id = plan_id;
          subscription.status = 'ACTIVE';
          subscription.trial_ends_at = null;
        }
      } else if (subscription) {
        subscription.status = subscription.trial_ends_at && new Date(subscription.trial_ends_at) > new Date() ? 'TRIAL' : 'ACTIVE';
      }
      this._ensureBaseline(id);
      for (const admin of admins) {
        this._notify({
          organisation_id: id, recipient_id: admin.id, event_type: 'ORG_APPROVED',
          title: 'Your organisation is approved', body: `${org.name} is now active. You can invite your team and start raising tickets.`,
          link: '#/dashboard'
        });
      }
      this._audit({ organisation_id: id, actor_id: ctx.user.id, action: 'ORGANISATION_APPROVED', target_type: 'organisation', target_id: id, metadata: { name: org.name, plan: subscription?.plan_id } });
    } else {
      org.status = 'REJECTED';
      org.rejection_reason = String(reason).trim();
      if (subscription) subscription.status = 'CANCELLED';
      for (const admin of admins) {
        this._notify({
          organisation_id: id, recipient_id: admin.id, event_type: 'ORG_REJECTED',
          title: 'Organisation registration rejected', body: String(reason).trim(), link: '#/login'
        });
      }
      this._audit({ organisation_id: id, actor_id: ctx.user.id, action: 'ORGANISATION_REJECTED', target_type: 'organisation', target_id: id, metadata: { name: org.name, reason } });
    }
    this._persist();
    return org;
  },

  _ensureBaseline(orgId) {
    let dept = this.db.departments.find((d) => d.organisation_id === orgId);
    if (!dept) {
      dept = { id: uid('dep'), organisation_id: orgId, name: 'Information Technology', description: 'IT operations', manager_user_id: null, created_at: isoNow() };
      this.db.departments.push(dept);
    }
    let team = this.db.teams.find((t) => t.organisation_id === orgId);
    if (!team) {
      team = { id: uid('team'), organisation_id: orgId, department_id: dept.id, name: 'Service Desk', description: 'General support', active: true, auto_assign: true, created_at: isoNow() };
      this.db.teams.push(team);
    }
    let category = this.db.ticket_categories.find((c) => c.organisation_id === orgId);
    if (!category) {
      const policy = this.db.sla_policies.find((p) => p.organisation_id === orgId && p.priority === 'MEDIUM');
      category = {
        id: uid('cat'), organisation_id: orgId, name: 'General support', description: 'General incidents and questions',
        default_team_id: team.id, kind: 'INCIDENT', default_priority: 'MEDIUM', active: true, sla_policy_id: policy?.id || null
      };
      this.db.ticket_categories.push(category);
    }
    return { department: dept, team, category };
  },

  async suspendOrganisation(id, { reason } = {}) {
    const ctx = this._requirePlatform(P.ORG_APPROVE);
    const org = this.db.organisations.find((o) => o.id === id);
    if (!org) fail('NOT_FOUND', 'Organisation not found.', 404);
    if (org.status === 'SUSPENDED') fail('CONFLICT', 'This organisation is already suspended.', 409);
    if (String(reason || '').trim().length < 5) fail('VALIDATION', 'Record a reason for the suspension.', 400);
    org.status = 'SUSPENDED';
    org.suspended_at = isoNow();
    org.suspension_reason = String(reason).trim();
    const subscription = this.db.subscriptions.find((s) => s.organisation_id === id);
    if (subscription && !['TRIAL'].includes(subscription.status)) subscription.status = 'SUSPENDED';
    for (const admin of this._usersWithRole(id, 'ORGANISATION_ADMIN')) {
      this._notify({
        organisation_id: id, recipient_id: admin.id, event_type: 'ORG_SUSPENDED',
        title: 'Workspace suspended', body: `${String(reason).trim()} Your data is preserved but changes are disabled.`,
        link: '#/dashboard'
      });
    }
    this._audit({ organisation_id: id, actor_id: ctx.user.id, action: 'ORGANISATION_SUSPENDED', target_type: 'organisation', target_id: id, metadata: { name: org.name, reason } });
    this._persist();
    return org;
  },

  async reactivateOrganisation(id) {
    const ctx = this._requirePlatform(P.ORG_APPROVE);
    const org = this.db.organisations.find((o) => o.id === id);
    if (!org) fail('NOT_FOUND', 'Organisation not found.', 404);
    if (org.status === 'ACTIVE') fail('CONFLICT', 'This organisation is already active.', 409);
    if (org.status === 'PENDING') fail('CONFLICT', 'Pending organisations must be approved, not reactivated.', 409);
    org.status = 'ACTIVE';
    delete org.suspension_reason;
    const subscription = this.db.subscriptions.find((s) => s.organisation_id === id);
    if (subscription) subscription.status = 'ACTIVE';
    for (const admin of this._usersWithRole(id, 'ORGANISATION_ADMIN')) {
      this._notify({
        organisation_id: id, recipient_id: admin.id, event_type: 'ORG_REACTIVATED',
        title: 'Workspace reactivated', body: `${org.name} is active again. All workspace features are available.`,
        link: '#/dashboard'
      });
    }
    this._audit({ organisation_id: id, actor_id: ctx.user.id, action: 'ORGANISATION_REACTIVATED', target_type: 'organisation', target_id: id, metadata: { name: org.name } });
    this._persist();
    return org;
  },

  async listSubscriptions({ q = '', status = 'ALL' } = {}) {
    this._requirePlatform(P.SUBSCRIPTION_MANAGE);
    const rows = this.db.subscriptions.map((sub) => {
      const org = this.db.organisations.find((o) => o.id === sub.organisation_id);
      const plan = this.db.plans.find((p) => p.id === sub.plan_id);
      const members = this.db.memberships.filter((m) => m.organisation_id === sub.organisation_id && m.status !== 'INACTIVE').length;
      return {
        ...sub,
        organisation: org,
        plan,
        member_count: members,
        seat_usage: sub.seats ? Math.round((members / sub.seats) * 100) : 0,
        mrr: ['ACTIVE', 'TRIAL'].includes(sub.status) ? plan?.price_monthly || 0 : 0,
        trial_days: sub.trial_ends_at ? Math.ceil((new Date(sub.trial_ends_at).getTime() - Date.now()) / 86_400_000) : null
      };
    }).filter((row) => {
      if (!row.organisation) return false;
      if (q && !`${row.organisation.name} ${row.plan?.name}`.toLowerCase().includes(q.toLowerCase())) return false;
      if (status !== 'ALL' && row.status !== status) return false;
      return true;
    });
    const mrr = rows.reduce((sum, row) => sum + row.mrr, 0);
    return {
      items: rows.sort((a, b) => b.mrr - a.mrr),
      plans: this.db.plans,
      totals: {
        mrr,
        arr: mrr * 12,
        active: rows.filter((r) => r.status === 'ACTIVE').length,
        trial: rows.filter((r) => r.status === 'TRIAL').length,
        suspended: rows.filter((r) => r.status === 'SUSPENDED').length,
        seats: rows.reduce((sum, r) => sum + r.seats, 0),
        used_seats: rows.reduce((sum, r) => sum + r.member_count, 0)
      },
      formatted_mrr: formatCurrency(mrr)
    };
  },

  async updateSubscription(subscriptionId, payload = {}) {
    const ctx = this._requirePlatform(P.SUBSCRIPTION_MANAGE);
    const subscription = this.db.subscriptions.find((s) => s.id === subscriptionId);
    if (!subscription) fail('NOT_FOUND', 'Subscription not found.', 404);
    const org = this.db.organisations.find((o) => o.id === subscription.organisation_id);
    const plan = payload.plan_id ? this.db.plans.find((p) => p.id === payload.plan_id && p.active) : this.db.plans.find((p) => p.id === subscription.plan_id);
    if (payload.plan_id && !plan) fail('VALIDATION', 'Choose an active plan.', 400);
    const members = this.db.memberships.filter((m) => m.organisation_id === subscription.organisation_id && m.status !== 'INACTIVE').length;
    if (payload.seats != null) {
      const seats = Math.max(1, Number(payload.seats) || 0);
      if (seats < members) fail('VALIDATION', `Seats cannot be lower than the ${members} active members.`, 400);
      if (plan && seats > plan.user_limit) fail('VALIDATION', `The ${plan.name} plan allows at most ${plan.user_limit} seats.`, 400);
      subscription.seats = seats;
    }
    if (plan) {
      subscription.plan_id = plan.id;
      if (org) org.plan_id = plan.id;
      if (subscription.seats > plan.user_limit) subscription.seats = plan.user_limit;
    }
    const statuses = ['ACTIVE', 'TRIAL', 'SUSPENDED', 'CANCELLED'];
    if (payload.status && statuses.includes(payload.status)) subscription.status = payload.status;
    if (payload.period_end) {
      const end = new Date(payload.period_end);
      if (Number.isNaN(end.getTime())) fail('VALIDATION', 'Enter a valid period end date.', 400);
      subscription.period_end = end.toISOString();
    }
    if (subscription.status === 'ACTIVE' && org && org.status === 'SUSPENDED') {
      // Deliberately do not reactivate the workspace from billing alone.
    }
    this._audit({
      organisation_id: subscription.organisation_id, actor_id: ctx.user.id, action: 'SUBSCRIPTION_UPDATED',
      target_type: 'subscription', target_id: subscription.id,
      metadata: { plan: subscription.plan_id, seats: subscription.seats, status: subscription.status }
    });
    for (const admin of this._usersWithRole(subscription.organisation_id, 'ORGANISATION_ADMIN')) {
      this._notify({
        organisation_id: subscription.organisation_id, recipient_id: admin.id, event_type: 'SUBSCRIPTION_UPDATED',
        title: 'Subscription updated', body: `Your plan is now ${plan?.name || subscription.plan_id} with ${subscription.seats} seats.`,
        link: '#/admin/organisation'
      });
    }
    this._persist();
    return subscription;
  },

  async listPlans() {
    this._requirePlatform(P.SUBSCRIPTION_MANAGE);
    return this.db.plans;
  },

  // -------------------------------------------------------------------------
  // Support access
  // -------------------------------------------------------------------------
  async requestSupportAccess(organisationId, { reason = '', minutes = 60 } = {}) {
    const ctx = this._requirePlatform(P.SUPPORT_ACCESS);
    const org = this.db.organisations.find((o) => o.id === organisationId);
    if (!org) fail('NOT_FOUND', 'Organisation not found.', 404);
    if (org.status !== 'ACTIVE') fail('VALIDATION', 'Support access is only available for active organisations.', 409);
    if (String(reason).trim().length < 10) fail('VALIDATION', 'Describe why you need tenant access (at least 10 characters).', 400);
    const duration = Math.min(240, Math.max(15, Number(minutes) || 60));
    const now = Date.now();
    const grant = {
      id: uid('sag'),
      organisation_id: org.id,
      user_id: ctx.user.id,
      reason: String(reason).trim(),
      granted_at: new Date(now).toISOString(),
      expires_at: new Date(now + duration * 60_000).toISOString(),
      revoked_at: null,
      duration_minutes: duration
    };
    this.db.support_access_grants.unshift(grant);
    for (const admin of this._usersWithRole(org.id, 'ORGANISATION_ADMIN')) {
      this._notify({
        organisation_id: org.id, recipient_id: admin.id, event_type: 'SUPPORT_ACCESS_GRANTED',
        title: 'Audited support access granted', body: `${ctx.user.full_name} has read-only access for ${duration} minutes. Reason: ${grant.reason}`,
        link: '#/audit'
      });
    }
    this._audit({
      organisation_id: org.id, actor_id: ctx.user.id, action: 'SUPPORT_ACCESS_GRANTED',
      target_type: 'organisation', target_id: org.id,
      metadata: { grant_id: grant.id, minutes: duration, reason: grant.reason, expires_at: grant.expires_at }
    });
    this._persist();
    return { ...grant, workspace_key: `PLATFORM_SUPER_ADMIN:${org.id}` };
  },

  async revokeSupportAccess(grantId) {
    const ctx = this._requirePlatform(P.SUPPORT_ACCESS);
    const grant = this.db.support_access_grants.find((g) => g.id === grantId);
    if (!grant) fail('NOT_FOUND', 'Support grant not found.', 404);
    if (!grant.revoked_at) grant.revoked_at = isoNow();
    const storedKey = this.storage.getItem('nexusops.workspace.role');
    if (storedKey === `PLATFORM_SUPER_ADMIN:${grant.organisation_id}`) {
      this.storage.setItem('nexusops.workspace.role', 'PLATFORM_SUPER_ADMIN:platform');
    }
    this._audit({
      organisation_id: grant.organisation_id, actor_id: ctx.user.id, action: 'SUPPORT_ACCESS_REVOKED',
      target_type: 'support_grant', target_id: grant.id, metadata: { grant_id: grant.id }
    });
    this._persist();
    return grant;
  },

  async listSupportGrants() {
    this._requirePlatform(P.SUPPORT_ACCESS);
    return this.db.support_access_grants.map((grant) => ({
      ...grant,
      organisation: this.db.organisations.find((o) => o.id === grant.organisation_id),
      user: this._enrichProfile(grant.user_id),
      active: !grant.revoked_at && new Date(grant.expires_at).getTime() > Date.now()
    }));
  },

  // -------------------------------------------------------------------------
  // Platform health & audit
  // -------------------------------------------------------------------------
  async getPlatformHealth() {
    this._requirePlatform(P.PLATFORM_MANAGE);
    const health = this._healthSnapshot();
    const now = Date.now();
    const recentErrors = this.db.audit_logs.filter((a) => ['LOGIN_FAILED', 'SLA_BREACHED', 'ORGANISATION_REJECTED'].includes(a.action)).slice(0, 6);
    const jobs = [
      { name: 'SLA sweep', schedule: 'every 15 minutes', last_run: health.scheduler.last_run, next_run: health.scheduler.next_run, status: 'healthy', duration_ms: 84 },
      { name: 'Email outbox delivery', schedule: 'every 2 minutes', last_run: new Date(now - 2 * 60_000).toISOString(), next_run: new Date(now + 60_000).toISOString(), status: 'healthy', duration_ms: 132 },
      { name: 'Auto-close resolved tickets', schedule: 'daily 02:00 UTC', last_run: new Date(now - 8 * 3_600_000).toISOString(), next_run: new Date(now + 14 * 3_600_000).toISOString(), status: 'healthy', duration_ms: 216 },
      { name: 'Knowledge search index', schedule: 'hourly', last_run: new Date(now - 26 * 60_000).toISOString(), next_run: new Date(now + 34 * 60_000).toISOString(), status: 'healthy', duration_ms: 402 }
    ];
    const uptime = [];
    for (let i = 29; i >= 0; i -= 1) {
      const day = new Date();
      day.setHours(0, 0, 0, 0);
      day.setDate(day.getDate() - i);
      uptime.push({ date: day.toISOString().slice(0, 10), uptime: i === 11 ? 99.82 : 99.95 + (i % 4) * 0.01 });
    }
    return {
      health,
      jobs,
      uptime,
      storage: {
        objects: this.db.ticket_attachments.length,
        used_mb: Math.round(this.db.ticket_attachments.reduce((s, a) => s + (a.size_bytes || 0), 0) / 1048576 * 10) / 10,
        buckets: [
          { name: 'ticket-attachments', private: true, objects: this.db.ticket_attachments.length, size_mb: Math.round(this.db.ticket_attachments.reduce((s, a) => s + (a.size_bytes || 0), 0) / 1048576 * 10) / 10 },
          { name: 'knowledge-media', private: true, objects: 0, size_mb: 0 },
          { name: 'avatars', private: true, objects: 0, size_mb: 0 }
        ]
      },
      recent_errors: recentErrors.map((a) => ({ ...a, actor: this._enrichProfile(a.actor_id) })),
      counts: {
        organisations: this.db.organisations.length,
        profiles: this.db.profiles.length,
        tickets: this.db.tickets.length,
        audit_events: this.db.audit_logs.length,
        notifications: this.db.notifications.length
      }
    };
  },

  async listPlatformUsers({ q = '' } = {}) {
    this._requirePlatform(P.USER_MANAGE);
    let rows = this.db.profiles.map((profile) => {
      const memberships = this.db.memberships.filter((m) => m.user_id === profile.id).map((m) => ({
        ...m,
        organisation: this.db.organisations.find((o) => o.id === m.organisation_id),
        roles: this.db.user_roles.filter((ur) => ur.user_id === profile.id && ur.organisation_id === m.organisation_id)
          .map((ur) => this.db.roles.find((r) => r.id === ur.role_id)?.code).filter(Boolean)
      }));
      const globalRoles = this.db.user_roles.filter((ur) => ur.user_id === profile.id && !ur.organisation_id)
        .map((ur) => this.db.roles.find((r) => r.id === ur.role_id)?.code).filter(Boolean);
      return { ...profile, memberships, global_roles: globalRoles };
    });
    if (q) {
      const needle = q.toLowerCase();
      rows = rows.filter((p) => [p.full_name, p.email, p.title].some((v) => String(v || '').toLowerCase().includes(needle)));
    }
    return rows.sort((a, b) => a.full_name.localeCompare(b.full_name));
  },

  async getPlatformAudit(params = {}) {
    this._requirePlatform(P.AUDIT_VIEW);
    return this.listAudit({ ...params, pageSize: params.pageSize || 30 });
  },

  async getPlatformOverview() {
    this._requirePlatform();
    const counts = this.db.organisations.reduce((acc, org) => {
      acc[org.status] = (acc[org.status] || 0) + 1;
      return acc;
    }, {});
    return {
      organisations: counts,
      mrr: this.db.subscriptions.reduce((sum, sub) => {
        const plan = this.db.plans.find((p) => p.id === sub.plan_id);
        return sum + (['ACTIVE', 'TRIAL'].includes(sub.status) ? plan?.price_monthly || 0 : 0);
      }, 0),
      health: this._healthSnapshot()
    };
  }
};
