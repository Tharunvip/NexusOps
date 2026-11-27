-- ============================================================================
-- NexusOps 0005 — row level security
-- ============================================================================
-- Reads are allowed through RLS. Writes are intentionally NOT granted to the
-- browser at all: every mutation goes through a SECURITY DEFINER RPC or an Edge
-- Function, which re-checks permissions and tenant scope. This removes the
-- entire class of "client forged organisation_id / role" bugs.
-- ============================================================================

do $$
declare t text;
begin
  foreach t in array array[
    'profiles','plans','organisations','subscriptions','permissions','roles','role_permissions',
    'memberships','user_roles','departments','teams','team_members','business_calendars',
    'sla_policies','assets','ticket_categories','request_catalog','tickets','ticket_comments',
    'ticket_history','ticket_attachments','sla_tracking','service_requests','approval_steps',
    'ticket_escalations','knowledge_articles','knowledge_feedback','notifications',
    'notification_preferences','audit_logs','workflow_rules','support_access_grants',
    'workspace_contexts','org_ticket_counters','outbox_events'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated using (
  id = auth.uid()
  or public.is_platform_admin()
  or (public.active_org_id() is not null and exists (
    select 1 from public.memberships m
    where m.user_id = profiles.id and m.organisation_id = public.active_org_id()))
);

drop policy if exists organisations_read on public.organisations;
create policy organisations_read on public.organisations for select to authenticated using (
  id = public.active_org_id()
  or public.is_platform_admin()
  or exists (select 1 from public.memberships m where m.user_id = auth.uid() and m.organisation_id = organisations.id)
);

drop policy if exists plans_read on public.plans;
create policy plans_read on public.plans for select to authenticated using (true);

drop policy if exists subscriptions_read on public.subscriptions;
create policy subscriptions_read on public.subscriptions for select to authenticated using (
  organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists permissions_read on public.permissions;
create policy permissions_read on public.permissions for select to authenticated using (true);

drop policy if exists roles_read on public.roles;
create policy roles_read on public.roles for select to authenticated using (
  organisation_id is null or organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists role_permissions_read on public.role_permissions;
create policy role_permissions_read on public.role_permissions for select to authenticated using (
  exists (
    select 1 from public.roles r
    where r.id = role_permissions.role_id
      and (r.organisation_id is null or r.organisation_id = public.active_org_id() or public.is_platform_admin())
  )
);

drop policy if exists memberships_read on public.memberships;
create policy memberships_read on public.memberships for select to authenticated using (
  user_id = auth.uid() or organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists user_roles_read on public.user_roles;
create policy user_roles_read on public.user_roles for select to authenticated using (
  user_id = auth.uid() or organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists departments_read on public.departments;
create policy departments_read on public.departments for select to authenticated using (
  organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists teams_read on public.teams;
create policy teams_read on public.teams for select to authenticated using (
  organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists team_members_read on public.team_members;
create policy team_members_read on public.team_members for select to authenticated using (
  organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists calendars_read on public.business_calendars;
create policy calendars_read on public.business_calendars for select to authenticated using (
  organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists sla_policies_read on public.sla_policies;
create policy sla_policies_read on public.sla_policies for select to authenticated using (
  organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists assets_read on public.assets;
create policy assets_read on public.assets for select to authenticated using (
  (organisation_id = public.active_org_id() and public.has_permission('ASSET_VIEW'))
  or public.is_platform_admin()
);

drop policy if exists categories_read on public.ticket_categories;
create policy categories_read on public.ticket_categories for select to authenticated using (
  organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists catalog_read on public.request_catalog;
create policy catalog_read on public.request_catalog for select to authenticated using (
  organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists tickets_read on public.tickets;
create policy tickets_read on public.tickets for select to authenticated using (
  public.ticket_is_visible(tickets)
);

drop policy if exists comments_read on public.ticket_comments;
create policy comments_read on public.ticket_comments for select to authenticated using (
  deleted_at is null
  and exists (select 1 from public.tickets t where t.id = ticket_comments.ticket_id and public.ticket_is_visible(t))
  and (visibility = 'PUBLIC' or public.has_permission('TICKET_ADD_INTERNAL_NOTE'))
);

drop policy if exists history_read on public.ticket_history;
create policy history_read on public.ticket_history for select to authenticated using (
  exists (select 1 from public.tickets t where t.id = ticket_history.ticket_id and public.ticket_is_visible(t))
);

drop policy if exists attachments_read on public.ticket_attachments;
create policy attachments_read on public.ticket_attachments for select to authenticated using (
  deleted_at is null
  and exists (select 1 from public.tickets t where t.id = ticket_attachments.ticket_id and public.ticket_is_visible(t))
);

drop policy if exists sla_tracking_read on public.sla_tracking;
create policy sla_tracking_read on public.sla_tracking for select to authenticated using (
  exists (select 1 from public.tickets t where t.id = sla_tracking.ticket_id and public.ticket_is_visible(t))
);

drop policy if exists service_requests_read on public.service_requests;
create policy service_requests_read on public.service_requests for select to authenticated using (
  exists (select 1 from public.tickets t where t.id = service_requests.ticket_id and public.ticket_is_visible(t))
);

drop policy if exists approval_steps_read on public.approval_steps;
create policy approval_steps_read on public.approval_steps for select to authenticated using (
  organisation_id = public.active_org_id()
  and (approver_user_id = auth.uid() or public.has_permission('APPROVAL_VIEW') or public.has_permission('TICKET_VIEW_ORG'))
);

drop policy if exists escalations_read on public.ticket_escalations;
create policy escalations_read on public.ticket_escalations for select to authenticated using (
  exists (select 1 from public.tickets t where t.id = ticket_escalations.ticket_id and public.ticket_is_visible(t))
);

drop policy if exists articles_read on public.knowledge_articles;
create policy articles_read on public.knowledge_articles for select to authenticated using (
  deleted_at is null
  and organisation_id = public.active_org_id()
  and (status = 'PUBLISHED' or public.has_permission('KB_MANAGE'))
  and (visibility = 'ALL' or public.has_permission('KB_MANAGE'))
);

drop policy if exists feedback_read on public.knowledge_feedback;
create policy feedback_read on public.knowledge_feedback for select to authenticated using (
  organisation_id = public.active_org_id()
  and (user_id = auth.uid() or public.has_permission('KB_MANAGE'))
);

drop policy if exists notifications_read on public.notifications;
create policy notifications_read on public.notifications for select to authenticated using (
  recipient_id = auth.uid()
);

drop policy if exists notification_prefs_read on public.notification_preferences;
create policy notification_prefs_read on public.notification_preferences for select to authenticated using (
  user_id = auth.uid()
);

drop policy if exists audit_read on public.audit_logs;
create policy audit_read on public.audit_logs for select to authenticated using (
  public.is_platform_admin()
  or (organisation_id = public.active_org_id() and public.has_permission('AUDIT_VIEW'))
);

drop policy if exists workflow_read on public.workflow_rules;
create policy workflow_read on public.workflow_rules for select to authenticated using (
  organisation_id = public.active_org_id() or public.is_platform_admin()
);

drop policy if exists grants_read on public.support_access_grants;
create policy grants_read on public.support_access_grants for select to authenticated using (
  user_id = auth.uid()
  or public.is_platform_admin()
  or (organisation_id = public.active_org_id() and public.has_permission('USER_MANAGE'))
);

drop policy if exists workspace_context_read on public.workspace_contexts;
create policy workspace_context_read on public.workspace_contexts for select to authenticated using (
  user_id = auth.uid()
);

drop policy if exists counters_read on public.org_ticket_counters;
create policy counters_read on public.org_ticket_counters for select to authenticated using (
  organisation_id = public.active_org_id() and public.has_permission('ORG_MANAGE')
);

drop policy if exists outbox_read on public.outbox_events;
create policy outbox_read on public.outbox_events for select to authenticated using (
  public.is_platform_admin()
);

-- ---------------------------------------------------------------------------
-- Write posture: the browser can read (subject to RLS) but cannot write any
-- table directly. All writes are grouped into RPCs / Edge Functions.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'profiles','plans','organisations','subscriptions','permissions','roles','role_permissions',
    'memberships','user_roles','departments','teams','team_members','business_calendars',
    'sla_policies','assets','ticket_categories','request_catalog','tickets','ticket_comments',
    'ticket_history','ticket_attachments','sla_tracking','service_requests','approval_steps',
    'ticket_escalations','knowledge_articles','knowledge_feedback','notifications',
    'notification_preferences','audit_logs','workflow_rules','support_access_grants',
    'workspace_contexts','org_ticket_counters','outbox_events'
  ] loop
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;

revoke all on all sequences in schema public from anon, authenticated;
