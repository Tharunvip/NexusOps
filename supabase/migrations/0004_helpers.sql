-- ============================================================================
-- NexusOps 0004 — security-definer helper functions
-- ============================================================================
-- These helpers are the single source of truth for "which tenant, which role,
-- which permissions" at the database boundary. Nothing here trusts a value
-- supplied by the browser.
-- ============================================================================

create or replace function public.active_role_code()
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select split_part(w.role_key, ':', 1)
  from public.workspace_contexts w
  where w.user_id = auth.uid()
    and (
      -- Platform workspace: a global platform role is required.
      (split_part(w.role_key, ':', 2) = 'platform' and exists (
        select 1 from public.user_roles ur
        join public.roles r on r.id = ur.role_id
        where ur.user_id = auth.uid() and ur.organisation_id is null and r.code = 'PLATFORM_SUPER_ADMIN'))
      -- Tenant workspace: active membership plus the matching role assignment.
      or (split_part(w.role_key, ':', 2) <> 'platform'
          and split_part(w.role_key, ':', 1) <> 'PLATFORM_SUPER_ADMIN'
          and exists (
            select 1 from public.memberships m
            join public.user_roles ur on ur.user_id = m.user_id and ur.organisation_id = m.organisation_id
            join public.roles r on r.id = ur.role_id
            where m.user_id = auth.uid()
              and m.organisation_id = split_part(w.role_key, ':', 2)::uuid
              and m.status = 'ACTIVE'
              and r.code = split_part(w.role_key, ':', 1)))
      -- Audited, time-limited platform support session inside a tenant.
      or (split_part(w.role_key, ':', 1) = 'PLATFORM_SUPER_ADMIN'
          and split_part(w.role_key, ':', 2) <> 'platform'
          and exists (
            select 1 from public.user_roles ur
            join public.roles r on r.id = ur.role_id
            where ur.user_id = auth.uid() and ur.organisation_id is null and r.code = 'PLATFORM_SUPER_ADMIN')
          and exists (
            select 1 from public.support_access_grants g
            where g.user_id = auth.uid()
              and g.organisation_id = split_part(w.role_key, ':', 2)::uuid
              and g.revoked_at is null and g.expires_at > now()))
    );
$$;

create or replace function public.active_org_id()
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when public.active_role_code() is null then null
    when split_part(w.role_key, ':', 2) = 'platform' then null
    else split_part(w.role_key, ':', 2)::uuid
  end
  from public.workspace_contexts w
  where w.user_id = auth.uid();
$$;

create or replace function public.is_support_session()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select split_part(w.role_key, ':', 1) = 'PLATFORM_SUPER_ADMIN'
       and split_part(w.role_key, ':', 2) <> 'platform'
       and exists (
         select 1 from public.support_access_grants g
         where g.user_id = auth.uid()
           and g.organisation_id = split_part(w.role_key, ':', 2)::uuid
           and g.revoked_at is null and g.expires_at > now())
    from public.workspace_contexts w where w.user_id = auth.uid()
  ), false);
$$;

create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    where ur.user_id = auth.uid() and ur.organisation_id is null and r.code = 'PLATFORM_SUPER_ADMIN'
  );
$$;

create or replace function public.has_permission(p_code text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select case
    -- Support sessions are read-only by design.
    when public.is_support_session() then p_code = any (array[
      'TICKET_VIEW_ORG','TICKET_VIEW_DEPARTMENT','TICKET_VIEW_TEAM','SLA_VIEW',
      'ASSET_VIEW','KB_VIEW','REPORT_VIEW','AUDIT_VIEW'
    ])
    else exists (
      select 1
      from public.user_roles ur
      join public.roles r on r.id = ur.role_id
      join public.role_permissions rp on rp.role_id = r.id
      join public.permissions p on p.id = rp.permission_id
      where ur.user_id = auth.uid()
        and r.code = public.active_role_code()
        and (
          (ur.organisation_id is null and public.active_org_id() is null)
          or ur.organisation_id = public.active_org_id()
        )
        and p.code = p_code
    )
  end;
$$;

create or replace function public.current_profile()
returns public.profiles language sql stable security definer set search_path = public, pg_temp as $$
  select * from public.profiles where id = auth.uid();
$$;

-- Raise a stable, machine-readable error. The browser adapter turns
-- `CODE: message` into the same AppError shape the demo backend throws.
create or replace function public.raise_app_error(p_code text, p_message text, p_status integer default 400)
returns void language plpgsql as $$
begin
  raise exception '%: %', p_code, p_message using errcode = 'P0001', detail = p_status::text;
end $$;

create or replace function public.assert_permission(p_code text)
returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  if not public.has_permission(p_code) then
    perform public.raise_app_error('FORBIDDEN', 'You do not have permission to perform this action.', 403);
  end if;
end $$;

create or replace function public.assert_write()
returns uuid language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_status public.organisation_status;
  v_sub public.subscription_status;
begin
  if auth.uid() is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  if public.is_support_session() then
    perform public.raise_app_error('READ_ONLY_SUPPORT', 'Support access sessions are read-only. Ask the organisation admin for a change.', 403);
  end if;
  if v_org is null then
    perform public.raise_app_error('ORG_REQUIRED', 'Select an organisation workspace first.', 400);
  end if;
  select status into v_status from public.organisations where id = v_org;
  if v_status is null then
    perform public.raise_app_error('ORG_NOT_FOUND', 'Organisation not found.', 404);
  end if;
  select status into v_sub from public.subscriptions where organisation_id = v_org;
  if v_status = 'SUSPENDED' or v_sub = 'SUSPENDED' then
    perform public.raise_app_error('ORG_SUSPENDED', 'This organisation is suspended. Workspace changes are disabled until it is reactivated.', 403);
  end if;
  if v_status = 'PENDING' then
    perform public.raise_app_error('ORG_PENDING', 'This organisation is awaiting platform approval. You cannot make changes yet.', 403);
  end if;
  if v_status = 'REJECTED' then
    perform public.raise_app_error('ORG_REJECTED', 'This organisation registration was rejected.', 403);
  end if;
  return v_org;
end $$;

create or replace function public.assert_same_org(p_org uuid)
returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_org is distinct from public.active_org_id() then
    perform public.raise_app_error('FORBIDDEN', 'That record belongs to a different organisation.', 403);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Audit and notifications
-- ---------------------------------------------------------------------------
create or replace function public.write_audit(
  p_action text,
  p_org uuid default null,
  p_target_type text default null,
  p_target_id text default null,
  p_metadata jsonb default null,
  p_actor uuid default null
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.audit_logs (organisation_id, actor_id, action, target_type, target_id, metadata, ip)
  values (p_org, coalesce(p_actor, auth.uid()), p_action, p_target_type, p_target_id, p_metadata, null);
end $$;

create or replace function public.create_notification(
  p_org uuid,
  p_recipient uuid,
  p_event text,
  p_title text,
  p_body text default '',
  p_link text default null,
  p_meta jsonb default null
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_in_app boolean;
begin
  if p_recipient is null then return; end if;
  select coalesce(in_app_enabled, true) into v_in_app
  from public.notification_preferences
  where user_id = p_recipient and (organisation_id = p_org or organisation_id is null)
  order by organisation_id nulls last limit 1;
  if v_in_app is false then return; end if;
  insert into public.notifications (organisation_id, recipient_id, event_type, title, body, link, meta)
  values (p_org, p_recipient, p_event, p_title, coalesce(p_body, ''), p_link, p_meta);
end $$;

-- ---------------------------------------------------------------------------
-- Business-minute arithmetic
-- ---------------------------------------------------------------------------
create or replace function public.add_business_minutes(
  p_start timestamptz,
  p_minutes integer,
  p_calendar jsonb
) returns timestamptz language plpgsql immutable as $$
declare
  tz text := coalesce(p_calendar->>'timezone', 'UTC');
  holidays jsonb := coalesce(p_calendar->'holidays', '[]'::jsonb);
  remaining numeric := p_minutes;
  cursor_ts timestamptz := p_start;
  local_ts timestamp;
  dow integer;
  day_key text;
  win jsonb;
  start_t time;
  end_t time;
  work_start timestamptz;
  work_end timestamptz;
  avail numeric;
  guard integer := 0;
begin
  if p_minutes is null or p_minutes <= 0 then
    return p_start;
  end if;

  loop
    guard := guard + 1;
    exit when guard > 4000;
    local_ts := cursor_ts at time zone tz;
    dow := extract(dow from local_ts)::int;
    day_key := (array['sun','mon','tue','wed','thu','fri','sat'])[dow + 1];
    win := p_calendar->'working_hours'->day_key;

    if win is null or jsonb_typeof(win) = 'null'
       or (jsonb_typeof(holidays) = 'array' and holidays ? to_char(local_ts, 'YYYY-MM-DD')) then
      cursor_ts := ((local_ts::date + 1)::timestamp) at time zone tz;
      continue;
    end if;

    start_t := (win->>'start')::time;
    end_t := (win->>'end')::time;
    if end_t <= start_t then
      cursor_ts := ((local_ts::date + 1)::timestamp) at time zone tz;
      continue;
    end if;

    work_start := (local_ts::date + start_t) at time zone tz;
    work_end := (local_ts::date + end_t) at time zone tz;

    if cursor_ts < work_start then cursor_ts := work_start; end if;
    if cursor_ts >= work_end then
      cursor_ts := ((local_ts::date + 1)::timestamp) at time zone tz;
      continue;
    end if;

    avail := extract(epoch from (work_end - cursor_ts)) / 60;
    if remaining <= avail + 0.0000001 then
      return cursor_ts + make_interval(mins => remaining);
    end if;
    remaining := remaining - avail;
    cursor_ts := ((local_ts::date + 1)::timestamp) at time zone tz;
  end loop;

  return p_start + make_interval(mins => p_minutes);
end $$;

-- ---------------------------------------------------------------------------
-- Ticket visibility (mirror of the RLS policy and the demo backend)
-- ---------------------------------------------------------------------------
create or replace function public.ticket_is_visible(p_ticket public.tickets)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when p_ticket.deleted_at is not null then false
    when auth.uid() is null then false
    when public.active_org_id() is distinct from p_ticket.organisation_id then false
    when public.is_support_session() then true
    when public.has_permission('TICKET_VIEW_ORG') then true
    when p_ticket.requester_id = auth.uid() then true
    when p_ticket.assigned_agent_id = auth.uid() then true
    when public.has_permission('TICKET_VIEW_TEAM') and p_ticket.assigned_team_id is not null and exists (
      select 1 from public.team_members tm
      where tm.user_id = auth.uid() and tm.team_id = p_ticket.assigned_team_id
    ) then true
    when public.has_permission('TICKET_VIEW_DEPARTMENT') and (
      (p_ticket.assigned_team_id is not null and exists (
        select 1 from public.teams t
        join public.memberships m on m.department_id = t.department_id
        where t.id = p_ticket.assigned_team_id and m.user_id = auth.uid() and m.status = 'ACTIVE'))
      or (p_ticket.department_id is not null and exists (
        select 1 from public.memberships m
        where m.user_id = auth.uid() and m.department_id = p_ticket.department_id and m.status = 'ACTIVE'))
    ) then true
    else false
  end;
$$;

create or replace function public.team_ids_for_active_user()
returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select tm.team_id from public.team_members tm
  where tm.user_id = auth.uid() and tm.organisation_id = public.active_org_id();
$$;

create or replace function public.department_ids_for_active_user()
returns setof uuid language sql stable security definer set search_path = public, pg_temp as $$
  select m.department_id from public.memberships m
  where m.user_id = auth.uid() and m.organisation_id = public.active_org_id()
    and m.status = 'ACTIVE' and m.department_id is not null;
$$;

-- ---------------------------------------------------------------------------
-- Ticket numbering: atomic per organisation and UTC year.
-- ---------------------------------------------------------------------------
create or replace function public.next_ticket_number(p_org uuid)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_year integer := extract(year from now() at time zone 'UTC')::int;
  v_number bigint;
  v_prefix text;
begin
  insert into public.org_ticket_counters (organisation_id, year, last_number)
  values (p_org, v_year, 1)
  on conflict (organisation_id, year)
  do update set last_number = public.org_ticket_counters.last_number + 1
  returning last_number into v_number;

  select coalesce(settings->>'ticket_prefix', 'NX') into v_prefix
  from public.organisations where id = p_org;

  return format('%s-%s-%s', coalesce(v_prefix, 'NX'), v_year, lpad(v_number::text, 6, '0'));
end $$;

-- ---------------------------------------------------------------------------
-- SLA deadline calculation for a policy + calendar
-- ---------------------------------------------------------------------------
create or replace function public.compute_sla_deadlines(
  p_created timestamptz,
  p_policy public.sla_policies,
  p_calendar jsonb
) returns table (
  response_due_at timestamptz,
  resolution_due_at timestamptz,
  warning_at timestamptz
) language plpgsql immutable as $$
declare
  v_response timestamptz;
  v_resolution timestamptz;
  v_warning_minutes integer;
begin
  v_response := public.add_business_minutes(p_created, p_policy.response_minutes, p_calendar);
  v_resolution := public.add_business_minutes(p_created, p_policy.resolution_minutes, p_calendar);
  v_warning_minutes := greatest(15, round(p_policy.resolution_minutes * (p_policy.warning_percent / 100.0))::int);
  return query select v_response, v_resolution, v_resolution - make_interval(mins => v_warning_minutes);
end $$;

-- ---------------------------------------------------------------------------
-- Presentation helpers
-- ---------------------------------------------------------------------------
create or replace function public.profile_json(p_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', p.id, 'email', p.email, 'full_name', p.full_name, 'title', p.title,
    'phone', p.phone, 'status', p.status, 'avatar_url', p.avatar_url,
    'last_login_at', p.last_login_at, 'created_at', p.created_at
  )
  from public.profiles p where p.id = p_id;
$$;

create or replace function public.sla_json(p_ticket_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(s) from public.sla_tracking s where s.ticket_id = p_ticket_id;
$$;

create or replace function public.sla_state_json(p_sla jsonb, p_status public.ticket_status, p_now timestamptz default now())
returns jsonb language plpgsql immutable as $$
declare
  v_due timestamptz;
  v_warning timestamptz;
  v_met timestamptz;
  v_response_met timestamptz;
  v_state text;
  v_label text;
  v_detail text;
begin
  if p_sla is null then return null; end if;
  if p_status in ('RESOLVED','CLOSED','CANCELLED') then
    v_met := (p_sla->>'resolved_at')::timestamptz;
    v_due := (p_sla->>'resolution_due_at')::timestamptz;
    return jsonb_build_object(
      'state', 'met', 'label', 'Resolution',
      'detail', case when v_met is not null and v_met <= v_due then 'Resolved within target' else 'Completed' end,
      'dueAt', v_due);
  end if;
  v_response_met := (p_sla->>'responded_at')::timestamptz;
  if v_response_met is null then
    v_due := (p_sla->>'response_due_at')::timestamptz;
    v_state := case when p_now > v_due then 'breached' else 'ok' end;
    v_label := 'First response';
  else
    v_due := (p_sla->>'resolution_due_at')::timestamptz;
    v_warning := (p_sla->>'warning_at')::timestamptz;
    v_state := case when p_now > v_due then 'breached'
                    when v_warning is not null and p_now >= v_warning then 'warning'
                    else 'ok' end;
    v_label := 'Resolution';
  end if;
  v_detail := case when v_state = 'breached' then 'Target passed' else 'Within target' end;
  return jsonb_build_object('state', v_state, 'label', v_label, 'detail', v_detail, 'dueAt', v_due);
end $$;
