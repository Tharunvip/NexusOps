/**
 * Supabase backend adapter.
 *
 * This adapter is loaded only in `supabase` mode. It is intentionally thin:
 * every mutation and every scoped read is delegated to a PostgreSQL RPC
 * (`public.api_call`) or an Edge Function. The browser never sends an
 * organisation id, user id or role that the database then trusts — the
 * database derives all of those from the authenticated JWT and the server-side
 * workspace context.
 *
 * The publishable/anon key is the only key used here. `service_role` and the
 * database URL are server-only (Edge Function secrets).
 */

import { createClient } from '../vendor/supabase-js.mjs';
import { CONFIG, DEMO_PASSWORD } from '../config/env.js';
import { AppError } from '../lib/errors.js';

const SIGNED_URL_TTL = 300;
const BUCKET = 'ticket-attachments';
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

let client = null;

function getClient() {
  if (client) return client;
  if (!CONFIG.supabaseUrl || !CONFIG.supabaseAnonKey) {
    throw new AppError('CONFIG_MISSING', 'Supabase is selected but SUPABASE_URL or SUPABASE_ANON_KEY is missing.', { status: 500 });
  }
  client = createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    global: { headers: { 'x-application-name': 'nexusops-web' } }
  });
  return client;
}

function mapError(error, fallbackCode = 'UNEXPECTED_ERROR') {
  if (error instanceof AppError) return error;
  const raw = error?.message || 'Something went wrong. Please try again.';
  // PostgreSQL functions raise `CODE: message` by convention (see 0011_rpc.sql).
  const match = /^([A-Z][A-Z0-9_]{2,}):\s*(.*)$/.exec(raw);
  const code = error?.code && /^[A-Z]/.test(error.code) ? error.code : (match?.[1] || fallbackCode);
  const message = match?.[2] || raw;
  return new AppError(code, message, { cause: error, status: Number(error?.status) || 400 });
}

async function rpc(action, payload = {}) {
  const supabase = getClient();
  const { data, error } = await supabase.rpc('api_call', { p_action: action, p_payload: payload });
  if (error) throw mapError(error);
  if (data && typeof data === 'object' && data.__error) {
    throw new AppError(data.__error.code || 'UNEXPECTED_ERROR', data.__error.message || 'Request failed.', {
      status: data.__error.status || 400,
      fields: data.__error.fields || {}
    });
  }
  return data;
}

function dataUrlToBlob(dataUrl) {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(String(dataUrl || ''));
  if (!match) throw new AppError('VALIDATION', 'The attachment could not be read.', { status: 400 });
  const mime = match[1] || 'application/octet-stream';
  const decoded = match[2] ? atob(match[3]) : decodeURIComponent(match[3]);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) bytes[index] = decoded.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

async function uploadToStorage(ticket, file) {
  if (!file?.data_url) throw new AppError('VALIDATION', 'Choose a file to upload.', { status: 400 });
  if (Number(file.size_bytes) > MAX_ATTACHMENT_BYTES) {
    throw new AppError('VALIDATION', 'Attachments must be 5 MB or smaller.', { status: 400 });
  }
  const supabase = getClient();
  const safeName = String(file.file_name || 'attachment').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-120);
  const key = `${ticket.organisation_id}/tickets/${ticket.id}/${Date.now()}-${safeName}`;
  const blob = dataUrlToBlob(file.data_url);
  const { error } = await supabase.storage.from(BUCKET).upload(key, blob, {
    contentType: file.mime_type || blob.type || 'application/octet-stream',
    upsert: false
  });
  if (error) throw mapError(error, 'UPLOAD_FAILED');
  return { object_key: key, file_name: safeName, mime_type: file.mime_type || blob.type, size_bytes: blob.size };
}

async function signedUrl(objectKey) {
  if (!objectKey) return null;
  const supabase = getClient();
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(objectKey, SIGNED_URL_TTL);
  if (error) return null;
  return data?.signedUrl || null;
}

async function decorateAttachments(attachments = []) {
  return Promise.all(attachments.map(async (attachment) => ({
    ...attachment,
    // The UI renders `data_url` as a download link; in Supabase mode this is a
    // short-lived signed URL, never a public object URL.
    data_url: attachment.data_url || await signedUrl(attachment.object_key)
  })));
}

function authRedirect(path) {
  const base = `${window.location.origin}${window.location.pathname.replace(/[^/]*$/, '')}`;
  return `${base}${path}`;
}

export function createSupabaseBackend() {
  const backend = {
    mode: 'supabase',

    // -----------------------------------------------------------------------
    // Auth
    // -----------------------------------------------------------------------
    async signIn({ email, password }) {
      const supabase = getClient();
      const { error } = await supabase.auth.signInWithPassword({ email: String(email || '').trim(), password });
      if (error) {
        const code = /invalid/i.test(error.message) ? 'INVALID_CREDENTIALS' : 'AUTH_FAILED';
        throw new AppError(code, error.message, { status: 401, cause: error });
      }
      return backend.getBootstrap();
    },

    async signUp({ organisationName, fullName, email, password, timezone = 'Europe/London', industry = '' }) {
      await rpc('preflight_registration', {
        email: String(email || '').trim(),
        organisation_name: organisationName,
        password_length: String(password || '').length
      });
      const supabase = getClient();
      const { data, error } = await supabase.auth.signUp({
        email: String(email || '').trim(),
        password,
        options: {
          emailRedirectTo: authRedirect('app.html#/dashboard'),
          data: { full_name: String(fullName || '').trim(), organisation_name: organisationName, timezone, industry }
        }
      });
      if (error) throw mapError(error, 'SIGN_UP_FAILED');
      if (data.session) {
        await rpc('register_organisation', {
          organisation_name: organisationName,
          full_name: fullName,
          timezone,
          industry
        });
        return backend.getBootstrap();
      }
      return {
        authenticated: false,
        pending_confirmation: true,
        message: 'Check your email to confirm your account, then sign in.'
      };
    },

    async signOut() {
      const supabase = getClient();
      await rpc('logout').catch(() => null);
      await supabase.auth.signOut();
      return { ok: true };
    },

    async getSession() {
      const supabase = getClient();
      const { data } = await supabase.auth.getSession();
      if (!data.session?.user) return null;
      const { data: profile } = await supabase.from('profiles').select('*').eq('id', data.session.user.id).maybeSingle();
      return profile ? { user: profile, issued_at: data.session.user.last_sign_in_at } : null;
    },

    async getBootstrap() {
      let data = await rpc('bootstrap');

      // Hosted Supabase projects have email confirmation enabled by default.
      // `signUp` therefore returns no session, so the organisation can only be
      // created after the person confirms their email and signs in. The signup
      // metadata is stored on the auth user; when we see an authenticated
      // account with no workspace, finish the self-service registration once.
      if (data?.workspace_blocked === 'NO_WORKSPACE') {
        const supabase = getClient();
        const { data: authData } = await supabase.auth.getUser();
        const meta = authData?.user?.user_metadata || {};
        const organisationName = String(meta.organisation_name || '').trim();
        if (organisationName.length >= 2) {
          try {
            data = await rpc('register_organisation', {
              organisation_name: organisationName,
              full_name: String(meta.full_name || authData?.user?.email || '').trim(),
              timezone: String(meta.timezone || 'Europe/London'),
              industry: String(meta.industry || '')
            });
          } catch (error) {
            // A rejected duplicate (e.g. retried tab) is fine; the next
            // bootstrap will pick up the membership that already exists.
            if (error.code !== 'DUPLICATE_ORG') throw error;
            data = await rpc('bootstrap');
          }
        }
      }
      return data;
    },

    switchRole({ key }) {
      return rpc('switch_workspace', { key });
    },

    async updateProfile(patch) {
      return rpc('update_profile', patch);
    },

    async requestPasswordReset(email) {
      const supabase = getClient();
      const { error } = await supabase.auth.resetPasswordForEmail(String(email || '').trim(), {
        redirectTo: authRedirect('reset-password.html')
      });
      // Do not reveal whether the address exists.
      if (error && !/not found|invalid/i.test(error.message)) throw mapError(error, 'RESET_FAILED');
      return { ok: true };
    },

    async resetPassword({ password }) {
      if (String(password || '').length < 10) {
        throw new AppError('VALIDATION', 'Choose a password of at least 10 characters.', { status: 400 });
      }
      const supabase = getClient();
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw mapError(error, 'RESET_FAILED');
      await rpc('password_changed').catch(() => null);
      return { ok: true };
    },

    // -----------------------------------------------------------------------
    // Tickets
    // -----------------------------------------------------------------------
    listTickets(params = {}) {
      return rpc('list_tickets', params);
    },

    async getTicket(id) {
      const result = await rpc('get_ticket', { id });
      if (result?.attachments) result.attachments = await decorateAttachments(result.attachments);
      return result;
    },

    async createTicket(payload = {}) {
      const ticket = await rpc('create_ticket', payload);
      if (Array.isArray(payload.attachments) && payload.attachments.length) {
        for (const file of payload.attachments.slice(0, 5)) {
          try {
            const uploaded = await uploadToStorage(ticket.ticket, file);
            await rpc('register_attachment', {
              ticket_id: ticket.id,
              ...uploaded
            });
          } catch (error) {
            // The ticket exists; report the attachment failure without losing it.
            console.warn('[supabase] attachment upload failed', error);
          }
        }
      }
      return backend.getTicket(ticket.id);
    },

    updateTicket(id, patch = {}) {
      return rpc('update_ticket', { id, patch });
    },

    transitionTicket(id, target, options = {}) {
      return rpc('transition_ticket', { id, target, ...options });
    },

    assignTicket(id, payload = {}) {
      return rpc('assign_ticket', { id, ...payload });
    },

    reopenTicket(id, payload = {}) {
      return rpc('reopen_ticket', { id, ...payload });
    },

    addComment(id, payload = {}) {
      return rpc('add_comment', { id, ...payload });
    },

    async uploadAttachment(id, file) {
      const supabase = getClient();
      const { data: ticket, error } = await supabase.from('tickets').select('id, organisation_id').eq('id', id).maybeSingle();
      if (error) throw mapError(error);
      if (!ticket) throw new AppError('NOT_FOUND', 'Ticket not found.', { status: 404 });
      const uploaded = await uploadToStorage(ticket, file);
      return rpc('register_attachment', { ticket_id: id, ...uploaded });
    },

    deleteAttachment(id) {
      return rpc('delete_attachment', { id });
    },

    suggestAgent(payload = {}) {
      return rpc('suggest_agent', payload);
    },

    async exportTickets(params = {}) {
      const result = await rpc('export_tickets', params);
      return result?.csv || '';
    },

    getDashboard() {
      return rpc('get_dashboard');
    },

    getAnalytics(filters = {}) {
      return rpc('get_analytics', filters);
    },

    search({ q = '', limit = 8 } = {}) {
      return rpc('search', { q, limit });
    },

    // -----------------------------------------------------------------------
    // Approvals
    // -----------------------------------------------------------------------
    listApprovals(params = {}) {
      return rpc('list_approvals', params);
    },

    decideApproval(stepId, payload = {}) {
      return rpc('decide_approval', { step_id: stepId, ...payload });
    },

    // -----------------------------------------------------------------------
    // Assets
    // -----------------------------------------------------------------------
    listAssets(params = {}) {
      return rpc('list_assets', params);
    },
    saveAsset(payload = {}) {
      return rpc('save_asset', payload);
    },
    retireAsset(id) {
      return rpc('retire_asset', { id });
    },

    // -----------------------------------------------------------------------
    // Knowledge
    // -----------------------------------------------------------------------
    listArticles(params = {}) {
      return rpc('list_articles', params);
    },
    async getArticle(id) {
      return rpc('get_article', { id });
    },
    saveArticle(payload = {}) {
      return rpc('save_article', payload);
    },
    deleteArticle(id) {
      return rpc('delete_article', { id });
    },
    rateArticle(id, payload = {}) {
      return rpc('rate_article', { id, ...payload });
    },

    // -----------------------------------------------------------------------
    // Notifications
    // -----------------------------------------------------------------------
    listNotifications(params = {}) {
      return rpc('list_notifications', params);
    },
    markNotificationRead(id) {
      return rpc('mark_notification_read', { id });
    },
    markAllNotificationsRead() {
      return rpc('mark_all_notifications_read');
    },
    dismissNotification(id) {
      return rpc('dismiss_notification', { id });
    },
    getNotificationPreferences() {
      return rpc('get_notification_preferences');
    },
    updateNotificationPreferences(patch = {}) {
      return rpc('update_notification_preferences', patch);
    },

    // -----------------------------------------------------------------------
    // Governance
    // -----------------------------------------------------------------------
    listAudit(params = {}) {
      return rpc('list_audit', params);
    },
    async exportAudit(params = {}) {
      const result = await rpc('export_audit', params);
      return result?.csv || '';
    },

    // -----------------------------------------------------------------------
    // Organisation administration
    // -----------------------------------------------------------------------
    listMembers(params = {}) { return rpc('list_members', params); },
    async inviteUser(payload = {}) {
      return backend.invokeFunction('invite-user', payload);
    },
    updateMember(membershipId, payload = {}) { return rpc('update_member', { membership_id: membershipId, ...payload }); },
    async resendInvite(membershipId) {
      return backend.invokeFunction('invite-user', { resend: true, membership_id: membershipId });
    },
    listDepartments() { return rpc('list_departments'); },
    saveDepartment(payload = {}) { return rpc('save_department', payload); },
    deleteDepartment(id) { return rpc('delete_department', { id }); },
    listTeams() { return rpc('list_teams'); },
    saveTeam(payload = {}) { return rpc('save_team', payload); },
    deleteTeam(id) { return rpc('delete_team', { id }); },
    addTeamMember(teamId, payload = {}) { return rpc('add_team_member', { team_id: teamId, ...payload }); },
    updateTeamMember(teamMemberId, payload = {}) { return rpc('update_team_member', { team_member_id: teamMemberId, ...payload }); },
    removeTeamMember(teamMemberId) { return rpc('remove_team_member', { team_member_id: teamMemberId }); },
    listCategories() { return rpc('list_categories'); },
    saveCategory(payload = {}) { return rpc('save_category', payload); },
    deleteCategory(id) { return rpc('delete_category', { id }); },
    getRequestCatalog() { return rpc('get_request_catalog'); },
    listSlaPolicies() { return rpc('list_sla_policies'); },
    saveSlaPolicy(payload = {}) { return rpc('save_sla_policy', payload); },
    saveBusinessCalendar(payload = {}) { return rpc('save_business_calendar', payload); },
    getOrganisation() { return rpc('get_organisation'); },
    updateOrganisation(payload = {}) { return rpc('update_organisation', payload); },
    listWorkflowRules() { return rpc('list_workflow_rules'); },
    saveWorkflowRule(payload = {}) { return rpc('save_workflow_rule', payload); },
    toggleWorkflowRule(id) { return rpc('toggle_workflow_rule', { id }); },
    deleteWorkflowRule(id) { return rpc('delete_workflow_rule', { id }); },

    // -----------------------------------------------------------------------
    // Platform administration
    // -----------------------------------------------------------------------
    listOrganisations(params = {}) { return rpc('list_organisations', params); },
    async getOrganisationDetail(id) { return rpc('get_organisation_detail', { id }); },
    decideOrganisation(id, payload = {}) { return backend.invokeFunction('admin-organisation', { action: 'decide', id, ...payload }); },
    suspendOrganisation(id, payload = {}) { return backend.invokeFunction('admin-organisation', { action: 'suspend', id, ...payload }); },
    reactivateOrganisation(id) { return backend.invokeFunction('admin-organisation', { action: 'reactivate', id }); },
    listSubscriptions(params = {}) { return rpc('list_subscriptions', params); },
    updateSubscription(subscriptionId, payload = {}) { return rpc('update_subscription', { subscription_id: subscriptionId, ...payload }); },
    listPlans() { return rpc('list_plans'); },
    requestSupportAccess(organisationId, payload = {}) { return rpc('request_support_access', { organisation_id: organisationId, ...payload }); },
    revokeSupportAccess(grantId) { return rpc('revoke_support_access', { grant_id: grantId }); },
    listSupportGrants() { return rpc('list_support_grants'); },
    getPlatformHealth() { return rpc('get_platform_health'); },
    listPlatformUsers(params = {}) { return rpc('list_platform_users', params); },
    getPlatformAudit(params = {}) { return rpc('list_audit', { ...params, platform: true }); },
    getPlatformOverview() { return rpc('get_platform_overview'); },
    runSlaSweep() { return backend.invokeFunction('sla-sweep', {}); },

    // -----------------------------------------------------------------------
    // Edge Functions
    // -----------------------------------------------------------------------
    async invokeFunction(name, body = {}) {
      const supabase = getClient();
      const { data, error } = await supabase.functions.invoke(name, { body });
      if (error) {
        // Non-2xx responses surface as FunctionsHttpError. The Edge Function's
        // JSON body lives on `error.context` (a Response), so read it before
        // falling back to the generic message.
        let payload = null;
        try {
          if (error.context && typeof error.context.json === 'function') {
            payload = await error.context.json();
          } else if (typeof error.context === 'string') {
            payload = JSON.parse(error.context);
          }
        } catch {
          payload = null;
        }
        if (payload?.error) {
          throw new AppError(
            payload.error.code || 'EDGE_FUNCTION_FAILED',
            payload.error.message || 'Request failed.',
            { status: Number(payload.error.status) || Number(error.context?.status) || 400 }
          );
        }
        throw mapError(error, 'EDGE_FUNCTION_FAILED');
      }
      if (data?.error) {
        throw new AppError(data.error.code || 'EDGE_FUNCTION_FAILED', data.error.message || 'Request failed.', { status: data.error.status || 400 });
      }
      return data;
    }
  };

  // `DEMO_PASSWORD` is intentionally unreferenced in Supabase mode; keeping the
  // import documents that demo credentials never apply to a real deployment.
  void DEMO_PASSWORD;

  return backend;
}
