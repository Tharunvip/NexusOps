-- ============================================================================
-- NexusOps 0003 — reference data and default role provisioning
-- ============================================================================

insert into public.permissions (code, description, category) values
  ('TICKET_CREATE', 'Create incidents and service requests', 'Tickets'),
  ('TICKET_VIEW_OWN', 'View own tickets', 'Tickets'),
  ('TICKET_VIEW_TEAM', 'View assigned team queue', 'Tickets'),
  ('TICKET_VIEW_DEPARTMENT', 'View department requests', 'Tickets'),
  ('TICKET_VIEW_ORG', 'View organisation-wide tickets', 'Tickets'),
  ('TICKET_ASSIGN', 'Assign tickets', 'Tickets'),
  ('TICKET_REASSIGN', 'Reassign tickets', 'Tickets'),
  ('TICKET_CHANGE_PRIORITY', 'Change ticket priority', 'Tickets'),
  ('TICKET_UPDATE_STATUS', 'Update ticket status', 'Tickets'),
  ('TICKET_RESOLVE', 'Resolve tickets', 'Tickets'),
  ('TICKET_REOPEN', 'Reopen tickets', 'Tickets'),
  ('TICKET_ADD_PUBLIC_COMMENT', 'Add public comments', 'Tickets'),
  ('TICKET_ADD_INTERNAL_NOTE', 'Add internal notes', 'Tickets'),
  ('SLA_VIEW', 'View SLA performance', 'Service management'),
  ('SLA_CONFIGURE', 'Configure SLA policies and calendars', 'Service management'),
  ('APPROVAL_VIEW', 'View approval requests', 'Service management'),
  ('APPROVAL_DECIDE', 'Decide approval requests', 'Service management'),
  ('ASSET_VIEW', 'View assets', 'Service management'),
  ('ASSET_MANAGE', 'Manage assets', 'Service management'),
  ('KB_VIEW', 'View knowledge base', 'Service management'),
  ('KB_MANAGE', 'Manage knowledge base', 'Service management'),
  ('WORKFLOW_MANAGE', 'Manage workflow rules', 'Service management'),
  ('USER_MANAGE', 'Manage users and memberships', 'Administration'),
  ('ROLE_MANAGE', 'Manage roles and permissions', 'Administration'),
  ('ORG_MANAGE', 'Manage organisation settings', 'Administration'),
  ('TEAM_MANAGE', 'Manage departments and teams', 'Administration'),
  ('CATEGORY_MANAGE', 'Manage ticket categories', 'Administration'),
  ('REPORT_VIEW', 'View reports and analytics', 'Administration'),
  ('AUDIT_VIEW', 'View audit logs', 'Administration'),
  ('PLATFORM_MANAGE', 'Platform administration', 'Platform'),
  ('ORG_APPROVE', 'Approve and suspend organisations', 'Platform'),
  ('SUBSCRIPTION_MANAGE', 'Manage subscriptions and plans', 'Platform'),
  ('SUPPORT_ACCESS', 'Request audited tenant support access', 'Platform')
on conflict (code) do update set description = excluded.description, category = excluded.category;

insert into public.plans (code, name, price_monthly, user_limit, ticket_limit, features, active, sort, featured) values
  ('STARTER', 'Starter', 149, 25, 1000,
    '["Incident management","SLA tracking","Email notifications"]'::jsonb, true, 1, false),
  ('BUSINESS', 'Business', 449, 250, 25000,
    '["Everything in Starter","Service requests & approvals","Advanced analytics","Asset management"]'::jsonb, true, 2, true),
  ('ENTERPRISE', 'Enterprise', 1290, 5000, 500000,
    '["Everything in Business","SSO & SCIM","Audit exports","Priority support","Custom workflows"]'::jsonb, true, 3, false)
on conflict (code) do update set
  name = excluded.name, price_monthly = excluded.price_monthly, user_limit = excluded.user_limit,
  ticket_limit = excluded.ticket_limit, features = excluded.features, sort = excluded.sort,
  featured = excluded.featured;

-- ---------------------------------------------------------------------------
-- Role templates. These are the authoritative server-side permission grants;
-- the browser copy is only used to hide controls.
-- ---------------------------------------------------------------------------
create or replace function public.role_template(p_code text)
returns text[] language sql immutable as $$
  select case p_code
    when 'PLATFORM_SUPER_ADMIN' then array[
      'PLATFORM_MANAGE','ORG_APPROVE','SUBSCRIPTION_MANAGE','SUPPORT_ACCESS','AUDIT_VIEW','REPORT_VIEW','USER_MANAGE'
    ]
    when 'ORGANISATION_ADMIN' then array[
      'TICKET_CREATE','TICKET_VIEW_OWN','TICKET_VIEW_ORG','TICKET_ASSIGN','TICKET_REASSIGN',
      'TICKET_CHANGE_PRIORITY','TICKET_UPDATE_STATUS','TICKET_REOPEN','TICKET_ADD_PUBLIC_COMMENT',
      'TICKET_ADD_INTERNAL_NOTE','SLA_CONFIGURE','SLA_VIEW','USER_MANAGE','ROLE_MANAGE',
      'REPORT_VIEW','AUDIT_VIEW','ORG_MANAGE','TEAM_MANAGE','CATEGORY_MANAGE',
      'ASSET_VIEW','ASSET_MANAGE','KB_VIEW','KB_MANAGE','APPROVAL_VIEW','WORKFLOW_MANAGE'
    ]
    when 'IT_MANAGER' then array[
      'TICKET_CREATE','TICKET_VIEW_OWN','TICKET_VIEW_ORG','TICKET_ASSIGN','TICKET_REASSIGN',
      'TICKET_CHANGE_PRIORITY','TICKET_UPDATE_STATUS','TICKET_RESOLVE','TICKET_REOPEN',
      'TICKET_ADD_PUBLIC_COMMENT','TICKET_ADD_INTERNAL_NOTE','SLA_CONFIGURE','SLA_VIEW',
      'REPORT_VIEW','AUDIT_VIEW','ASSET_VIEW','ASSET_MANAGE','KB_VIEW','KB_MANAGE',
      'APPROVAL_VIEW','APPROVAL_DECIDE','WORKFLOW_MANAGE','TEAM_MANAGE','CATEGORY_MANAGE','USER_MANAGE'
    ]
    when 'DEPARTMENT_MANAGER' then array[
      'TICKET_CREATE','TICKET_VIEW_OWN','TICKET_VIEW_DEPARTMENT','TICKET_REOPEN',
      'TICKET_ADD_PUBLIC_COMMENT','REPORT_VIEW','APPROVAL_VIEW','APPROVAL_DECIDE','KB_VIEW','ASSET_VIEW'
    ]
    when 'TEAM_LEADER' then array[
      'TICKET_CREATE','TICKET_VIEW_OWN','TICKET_VIEW_TEAM','TICKET_ASSIGN','TICKET_REASSIGN',
      'TICKET_CHANGE_PRIORITY','TICKET_UPDATE_STATUS','TICKET_RESOLVE','TICKET_REOPEN',
      'TICKET_ADD_PUBLIC_COMMENT','TICKET_ADD_INTERNAL_NOTE','SLA_VIEW','REPORT_VIEW',
      'ASSET_VIEW','KB_VIEW','KB_MANAGE'
    ]
    when 'SUPPORT_AGENT' then array[
      'TICKET_CREATE','TICKET_VIEW_OWN','TICKET_VIEW_TEAM','TICKET_UPDATE_STATUS','TICKET_RESOLVE',
      'TICKET_ADD_PUBLIC_COMMENT','TICKET_ADD_INTERNAL_NOTE','SLA_VIEW','ASSET_VIEW','KB_VIEW'
    ]
    when 'EMPLOYEE' then array[
      'TICKET_CREATE','TICKET_VIEW_OWN','TICKET_ADD_PUBLIC_COMMENT','TICKET_REOPEN','KB_VIEW','ASSET_VIEW','APPROVAL_VIEW'
    ]
    else array[]::text[]
  end
$$;

create or replace function public.role_level(p_code text)
returns integer language sql immutable as $$
  select case p_code
    when 'PLATFORM_SUPER_ADMIN' then 100
    when 'ORGANISATION_ADMIN' then 90
    when 'IT_MANAGER' then 80
    when 'DEPARTMENT_MANAGER' then 60
    when 'TEAM_LEADER' then 50
    when 'SUPPORT_AGENT' then 40
    when 'EMPLOYEE' then 10
    else 10 end
$$;

create or replace function public.role_label(p_code text)
returns text language sql immutable as $$
  select case p_code
    when 'PLATFORM_SUPER_ADMIN' then 'Platform Super Admin'
    when 'ORGANISATION_ADMIN' then 'Organisation Admin'
    when 'IT_MANAGER' then 'IT Manager'
    when 'DEPARTMENT_MANAGER' then 'Department Manager'
    when 'TEAM_LEADER' then 'Team Leader'
    when 'SUPPORT_AGENT' then 'Support Agent'
    when 'EMPLOYEE' then 'Employee'
    else p_code end
$$;

-- Create (or return) the system role for a code in an organisation and attach
-- the server-side permission template. Safe to call repeatedly.
create or replace function public.ensure_role(p_org uuid, p_code text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role uuid;
begin
  insert into public.roles (organisation_id, code, name, description, is_system, level)
  values (p_org, p_code, public.role_label(p_code), 'System role provisioned by NexusOps.', true, public.role_level(p_code))
  on conflict (organisation_id, code) do update set level = excluded.level
  returning id into v_role;

  insert into public.role_permissions (role_id, permission_id)
  select v_role, p.id from public.permissions p
  where p.code = any (public.role_template(p_code))
  on conflict do nothing;
  return v_role;
end $$;

-- Ensures the platform role exists once (single global role).
create or replace function public.ensure_platform_role()
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role uuid;
begin
  insert into public.roles (organisation_id, code, name, description, is_system, level)
  values (null, 'PLATFORM_SUPER_ADMIN', 'Platform Super Admin', 'NexusOps platform administration.', true, 100)
  on conflict (code) where organisation_id is null do update set level = excluded.level
  returning id into v_role;
  insert into public.role_permissions (role_id, permission_id)
  select v_role, p.id from public.permissions p
  where p.code = any (public.role_template('PLATFORM_SUPER_ADMIN'))
  on conflict do nothing;
  return v_role;
end $$;

-- Bootstrap defaults for a newly approved (or newly registered) workspace.
create or replace function public.seed_organisation_defaults(p_org uuid, p_admin uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_calendar uuid;
  v_admin_role uuid;
  v_dept uuid;
  v_team uuid;
  v_priority public.ticket_priority;
  v_category uuid;
  v_prefix text;
  v_tz text;
begin
  select timezone, coalesce(settings->>'ticket_prefix', 'NX') into v_tz, v_prefix from public.organisations where id = p_org;

  insert into public.business_calendars (organisation_id, name, timezone, is_default)
  values (p_org, 'Default business hours', coalesce(v_tz, 'UTC'), true)
  on conflict (organisation_id, name) do update set is_default = true
  returning id into v_calendar;

  foreach v_priority in array array['CRITICAL','HIGH','MEDIUM','LOW']::public.ticket_priority[] loop
    insert into public.sla_policies (organisation_id, name, priority, response_minutes, resolution_minutes, calendar_id, warning_percent, active)
    values (
      p_org,
      initcap(v_priority::text) || ' priority',
      v_priority,
      case v_priority when 'CRITICAL' then 15 when 'HIGH' then 30 when 'MEDIUM' then 60 else 240 end,
      case v_priority when 'CRITICAL' then 120 when 'HIGH' then 240 when 'MEDIUM' then 480 else 1440 end,
      v_calendar, 25, true
    )
    on conflict (organisation_id, name) do nothing;
  end loop;

  insert into public.ticket_categories (organisation_id, name, description, kind, default_priority, sla_policy_id, icon, sort)
  values
    (p_org, 'Hardware', 'Laptops, monitors, peripherals and device faults.', 'INCIDENT', 'MEDIUM',
      (select id from public.sla_policies where organisation_id = p_org and priority = 'MEDIUM' limit 1), 'monitor', 1),
    (p_org, 'Software', 'Application errors, licences and installations.', 'INCIDENT', 'MEDIUM',
      (select id from public.sla_policies where organisation_id = p_org and priority = 'MEDIUM' limit 1), 'app', 2),
    (p_org, 'Network', 'Connectivity, VPN, Wi-Fi and infrastructure incidents.', 'INCIDENT', 'HIGH',
      (select id from public.sla_policies where organisation_id = p_org and priority = 'HIGH' limit 1), 'wifi', 3),
    (p_org, 'Access & identity', 'Accounts, passwords, MFA and permissions.', 'INCIDENT', 'HIGH',
      (select id from public.sla_policies where organisation_id = p_org and priority = 'HIGH' limit 1), 'key', 4),
    (p_org, 'Facilities', 'Building, desk and workplace services.', 'INCIDENT', 'LOW',
      (select id from public.sla_policies where organisation_id = p_org and priority = 'LOW' limit 1), 'building', 5)
  on conflict (organisation_id, name) do nothing;

  insert into public.departments (organisation_id, name, description, manager_user_id)
  values (p_org, 'Information Technology', 'Default support department.', p_admin)
  on conflict (organisation_id, name) do update set manager_user_id = coalesce(public.departments.manager_user_id, p_admin)
  returning id into v_dept;

  insert into public.memberships (organisation_id, user_id, status, department_id, job_title)
  values (p_org, p_admin, 'ACTIVE', v_dept, 'Organisation Admin')
  on conflict (organisation_id, user_id) do update set status = 'ACTIVE', department_id = coalesce(public.memberships.department_id, v_dept);

  insert into public.teams (organisation_id, department_id, name, description, email)
  values (p_org, v_dept, 'Service Desk', 'First-line support and triage.', 'servicedesk@' || coalesce((select slug from public.organisations where id = p_org), 'example') || '.example')
  on conflict (organisation_id, name) do update set department_id = excluded.department_id
  returning id into v_team;

  v_admin_role := public.ensure_role(p_org, 'ORGANISATION_ADMIN');
  insert into public.user_roles (user_id, organisation_id, role_id)
  values (p_admin, p_org, v_admin_role)
  on conflict do nothing;

  update public.ticket_categories
  set default_team_id = v_team
  where organisation_id = p_org and default_team_id is null;

  insert into public.workflow_rules (organisation_id, name, description, trigger_event, conditions, actions, active, sort)
  values
    (p_org, 'Route critical incidents to the IT manager',
      'Critical incidents skip the queue and page the IT manager.', 'TICKET_CREATED',
      '[{"field":"priority","operator":"equals","value":"CRITICAL"}]'::jsonb,
      '[{"type":"notify_role","role":"IT_MANAGER"},{"type":"set_priority","value":"CRITICAL"}]'::jsonb, true, 1),
    (p_org, 'Pause SLA while waiting on the employee',
      'Waiting states pause the resolution clock.', 'STATUS_CHANGED',
      '[{"field":"status","operator":"in","value":["WAITING_FOR_EMPLOYEE","WAITING_FOR_THIRD_PARTY"]}]'::jsonb,
      '[{"type":"pause_sla"}]'::jsonb, true, 2)
  on conflict do nothing;

  insert into public.notification_preferences (user_id, organisation_id)
  values (p_admin, p_org)
  on conflict (user_id, organisation_id) do nothing;

  insert into public.org_ticket_counters (organisation_id, year, last_number)
  values (p_org, extract(year from now())::int, 0)
  on conflict (organisation_id, year) do nothing;
end $$;
