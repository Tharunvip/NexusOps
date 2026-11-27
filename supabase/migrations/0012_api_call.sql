-- ============================================================================
-- NexusOps 0012 — single RPC entry point
-- ============================================================================
-- The browser calls one function, `public.api_call(action, payload)`. Every
-- branch delegates to a SECURITY DEFINER function that re-derives the tenant,
-- role and permissions from `auth.uid()` and the server-side workspace
-- context. Unknown actions fail closed.
--
-- Edge Functions are used only where the service role is genuinely required
-- (auth admin: invitations; platform organisation decisions; scheduled SLA
-- sweep). They are not part of this dispatcher.
-- ============================================================================

create or replace function public.api_call(
  p_action text,
  p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_id uuid;
begin
  if auth.uid() is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  if p_action is null or char_length(trim(p_action)) = 0 then
    perform public.raise_app_error('VALIDATION', 'An action is required.', 400);
  end if;

  v_id := nullif(v_payload->>'id', '')::uuid;

  case p_action
    -- -----------------------------------------------------------------------
    -- Session and profile
    -- -----------------------------------------------------------------------
    when 'preflight_registration' then
      return public.api_preflight_registration(
        v_payload->>'email', v_payload->>'organisation_name', (v_payload->>'password_length')::integer);
    when 'register_organisation' then
      return public.api_register_organisation(
        v_payload->>'organisation_name', v_payload->>'full_name',
        v_payload->>'timezone', v_payload->>'industry');
    when 'bootstrap' then
      return public.api_bootstrap();
    when 'switch_workspace' then
      return public.api_switch_workspace(v_payload->>'key');
    when 'update_profile' then
      return public.api_update_profile(v_payload->>'full_name', v_payload->>'title', v_payload->>'phone');
    when 'password_changed' then
      return public.api_password_changed();
    when 'logout' then
      return public.api_logout();

    -- -----------------------------------------------------------------------
    -- Tickets
    -- -----------------------------------------------------------------------
    when 'list_tickets' then
      return public.api_list_tickets(v_payload);
    when 'get_ticket' then
      return public.api_get_ticket(v_id);
    when 'create_ticket' then
      return public.api_create_ticket(v_payload);
    when 'update_ticket' then
      return public.api_update_ticket(v_id, coalesce(v_payload->'patch', '{}'::jsonb));
    when 'transition_ticket' then
      return public.api_transition_ticket(
        v_id, v_payload->>'target', coalesce(v_payload->>'reason', ''),
        coalesce(v_payload->>'resolution', ''), nullif(v_payload->>'version', '')::integer);
    when 'assign_ticket' then
      return public.api_assign_ticket(
        v_id, nullif(v_payload->>'team_id', '')::uuid, nullif(v_payload->>'agent_id', '')::uuid,
        coalesce(v_payload->>'reason', ''), nullif(v_payload->>'version', '')::integer);
    when 'reopen_ticket' then
      return public.api_reopen_ticket(v_id, coalesce(v_payload->>'reason', ''));
    when 'add_comment' then
      return public.api_add_comment(
        v_id, v_payload->>'body', coalesce(nullif(v_payload->>'visibility', ''), 'PUBLIC'),
        nullif(v_payload->>'version', '')::integer);
    when 'register_attachment' then
      return public.api_register_attachment(
        nullif(v_payload->>'ticket_id', '')::uuid, v_payload->>'object_key',
        v_payload->>'file_name', coalesce(v_payload->>'mime_type', 'application/octet-stream'),
        coalesce((v_payload->>'size_bytes')::bigint, 0));
    when 'delete_attachment' then
      return public.api_delete_attachment(v_id);
    when 'suggest_agent' then
      return public.api_suggest_agent(v_id,
        nullif(v_payload->>'team_id', '')::uuid, nullif(v_payload->>'category_id', '')::uuid);
    when 'export_tickets' then
      return public.api_export_tickets(v_payload);

    -- -----------------------------------------------------------------------
    -- Insights
    -- -----------------------------------------------------------------------
    when 'get_dashboard' then
      return public.api_get_dashboard();
    when 'get_analytics' then
      return public.api_get_analytics(v_payload);
    when 'search' then
      return public.api_search(v_payload);

    -- -----------------------------------------------------------------------
    -- Approvals
    -- -----------------------------------------------------------------------
    when 'list_approvals' then
      return public.api_list_approvals(v_payload);
    when 'decide_approval' then
      return public.api_decide_approval(
        nullif(v_payload->>'step_id', '')::uuid,
        coalesce(v_payload->>'decision', ''),
        coalesce(v_payload->>'comment', ''));

    -- -----------------------------------------------------------------------
    -- Assets and knowledge
    -- -----------------------------------------------------------------------
    when 'list_assets' then
      return public.api_list_assets(v_payload);
    when 'save_asset' then
      return public.api_save_asset(v_payload);
    when 'retire_asset' then
      return public.api_retire_asset(v_id);
    when 'list_articles' then
      return public.api_list_articles(v_payload);
    when 'get_article' then
      return public.api_get_article(v_id);
    when 'save_article' then
      return public.api_save_article(v_payload);
    when 'delete_article' then
      return public.api_delete_article(v_id);
    when 'rate_article' then
      return public.api_rate_article(v_id, coalesce((v_payload->>'helpful')::boolean, false));

    -- -----------------------------------------------------------------------
    -- Notifications
    -- -----------------------------------------------------------------------
    when 'list_notifications' then
      return public.api_list_notifications(v_payload);
    when 'mark_notification_read' then
      return public.api_mark_notification_read(v_id);
    when 'mark_all_notifications_read' then
      return public.api_mark_all_notifications_read();
    when 'dismiss_notification' then
      return public.api_dismiss_notification(v_id);
    when 'get_notification_preferences' then
      return public.api_get_notification_preferences();
    when 'update_notification_preferences' then
      return public.api_update_notification_preferences(v_payload);

    -- -----------------------------------------------------------------------
    -- Audit
    -- -----------------------------------------------------------------------
    when 'list_audit' then
      return public.api_list_audit(v_payload);
    when 'export_audit' then
      return public.api_export_audit(v_payload);

    -- -----------------------------------------------------------------------
    -- Tenant administration
    -- -----------------------------------------------------------------------
    when 'list_members' then
      return public.api_list_members(v_payload);
    when 'update_member' then
      return public.api_update_member(nullif(v_payload->>'membership_id', '')::uuid, v_payload);
    when 'list_departments' then
      return public.api_list_departments();
    when 'save_department' then
      return public.api_save_department(v_payload);
    when 'delete_department' then
      return public.api_delete_department(v_id);
    when 'list_teams' then
      return public.api_list_teams();
    when 'save_team' then
      return public.api_save_team(v_payload);
    when 'delete_team' then
      return public.api_delete_team(v_id);
    when 'add_team_member' then
      return public.api_add_team_member(nullif(v_payload->>'team_id', '')::uuid, v_payload);
    when 'update_team_member' then
      return public.api_update_team_member(nullif(v_payload->>'team_member_id', '')::uuid, v_payload);
    when 'remove_team_member' then
      return public.api_remove_team_member(nullif(v_payload->>'team_member_id', '')::uuid);
    when 'list_categories' then
      return public.api_list_categories();
    when 'save_category' then
      return public.api_save_category(v_payload);
    when 'delete_category' then
      return public.api_delete_category(v_id);
    when 'get_request_catalog' then
      return public.api_get_request_catalog();
    when 'list_sla_policies' then
      return public.api_list_sla_policies();
    when 'save_sla_policy' then
      return public.api_save_sla_policy(v_payload);
    when 'save_business_calendar' then
      return public.api_save_business_calendar(v_payload);
    when 'get_organisation' then
      return public.api_get_organisation();
    when 'update_organisation' then
      return public.api_update_organisation(v_payload);
    when 'list_workflow_rules' then
      return public.api_list_workflow_rules();
    when 'save_workflow_rule' then
      return public.api_save_workflow_rule(v_payload);
    when 'toggle_workflow_rule' then
      return public.api_toggle_workflow_rule(v_id);
    when 'delete_workflow_rule' then
      return public.api_delete_workflow_rule(v_id);

    -- -----------------------------------------------------------------------
    -- Platform administration
    -- -----------------------------------------------------------------------
    when 'list_organisations' then
      return public.api_list_organisations(v_payload);
    when 'get_organisation_detail' then
      return public.api_get_organisation_detail(v_id);
    when 'list_subscriptions' then
      return public.api_list_subscriptions(v_payload);
    when 'update_subscription' then
      return public.api_update_subscription(nullif(v_payload->>'subscription_id', '')::uuid, v_payload);
    when 'list_plans' then
      return public.api_list_plans();
    when 'request_support_access' then
      return public.api_request_support_access(nullif(v_payload->>'organisation_id', '')::uuid, v_payload);
    when 'revoke_support_access' then
      return public.api_revoke_support_access(nullif(v_payload->>'grant_id', '')::uuid);
    when 'list_support_grants' then
      return public.api_list_support_grants();
    when 'get_platform_health' then
      return public.api_get_platform_health();
    when 'list_platform_users' then
      return public.api_list_platform_users(v_payload);
    when 'get_platform_overview' then
      return public.api_get_platform_overview();

    else
      perform public.raise_app_error('UNKNOWN_ACTION', 'Unknown action: ' || p_action, 400);
  end case;

  return '{}'::jsonb;
end $$;

comment on function public.api_call(text, jsonb) is
  'Single audited entry point for all browser mutations and scoped reads. Tenant, role and permissions are derived server-side.';
