/**
 * Local demo backend.
 *
 * This adapter implements the same domain contract as the Supabase adapter so
 * the complete application can be exercised without cloud credentials. It is a
 * *demo* backend: data lives in localStorage, not PostgreSQL. It mirrors the
 * production security rules as closely as possible (tenant scoping, role
 * permissions, internal-note filtering, optimistic locking, audited support
 * access) but it is not a substitute for the RLS policies in supabase/.
 */

import { SESSION_STORAGE_KEY, STORAGE_KEYS, DEMO_PASSWORD, IS_DEMO } from '../config/env.js';
import { ROLE_PERMISSIONS, P, TRANSITIONS } from '../permissions/permissions.js';
import { seedDemoDatabase, DEMO_ACCOUNTS } from './demo-seed.js';
import { addBusinessMinutes, computeSlaDeadlines, slaSummary } from '../lib/sla.js';
import { addDays, isoNow, uid, safeJson } from '../lib/format.js';
import { AppError } from '../lib/errors.js';

const DB_KEY = STORAGE_KEYS.demoDb;

export function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); }
  };
}

function defaultStorage() {
  if (typeof localStorage !== 'undefined') return localStorage;
  return memoryStorage();
}

function fail(code, message, status = 400, details = null) {
  throw new AppError(code, message, { status, details });
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

const READ_ONLY_SUPPORT_PERMISSIONS = [
  P.TICKET_VIEW_ORG, P.TICKET_VIEW_DEPARTMENT, P.TICKET_VIEW_TEAM,
  P.SLA_VIEW, P.ASSET_VIEW, P.KB_VIEW, P.REPORT_VIEW, P.AUDIT_VIEW
];

export class DemoBackend {
  constructor({ storage = defaultStorage(), seed = seedDemoDatabase, latency = 90 } = {}) {
    this.storage = storage;
    this.seed = seed;
    this.latency = latency;
    this.db = this._loadDatabase();
  }

  // -------------------------------------------------------------------------
  // Persistence
  // -------------------------------------------------------------------------
  _loadDatabase() {
    const raw = this.storage.getItem(DB_KEY);
    if (raw) {
      const parsed = safeJson(raw);
      if (parsed && parsed.version === 1) return parsed;
    }
    const seeded = this.seed();
    this.storage.setItem(DB_KEY, JSON.stringify(seeded));
    return seeded;
  }

  _persist() {
    this.storage.setItem(DB_KEY, JSON.stringify(this.db));
  }

  _resetDatabase() {
    this.db = this.seed();
    this._persist();
  }

  async _delay() {
    if (this.latency) await new Promise((resolve) => setTimeout(resolve, this.latency));
  }

  // -------------------------------------------------------------------------
  // Session & context
  // -------------------------------------------------------------------------
  _session() {
    const raw = this.storage.getItem(SESSION_STORAGE_KEY);
    const parsed = safeJson(raw);
    if (!parsed?.user_id) return null;
    const profile = this.db.profiles.find((p) => p.id === parsed.user_id);
    if (!profile || profile.status !== 'ACTIVE') return null;
    return { user_id: parsed.user_id, issued_at: parsed.issued_at || null, profile };
  }

  _writeSession(userId) {
    this.storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ user_id: userId, issued_at: isoNow() }));
  }

  _clearSession() {
    this.storage.removeItem(SESSION_STORAGE_KEY);
  }

  _availableRoles(userId) {
    const options = [];
    const memberships = this.db.memberships.filter((m) => m.user_id === userId && m.status === 'ACTIVE');
    for (const membership of memberships) {
      const org = this.db.organisations.find((o) => o.id === membership.organisation_id);
      if (!org) continue;
      const assignments = this.db.user_roles.filter((ur) => ur.user_id === userId && ur.organisation_id === org.id);
      for (const assignment of assignments) {
        const role = this.db.roles.find((r) => r.id === assignment.role_id);
        if (!role) continue;
        const permissions = this._permissionsForRole(role);
        options.push({
          key: `${role.code}:${org.id}`,
          code: role.code,
          label: role.name,
          organisation_id: org.id,
          organisation_name: org.name,
          permissions,
          support: false
        });
      }
    }

    const globalAssignments = this.db.user_roles.filter((ur) => ur.user_id === userId && !ur.organisation_id);
    for (const assignment of globalAssignments) {
      const role = this.db.roles.find((r) => r.id === assignment.role_id);
      if (!role) continue;
      options.push({
        key: `${role.code}:platform`,
        code: role.code,
        label: role.name,
        organisation_id: null,
        organisation_name: 'NexusOps Platform',
        permissions: this._permissionsForRole(role),
        support: false
      });
      if (role.code === 'PLATFORM_SUPER_ADMIN') {
        for (const grant of this._activeGrants(userId)) {
          const org = this.db.organisations.find((o) => o.id === grant.organisation_id);
          if (!org) continue;
          options.push({
            key: `PLATFORM_SUPER_ADMIN:${org.id}`,
            code: 'PLATFORM_SUPER_ADMIN',
            label: `Support access — ${org.name}`,
            organisation_id: org.id,
            organisation_name: org.name,
            permissions: [...READ_ONLY_SUPPORT_PERMISSIONS],
            support: true,
            grant_id: grant.id,
            grants_expires_at: grant.expires_at
          });
        }
      }
    }
    return options;
  }

  _permissionsForRole(role) {
    const assignments = this.db.role_permissions.filter((rp) => rp.role_id === role.id);
    const codes = assignments
      .map((rp) => this.db.permissions.find((p) => p.id === rp.permission_id)?.code)
      .filter(Boolean);
    return codes.length ? codes : [...(ROLE_PERMISSIONS[role.code] || [])];
  }

  _activeGrants(userId) {
    const now = Date.now();
    return this.db.support_access_grants.filter((g) => g.user_id === userId && !g.revoked_at && new Date(g.expires_at).getTime() > now);
  }

  _context({ required = true } = {}) {
    const session = this._session();
    if (!session) {
      if (required) fail('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
      return null;
    }
    const options = this._availableRoles(session.user_id);
    const storedKey = this.storage.getItem(STORAGE_KEYS.role);
    let option = options.find((o) => o.key === storedKey);
    if (!option) option = options.find((o) => !o.support) || options[0];
    if (!option) {
      if (required) fail('NO_WORKSPACE', 'Your account has no active workspace. Contact your administrator.', 403);
      return { session, options, option: null, organisation: null, permissions: new Set() };
    }
    this.storage.setItem(STORAGE_KEYS.role, option.key);
    const organisation = option.organisation_id
      ? this.db.organisations.find((o) => o.id === option.organisation_id) || null
      : null;
    return {
      session,
      user: session.profile,
      options,
      option,
      organisation,
      permissions: new Set(option.permissions),
      grant: option.grant_id ? this.db.support_access_grants.find((g) => g.id === option.grant_id) : null
    };
  }

  _require(permission) {
    const ctx = this._context();
    if (!ctx.permissions.has(permission)) {
      fail('FORBIDDEN', 'You do not have permission to perform this action.', 403);
    }
    return ctx;
  }

  _requireAny(permissions) {
    const ctx = this._context();
    if (!permissions.some((permission) => ctx.permissions.has(permission))) {
      fail('FORBIDDEN', 'You do not have permission to perform this action.', 403);
    }
    return ctx;
  }

  _requireWrite(ctx, organisationId = ctx.organisation?.id) {
    if (ctx.option?.support) {
      fail('READ_ONLY_SUPPORT', 'Support access sessions are read-only. Ask the organisation admin for a change.', 403);
    }
    if (!organisationId) fail('ORG_REQUIRED', 'Select an organisation workspace first.', 400);
    const org = this.db.organisations.find((o) => o.id === organisationId);
    if (!org) fail('ORG_NOT_FOUND', 'Organisation not found.', 404);
    const subscription = this.db.subscriptions.find((s) => s.organisation_id === org.id);
    if (org.status === 'SUSPENDED' || subscription?.status === 'SUSPENDED') {
      fail('ORG_SUSPENDED', 'This organisation is suspended. Workspace changes are disabled until it is reactivated.', 403);
    }
    if (org.status === 'PENDING') {
      fail('ORG_PENDING', 'This organisation is awaiting platform approval. You cannot make changes yet.', 403);
    }
    return org;
  }

  _tenant(ticketOrRow) {
    return ticketOrRow?.organisation_id || null;
  }

  _enrichProfile(id) {
    const profile = this.db.profiles.find((p) => p.id === id);
    if (!profile) return { id, full_name: 'Unknown user', email: '', title: '' };
    return profile;
  }

  _audit({ organisation_id = null, actor_id = null, action, target_type = null, target_id = null, metadata = null }) {
    this.db.audit_logs.unshift({
      id: uid('aud'),
      organisation_id,
      actor_id,
      action,
      target_type,
      target_id,
      metadata,
      created_at: isoNow(),
      ip: '127.0.0.1'
    });
    if (this.db.audit_logs.length > 4000) this.db.audit_logs.length = 4000;
  }

  _notify({ organisation_id = null, recipient_id, event_type, title, body, link = null, meta = null }) {
    if (!recipient_id) return;
    const prefs = this.db.notification_preferences.find(
      (p) => p.user_id === recipient_id && p.organisation_id === organisation_id
    ) || this.db.notification_preferences.find((p) => p.user_id === recipient_id);
    if (prefs && prefs.in_app_enabled === false) return;
    this.db.notifications.unshift({
      id: uid('ntf'),
      organisation_id,
      recipient_id,
      event_type,
      title,
      body,
      link,
      read_at: null,
      created_at: isoNow(),
      meta
    });
  }

  _orgMembers(orgId) {
    const memberIds = new Set(
      this.db.memberships.filter((m) => m.organisation_id === orgId && m.status === 'ACTIVE').map((m) => m.user_id)
    );
    return this.db.profiles.filter((p) => memberIds.has(p.id) && p.status === 'ACTIVE');
  }

  _usersWithRole(orgId, roleCode) {
    const roleIds = new Set(
      this.db.roles.filter((r) => r.organisation_id === orgId && r.code === roleCode).map((r) => r.id)
    );
    return this.db.user_roles
      .filter((ur) => ur.organisation_id === orgId && roleIds.has(ur.role_id))
      .map((ur) => this.db.profiles.find((p) => p.id === ur.user_id))
      .filter((p) => p && p.status === 'ACTIVE');
  }

  _platformUsers() {
    const roleIds = new Set(
      this.db.roles.filter((r) => !r.organisation_id && r.code === 'PLATFORM_SUPER_ADMIN').map((r) => r.id)
    );
    return this.db.user_roles
      .filter((ur) => !ur.organisation_id && roleIds.has(ur.role_id))
      .map((ur) => this.db.profiles.find((p) => p.id === ur.user_id))
      .filter((p) => p && p.status === 'ACTIVE');
  }

  _membership(userId, orgId) {
    return this.db.memberships.find((m) => m.user_id === userId && m.organisation_id === orgId) || null;
  }

  _requireSameOrg(userId, orgId) {
    if (!this._membership(userId, orgId)) fail('VALIDATION', 'The selected user is not a member of this organisation.', 400);
  }

  // -------------------------------------------------------------------------
  // Auth
  // -------------------------------------------------------------------------
  async signIn({ email, password }) {
    await this._delay();
    const normalised = String(email || '').trim().toLowerCase();
    const profile = this.db.profiles.find((p) => p.email.toLowerCase() === normalised);
    this._audit({
      organisation_id: null,
      actor_id: profile?.id || null,
      action: profile && password === DEMO_PASSWORD ? 'LOGIN_SUCCEEDED' : 'LOGIN_FAILED',
      target_type: 'user',
      target_id: profile?.id || null,
      metadata: { email: normalised, method: 'password', mode: 'demo' }
    });
    this._persist();
    if (!profile) fail('INVALID_CREDENTIALS', 'No account matches that email address in demo mode.', 401);
    if (password !== DEMO_PASSWORD) fail('INVALID_CREDENTIALS', 'Incorrect demo password. Use NexusOps#2026 for seeded accounts.', 401);
    if (profile.status !== 'ACTIVE') fail('ACCOUNT_DISABLED', 'This account is disabled. Contact your organisation administrator.', 403);
    const memberships = this.db.memberships.filter((m) => m.user_id === profile.id && m.status === 'ACTIVE');
    if (!memberships.length && !this.db.user_roles.some((ur) => ur.user_id === profile.id && !ur.organisation_id)) {
      fail('NO_WORKSPACE', 'This account is not a member of any workspace.', 403);
    }
    this._clearSession();
    this.storage.removeItem(STORAGE_KEYS.role);
    this._writeSession(profile.id);
    profile.last_login_at = isoNow();
    this._persist();
    return this.getBootstrap();
  }

  async signOut() {
    const ctx = this._context({ required: false });
    if (ctx?.user) {
      this._audit({ organisation_id: ctx.organisation?.id || null, actor_id: ctx.user.id, action: 'LOGOUT', target_type: 'user', target_id: ctx.user.id });
    }
    this._clearSession();
    this.storage.removeItem(STORAGE_KEYS.role);
    this._persist();
    return { ok: true };
  }

  async signUp({ organisationName, fullName, email, password, timezone = 'Europe/London', industry = '' }) {
    await this._delay();
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!organisationName || String(organisationName).trim().length < 2) fail('VALIDATION', 'Enter your organisation name.', 400);
    if (!fullName || String(fullName).trim().length < 2) fail('VALIDATION', 'Enter your full name.', 400);
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(cleanEmail)) fail('VALIDATION', 'Enter a valid work email address.', 400);
    if (String(password || '').length < 10) fail('VALIDATION', 'Choose a password of at least 10 characters.', 400);
    if (this.db.profiles.some((p) => p.email.toLowerCase() === cleanEmail)) {
      fail('DUPLICATE_EMAIL', 'An account with this email already exists. Sign in instead.', 409);
    }
    const slug = String(organisationName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (this.db.organisations.some((o) => o.slug === slug)) fail('DUPLICATE_ORG', 'An organisation with a similar name already exists.', 409);

    const now = isoNow();
    const orgId = uid('org');
    const userId = uid('usr');
    const roleId = uid('role');
    const org = {
      id: orgId,
      name: String(organisationName).trim(),
      slug,
      status: 'PENDING',
      timezone,
      plan_id: 'plan_starter',
      industry,
      website: '',
      support_email: cleanEmail,
      phone: '',
      address: '',
      created_at: now,
      approved_at: null,
      approved_by: null,
      settings: { ticket_prefix: slug.slice(0, 2).toUpperCase(), auto_close_days: 7, reopen_window_days: 7, allow_employee_priority: false }
    };
    const profile = {
      id: userId,
      email: cleanEmail,
      full_name: String(fullName).trim(),
      title: 'Organisation Admin',
      phone: '',
      status: 'ACTIVE',
      last_login_at: now,
      created_at: now
    };
    const deptId = uid('dep');
    this.db.organisations.push(org);
    this.db.profiles.push(profile);
    this.db.memberships.push({ id: uid('mem'), organisation_id: orgId, user_id: userId, status: 'ACTIVE', department_id: deptId, job_title: 'Organisation Admin', created_at: now });
    this.db.departments.push({ id: deptId, organisation_id: orgId, name: 'Information Technology', description: 'Default department', manager_user_id: userId, created_at: now });
    this.db.roles.push({ id: roleId, organisation_id: orgId, code: 'ORGANISATION_ADMIN', name: 'Organisation Admin', description: 'Administers this organisation.', is_system: true, level: 90 });
    for (const code of ROLE_PERMISSIONS.ORGANISATION_ADMIN) {
      const permission = this.db.permissions.find((p) => p.code === code);
      if (permission) this.db.role_permissions.push({ role_id: roleId, permission_id: permission.id });
    }
    this.db.user_roles.push({ id: uid('ur'), user_id: userId, organisation_id: orgId, role_id: roleId });
    this.db.subscriptions.push({
      id: uid('sub'), organisation_id: orgId, plan_id: 'plan_starter', status: 'TRIAL', seats: 5,
      trial_ends_at: addDays(now, 14).toISOString(), period_start: now, period_end: addDays(now, 14).toISOString(), created_at: now
    });
    this.db.org_ticket_counters.push({ organisation_id: orgId, year: new Date().getFullYear(), last_number: 0 });
    this.db.business_calendars.push({
      id: uid('cal'), organisation_id: orgId, name: `${org.name} business hours`, timezone,
      working_hours: {
        mon: { start: '09:00', end: '18:00' }, tue: { start: '09:00', end: '18:00' },
        wed: { start: '09:00', end: '18:00' }, thu: { start: '09:00', end: '18:00' },
        fri: { start: '09:00', end: '18:00' }, sat: null, sun: null
      },
      holidays: [], is_default: true, created_at: now
    });
    for (const priority of ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']) {
      this.db.sla_policies.push({
        id: uid('sla'), organisation_id: orgId, name: `${priority[0]}${priority.slice(1).toLowerCase()} priority`,
        priority, response_minutes: priority === 'CRITICAL' ? 15 : priority === 'HIGH' ? 30 : priority === 'MEDIUM' ? 60 : 240,
        resolution_minutes: priority === 'CRITICAL' ? 120 : priority === 'HIGH' ? 240 : priority === 'MEDIUM' ? 480 : 1440,
        calendar_id: this.db.business_calendars[this.db.business_calendars.length - 1].id,
        warning_percent: 25, active: true, created_at: now
      });
    }
    this.db.notification_preferences.push({
      user_id: userId, organisation_id: orgId, in_app_enabled: true, email_enabled: true,
      sla_alerts: true, assignment_alerts: true, approval_alerts: true, digest_frequency: 'INSTANT'
    });
    this._audit({ organisation_id: orgId, actor_id: userId, action: 'ORGANISATION_REGISTERED', target_type: 'organisation', target_id: orgId, metadata: { name: org.name } });
    for (const platformUser of this._platformUsers()) {
      this._notify({ recipient_id: platformUser.id, event_type: 'ORG_REGISTRATION', title: 'New organisation pending approval', body: `${org.name} registered and is awaiting review.`, link: '#/platform/organisations' });
    }
    this._persist();
    this._writeSession(userId);
    return this.getBootstrap();
  }

  async requestPasswordReset(email) {
    await this._delay();
    const profile = this.db.profiles.find((p) => p.email.toLowerCase() === String(email || '').trim().toLowerCase());
    this._audit({ actor_id: profile?.id || null, action: 'PASSWORD_RESET_REQUESTED', target_type: 'user', target_id: profile?.id || null, metadata: { email: String(email || '').trim().toLowerCase() } });
    this._persist();
    // Always return success so the endpoint cannot be used to enumerate accounts.
    return { ok: true, demo_hint: 'In demo mode the password for every seeded account is NexusOps#2026.' };
  }

  async resetPassword({ password }) {
    const ctx = this._context();
    if (String(password || '').length < 10) fail('VALIDATION', 'Choose a password of at least 10 characters.', 400);
    this._audit({ organisation_id: ctx.organisation?.id || null, actor_id: ctx.user.id, action: 'PASSWORD_CHANGED', target_type: 'user', target_id: ctx.user.id });
    this._persist();
    return { ok: true, demo_hint: 'Demo mode uses a shared demo password; no credential store is modified.' };
  }

  async getSession() {
    await this._delay();
    const session = this._session();
    return session ? { user: session.profile, issued_at: session.issued_at } : null;
  }

  async getBootstrap() {
    const ctx = this._context({ required: false });
    if (!ctx?.session) return { authenticated: false, demo: IS_DEMO, config: { mode: 'demo' } };
    if (!ctx.option) {
      return {
        authenticated: true,
        demo: IS_DEMO,
        profile: ctx.session.profile,
        available_roles: [],
        memberships: [],
        counters: {},
        workspace_blocked: 'NO_WORKSPACE'
      };
    }
    const org = ctx.organisation;
    const subscription = org ? this.db.subscriptions.find((s) => s.organisation_id === org.id) : null;
    const plan = subscription ? this.db.plans.find((p) => p.id === subscription.plan_id) : null;
    const memberships = this.db.memberships
      .filter((m) => m.user_id === ctx.user.id && m.status === 'ACTIVE')
      .map((m) => {
        const memberOrg = this.db.organisations.find((o) => o.id === m.organisation_id);
        const role = this.db.user_roles
          .filter((ur) => ur.user_id === ctx.user.id && ur.organisation_id === m.organisation_id)
          .map((ur) => this.db.roles.find((r) => r.id === ur.role_id)?.code)
          .filter(Boolean)[0];
        return { ...m, organisation: memberOrg, role };
      });
    const scopedOrgId = ctx.option.support ? ctx.option.organisation_id : org?.id;
    const openTickets = this._visibleTickets(ctx).filter((t) => !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(t.status)).length;
    const pendingApprovals = this._pendingApprovalsFor(ctx).length;
    const unread = this.db.notifications.filter((n) => n.recipient_id === ctx.user.id && !n.read_at).length;
    const pendingOrgs = this.db.organisations.filter((o) => o.status === 'PENDING').length;

    return {
      authenticated: true,
      demo: IS_DEMO,
      demo_accounts: DEMO_ACCOUNTS,
      profile: ctx.session.profile,
      memberships,
      available_roles: ctx.options,
      active_role: ctx.option.code,
      active_role_label: ctx.option.label,
      active_organisation_id: ctx.option.organisation_id,
      active_permissions: ctx.option.permissions,
      support_access: Boolean(ctx.option.support),
      support_grant: ctx.grant || null,
      organisation: org,
      plan,
      subscription,
      counters: {
        openTickets,
        pendingApprovals,
        notifications: unread,
        pendingOrgs,
        seats: subscription?.seats || 0,
        userLimit: plan?.user_limit || 0
      },
      workspace: scopedOrgId ? { organisation_id: scopedOrgId, status: org?.status || 'ACTIVE' } : null
    };
  }

  async switchRole({ key }) {
    const ctx = this._context();
    const option = ctx.options.find((o) => o.key === key);
    if (!option) fail('FORBIDDEN', 'That workspace role is not available to your account.', 403);
    if (option.support) {
      const grant = this.db.support_access_grants.find((g) => g.id === option.grant_id);
      if (!grant || grant.revoked_at || new Date(grant.expires_at).getTime() < Date.now()) {
        fail('GRANT_EXPIRED', 'The support access grant has expired. Request a new one.', 403);
      }
    }
    this.storage.setItem(STORAGE_KEYS.role, option.key);
    this._audit({
      organisation_id: option.organisation_id,
      actor_id: ctx.user.id,
      action: option.support ? 'SUPPORT_ACCESS_ENTERED' : 'WORKSPACE_ROLE_SWITCHED',
      target_type: 'workspace',
      target_id: option.key,
      metadata: { role: option.code, organisation: option.organisation_name }
    });
    this._persist();
    return this.getBootstrap();
  }

  async updateProfile({ full_name, title, phone }) {
    const ctx = this._context();
    if (!full_name || String(full_name).trim().length < 2) fail('VALIDATION', 'Enter your full name.', 400);
    const profile = this.db.profiles.find((p) => p.id === ctx.user.id);
    Object.assign(profile, {
      full_name: String(full_name).trim(),
      title: String(title || '').trim(),
      phone: String(phone || '').trim()
    });
    this._audit({ organisation_id: ctx.organisation?.id || null, actor_id: ctx.user.id, action: 'PROFILE_UPDATED', target_type: 'user', target_id: ctx.user.id });
    this._persist();
    return { profile: clone(profile) };
  }

  // -------------------------------------------------------------------------
  // Visibility helpers (mirror of RLS)
  // -------------------------------------------------------------------------
  _teamIdsFor(userId, orgId, { leaderOnly = false } = {}) {
    return this.db.team_members
      .filter((tm) => tm.user_id === userId && tm.organisation_id === orgId && (!leaderOnly || tm.is_leader))
      .map((tm) => tm.team_id);
  }

  _departmentIdsFor(userId, orgId) {
    return this.db.memberships
      .filter((m) => m.user_id === userId && m.organisation_id === orgId && m.status === 'ACTIVE' && m.department_id)
      .map((m) => m.department_id);
  }

  _canSeeAllTickets(ctx) {
    if (ctx.option.support) return true;
    if (ctx.option.code === 'PLATFORM_SUPER_ADMIN') return false;
    return ctx.permissions.has(P.TICKET_VIEW_ORG);
  }

  _visibleTickets(ctx) {
    const orgId = ctx.option.support ? ctx.option.organisation_id : ctx.organisation?.id;
    if (!orgId) return [];
    const all = this.db.tickets.filter((t) => t.organisation_id === orgId);
    if (this._canSeeAllTickets(ctx)) return all;
    const userId = ctx.user.id;
    const teamIds = new Set(this._teamIdsFor(userId, orgId));
    const deptIds = new Set(this._departmentIdsFor(userId, orgId));
    const canTeam = ctx.permissions.has(P.TICKET_VIEW_TEAM);
    const canDept = ctx.permissions.has(P.TICKET_VIEW_DEPARTMENT);
    return all.filter((t) => {
      if (t.requester_id === userId || t.assigned_agent_id === userId) return true;
      if (canTeam && t.assigned_team_id && teamIds.has(t.assigned_team_id)) return true;
      if (canDept && t.assigned_team_id) {
        const team = this.db.teams.find((x) => x.id === t.assigned_team_id);
        if (team && deptIds.has(team.department_id)) return true;
      }
      if (canDept && t.department_id && deptIds.has(t.department_id)) return true;
      return false;
    });
  }

  _slaFor(ticket) {
    const tracking = this.db.sla_tracking.find((s) => s.ticket_id === ticket.id);
    if (!tracking) return null;
    return clone(tracking);
  }

  _enrichTicket(ticket, ctx, { includeInternal = false } = {}) {
    const requester = this._enrichProfile(ticket.requester_id);
    const agent = ticket.assigned_agent_id ? this._enrichProfile(ticket.assigned_agent_id) : null;
    const team = ticket.assigned_team_id ? this.db.teams.find((t) => t.id === ticket.assigned_team_id) : null;
    const category = ticket.category_id ? this.db.ticket_categories.find((c) => c.id === ticket.category_id) : null;
    const department = ticket.department_id ? this.db.departments.find((d) => d.id === ticket.department_id) : null;
    const sla = this._slaFor(ticket);
    const enriched = {
      ...clone(ticket),
      requester,
      requester_name: requester.full_name,
      assigned_agent: agent,
      assigned_agent_name: agent?.full_name || null,
      team_name: team?.name || null,
      category_name: category?.name || null,
      department_name: department?.name || null,
      sla,
      sla_state: sla ? slaSummary({ ...ticket, sla }, Date.now()) : null,
      comment_count: this.db.ticket_comments.filter((c) => c.ticket_id === ticket.id && (includeInternal || c.visibility === 'PUBLIC')).length,
      attachment_count: this.db.ticket_attachments.filter((a) => a.ticket_id === ticket.id).length,
      viewer_team_ids: this._teamIdsFor(ctx.user.id, ticket.organisation_id),
      support_access: Boolean(ctx.option.support)
    };
    return enriched;
  }

  // -------------------------------------------------------------------------
  // Ticket visibility for the current context is public for the UI layer
  // -------------------------------------------------------------------------
  async canViewTicket(ticketId) {
    const ctx = this._context();
    return this._visibleTickets(ctx).some((t) => t.id === ticketId);
  }

  // -------------------------------------------------------------------------
  // Dashboard & analytics are implemented in demo-tickets.js
  // -------------------------------------------------------------------------
}

// Methods split across modules are attached to the prototype below. Each module
// exports a plain object of functions that use `this` as the DemoBackend.
import { ticketMethods } from './demo-tickets.js';
import { adminMethods } from './demo-admin.js';
import { platformMethods } from './demo-platform.js';

Object.assign(
  DemoBackend.prototype,
  ticketMethods,
  adminMethods,
  platformMethods
);

let singleton = null;

export function createDemoBackend(options) {
  if (!singleton) singleton = new DemoBackend(options);
  return singleton;
}

export async function resetDemoData({ storage = defaultStorage() } = {}) {
  storage.removeItem(SESSION_STORAGE_KEY);
  storage.removeItem(STORAGE_KEYS.role);
  const seeded = seedDemoDatabase();
  storage.setItem(DB_KEY, JSON.stringify(seeded));
  singleton = null;
  return { ok: true };
}

export { DB_KEY };
