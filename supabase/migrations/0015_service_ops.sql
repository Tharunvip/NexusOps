-- ============================================================================
-- NexusOps 0015 — trusted server operations (Edge Functions)
-- ============================================================================
-- These functions are only executable by `service_role`. They re-check the
-- actor recorded by the Edge Function and keep the business invariants in the
-- database, so the Edge Function cannot become a privilege-escalation path.
-- ============================================================================

create or replace function public.service_actor_permission(
  p_actor uuid, p_org uuid, p_code text
) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from public.memberships m
    join public.user_roles ur on ur.user_id = m.user_id and ur.organisation_id = m.organisation_id
    join public.roles r on r.id = ur.role_id
    join public.role_permissions rp on rp.role_id = r.id
    join public.permissions p on p.id = rp.permission_id
    where m.user_id = p_actor
      and m.organisation_id = p_org
      and m.status = 'ACTIVE'
      and r.organisation_id = p_org
      and p.code = p_code
  );
$$;

create or replace function public.service_platform_permission(
  p_actor uuid, p_code text
) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    join public.role_permissions rp on rp.role_id = r.id
    join public.permissions p on p.id = rp.permission_id
    where ur.user_id = p_actor
      and ur.organisation_id is null
      and r.code = 'PLATFORM_SUPER_ADMIN'
      and p.code = p_code
  );
$$;

-- ---------------------------------------------------------------------------
-- Invitations
-- ---------------------------------------------------------------------------
create or replace function public.service_register_invite(
  p_actor uuid,
  p_org uuid,
  p_user uuid,
  p_email text,
  p_role_code text,
  p_department_id uuid default null,
  p_job_title text default '',
  p_send_invite boolean default true
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_org public.organisations;
  v_profile public.profiles;
  v_membership public.memberships;
  v_sub public.subscriptions;
  v_plan public.plans;
  v_role uuid;
  v_role_code text := upper(coalesce(nullif(trim(p_role_code), ''), 'EMPLOYEE'));
  v_email text := lower(trim(coalesce(p_email, '')));
  v_members integer;
  v_actor_can_manage_roles boolean;
begin
  if not public.service_actor_permission(p_actor, p_org, 'USER_MANAGE') then
    perform public.raise_app_error('FORBIDDEN', 'You do not have permission to invite users.', 403);
  end if;
  v_actor_can_manage_roles := public.service_actor_permission(p_actor, p_org, 'ROLE_MANAGE');

  select * into v_org from public.organisations where id = p_org and deleted_at is null;
  if v_org.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Organisation not found.', 404);
  end if;
  if v_org.status <> 'ACTIVE' then
    perform public.raise_app_error('ORG_INACTIVE', 'This workspace is not active. Users cannot be invited yet.', 409);
  end if;

  if v_role_code = 'PLATFORM_SUPER_ADMIN' then
    perform public.raise_app_error('FORBIDDEN', 'Platform roles cannot be assigned from a tenant workspace.', 403);
  end if;
  if v_role_code not in ('EMPLOYEE', 'SUPPORT_AGENT', 'TEAM_LEADER', 'DEPARTMENT_MANAGER', 'IT_MANAGER', 'ORGANISATION_ADMIN') then
    perform public.raise_app_error('VALIDATION', 'Choose a valid team role.', 400);
  end if;
  if not v_actor_can_manage_roles and v_role_code <> 'EMPLOYEE' then
    perform public.raise_app_error('FORBIDDEN', 'Only administrators who can manage roles may invite privileged users.', 403);
  end if;

  if v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    perform public.raise_app_error('VALIDATION', 'Enter a valid email address.', 400);
  end if;

  select * into v_profile from public.profiles where id = p_user;
  if v_profile.id is null or lower(v_profile.email) <> v_email then
    perform public.raise_app_error('PROFILE_REQUIRED', 'The invited account could not be prepared. Try again.', 409);
  end if;

  if exists (select 1 from public.memberships m where m.organisation_id = p_org and m.user_id = p_user) then
    perform public.raise_app_error('DUPLICATE_MEMBER', 'That person is already a member of this organisation.', 409);
  end if;

  if p_department_id is not null and not exists (
    select 1 from public.departments d where d.id = p_department_id and d.organisation_id = p_org
  ) then
    perform public.raise_app_error('VALIDATION', 'Choose a department in this organisation.', 400);
  end if;

  select * into v_sub from public.subscriptions where organisation_id = p_org;
  if v_sub.id is not null then
    select * into v_plan from public.plans where id = v_sub.plan_id;
  end if;
  select count(*) into v_members from public.memberships
  where organisation_id = p_org and status <> 'INACTIVE';
  if v_plan.id is not null and v_members >= v_plan.user_limit then
    perform public.raise_app_error('SEAT_LIMIT',
      'Your ' || v_plan.name || ' plan allows ' || v_plan.user_limit || ' users. Upgrade the plan to add more.', 409);
  end if;

  begin
    insert into public.memberships (organisation_id, user_id, status, department_id, job_title)
    values (p_org, p_user, case when coalesce(p_send_invite, true) then 'INVITED'::public.membership_status else 'ACTIVE'::public.membership_status end,
      p_department_id, trim(coalesce(p_job_title, '')))
    returning * into v_membership;
  exception when unique_violation then
    -- Two admins inviting the same person concurrently must get the same
    -- friendly conflict the pre-check produces, not a raw 23505.
    perform public.raise_app_error('DUPLICATE_MEMBER', 'That person is already a member of this organisation.', 409);
  end;

  v_role := public.ensure_role(p_org, v_role_code);
  delete from public.user_roles ur
  where ur.user_id = p_user and ur.organisation_id = p_org and ur.role_id <> v_role;
  insert into public.user_roles (user_id, organisation_id, role_id)
  values (p_user, p_org, v_role)
  on conflict do nothing;

  insert into public.notification_preferences (user_id, organisation_id)
  values (p_user, p_org)
  on conflict (user_id, organisation_id) do nothing;

  if trim(coalesce(v_profile.title, '')) = '' and trim(coalesce(p_job_title, '')) <> '' then
    update public.profiles set title = trim(p_job_title), updated_at = now() where id = p_user;
  end if;

  perform public.write_audit('USER_INVITED', p_org, 'membership', v_membership.id::text,
    jsonb_build_object('email', v_email, 'role', v_role_code, 'department', p_department_id), p_actor);

  if coalesce(p_send_invite, true) then
    perform public.create_notification(p_org, p_user, 'WELCOME',
      'Welcome to ' || v_org.name,
      'Your workspace account is ready. Check your invitation email to sign in.',
      '#/dashboard');
  end if;

  return jsonb_build_object(
    'membership', to_jsonb(v_membership),
    'profile', public.profile_json(p_user),
    'role', v_role_code,
    'invite', jsonb_build_object('email', v_email, 'sent', coalesce(p_send_invite, true))
  );
end $$;

create or replace function public.service_resend_invite(
  p_actor uuid, p_membership_id uuid
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_membership public.memberships;
  v_profile public.profiles;
begin
  select * into v_membership from public.memberships where id = p_membership_id;
  if v_membership.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Membership not found.', 404);
  end if;
  if not public.service_actor_permission(p_actor, v_membership.organisation_id, 'USER_MANAGE') then
    perform public.raise_app_error('FORBIDDEN', 'You do not have permission to resend invitations.', 403);
  end if;
  select * into v_profile from public.profiles where id = v_membership.user_id;

  perform public.write_audit('INVITE_RESENT', v_membership.organisation_id, 'membership', v_membership.id::text,
    jsonb_build_object('email', v_profile.email), p_actor);
  perform public.create_notification(v_membership.organisation_id, v_membership.user_id, 'INVITE_RESENT',
    'Workspace invitation', 'Your invitation was resent by an administrator.', '#/login');

  return jsonb_build_object('ok', true, 'email', v_profile.email, 'membership', to_jsonb(v_membership));
end $$;

-- ---------------------------------------------------------------------------
-- Platform organisation decisions
-- ---------------------------------------------------------------------------
create or replace function public.service_decide_organisation(
  p_actor uuid, p_org uuid, p_decision text, p_reason text default '', p_plan_id uuid default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_org public.organisations;
  v_sub public.subscriptions;
  v_plan public.plans;
  v_decision text := upper(coalesce(p_decision, ''));
  v_reason text := trim(coalesce(p_reason, ''));
  v_admin uuid;
begin
  if not public.service_platform_permission(p_actor, 'ORG_APPROVE') then
    perform public.raise_app_error('FORBIDDEN', 'Platform administrator access is required.', 403);
  end if;
  select * into v_org from public.organisations where id = p_org and deleted_at is null for update;
  if v_org.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Organisation not found.', 404);
  end if;
  if v_decision not in ('APPROVED', 'REJECTED') then
    perform public.raise_app_error('VALIDATION', 'Choose approve or reject.', 400);
  end if;
  if v_decision = 'REJECTED' and char_length(v_reason) < 5 then
    perform public.raise_app_error('VALIDATION', 'Add a short reason for rejecting the registration.', 400);
  end if;
  if v_org.status <> 'PENDING' then
    perform public.raise_app_error('CONFLICT', 'Only pending registrations can be reviewed.', 409);
  end if;
  select * into v_sub from public.subscriptions where organisation_id = p_org;

  if v_decision = 'APPROVED' then
    if p_plan_id is not null then
      select * into v_plan from public.plans where id = p_plan_id and active;
      if v_plan.id is null then
        perform public.raise_app_error('VALIDATION', 'Choose an active plan.', 400);
      end if;
    end if;

    update public.organisations set
      status = 'ACTIVE',
      approved_at = now(),
      approved_by = p_actor,
      rejected_at = null,
      rejection_reason = '',
      plan_id = coalesce(v_plan.id, plan_id),
      updated_at = now()
    where id = p_org
    returning * into v_org;

    if v_sub.id is not null then
      update public.subscriptions set
        plan_id = coalesce(v_plan.id, plan_id),
        status = case
          when v_plan.id is not null then 'ACTIVE'::public.subscription_status
          when v_sub.trial_ends_at is not null and v_sub.trial_ends_at > now() then 'TRIAL'::public.subscription_status
          else 'ACTIVE'::public.subscription_status
        end,
        trial_ends_at = case when v_plan.id is not null then null else trial_ends_at end
      where id = v_sub.id
      returning * into v_sub;
    end if;

    perform public.write_audit('ORGANISATION_APPROVED', p_org, 'organisation', p_org::text,
      jsonb_build_object('name', v_org.name, 'plan', coalesce(v_plan.id, v_sub.plan_id)), p_actor);
  else
    update public.organisations set
      status = 'REJECTED',
      rejected_at = now(),
      rejection_reason = v_reason,
      updated_at = now()
    where id = p_org
    returning * into v_org;

    if v_sub.id is not null then
      update public.subscriptions set status = 'CANCELLED' where id = v_sub.id returning * into v_sub;
    end if;

    perform public.write_audit('ORGANISATION_REJECTED', p_org, 'organisation', p_org::text,
      jsonb_build_object('name', v_org.name, 'reason', v_reason), p_actor);
  end if;

  for v_admin in
    select ur.user_id from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    where ur.organisation_id = p_org and r.code = 'ORGANISATION_ADMIN'
  loop
    if v_decision = 'APPROVED' then
      perform public.create_notification(p_org, v_admin, 'ORG_APPROVED',
        'Your organisation is approved',
        v_org.name || ' is now active. You can invite your team and start raising tickets.',
        '#/dashboard');
    else
      perform public.create_notification(p_org, v_admin, 'ORG_REJECTED',
        'Organisation registration rejected', v_reason, '#/login');
    end if;
  end loop;

  return to_jsonb(v_org);
end $$;

create or replace function public.service_suspend_organisation(
  p_actor uuid, p_org uuid, p_reason text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_org public.organisations;
  v_reason text := trim(coalesce(p_reason, ''));
  v_admin uuid;
begin
  if not public.service_platform_permission(p_actor, 'ORG_APPROVE') then
    perform public.raise_app_error('FORBIDDEN', 'Platform administrator access is required.', 403);
  end if;
  select * into v_org from public.organisations where id = p_org and deleted_at is null for update;
  if v_org.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Organisation not found.', 404);
  end if;
  if v_org.status = 'SUSPENDED' then
    perform public.raise_app_error('CONFLICT', 'This organisation is already suspended.', 409);
  end if;
  if char_length(v_reason) < 5 then
    perform public.raise_app_error('VALIDATION', 'Record a reason for the suspension.', 400);
  end if;

  update public.organisations set
    status = 'SUSPENDED', suspended_at = now(), suspension_reason = v_reason, updated_at = now()
  where id = p_org returning * into v_org;

  update public.subscriptions
  set status = case when status = 'TRIAL' then status else 'SUSPENDED'::public.subscription_status end
  where organisation_id = p_org;

  perform public.write_audit('ORGANISATION_SUSPENDED', p_org, 'organisation', p_org::text,
    jsonb_build_object('name', v_org.name, 'reason', v_reason), p_actor);

  for v_admin in
    select ur.user_id from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    where ur.organisation_id = p_org and r.code = 'ORGANISATION_ADMIN'
  loop
    perform public.create_notification(p_org, v_admin, 'ORG_SUSPENDED',
      'Workspace suspended', v_reason || ' Your data is preserved but changes are disabled.', '#/dashboard');
  end loop;

  return to_jsonb(v_org);
end $$;

create or replace function public.service_reactivate_organisation(
  p_actor uuid, p_org uuid
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_org public.organisations;
  v_admin uuid;
begin
  if not public.service_platform_permission(p_actor, 'ORG_APPROVE') then
    perform public.raise_app_error('FORBIDDEN', 'Platform administrator access is required.', 403);
  end if;
  select * into v_org from public.organisations where id = p_org and deleted_at is null for update;
  if v_org.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Organisation not found.', 404);
  end if;
  if v_org.status = 'ACTIVE' then
    perform public.raise_app_error('CONFLICT', 'This organisation is already active.', 409);
  end if;
  if v_org.status = 'PENDING' then
    perform public.raise_app_error('CONFLICT', 'Pending organisations must be approved, not reactivated.', 409);
  end if;

  update public.organisations set
    status = 'ACTIVE', suspended_at = null, suspension_reason = '', updated_at = now()
  where id = p_org returning * into v_org;

  update public.subscriptions set status = 'ACTIVE' where organisation_id = p_org;

  perform public.write_audit('ORGANISATION_REACTIVATED', p_org, 'organisation', p_org::text,
    jsonb_build_object('name', v_org.name), p_actor);

  for v_admin in
    select ur.user_id from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    where ur.organisation_id = p_org and r.code = 'ORGANISATION_ADMIN'
  loop
    perform public.create_notification(p_org, v_admin, 'ORG_REACTIVATED',
      'Workspace reactivated',
      v_org.name || ' is active again. All workspace features are available.', '#/dashboard');
  end loop;

  return to_jsonb(v_org);
end $$;

-- ---------------------------------------------------------------------------
-- Scheduled SLA sweep
-- ---------------------------------------------------------------------------
create or replace function public.service_run_sla_sweep()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_checked integer := 0;
  v_warnings integer := 0;
  v_breached integer := 0;
  v_row record;
  v_leader uuid;
  v_detail text;
begin
  for v_row in
    select t.id, t.organisation_id, t.ticket_number, t.assigned_team_id, t.status,
           s.id as sla_id, s.warning_at, s.resolution_due_at,
           s.resolution_breached_at, s.responded_at, s.response_due_at, s.response_breached_at
    from public.tickets t
    join public.sla_tracking s on s.ticket_id = t.id
    where t.deleted_at is null
      and t.status not in ('RESOLVED', 'CLOSED', 'CANCELLED')
  loop
    v_checked := v_checked + 1;

    if v_row.response_breached_at is null and v_row.responded_at is null and v_row.response_due_at < now() then
      update public.sla_tracking set response_breached_at = now() where id = v_row.sla_id;
    end if;

    if v_row.resolution_breached_at is null and v_row.resolution_due_at <= now() then
      update public.sla_tracking set resolution_breached_at = now() where id = v_row.sla_id;
      v_breached := v_breached + 1;
      v_detail := 'The resolution target of ' ||
        to_char(v_row.resolution_due_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI "UTC"') || ' has passed.';
      perform public.write_audit('SLA_BREACHED', v_row.organisation_id, 'ticket', v_row.id::text,
        jsonb_build_object('detail', v_detail), null);
      for v_leader in
        select ur.user_id from public.user_roles ur
        join public.roles r on r.id = ur.role_id
        where ur.organisation_id = v_row.organisation_id and r.code = 'IT_MANAGER'
      loop
        perform public.create_notification(v_row.organisation_id, v_leader, 'SLA_BREACHED',
          'SLA breached: ' || v_row.ticket_number, v_detail, '#/tickets/' || v_row.id::text);
      end loop;
    elsif v_row.warning_at is not null and v_row.warning_at <= now() and v_row.resolution_due_at > now() then
      v_warnings := v_warnings + 1;
      v_detail := 'The resolution target is due at ' ||
        to_char(v_row.resolution_due_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI "UTC"') || '.';
      if v_row.assigned_team_id is not null then
        for v_leader in
          select tm.user_id from public.team_members tm
          where tm.team_id = v_row.assigned_team_id and tm.is_leader
        loop
          if not exists (
            select 1 from public.notifications n
            where n.recipient_id = v_leader
              and n.event_type = 'SLA_APPROACHING'
              and n.link = '#/tickets/' || v_row.id::text
              and n.read_at is null
              and n.created_at > now() - interval '6 hours'
          ) then
            perform public.create_notification(v_row.organisation_id, v_leader, 'SLA_APPROACHING',
              'SLA approaching: ' || v_row.ticket_number, v_detail, '#/tickets/' || v_row.id::text);
          end if;
        end loop;
      end if;
    end if;
  end loop;

  perform public.write_audit('SLA_SWEEP', null, 'scheduler', 'sla-sweep',
    jsonb_build_object('checked', v_checked, 'warnings', v_warnings, 'breached', v_breached), null);

  return jsonb_build_object('checked', v_checked, 'warnings', v_warnings, 'breached', v_breached);
end $$;

-- ---------------------------------------------------------------------------
-- Lock these functions to service_role. `authenticated` must not call them
-- directly even though 0014 granted the rest of the application surface.
-- ---------------------------------------------------------------------------
revoke execute on function public.service_actor_permission(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.service_platform_permission(uuid, text) from public, anon, authenticated;
revoke execute on function public.service_register_invite(uuid, uuid, uuid, text, text, uuid, text, boolean) from public, anon, authenticated;
revoke execute on function public.service_resend_invite(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.service_decide_organisation(uuid, uuid, text, text, uuid) from public, anon, authenticated;
revoke execute on function public.service_suspend_organisation(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.service_reactivate_organisation(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.service_run_sla_sweep() from public, anon, authenticated;

grant execute on function public.service_actor_permission(uuid, uuid, text) to service_role;
grant execute on function public.service_platform_permission(uuid, text) to service_role;
grant execute on function public.service_register_invite(uuid, uuid, uuid, text, text, uuid, text, boolean) to service_role;
grant execute on function public.service_resend_invite(uuid, uuid) to service_role;
grant execute on function public.service_decide_organisation(uuid, uuid, text, text, uuid) to service_role;
grant execute on function public.service_suspend_organisation(uuid, uuid, text) to service_role;
grant execute on function public.service_reactivate_organisation(uuid, uuid) to service_role;
grant execute on function public.service_run_sla_sweep() to service_role;
