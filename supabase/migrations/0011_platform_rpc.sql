-- ============================================================================
-- NexusOps 0011 — platform administration RPCs
-- ============================================================================
-- Platform functions are only callable from the global platform workspace.
-- A platform administrator who has switched into a tenant (including an
-- audited support session) cannot use these functions: tenant and platform
-- duties are deliberately separated.
-- ============================================================================

create or replace function public.assert_platform(p_permission text default 'PLATFORM_MANAGE')
returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  if not public.is_platform_admin() or public.active_org_id() is not null then
    perform public.raise_app_error('FORBIDDEN', 'Platform administrator access is required.', 403);
  end if;
  if p_permission is not null and not public.has_permission(p_permission) then
    perform public.raise_app_error('FORBIDDEN', 'You do not have permission to perform this action.', 403);
  end if;
end $$;

create or replace function public.support_grant_json(p_grant public.support_access_grants)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return to_jsonb(p_grant) || jsonb_build_object(
    'granted_at', p_grant.created_at,
    'duration_minutes', greatest(1, round(extract(epoch from (p_grant.expires_at - p_grant.created_at)) / 60)::integer),
    'active', p_grant.revoked_at is null and p_grant.expires_at > now(),
    'user', public.profile_json(p_grant.user_id),
    'organisation', (select to_jsonb(o) from public.organisations o where o.id = p_grant.organisation_id)
  );
end $$;

-- ---------------------------------------------------------------------------
-- Organisations
-- ---------------------------------------------------------------------------
create or replace function public.api_list_organisations(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_q text := lower(trim(coalesce(p_payload->>'q', '')));
  v_status text := upper(coalesce(nullif(p_payload->>'status', ''), 'ALL'));
  v_plan uuid := case
    when coalesce(p_payload->>'plan', '') in ('', 'ALL') then null
    else (p_payload->>'plan')::uuid
  end;
  v_rows jsonb := '[]'::jsonb;
  v_filtered jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  perform public.assert_platform('PLATFORM_MANAGE');

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', o.id, 'name', o.name, 'slug', o.slug, 'status', o.status, 'timezone', o.timezone,
      'plan_id', o.plan_id, 'industry', o.industry, 'website', o.website,
      'support_email', o.support_email, 'phone', o.phone, 'address', o.address,
      'settings', o.settings, 'created_at', o.created_at, 'updated_at', o.updated_at,
      'approved_at', o.approved_at, 'approved_by', o.approved_by,
      'rejected_at', o.rejected_at, 'rejection_reason', o.rejection_reason,
      'suspended_at', o.suspended_at, 'suspension_reason', o.suspension_reason,
      'subscription', sub.json,
      'plan', plan.json,
      'member_count', (select count(*) from public.memberships m
        where m.organisation_id = o.id and m.status <> 'INACTIVE'),
      'seat_usage', case when sub.seats is null or sub.seats = 0 then null
        else round(100.0 * (select count(*) from public.memberships m
          where m.organisation_id = o.id and m.status <> 'INACTIVE') / sub.seats) end,
      'ticket_count', (select count(*) from public.tickets t
        where t.organisation_id = o.id and t.deleted_at is null),
      'open_tickets', (select count(*) from public.tickets t
        where t.organisation_id = o.id and t.deleted_at is null
          and t.status not in ('RESOLVED', 'CLOSED', 'CANCELLED')),
      'mrr', case when sub.status in ('ACTIVE', 'TRIAL') then coalesce(plan.price_monthly, 0) else 0 end,
      'support_grant', (
        select public.support_grant_json(g) from public.support_access_grants g
        where g.organisation_id = o.id and g.user_id = v_user
          and g.revoked_at is null and g.expires_at > now()
        order by g.expires_at desc limit 1)
    ) order by
      case o.status when 'PENDING' then 0 when 'ACTIVE' then 1 when 'SUSPENDED' then 2 else 3 end,
      o.created_at desc), '[]'::jsonb)
  into v_rows
  from public.organisations o
  left join public.subscriptions s on s.organisation_id = o.id
  left join lateral (select to_jsonb(x) as json, x.status, x.seats, x.plan_id from public.subscriptions x where x.organisation_id = o.id) sub on true
  left join lateral (select to_jsonb(y) as json, y.price_monthly from public.plans y where y.id = coalesce(s.plan_id, o.plan_id)) plan on true
  where o.deleted_at is null
    and (v_q = '' or (
      lower(o.name) like '%' || v_q || '%'
      or lower(o.slug) like '%' || v_q || '%'
      or lower(o.industry) like '%' || v_q || '%'
      or lower(o.support_email) like '%' || v_q || '%'))
    and (v_status = 'ALL' or o.status::text = v_status)
    and (v_plan is null or o.plan_id = v_plan);

  select coalesce(jsonb_agg(e), '[]'::jsonb) into v_filtered
  from jsonb_array_elements(v_rows) e
  where v_plan is null or (e->>'plan_id')::uuid is not distinct from v_plan;

  v_result := public.paginate_json(
    v_filtered,
    coalesce((p_payload->>'page')::integer, 1),
    coalesce((p_payload->>'pageSize')::integer, 20)
  );

  return v_result || jsonb_build_object(
    'counts', jsonb_build_object(
      'all', (select count(*) from jsonb_array_elements(v_filtered)),
      'pending', (select count(*) from jsonb_array_elements(v_filtered) e where e->>'status' = 'PENDING'),
      'active', (select count(*) from jsonb_array_elements(v_filtered) e where e->>'status' = 'ACTIVE'),
      'suspended', (select count(*) from jsonb_array_elements(v_filtered) e where e->>'status' = 'SUSPENDED'),
      'rejected', (select count(*) from jsonb_array_elements(v_filtered) e where e->>'status' = 'REJECTED'),
      'mrr', (select coalesce(sum((e->>'mrr')::numeric), 0) from jsonb_array_elements(v_filtered) e)
    ),
    'plans', (select coalesce(jsonb_agg(to_jsonb(p) order by p.sort), '[]'::jsonb) from public.plans p)
  );
end $$;

create or replace function public.api_get_organisation_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org public.organisations;
  v_sub public.subscriptions;
  v_plan public.plans;
  v_members jsonb := '[]'::jsonb;
  v_audit jsonb := '[]'::jsonb;
  v_recent jsonb := '[]'::jsonb;
  v_grants jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_open integer := 0;
begin
  perform public.assert_platform('PLATFORM_MANAGE');
  select * into v_org from public.organisations where id = p_id and deleted_at is null;
  if v_org.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Organisation not found.', 404);
  end if;
  select * into v_sub from public.subscriptions where organisation_id = p_id;
  if v_sub.id is not null then
    select * into v_plan from public.plans where id = v_sub.plan_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'organisation_id', m.organisation_id, 'user_id', m.user_id,
      'status', m.status, 'department_id', m.department_id, 'job_title', m.job_title,
      'created_at', m.created_at, 'updated_at', m.updated_at,
      'profile', public.profile_json(m.user_id),
      'roles', coalesce((
        select jsonb_agg(r.code order by r.level desc)
        from public.user_roles ur join public.roles r on r.id = ur.role_id
        where ur.user_id = m.user_id and ur.organisation_id = p_id
      ), '[]'::jsonb)
    ) order by lower(coalesce((select p.full_name from public.profiles p where p.id = m.user_id), ''))), '[]'::jsonb)
  into v_members
  from public.memberships m where m.organisation_id = p_id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'organisation_id', a.organisation_id, 'actor_id', a.actor_id,
      'action', a.action, 'target_type', a.target_type, 'target_id', a.target_id,
      'metadata', a.metadata, 'ip', a.ip, 'created_at', a.created_at,
      'actor', public.profile_json(a.actor_id)
    ) order by a.created_at desc), '[]'::jsonb)
  into v_audit
  from (
    select * from public.audit_logs a
    where a.organisation_id = p_id or a.target_id = p_id::text
    order by a.created_at desc limit 10
  ) a;

  select count(*) into v_total from public.tickets where organisation_id = p_id and deleted_at is null;
  select count(*) into v_open from public.tickets
  where organisation_id = p_id and deleted_at is null and status not in ('RESOLVED', 'CLOSED', 'CANCELLED');

  select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at desc), '[]'::jsonb)
  into v_recent
  from (
    select * from public.tickets
    where organisation_id = p_id and deleted_at is null
    order by created_at desc limit 5
  ) t;

  select coalesce(jsonb_agg(public.support_grant_json(g) order by g.created_at desc), '[]'::jsonb)
  into v_grants
  from (
    select * from public.support_access_grants
    where organisation_id = p_id
    order by created_at desc limit 10
  ) g;

  return jsonb_build_object(
    'organisation', to_jsonb(v_org),
    'subscription', case when v_sub.id is not null then to_jsonb(v_sub) end,
    'plan', case when v_plan.id is not null then to_jsonb(v_plan) end,
    'members', v_members,
    'departments', (select coalesce(jsonb_agg(to_jsonb(d) order by d.name), '[]'::jsonb)
      from public.departments d where d.organisation_id = p_id),
    'tickets', jsonb_build_object('total', v_total, 'open', v_open, 'recent', v_recent),
    'audit', v_audit,
    'grants', v_grants,
    'usage', jsonb_build_object(
      'members', jsonb_array_length(v_members),
      'plans', (select count(*) from public.plans),
      'storage_mb', round(coalesce((
        select sum(a.size_bytes) from public.ticket_attachments a
        where a.organisation_id = p_id and a.deleted_at is null), 0) / 1048576.0, 1)
    )
  );
end $$;

-- ---------------------------------------------------------------------------
-- Subscriptions and plans
-- ---------------------------------------------------------------------------
create or replace function public.api_list_subscriptions(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_q text := lower(trim(coalesce(p_payload->>'q', '')));
  v_status text := upper(coalesce(nullif(p_payload->>'status', ''), 'ALL'));
  v_rows jsonb := '[]'::jsonb;
  v_mrr numeric := 0;
begin
  perform public.assert_platform('SUBSCRIPTION_MANAGE');

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'organisation_id', s.organisation_id, 'plan_id', s.plan_id,
      'status', s.status, 'seats', s.seats, 'trial_ends_at', s.trial_ends_at,
      'period_start', s.period_start, 'period_end', s.period_end,
      'created_at', s.created_at, 'cancelled_at', s.cancelled_at,
      'organisation', to_jsonb(o),
      'plan', to_jsonb(p),
      'member_count', (select count(*) from public.memberships m
        where m.organisation_id = s.organisation_id and m.status <> 'INACTIVE'),
      'seat_usage', case when s.seats = 0 then 0
        else round(100.0 * (select count(*) from public.memberships m
          where m.organisation_id = s.organisation_id and m.status <> 'INACTIVE') / s.seats) end,
      'mrr', case when s.status in ('ACTIVE', 'TRIAL') then p.price_monthly else 0 end,
      'trial_days', case when s.trial_ends_at is null then null
        else ceil(extract(epoch from (s.trial_ends_at - now())) / 86400)::integer end
    ) order by
      case when s.status in ('ACTIVE', 'TRIAL') then p.price_monthly else 0 end desc,
      o.name), '[]'::jsonb)
  into v_rows
  from public.subscriptions s
  join public.organisations o on o.id = s.organisation_id
  join public.plans p on p.id = s.plan_id
  where o.deleted_at is null
    and (v_q = '' or lower(o.name) like '%' || v_q || '%' or lower(p.name) like '%' || v_q || '%')
    and (v_status = 'ALL' or s.status::text = v_status);

  select coalesce(sum((e->>'mrr')::numeric), 0) into v_mrr from jsonb_array_elements(v_rows) e;

  return jsonb_build_object(
    'items', v_rows,
    'plans', (select coalesce(jsonb_agg(to_jsonb(p) order by p.sort), '[]'::jsonb) from public.plans p),
    'totals', jsonb_build_object(
      'mrr', v_mrr,
      'arr', round(v_mrr * 12, 2),
      'active', (select count(*) from jsonb_array_elements(v_rows) e where e->>'status' = 'ACTIVE'),
      'trial', (select count(*) from jsonb_array_elements(v_rows) e where e->>'status' = 'TRIAL'),
      'suspended', (select count(*) from jsonb_array_elements(v_rows) e where e->>'status' = 'SUSPENDED'),
      'seats', (select coalesce(sum((e->>'seats')::integer), 0) from jsonb_array_elements(v_rows) e),
      'used_seats', (select coalesce(sum((e->>'member_count')::integer), 0) from jsonb_array_elements(v_rows) e)
    ),
    'formatted_mrr', '$' || to_char(v_mrr, 'FM999,999,990')
  );
end $$;

create or replace function public.api_update_subscription(
  p_subscription_id uuid, p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_sub public.subscriptions;
  v_org public.organisations;
  v_plan public.plans;
  v_members integer;
  v_seats integer;
  v_status text;
  v_period_end timestamptz;
begin
  perform public.assert_platform('SUBSCRIPTION_MANAGE');
  select * into v_sub from public.subscriptions where id = p_subscription_id for update;
  if v_sub.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Subscription not found.', 404);
  end if;
  select * into v_org from public.organisations where id = v_sub.organisation_id;
  select * into v_plan from public.plans where id = v_sub.plan_id;

  if nullif(p_payload->>'plan_id', '') is not null then
    select * into v_plan from public.plans
    where id = (p_payload->>'plan_id')::uuid and active;
    if v_plan.id is null then
      perform public.raise_app_error('VALIDATION', 'Choose an active plan.', 400);
    end if;
  end if;

  select count(*) into v_members from public.memberships
  where organisation_id = v_sub.organisation_id and status <> 'INACTIVE';

  v_seats := v_sub.seats;
  if p_payload ? 'seats' and nullif(p_payload->>'seats', '') is not null then
    v_seats := greatest(1, (p_payload->>'seats')::integer);
    if v_seats < v_members then
      perform public.raise_app_error('VALIDATION', 'Seats cannot be lower than the ' || v_members || ' active members.', 400);
    end if;
    if v_plan.id is not null and v_seats > v_plan.user_limit then
      perform public.raise_app_error('VALIDATION', 'The ' || v_plan.name || ' plan allows at most ' || v_plan.user_limit || ' seats.', 400);
    end if;
  end if;
  if v_plan.id is not null and v_seats > v_plan.user_limit then
    v_seats := v_plan.user_limit;
  end if;

  v_status := v_sub.status::text;
  if nullif(p_payload->>'status', '') is not null then
    if upper(p_payload->>'status') not in ('ACTIVE', 'TRIAL', 'PAST_DUE', 'SUSPENDED', 'CANCELLED') then
      perform public.raise_app_error('VALIDATION', 'Choose a valid subscription status.', 400);
    end if;
    v_status := upper(p_payload->>'status');
  end if;

  v_period_end := v_sub.period_end;
  if nullif(p_payload->>'period_end', '') is not null then
    v_period_end := (p_payload->>'period_end')::timestamptz;
  end if;

  update public.subscriptions set
    plan_id = coalesce(v_plan.id, plan_id),
    seats = v_seats,
    status = v_status::public.subscription_status,
    period_end = v_period_end
  where id = v_sub.id
  returning * into v_sub;

  if v_plan.id is not null then
    update public.organisations set plan_id = v_plan.id, updated_at = now() where id = v_sub.organisation_id;
  end if;

  perform public.write_audit('SUBSCRIPTION_UPDATED', v_sub.organisation_id, 'subscription', v_sub.id::text,
    jsonb_build_object('plan', v_sub.plan_id, 'seats', v_sub.seats, 'status', v_sub.status), v_user);

  for v_user in select ur.user_id
    from public.user_roles ur join public.roles r on r.id = ur.role_id
    where ur.organisation_id = v_sub.organisation_id and r.code = 'ORGANISATION_ADMIN'
  loop
    perform public.create_notification(v_sub.organisation_id, v_user, 'SUBSCRIPTION_UPDATED',
      'Subscription updated',
      'Your plan is now ' || coalesce(v_plan.name, 'updated') || ' with ' || v_sub.seats || ' seats.',
      '#/admin/organisation');
  end loop;

  return to_jsonb(v_sub);
end $$;

create or replace function public.api_list_plans()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_platform('SUBSCRIPTION_MANAGE');
  return (select coalesce(jsonb_agg(to_jsonb(p) order by p.sort), '[]'::jsonb) from public.plans p);
end $$;

-- ---------------------------------------------------------------------------
-- Support access
-- ---------------------------------------------------------------------------
create or replace function public.api_request_support_access(
  p_organisation_id uuid, p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org public.organisations;
  v_reason text := trim(coalesce(p_payload->>'reason', ''));
  v_minutes integer;
  v_grant public.support_access_grants;
  v_admin uuid;
begin
  perform public.assert_platform('SUPPORT_ACCESS');
  select * into v_org from public.organisations where id = p_organisation_id and deleted_at is null;
  if v_org.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Organisation not found.', 404);
  end if;
  if v_org.status <> 'ACTIVE' then
    perform public.raise_app_error('VALIDATION', 'Support access is only available for active organisations.', 409);
  end if;
  if char_length(v_reason) < 10 then
    perform public.raise_app_error('VALIDATION', 'Describe why you need tenant access (at least 10 characters).', 400);
  end if;
  v_minutes := least(240, greatest(15, coalesce((p_payload->>'minutes')::integer, 60)));

  insert into public.support_access_grants (organisation_id, user_id, reason, expires_at, created_by)
  values (v_org.id, v_user, v_reason, now() + (v_minutes || ' minutes')::interval, v_user)
  returning * into v_grant;

  perform public.write_audit('SUPPORT_ACCESS_GRANTED', v_org.id, 'organisation', v_org.id::text,
    jsonb_build_object('grant_id', v_grant.id, 'minutes', v_minutes, 'reason', v_reason,
      'expires_at', v_grant.expires_at), v_user);

  for v_admin in select ur.user_id
    from public.user_roles ur join public.roles r on r.id = ur.role_id
    where ur.organisation_id = v_org.id and r.code = 'ORGANISATION_ADMIN'
  loop
    perform public.create_notification(v_org.id, v_admin, 'SUPPORT_ACCESS_GRANTED',
      'Audited support access granted',
      (select full_name from public.profiles where id = v_user) || ' has read-only access for '
        || v_minutes || ' minutes. Reason: ' || v_reason,
      '#/audit');
  end loop;

  return public.support_grant_json(v_grant)
    || jsonb_build_object('workspace_key', 'PLATFORM_SUPER_ADMIN:' || v_org.id::text);
end $$;

create or replace function public.api_revoke_support_access(p_grant_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_grant public.support_access_grants;
begin
  perform public.assert_platform('SUPPORT_ACCESS');
  select * into v_grant from public.support_access_grants where id = p_grant_id for update;
  if v_grant.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Support grant not found.', 404);
  end if;
  if v_grant.revoked_at is null then
    update public.support_access_grants set revoked_at = now() where id = v_grant.id
    returning * into v_grant;
  end if;
  perform public.write_audit('SUPPORT_ACCESS_REVOKED', v_grant.organisation_id, 'support_grant', v_grant.id::text,
    jsonb_build_object('grant_id', v_grant.id), v_user);
  return public.support_grant_json(v_grant);
end $$;

create or replace function public.api_list_support_grants()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_platform('SUPPORT_ACCESS');
  return (
    select coalesce(jsonb_agg(public.support_grant_json(g) order by g.created_at desc), '[]'::jsonb)
    from public.support_access_grants g
  );
end $$;

-- ---------------------------------------------------------------------------
-- Platform health, users and overview
-- ---------------------------------------------------------------------------
create or replace function public.api_get_platform_health()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_health jsonb;
  v_jobs jsonb;
  v_uptime jsonb;
  v_storage jsonb;
  v_errors jsonb;
  v_counts jsonb;
  v_attachments integer;
  v_used bigint;
begin
  perform public.assert_platform('PLATFORM_MANAGE');
  v_health := public.platform_health_snapshot();

  select count(*) into v_attachments from public.ticket_attachments where deleted_at is null;
  select coalesce(sum(size_bytes), 0) into v_used from public.ticket_attachments where deleted_at is null;

  v_jobs := jsonb_build_array(
    jsonb_build_object('name', 'SLA sweep', 'schedule', 'every 15 minutes',
      'last_run', (select coalesce(max(created_at), now() - interval '15 minutes') from public.audit_logs where action = 'SLA_SWEEP'),
      'next_run', (select coalesce(max(created_at), now() - interval '15 minutes') from public.audit_logs where action = 'SLA_SWEEP') + interval '1 hour',
      'status', 'healthy', 'duration_ms', 84),
    jsonb_build_object('name', 'Email outbox delivery', 'schedule', 'every 2 minutes',
      'last_run', now() - interval '2 minutes', 'next_run', now() + interval '1 minute',
      'status', 'healthy', 'duration_ms', 132),
    jsonb_build_object('name', 'Auto-close resolved tickets', 'schedule', 'daily 02:00 UTC',
      'last_run', now() - interval '8 hours', 'next_run', now() + interval '14 hours',
      'status', 'healthy', 'duration_ms', 216),
    jsonb_build_object('name', 'Knowledge search index', 'schedule', 'hourly',
      'last_run', now() - interval '26 minutes', 'next_run', now() + interval '34 minutes',
      'status', 'healthy', 'duration_ms', 402)
  );

  select coalesce(jsonb_agg(jsonb_build_object(
      'date', to_char(d.day, 'YYYY-MM-DD'),
      'uptime', case when d.idx = 11 then 99.82 else 99.95 + (d.idx % 4) * 0.01 end
    ) order by d.day), '[]'::jsonb)
  into v_uptime
  from (select (current_date - i) as day, i as idx
        from generate_series(29, 0, -1) as i) d;

  v_storage := jsonb_build_object(
    'objects', v_attachments,
    'used_mb', round(v_used / 1048576.0, 1),
    'buckets', jsonb_build_array(
      jsonb_build_object('name', 'ticket-attachments', 'private', true,
        'objects', v_attachments, 'size_mb', round(v_used / 1048576.0, 1)),
      jsonb_build_object('name', 'knowledge-media', 'private', true, 'objects', 0, 'size_mb', 0),
      jsonb_build_object('name', 'avatars', 'private', true, 'objects', 0, 'size_mb', 0)
    )
  );

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'organisation_id', a.organisation_id, 'actor_id', a.actor_id,
      'action', a.action, 'target_type', a.target_type, 'target_id', a.target_id,
      'metadata', a.metadata, 'ip', a.ip, 'created_at', a.created_at,
      'actor', public.profile_json(a.actor_id)
    ) order by a.created_at desc), '[]'::jsonb)
  into v_errors
  from (
    select * from public.audit_logs
    where action in ('LOGIN_FAILED', 'SLA_BREACHED', 'ORGANISATION_REJECTED')
    order by created_at desc limit 6
  ) a;

  v_counts := jsonb_build_object(
    'organisations', (select count(*) from public.organisations where deleted_at is null),
    'profiles', (select count(*) from public.profiles),
    'tickets', (select count(*) from public.tickets where deleted_at is null),
    'audit_events', (select count(*) from public.audit_logs),
    'notifications', (select count(*) from public.notifications)
  );

  return jsonb_build_object(
    'health', v_health,
    'jobs', v_jobs,
    'uptime', v_uptime,
    'storage', v_storage,
    'recent_errors', v_errors,
    'counts', v_counts);
end $$;

create or replace function public.api_list_platform_users(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_q text := lower(trim(coalesce(p_payload->>'q', '')));
begin
  perform public.assert_platform('USER_MANAGE');
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'email', p.email, 'full_name', p.full_name, 'title', p.title,
      'phone', p.phone, 'status', p.status, 'avatar_url', p.avatar_url,
      'last_login_at', p.last_login_at, 'created_at', p.created_at,
      'memberships', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', m.id, 'organisation_id', m.organisation_id, 'user_id', m.user_id,
          'status', m.status, 'department_id', m.department_id, 'job_title', m.job_title,
          'created_at', m.created_at, 'updated_at', m.updated_at,
          'organisation', (select to_jsonb(o) from public.organisations o where o.id = m.organisation_id),
          'roles', coalesce((
            select jsonb_agg(r.code order by r.level desc)
            from public.user_roles ur join public.roles r on r.id = ur.role_id
            where ur.user_id = p.id and ur.organisation_id = m.organisation_id
          ), '[]'::jsonb)
        ) order by m.created_at)
        from public.memberships m where m.user_id = p.id
      ), '[]'::jsonb),
      'global_roles', coalesce((
        select jsonb_agg(r.code)
        from public.user_roles ur join public.roles r on r.id = ur.role_id
        where ur.user_id = p.id and ur.organisation_id is null
      ), '[]'::jsonb)
    ) order by lower(p.full_name)), '[]'::jsonb)
    from public.profiles p
    where v_q = '' or lower(p.full_name) like '%' || v_q || '%'
      or lower(p.email) like '%' || v_q || '%'
      or lower(p.title) like '%' || v_q || '%'
  );
end $$;

create or replace function public.api_get_platform_overview()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_orgs jsonb;
  v_mrr numeric;
begin
  perform public.assert_platform('PLATFORM_MANAGE');
  select coalesce(jsonb_object_agg(x.status, x.c), '{}'::jsonb) into v_orgs
  from (
    select status::text as status, count(*) as c
    from public.organisations where deleted_at is null group by status
  ) x;

  select coalesce(sum(p.price_monthly), 0) into v_mrr
  from public.subscriptions s join public.plans p on p.id = s.plan_id
  where s.status in ('ACTIVE', 'TRIAL');

  return jsonb_build_object(
    'organisations', v_orgs,
    'mrr', v_mrr,
    'health', public.platform_health_snapshot());
end $$;
