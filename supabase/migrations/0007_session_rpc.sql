-- ============================================================================
-- NexusOps 0007 â€” authentication session, workspace context and profile RPCs
-- ============================================================================
-- The active workspace is stored server-side (`workspace_contexts`). The browser
-- may request a workspace key, but the key is validated against memberships,
-- role assignments and (for support sessions) an unexpired audited grant.
-- ============================================================================

create or replace function public.support_permissions()
returns text[] language sql immutable as $$
  select array[
    'TICKET_VIEW_ORG','TICKET_VIEW_DEPARTMENT','TICKET_VIEW_TEAM','SLA_VIEW',
    'ASSET_VIEW','KB_VIEW','REPORT_VIEW','AUDIT_VIEW'
  ]::text[];
$$;

-- All workspaces the given user may enter right now.
create or replace function public.role_permissions_for(p_role uuid)
returns text[] language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(p.code order by p.code), '{}'::text[])
  from public.role_permissions rp
  join public.permissions p on p.id = rp.permission_id
  where rp.role_id = p_role;
$$;

create or replace function public.workspace_options(p_user uuid)
returns table (
  key text,
  code text,
  label text,
  organisation_id uuid,
  organisation_name text,
  permissions text[],
  support boolean,
  grant_id uuid,
  grants_expires_at timestamptz
) language sql stable security definer set search_path = public, pg_temp as $$
  with tenant_roles as (
    select
      m.organisation_id as org_id,
      o.name as org_name,
      r.code,
      r.name as role_name,
      public.role_permissions_for(r.id) as perms
    from public.memberships m
    join public.organisations o on o.id = m.organisation_id and o.deleted_at is null
    join public.user_roles ur on ur.user_id = m.user_id and ur.organisation_id = m.organisation_id
    join public.roles r on r.id = ur.role_id
    where m.user_id = p_user
      and m.status = 'ACTIVE'
      and r.code <> 'PLATFORM_SUPER_ADMIN'
  )
  select
    tr.code || ':' || tr.org_id::text,
    tr.code,
    tr.role_name,
    tr.org_id,
    tr.org_name,
    tr.perms,
    false,
    null::uuid,
    null::timestamptz
  from tenant_roles tr

  union all

  select
    r.code || ':platform',
    r.code,
    r.name,
    null::uuid,
    'NexusOps Platform',
    public.role_permissions_for(r.id),
    false,
    null::uuid,
    null::timestamptz
  from public.user_roles ur
  join public.roles r on r.id = ur.role_id
  where ur.user_id = p_user and ur.organisation_id is null

  union all

  select
    'PLATFORM_SUPER_ADMIN:' || g.organisation_id::text,
    'PLATFORM_SUPER_ADMIN',
    'Support access â€” ' || o.name,
    o.id,
    o.name,
    public.support_permissions(),
    true,
    g.id,
    g.expires_at
  from public.support_access_grants g
  join public.organisations o on o.id = g.organisation_id
  where g.user_id = p_user
    and g.revoked_at is null
    and g.expires_at > now()
    and exists (
      select 1 from public.user_roles ur
      join public.roles r on r.id = ur.role_id
      where ur.user_id = p_user and ur.organisation_id is null and r.code = 'PLATFORM_SUPER_ADMIN'
    )

  order by support, organisation_name nulls first, code;
$$;

-- Resolve the active workspace option for the current user, repairing stale
-- contexts by selecting the first available workspace.
create or replace function public.current_workspace()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_key text;
  v_option jsonb;
begin
  if v_user is null then return null; end if;

  select w.role_key into v_key from public.workspace_contexts w where w.user_id = v_user;

  if v_key is not null then
    select to_jsonb(o) into v_option
    from public.workspace_options(v_user) o
    where o.key = v_key;
  end if;

  if v_option is null then
    select to_jsonb(o) into v_option
    from public.workspace_options(v_user) o
    order by o.support, o.organisation_name nulls first, o.code
    limit 1;

    if v_option is not null then
      insert into public.workspace_contexts (user_id, role_key)
      values (v_user, v_option->>'key')
      on conflict (user_id) do update set role_key = excluded.role_key, updated_at = now();
    end if;
  end if;

  return v_option;
end $$;

create or replace function public.api_preflight_registration(
  p_email text,
  p_organisation_name text,
  p_password_length integer
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_slug text;
begin
  if v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    perform public.raise_app_error('VALIDATION', 'Enter a valid work email address.', 400);
  end if;
  if char_length(trim(coalesce(p_organisation_name, ''))) < 2 then
    perform public.raise_app_error('VALIDATION', 'Enter your organisation name.', 400);
  end if;
  if coalesce(p_password_length, 0) < 10 then
    perform public.raise_app_error('VALIDATION', 'Choose a password of at least 10 characters.', 400);
  end if;

  if exists (select 1 from public.profiles where lower(email) = v_email) then
    perform public.raise_app_error('DUPLICATE_EMAIL', 'An account with this email already exists. Sign in instead.', 409);
  end if;

  v_slug := regexp_replace(lower(trim(p_organisation_name)), '[^a-z0-9]+', '-', 'g');
  v_slug := trim(both '-' from v_slug);
  v_slug := left(coalesce(nullif(v_slug, ''), 'workspace'), 60);
  if exists (select 1 from public.organisations where slug = v_slug) then
    perform public.raise_app_error('DUPLICATE_ORG', 'An organisation with a similar name already exists.', 409);
  end if;

  return jsonb_build_object('ok', true, 'slug', v_slug);
end $$;

create or replace function public.api_register_organisation(
  p_organisation_name text,
  p_full_name text,
  p_timezone text,
  p_industry text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_name text := trim(coalesce(p_organisation_name, ''));
  v_full_name text := trim(coalesce(p_full_name, ''));
  v_timezone text := coalesce(nullif(trim(p_timezone), ''), 'Europe/London');
  v_slug text;
  v_base text;
  v_attempt integer := 1;
  v_org uuid;
  v_subscription uuid;
  v_plan uuid;
  v_existing uuid;
begin
  if v_user is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  if char_length(v_name) < 2 then
    perform public.raise_app_error('VALIDATION', 'Enter your organisation name.', 400);
  end if;
  if char_length(v_full_name) < 2 then
    perform public.raise_app_error('VALIDATION', 'Enter your full name.', 400);
  end if;

  -- Idempotent: a retried registration returns the existing bootstrap.
  select m.organisation_id into v_existing
  from public.memberships m
  where m.user_id = v_user and m.status = 'ACTIVE'
  limit 1;
  if v_existing is not null then
    return public.api_bootstrap();
  end if;


  v_base := left(trim(both '-' from regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g')), 60);
  v_base := coalesce(nullif(v_base, ''), 'workspace');
  v_slug := v_base;
  while exists (select 1 from public.organisations where slug = v_slug) loop
    v_attempt := v_attempt + 1;
    v_slug := left(v_base, 55) || '-' || v_attempt::text;
  end loop;

  select id into v_plan from public.plans where code = 'STARTER' limit 1;
  if v_plan is null then
    perform public.raise_app_error('CONFIG_ERROR', 'The Starter plan is missing. Run the reference data migration.', 500);
  end if;

  insert into public.organisations (name, slug, status, timezone, plan_id, industry, support_email, settings)
  values (
    v_name, v_slug, 'PENDING', v_timezone, v_plan, coalesce(p_industry, ''),
    (select lower(email) from public.profiles where id = v_user),
    jsonb_build_object(
      'ticket_prefix', upper(left(regexp_replace(v_slug, '[^a-z0-9]', '', 'g'), 2)),
      'auto_close_days', 7,
      'reopen_window_days', 7,
      'allow_employee_priority', false
    )
  )
  returning id into v_org;

  insert into public.subscriptions (organisation_id, plan_id, status, seats, trial_ends_at, period_start, period_end)
  values (v_org, v_plan, 'TRIAL', 5, now() + interval '14 days', now(), now() + interval '14 days')
  returning id into v_subscription;

  update public.profiles
  set full_name = v_full_name, title = coalesce(nullif(title, ''), 'Organisation Admin'), updated_at = now()
  where id = v_user;

  perform public.seed_organisation_defaults(v_org, v_user);
  perform public.write_audit('ORGANISATION_REGISTERED', v_org, 'organisation', v_org::text, jsonb_build_object('name', v_name), v_user);

  insert into public.notifications (organisation_id, recipient_id, event_type, title, body, link)
  select null, ur.user_id, 'ORG_REGISTRATION', 'New organisation pending approval', v_name || ' registered and is awaiting review.', '#/platform/organisations'
  from public.user_roles ur
  join public.roles r on r.id = ur.role_id
  where ur.organisation_id is null and r.code = 'PLATFORM_SUPER_ADMIN';


  insert into public.workspace_contexts (user_id, role_key)
  values (v_user, 'ORGANISATION_ADMIN:' || v_org::text)
  on conflict (user_id) do update set role_key = excluded.role_key, updated_at = now();

  return public.api_bootstrap();
end $$;

-- ---------------------------------------------------------------------------
-- bootstrap / switch_workspace
-- ---------------------------------------------------------------------------
create or replace function public.api_bootstrap()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_profile jsonb;
  v_option jsonb;
  v_org jsonb;
  v_plan jsonb;
  v_sub jsonb;
  v_org_id uuid;
  v_memberships jsonb;
  v_counters jsonb;
  v_support boolean := false;
  v_invited public.memberships;
begin
  if v_user is null then
    return jsonb_build_object('authenticated', false, 'demo', false, 'config', jsonb_build_object('mode', 'supabase'));
  end if;

  select to_jsonb(p) into v_profile
  from public.profiles p where p.id = v_user;

  if v_profile is null then
    return jsonb_build_object('authenticated', true, 'demo', false, 'workspace_blocked', 'NO_WORKSPACE');
  end if;

  -- Accepting a workspace invitation means completing sign-in. Flip any
  -- pending memberships to ACTIVE and audit it, so the invitee can open the
  -- workspace immediately (and the admin's People screen stops showing
  -- "Invited" for an account that is already using the product).
  for v_invited in
    update public.memberships
    set status = 'ACTIVE', updated_at = now()
    where user_id = v_user and status = 'INVITED'
    returning *
  loop
    perform public.write_audit('INVITE_ACCEPTED', v_invited.organisation_id, 'membership', v_invited.id::text,
      jsonb_build_object('email', v_profile->>'email'), v_user);
  end loop;

  v_option := public.current_workspace();
  if v_option is null then
    return jsonb_build_object(
      'authenticated', true,
      'demo', false,
      'profile', v_profile,
      'available_roles', '[]'::jsonb,
      'memberships', '[]'::jsonb,
      'counters', '{}'::jsonb,
      'workspace_blocked', 'NO_WORKSPACE'
    );
  end if;

  v_support := coalesce((v_option->>'support')::boolean, false);
  v_org_id := nullif(v_option->>'organisation_id', '')::uuid;

  if v_org_id is not null then
    select to_jsonb(o) into v_org from public.organisations o where o.id = v_org_id;
    select to_jsonb(s), to_jsonb(p) into v_sub, v_plan
    from public.subscriptions s
    left join public.plans p on p.id = s.plan_id
    where s.organisation_id = v_org_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'organisation_id', m.organisation_id,
    'user_id', m.user_id,
    'status', m.status,
    'department_id', m.department_id,
    'job_title', m.job_title,
    'created_at', m.created_at,
    'organisation', (select to_jsonb(o) from public.organisations o where o.id = m.organisation_id),
    'role', (
      select r.code from public.user_roles ur
      join public.roles r on r.id = ur.role_id
      where ur.user_id = v_user and ur.organisation_id = m.organisation_id
      order by r.level desc limit 1
    )
  ) order by m.created_at), '[]'::jsonb) into v_memberships
  from public.memberships m
  where m.user_id = v_user and m.status = 'ACTIVE';

  select jsonb_build_object(
    'openTickets', (
      select count(*) from public.tickets t
      where t.organisation_id = coalesce(v_org_id, t.organisation_id)
        and t.status not in ('RESOLVED','CLOSED','CANCELLED') and t.deleted_at is null
        and (v_support or public.ticket_is_visible(t))
    ),
    'pendingApprovals', (
      select count(*) from public.approval_steps s
      where v_org_id is not null and s.organisation_id = v_org_id and s.decision = 'PENDING'
        and not v_support
        and (
          (public.has_permission('APPROVAL_DECIDE') and s.approver_user_id = v_user)
          or (not public.has_permission('APPROVAL_DECIDE') and exists (
            select 1 from public.service_requests sr
            join public.tickets t on t.id = sr.ticket_id
            where sr.id = s.request_id and t.requester_id = v_user))
        )
    ),
    'notifications', (select count(*) from public.notifications n where n.recipient_id = v_user and n.read_at is null and n.dismissed_at is null),
    'pendingOrgs', (select count(*) from public.organisations o where o.status = 'PENDING' and o.deleted_at is null),
    'seats', coalesce((v_sub->>'seats')::integer, 0),
    'userLimit', coalesce((v_plan->>'user_limit')::integer, 0)
  ) into v_counters;

  return jsonb_build_object(
    'authenticated', true,
    'demo', false,
    'profile', v_profile,
    'memberships', v_memberships,
    'available_roles', (select coalesce(jsonb_agg(to_jsonb(o) order by o.support, o.organisation_name nulls first, o.code), '[]'::jsonb) from public.workspace_options(v_user) o),
    'active_role', v_option->>'code',
    'active_role_label', v_option->>'label',
    'active_organisation_id', v_org_id,
    'active_permissions', coalesce(v_option->'permissions', '[]'::jsonb),
    'support_access', v_support,
    'support_grant', case when v_support then (
      select to_jsonb(g) from public.support_access_grants g
      where g.id = nullif(v_option->>'grant_id', '')::uuid
    ) else null end,
    'organisation', v_org,
    'plan', v_plan,
    'subscription', v_sub,
    'counters', v_counters,
    'workspace', case when v_org_id is not null then jsonb_build_object(
      'organisation_id', v_org_id,
      'status', coalesce(v_org->>'status', 'ACTIVE')
    ) else null end
  );
end $$;

create or replace function public.api_switch_workspace(p_key text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_option record;
begin
  if v_user is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;

  select * into v_option from public.workspace_options(v_user) o where o.key = p_key;
  if not found then
    perform public.raise_app_error('FORBIDDEN', 'That workspace role is not available to your account.', 403);
  end if;

  insert into public.workspace_contexts (user_id, role_key)
  values (v_user, p_key)
  on conflict (user_id) do update set role_key = excluded.role_key, updated_at = now();

  perform public.write_audit(
    case when v_option.support then 'SUPPORT_ACCESS_ENTERED' else 'WORKSPACE_ROLE_SWITCHED' end,
    v_option.organisation_id, 'workspace', p_key,
    jsonb_build_object('role', v_option.code, 'organisation', v_option.organisation_name),
    v_user
  );

  return public.api_bootstrap();
end $$;

create or replace function public.api_update_profile(p_full_name text, p_title text, p_phone text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_name text := trim(coalesce(p_full_name, ''));
  v_profile jsonb;
begin
  if v_user is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  if char_length(v_name) < 2 then
    perform public.raise_app_error('VALIDATION', 'Enter your full name.', 400);
  end if;
  update public.profiles
  set full_name = v_name,
      title = trim(coalesce(p_title, '')),
      phone = trim(coalesce(p_phone, '')),
      updated_at = now()
  where id = v_user
  returning to_jsonb(profiles) into v_profile;

  perform public.write_audit('PROFILE_UPDATED', public.active_org_id(), 'user', v_user::text, null, v_user);
  return jsonb_build_object('profile', v_profile);
end $$;

create or replace function public.api_password_changed()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  perform public.write_audit('PASSWORD_CHANGED', public.active_org_id(), 'user', auth.uid()::text, null, auth.uid());
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.api_logout()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null then
    perform public.write_audit('LOGOUT', public.active_org_id(), 'user', auth.uid()::text, null, auth.uid());
  end if;
  return jsonb_build_object('ok', true);
end $$;
