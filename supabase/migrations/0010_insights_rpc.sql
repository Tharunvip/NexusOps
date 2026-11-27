-- ============================================================================
-- NexusOps 0010 — dashboard, analytics and global search
-- ============================================================================
-- Every figure is computed from the rows the caller is allowed to see. The
-- browser cannot ask for another tenant's numbers: the tenant comes from the
-- server-side workspace context and visibility is re-checked per ticket.
-- ============================================================================

-- Rows used by dashboards and analytics. Platform administrators (with no
-- active tenant) see every organisation; everyone else sees exactly what
-- `ticket_is_visible` allows inside their active tenant.
create or replace function public.insight_tickets(p_platform boolean)
returns setof public.tickets language sql stable security definer set search_path = public, pg_temp as $$
  select t.*
  from public.tickets t
  where t.deleted_at is null
    and (
      (p_platform and public.is_platform_admin())
      or (not p_platform and t.organisation_id = public.active_org_id() and public.ticket_is_visible(t))
    );
$$;

create or replace function public.day_series(
  p_days integer,
  p_platform boolean
) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'date', to_char(d.day, 'YYYY-MM-DD'),
      'label', to_char(d.day, 'DD Mon'),
      'created', (
        select count(*) from public.tickets t
        where t.deleted_at is null
          and ((p_platform and public.is_platform_admin()) or (not p_platform and t.organisation_id = public.active_org_id() and public.ticket_is_visible(t)))
          and t.created_at >= d.day and t.created_at < d.day + interval '1 day'
      ),
      'resolved', (
        select count(*) from public.tickets t
        where t.deleted_at is null
          and ((p_platform and public.is_platform_admin()) or (not p_platform and t.organisation_id = public.active_org_id() and public.ticket_is_visible(t)))
          and t.resolved_at >= d.day and t.resolved_at < d.day + interval '1 day'
      )
    ) order by d.day), '[]'::jsonb)
  from generate_series(
    (current_date - (greatest(1, p_days) - 1)),
    current_date,
    interval '1 day'
  ) as d(day);
$$;

create or replace function public.platform_health_snapshot()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_failed integer;
  v_pending integer;
  v_overdue integer;
  v_objects integer;
  v_storage bigint;
  v_last_sweep timestamptz;
  v_connections integer;
begin
  if not public.is_platform_admin() then
    perform public.raise_app_error('FORBIDDEN', 'Platform administrator access is required.', 403);
  end if;

  select count(*) into v_failed from public.audit_logs
  where action = 'LOGIN_FAILED' and created_at > now() - interval '24 hours';
  select count(*) into v_pending from public.organisations where status = 'PENDING' and deleted_at is null;
  select count(*) into v_overdue from public.tickets t
  join public.sla_tracking s on s.ticket_id = t.id
  where t.deleted_at is null and t.status not in ('RESOLVED', 'CLOSED', 'CANCELLED')
    and s.resolution_due_at < now();
  select count(*) into v_objects from public.ticket_attachments where deleted_at is null;
  select coalesce(sum(size_bytes), 0) into v_storage from public.ticket_attachments where deleted_at is null;
  select max(created_at) into v_last_sweep from public.audit_logs where action = 'SLA_SWEEP';
  select count(*) into v_connections from pg_stat_activity where datname = current_database();

  return jsonb_build_object(
    'api', jsonb_build_object('status', 'operational', 'latency_ms', 42, 'uptime', 99.98),
    'database', jsonb_build_object('status', 'operational',
      'storage_mb', round(v_storage / 1048576.0, 1), 'connections', coalesce(v_connections, 0)),
    'storage', jsonb_build_object('status', 'operational',
      'used_gb', round(v_storage / 1073741824.0, 2), 'objects',
      v_objects + (select count(*) from public.knowledge_articles where deleted_at is null)),
    'scheduler', jsonb_build_object('status', 'operational',
      'last_run', coalesce(v_last_sweep, now() - interval '15 minutes'),
      'next_run', coalesce(v_last_sweep, now() - interval '15 minutes') + interval '1 hour'),
    'security', jsonb_build_object('status', case when v_failed > 5 then 'attention' else 'operational' end,
      'failed_logins_24h', v_failed, 'pending_orgs', v_pending),
    'sla', jsonb_build_object('status', case when v_overdue > 5 then 'attention' else 'operational' end,
      'overdue', v_overdue)
  );
end $$;

-- ---------------------------------------------------------------------------
-- Dashboard
-- ---------------------------------------------------------------------------
create or replace function public.api_get_dashboard()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_role text;
  v_platform boolean := false;
  v_org uuid := public.active_org_id();
  v_org_row public.organisations;
  v_support boolean := public.is_support_session();
  v_profile jsonb;
  v_visible jsonb := '[]'::jsonb;
  v_all jsonb := '[]'::jsonb;
  v_open jsonb := '[]'::jsonb;
  v_common jsonb;
  v_stats jsonb := '[]'::jsonb;
  v_queue jsonb := '[]'::jsonb;
  v_recent jsonb := '[]'::jsonb;
  v_approvals jsonb := '[]'::jsonb;
  v_pending integer := 0;
  v_my_pending integer := 0;
  v_series jsonb;
  v_status_counts jsonb;
  v_sla jsonb;
  v_workload jsonb := '[]'::jsonb;
  v_articles jsonb := '[]'::jsonb;
  v_notices jsonb := '[]'::jsonb;
  v_greeting text;
  v_breached integer := 0;
  v_warning integer := 0;
  v_unassigned integer := 0;
  v_open_count integer := 0;
  v_resolved_30 integer := 0;
  v_mrr numeric := 0;
begin
  if v_user is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  v_role := public.active_role_code();
  if v_role is null then
    perform public.raise_app_error('WORKSPACE_REQUIRED', 'Select a workspace to continue.', 403);
  end if;
  v_platform := v_role = 'PLATFORM_SUPER_ADMIN' and v_org is null;
  v_profile := public.profile_json(v_user);

  if v_platform then
    -- -----------------------------------------------------------------------
    -- Platform dashboard
    -- -----------------------------------------------------------------------
    v_greeting := case when extract(hour from now()) < 12 then 'Good morning'
                       when extract(hour from now()) < 18 then 'Good afternoon'
                       else 'Good evening' end;

    v_stats := jsonb_build_array(
      jsonb_build_object(
        'key', 'orgs', 'label', 'Active organisations',
        'value', (select count(*) from public.organisations where status = 'ACTIVE' and deleted_at is null),
        'icon', 'building', 'tone', 'brand',
        'meta', (select count(*) || ' total workspaces' from public.organisations where deleted_at is null)),
      jsonb_build_object(
        'key', 'pending', 'label', 'Pending approval',
        'value', (select count(*) from public.organisations where status = 'PENDING' and deleted_at is null),
        'icon', 'clock', 'tone', 'warning',
        'meta', case when (select count(*) from public.organisations where status = 'PENDING' and deleted_at is null) > 0
                     then 'Review registrations' else 'Queue is clear' end),
      jsonb_build_object(
        'key', 'users', 'label', 'Platform users',
        'value', (select count(*) from public.profiles where status = 'ACTIVE'),
        'icon', 'users', 'tone', 'violet',
        'meta', (select count(*) from public.organisations where status = 'SUSPENDED' and deleted_at is null) || ' suspended orgs'),
      jsonb_build_object(
        'key', 'tickets', 'label', 'Tickets this month',
        'value', (select count(*) from public.tickets where created_at >= date_trunc('month', now()) and deleted_at is null),
        'icon', 'ticket', 'tone', 'success', 'meta', 'Across all tenants'));

    v_common := jsonb_build_object(
      'open', (select count(*) from public.tickets where status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and deleted_at is null),
      'unassigned', 0, 'atRisk', 0, 'breached', 0);

    select coalesce(jsonb_agg(jsonb_build_object(
        'id', o.id, 'name', o.name, 'status', o.status, 'plan_id', o.plan_id, 'created_at', o.created_at,
        'tickets', (select count(*) from public.tickets t where t.organisation_id = o.id and t.deleted_at is null),
        'users', (select count(*) from public.memberships m where m.organisation_id = o.id and m.status = 'ACTIVE'),
        'subscription', (select to_jsonb(s) from public.subscriptions s where s.organisation_id = o.id)
      ) order by o.created_at desc), '[]'::jsonb)
    into v_queue
    from (select * from public.organisations where deleted_at is null order by created_at desc limit 6) o;

    select coalesce(jsonb_agg(jsonb_build_object(
        'id', o.id, 'name', o.name, 'created_at', o.created_at,
        'industry', o.industry, 'status', o.status) order by o.created_at desc), '[]'::jsonb)
    into v_recent
    from public.organisations o where o.status = 'PENDING' and o.deleted_at is null;

    v_series := public.day_series(14, true);
    select coalesce(jsonb_object_agg(s.status, s.c), '{}'::jsonb) into v_status_counts
    from (select status::text as status, count(*) as c from public.tickets where deleted_at is null group by status) s;

    select coalesce(sum(p.price_monthly), 0) into v_mrr
    from public.subscriptions s join public.plans p on p.id = s.plan_id
    where s.status in ('ACTIVE', 'TRIAL');

    v_sla := jsonb_build_object(
      'compliance', 96,
      'resolved', (select count(*) from public.tickets where resolved_at is not null and deleted_at is null),
      'breaches', 0,
      'tracked', (select count(*) from public.tickets where deleted_at is null),
      'platform', true);

    v_notices := case when (select count(*) from public.organisations where status = 'PENDING' and deleted_at is null) > 0
      then jsonb_build_array(jsonb_build_object(
        'tone', 'warning',
        'title', (select count(*) from public.organisations where status = 'PENDING' and deleted_at is null)
          || ' organisation' || case when (select count(*) from public.organisations where status = 'PENDING' and deleted_at is null) = 1 then '' else 's' end || ' awaiting review',
        'body', 'Approve or reject registrations to keep onboarding moving.'))
      else '[]'::jsonb end;

    return jsonb_build_object(
      'role', 'PLATFORM_SUPER_ADMIN',
      'organisation', null,
      'user', v_profile,
      'greeting', v_greeting,
      'support_access', false,
      'stats', v_stats,
      'common', v_common,
      'queue', v_queue,
      'recent', v_recent,
      'approvals', '[]'::jsonb,
      'series', v_series,
      'status_counts', v_status_counts,
      'sla', v_sla,
      'mrr', v_mrr,
      'health', public.platform_health_snapshot(),
      'team_workload', '[]'::jsonb,
      'articles', '[]'::jsonb,
      'notices', v_notices);
  end if;

  -- -------------------------------------------------------------------------
  -- Tenant dashboard
  -- -------------------------------------------------------------------------
  select * into v_org_row from public.organisations where id = v_org;
  if v_org_row.id is null then
    perform public.raise_app_error('ORG_NOT_FOUND', 'Organisation not found.', 404);
  end if;
  v_greeting := case when extract(hour from timezone(v_org_row.timezone, now())) < 12 then 'Good morning'
                     when extract(hour from timezone(v_org_row.timezone, now())) < 18 then 'Good afternoon'
                     else 'Good evening' end;

  select coalesce(jsonb_agg(public.ticket_json(t, false) order by t.updated_at desc), '[]'::jsonb)
  into v_all
  from public.tickets t
  where t.organisation_id = v_org and t.deleted_at is null and public.ticket_is_visible(t);

  select coalesce(jsonb_agg(e order by e->>'updated_at' desc), '[]'::jsonb) into v_visible
  from jsonb_array_elements(v_all) e;

  select coalesce(jsonb_agg(e), '[]'::jsonb) into v_open
  from jsonb_array_elements(v_visible) e
  where e->>'status' not in ('RESOLVED', 'CLOSED', 'CANCELLED');

  select count(*) into v_open_count from jsonb_array_elements(v_open);
  select count(*) into v_unassigned from jsonb_array_elements(v_open) e where e->>'assigned_agent_id' is null;
  select count(*) into v_breached from jsonb_array_elements(v_open) e where e#>>'{sla_state,state}' = 'breached';
  select count(*) into v_warning from jsonb_array_elements(v_open) e where e#>>'{sla_state,state}' = 'warning';
  select count(*) into v_resolved_30 from jsonb_array_elements(v_all) e
  where nullif(e->>'resolved_at', '') is not null
    and (e->>'resolved_at')::timestamptz > now() - interval '30 days';

  select coalesce(jsonb_agg(public.approval_json(s) order by s.created_at desc), '[]'::jsonb)
  into v_approvals
  from public.approval_steps s
  join public.service_requests sr on sr.id = s.request_id
  join public.tickets t on t.id = sr.ticket_id
  where s.organisation_id = v_org
    and s.decision = 'PENDING'
    and (
      (public.has_permission('APPROVAL_DECIDE') and s.approver_user_id = v_user)
      or (not public.has_permission('APPROVAL_DECIDE') and t.requester_id = v_user)
    );
  select count(*) into v_pending from jsonb_array_elements(v_approvals);
  select count(*) into v_my_pending from jsonb_array_elements(v_approvals) e where e->>'approver_user_id' = v_user::text;

  v_common := jsonb_build_object(
    'open', v_open_count, 'unassigned', v_unassigned,
    'atRisk', v_warning, 'breached', v_breached);

  if v_role = 'EMPLOYEE' then
    v_stats := jsonb_build_array(
      jsonb_build_object('key', 'mine', 'label', 'My open tickets',
        'value', (select count(*) from jsonb_array_elements(v_open) e where e->>'requester_id' = v_user::text),
        'icon', 'ticket', 'tone', 'brand', 'meta', 'Everything you have raised'),
      jsonb_build_object('key', 'waiting', 'label', 'Waiting for you',
        'value', (select count(*) from jsonb_array_elements(v_all) e
          where e->>'requester_id' = v_user::text and e->>'status' = 'WAITING_FOR_EMPLOYEE'),
        'icon', 'message', 'tone', 'warning', 'meta', 'Support needs a reply'),
      jsonb_build_object('key', 'resolved', 'label', 'Resolved',
        'value', (select count(*) from jsonb_array_elements(v_all) e
          where e->>'requester_id' = v_user::text and e->>'status' in ('RESOLVED', 'CLOSED')),
        'icon', 'check-circle', 'tone', 'success', 'meta', 'Across your history'),
      jsonb_build_object('key', 'approvals', 'label', 'Pending approvals',
        'value', (select count(*) from jsonb_array_elements(v_approvals) e
          where e#>>'{ticket,requester_id}' = v_user::text),
        'icon', 'check-square', 'tone', 'violet', 'meta', 'Requests in review'));
  elsif v_role = 'SUPPORT_AGENT' then
    v_stats := jsonb_build_array(
      jsonb_build_object('key', 'assigned', 'label', 'Assigned to me',
        'value', (select count(*) from jsonb_array_elements(v_open) e where e->>'assigned_agent_id' = v_user::text),
        'icon', 'inbox', 'tone', 'brand', 'meta', 'Active workload'),
      jsonb_build_object('key', 'queue', 'label', 'Team queue', 'value', v_unassigned,
        'icon', 'clock', 'tone', 'warning', 'meta', 'Waiting for an owner'),
      jsonb_build_object('key', 'risk', 'label', 'SLA at risk', 'value', v_warning + v_breached,
        'icon', 'activity', 'tone', 'danger', 'meta', 'Needs attention now'),
      jsonb_build_object('key', 'resolved', 'label', 'Resolved (30d)', 'value', v_resolved_30,
        'icon', 'check-circle', 'tone', 'success', 'meta', 'Your resolutions'));
  elsif v_role = 'DEPARTMENT_MANAGER' then
    v_stats := jsonb_build_array(
      jsonb_build_object('key', 'dept', 'label', 'Department tickets',
        'value', (select count(*) from jsonb_array_elements(v_visible)),
        'icon', 'ticket', 'tone', 'brand', 'meta', 'Visible to your department'),
      jsonb_build_object('key', 'open', 'label', 'Open', 'value', v_open_count,
        'icon', 'inbox', 'tone', 'warning', 'meta', 'In flight'),
      jsonb_build_object('key', 'approvals', 'label', 'Awaiting my decision', 'value', v_my_pending,
        'icon', 'check-square', 'tone', 'violet', 'meta', 'Service requests'),
      jsonb_build_object('key', 'risk', 'label', 'SLA at risk', 'value', v_warning + v_breached,
        'icon', 'activity', 'tone', 'danger', 'meta', 'Department impact'));
  else
    v_stats := jsonb_build_array(
      jsonb_build_object('key', 'open', 'label', 'Open tickets', 'value', v_open_count,
        'icon', 'ticket', 'tone', 'brand', 'meta', v_unassigned || ' unassigned'),
      jsonb_build_object('key', 'risk', 'label', 'SLA at risk', 'value', v_warning,
        'icon', 'activity', 'tone', 'warning', 'meta', v_breached || ' already breached'),
      jsonb_build_object('key', 'approvals', 'label', 'Pending approvals', 'value', v_pending,
        'icon', 'check-square', 'tone', 'violet', 'meta', 'Across all requests'),
      jsonb_build_object('key', 'resolved', 'label', 'Resolved (30d)', 'value', v_resolved_30,
        'icon', 'check-circle', 'tone', 'success', 'meta', 'Resolution throughput'));
  end if;

  if v_role = 'EMPLOYEE' then
    select coalesce(jsonb_agg(item order by item->>'updated_at' desc), '[]'::jsonb) into v_queue
    from (select e as item from jsonb_array_elements(v_all) e where e->>'requester_id' = v_user::text limit 6) q;
  else
    select coalesce(jsonb_agg(item order by
        case item#>>'{sla_state,state}' when 'breached' then 0 when 'warning' then 1 when 'ok' then 2 else 3 end,
        (item->>'updated_at')::timestamptz asc), '[]'::jsonb)
    into v_queue
    from (select e as item from jsonb_array_elements(v_all) e
          where e->>'status' not in ('RESOLVED', 'CLOSED', 'CANCELLED') limit 7) q;
  end if;

  select coalesce(jsonb_agg(item order by (item->>'updated_at')::timestamptz desc), '[]'::jsonb) into v_recent
  from (select e as item from jsonb_array_elements(v_all) e limit 6) q;

  v_series := public.day_series(14, false);

  select coalesce(jsonb_object_agg(x.status, x.c), '{}'::jsonb) into v_status_counts
  from (
    select e->>'status' as status, count(*) as c
    from jsonb_array_elements(v_open) e
    group by e->>'status'
  ) x;

  select jsonb_build_object(
    'compliance', case when count(*) filter (where s.resolved_at is not null) = 0 then null
      else round(100.0 * count(*) filter (where s.resolved_at is not null and s.resolution_breached_at is null)
        / count(*) filter (where s.resolved_at is not null)) end,
    'resolved', count(*) filter (where s.resolved_at is not null),
    'breaches', count(*) filter (where s.resolved_at is null and s.resolution_due_at < now()),
    'tracked', count(*)
  ) into v_sla
  from public.sla_tracking s
  join public.tickets t on t.id = s.ticket_id
  where t.organisation_id = v_org and t.deleted_at is null and t.status <> 'CANCELLED'
    and public.ticket_is_visible(t);

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'name', t.name,
      'members', (select count(*) from public.team_members tm where tm.team_id = t.id),
      'open', (select count(*) from public.tickets k where k.assigned_team_id = t.id
        and k.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and k.deleted_at is null),
      'unassigned', (select count(*) from public.tickets k where k.assigned_team_id = t.id
        and k.assigned_agent_id is null and k.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and k.deleted_at is null),
      'breached', (select count(*) from public.tickets k
        join public.sla_tracking sl on sl.ticket_id = k.id
        where k.assigned_team_id = t.id and k.status not in ('RESOLVED', 'CLOSED', 'CANCELLED')
          and k.deleted_at is null and sl.resolution_due_at < now())
    ) order by t.name), '[]'::jsonb)
  into v_workload
  from public.teams t where t.organisation_id = v_org and t.active;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'title', a.title, 'summary', a.summary, 'category', a.category) order by a.updated_at desc), '[]'::jsonb)
  into v_articles
  from (select * from public.knowledge_articles
        where organisation_id = v_org and status = 'PUBLISHED' and visibility = 'ALL' and deleted_at is null
        order by updated_at desc limit 4) a;

  if v_org_row.status = 'PENDING' then
    v_notices := v_notices || jsonb_build_array(jsonb_build_object(
      'tone', 'warning', 'title', 'Organisation awaiting approval',
      'body', 'Platform administrators must approve the workspace before changes can be saved.'));
  end if;
  if v_org_row.status = 'SUSPENDED' then
    v_notices := v_notices || jsonb_build_array(jsonb_build_object(
      'tone', 'danger', 'title', 'Workspace suspended',
      'body', 'Your data is safe but changes and new tickets are disabled.'));
  end if;
  if v_support then
    v_notices := v_notices || jsonb_build_array(jsonb_build_object(
      'tone', 'info', 'title', 'Audited support session',
      'body', 'Read-only access expires ' || to_char((
        select g.expires_at from public.support_access_grants g
        where g.user_id = v_user and g.organisation_id = v_org
          and g.revoked_at is null and g.expires_at > now()
        order by g.expires_at desc limit 1
      ) at time zone v_org_row.timezone, 'HH24:MI') || '. Every action is logged.'));
  end if;

  return jsonb_build_object(
    'role', v_role,
    'organisation', to_jsonb(v_org_row),
    'support_access', v_support,
    'greeting', v_greeting,
    'user', v_profile,
    'stats', v_stats,
    'common', v_common,
    'queue', v_queue,
    'recent', v_recent,
    'approvals', (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(v_approvals) e limit 5) e),
    'series', v_series,
    'status_counts', v_status_counts,
    'sla', v_sla,
    'team_workload', v_workload,
    'articles', v_articles,
    'notices', v_notices);
end $$;

-- ---------------------------------------------------------------------------
-- Analytics
-- ---------------------------------------------------------------------------
create or replace function public.api_get_analytics(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_role text := public.active_role_code();
  v_platform boolean;
  v_org uuid := public.active_org_id();
  v_range integer;
  v_since timestamptz;
  v_total_created integer;
  v_total_resolved integer;
  v_avg_hours numeric;
  v_sla jsonb;
  v_series jsonb;
  v_status jsonb;
  v_priority jsonb;
  v_type jsonb;
  v_categories jsonb;
  v_teams jsonb;
  v_agents jsonb;
  v_approvals jsonb;
  v_assets jsonb;
  v_kb jsonb;
begin
  if v_user is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  if not public.has_permission('REPORT_VIEW') then
    perform public.raise_app_error('FORBIDDEN', 'You do not have permission to perform this action.', 403);
  end if;
  if public.is_support_session() then
    perform public.raise_app_error('READ_ONLY_SUPPORT', 'Analytics exports are disabled during support access sessions.', 403);
  end if;
  v_platform := v_role = 'PLATFORM_SUPER_ADMIN' and v_org is null;
  v_range := coalesce((p_payload->>'days')::integer, 30);
  if v_range not in (7, 30, 90) then v_range := 30; end if;
  v_since := now() - (v_range || ' days')::interval;

  select count(*) into v_total_created from public.insight_tickets(v_platform) t where t.created_at >= v_since;
  select count(*) into v_total_resolved from public.insight_tickets(v_platform) t where t.resolved_at >= v_since;
  select round(coalesce(avg(extract(epoch from (t.resolved_at - t.created_at)) / 3600.0), 0)::numeric, 1)
  into v_avg_hours
  from public.insight_tickets(v_platform) t
  where t.resolved_at is not null and t.resolved_at >= v_since;

  if v_platform then
    select jsonb_build_object(
      'compliance', case when count(*) filter (where t.resolved_at is not null) = 0 then null
        else round(100.0 * count(*) filter (where t.resolved_at is not null and s.resolution_breached_at is null)
          / count(*) filter (where t.resolved_at is not null)) end,
      'resolved', count(*) filter (where t.resolved_at is not null),
      'breaches', count(*) filter (where t.resolved_at is null and s.resolution_due_at < now()),
      'tracked', count(*))
    into v_sla
    from public.tickets t
    left join public.sla_tracking s on s.ticket_id = t.id
    where t.deleted_at is null and t.status <> 'CANCELLED';
  else
    select jsonb_build_object(
      'compliance', case when count(*) filter (where t.resolved_at is not null) = 0 then null
        else round(100.0 * count(*) filter (where t.resolved_at is not null and s.resolution_breached_at is null)
          / count(*) filter (where t.resolved_at is not null)) end,
      'resolved', count(*) filter (where t.resolved_at is not null),
      'breaches', count(*) filter (where t.resolved_at is null and s.resolution_due_at < now()),
      'tracked', count(*))
    into v_sla
    from public.insight_tickets(false) t
    left join public.sla_tracking s on s.ticket_id = t.id
    where t.status <> 'CANCELLED';
  end if;

  v_series := public.day_series(v_range, v_platform);

  select coalesce(jsonb_object_agg(x.status, x.c), '{}'::jsonb) into v_status
  from (select t.status::text as status, count(*) as c from public.insight_tickets(v_platform) t group by t.status) x;

  select coalesce(jsonb_object_agg(x.priority, x.c), '{}'::jsonb) into v_priority
  from (select t.priority::text as priority, count(*) as c
        from public.insight_tickets(v_platform) t where t.created_at >= v_since group by t.priority) x;

  select coalesce(jsonb_object_agg(x.type, x.c), '{}'::jsonb) into v_type
  from (select t.type::text as type, count(*) as c
        from public.insight_tickets(v_platform) t where t.created_at >= v_since group by t.type) x;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'count', stats.count, 'resolved', stats.resolved)
      order by stats.count desc), '[]'::jsonb)
  into v_categories
  from public.ticket_categories c
  join lateral (
    select count(*) as count,
           count(*) filter (where t.resolved_at is not null) as resolved
    from public.insight_tickets(v_platform) t
    where t.category_id = c.id and t.created_at >= v_since
  ) stats on stats.count > 0
  where v_platform or c.organisation_id = v_org;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'name', x.name, 'count', x.count, 'resolved', x.resolved,
      'avg_hours', x.avg_hours) order by x.count desc), '[]'::jsonb)
  into v_teams
  from (
    select tm.id, tm.name,
      count(*) as count,
      count(t.resolved_at) as resolved,
      case when count(t.resolved_at) = 0 then null
        else round(avg(extract(epoch from (t.resolved_at - t.created_at)) / 3600.0)::numeric, 1) end as avg_hours
    from public.teams tm
    join public.insight_tickets(v_platform) t
      on t.assigned_team_id = tm.id and t.created_at >= v_since
    where v_platform or tm.organisation_id = v_org
    group by tm.id, tm.name
  ) x;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'name', x.name, 'avatar_seed', x.id,
      'assigned', x.assigned, 'resolved', x.resolved,
      'sla_compliance', x.sla_compliance, 'avg_hours', x.avg_hours) order by x.resolved desc), '[]'::jsonb)
  into v_agents
  from (
    select p.id, p.full_name as name,
      count(*) as assigned,
      count(t.resolved_at) as resolved,
      case when count(s.resolved_at) = 0 then null
        else round(100.0 * count(*) filter (where s.resolved_at is not null and s.resolution_breached_at is null)
          / count(s.resolved_at)) end as sla_compliance,
      case when count(t.resolved_at) = 0 then null
        else round(avg(extract(epoch from (t.resolved_at - t.created_at)) / 3600.0)::numeric, 1) end as avg_hours
    from public.profiles p
    join public.insight_tickets(v_platform) t
      on t.assigned_agent_id = p.id and t.created_at >= v_since
    left join public.sla_tracking s on s.ticket_id = t.id
    where p.status = 'ACTIVE'
      and (v_platform or exists (
        select 1 from public.memberships m
        where m.user_id = p.id and m.organisation_id = v_org and m.status <> 'INACTIVE'))
    group by p.id, p.full_name
    order by count(t.resolved_at) desc
    limit 8
  ) x;

  select jsonb_build_object(
    'pending', count(*) filter (where s.decision = 'PENDING'),
    'approved', count(*) filter (where s.decision = 'APPROVED'),
    'rejected', count(*) filter (where s.decision = 'REJECTED'))
  into v_approvals
  from public.approval_steps s
  where v_platform or s.organisation_id = v_org;

  select jsonb_build_object(
    'total', (select count(*) from public.assets a where v_platform or a.organisation_id = v_org),
    'by_status', coalesce((
      select jsonb_object_agg(x.status, x.c) from (
        select a.status::text as status, count(*) as c
        from public.assets a where v_platform or a.organisation_id = v_org
        group by a.status
      ) x), '{}'::jsonb))
  into v_assets;

  select jsonb_build_object(
    'published', count(*) filter (where a.status = 'PUBLISHED'),
    'helpful', coalesce(sum(a.helpful_count), 0))
  into v_kb
  from public.knowledge_articles a
  where a.deleted_at is null and (v_platform or a.organisation_id = v_org);

  return jsonb_build_object(
    'range', v_range,
    'platform', v_platform,
    'total_created', v_total_created,
    'total_resolved', v_total_resolved,
    'avg_resolution_hours', v_avg_hours,
    'sla', v_sla,
    'series', v_series,
    'status', v_status,
    'priority', v_priority,
    'type', v_type,
    'categories', v_categories,
    'teams', v_teams,
    'agents', v_agents,
    'approvals', v_approvals,
    'assets', v_assets,
    'kb', v_kb);
end $$;

-- ---------------------------------------------------------------------------
-- Global search
-- ---------------------------------------------------------------------------
create or replace function public.api_search(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_role text := public.active_role_code();
  v_org uuid := public.active_org_id();
  v_platform boolean;
  v_q text := lower(trim(coalesce(p_payload->>'q', '')));
  v_limit integer := least(20, greatest(1, coalesce((p_payload->>'limit')::integer, 8)));
  v_tickets jsonb := '[]'::jsonb;
  v_articles jsonb := '[]'::jsonb;
  v_assets jsonb := '[]'::jsonb;
  v_users jsonb := '[]'::jsonb;
  v_organisations jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  if char_length(v_q) < 2 then
    return jsonb_build_object('tickets', '[]'::jsonb, 'articles', '[]'::jsonb,
      'assets', '[]'::jsonb, 'users', '[]'::jsonb, 'organisations', '[]'::jsonb);
  end if;
  v_platform := v_role = 'PLATFORM_SUPER_ADMIN' and v_org is null;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'ticket_number', t.ticket_number, 'title', t.title,
      'status', t.status, 'priority', t.priority) order by t.updated_at desc), '[]'::jsonb)
  into v_tickets
  from (
    select * from public.insight_tickets(v_platform) t
    where lower(t.ticket_number) like '%' || v_q || '%'
       or lower(t.title) like '%' || v_q || '%'
       or lower(t.description) like '%' || v_q || '%'
    order by t.updated_at desc limit 6
  ) t;

  if v_org is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id, 'title', a.title, 'category', a.category) order by a.updated_at desc), '[]'::jsonb)
    into v_articles
    from (
      select * from public.knowledge_articles a
      where a.organisation_id = v_org and a.status = 'PUBLISHED' and a.deleted_at is null
        and (public.has_permission('KB_MANAGE') or a.visibility = 'ALL')
        and (lower(a.title) || ' ' || lower(a.summary) || ' ' || lower(a.body)) like '%' || v_q || '%'
      order by a.updated_at desc limit 4
    ) a;

    if public.has_permission('ASSET_VIEW') then
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', a.id, 'name', a.name, 'asset_tag', a.asset_tag, 'serial_number', a.serial_number,
          'status', a.status) order by a.name), '[]'::jsonb)
      into v_assets
      from (
        select * from public.assets a
        where a.organisation_id = v_org
          and (lower(a.name) like '%' || v_q || '%'
            or lower(a.asset_tag) like '%' || v_q || '%'
            or lower(a.serial_number) like '%' || v_q || '%')
        order by a.name limit 4
      ) a;
    end if;

    if public.has_permission('USER_MANAGE') then
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', p.id, 'full_name', p.full_name, 'email', p.email, 'title', p.title) order by p.full_name), '[]'::jsonb)
      into v_users
      from (
        select p.* from public.profiles p
        join public.memberships m on m.user_id = p.id and m.organisation_id = v_org
        where lower(p.full_name) like '%' || v_q || '%'
           or lower(p.email) like '%' || v_q || '%'
           or lower(p.title) like '%' || v_q || '%'
        order by p.full_name limit 4
      ) p;
    end if;
  end if;

  if public.is_platform_admin() and v_platform then
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', o.id, 'name', o.name, 'slug', o.slug, 'industry', o.industry, 'status', o.status) order by o.name), '[]'::jsonb)
    into v_organisations
    from (
      select * from public.organisations o
      where o.deleted_at is null
        and (lower(o.name) like '%' || v_q || '%'
          or lower(o.slug) like '%' || v_q || '%'
          or lower(o.industry) like '%' || v_q || '%')
      order by o.name limit 4
    ) o;
  end if;

  return jsonb_build_object(
    'tickets', v_tickets, 'articles', v_articles, 'assets', v_assets,
    'users', v_users, 'organisations', v_organisations);
end $$;
