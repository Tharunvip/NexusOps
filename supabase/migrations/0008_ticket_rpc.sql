-- ============================================================================
-- NexusOps 0008 — ticket, dashboard, analytics and search RPCs
-- ============================================================================
-- Every function is SECURITY DEFINER, validates the caller's workspace,
-- permissions and tenant scope, and returns JSON shaped like the demo adapter.
-- Internal functions are not executable by the browser; see 0011_api_call.sql.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Small JSON helpers
-- ---------------------------------------------------------------------------
create or replace function public.payload_text_array(p_payload jsonb, p_key text)
returns text[] language sql immutable as $$
  select case
    when p_payload is null or not (p_payload ? p_key) then '{}'::text[]
    when jsonb_typeof(p_payload->p_key) = 'array' then array(select jsonb_array_elements_text(p_payload->p_key))
    when p_payload->>p_key is null or p_payload->>p_key = '' then '{}'::text[]
    else string_to_array(p_payload->>p_key, ',')
  end;
$$;

create or replace function public.ticket_allowed_transitions(p_ticket public.tickets)
returns text[] language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_targets text[];
  v_allowed text[] := '{}'::text[];
  v_target text;
  v_user uuid := auth.uid();
  v_is_requester boolean := p_ticket.requester_id = v_user;
begin
  if public.is_support_session() then return '{}'::text[]; end if;

  v_targets := case p_ticket.status
    when 'NEW' then array['OPEN','ESCALATED','CANCELLED']
    when 'OPEN' then array['IN_PROGRESS','ESCALATED','CANCELLED']
    when 'IN_PROGRESS' then array['WAITING_FOR_EMPLOYEE','WAITING_FOR_THIRD_PARTY','RESOLVED','ESCALATED','CANCELLED']
    when 'WAITING_FOR_EMPLOYEE' then array['IN_PROGRESS','RESOLVED','CANCELLED']
    when 'WAITING_FOR_THIRD_PARTY' then array['IN_PROGRESS','RESOLVED','ESCALATED','CANCELLED']
    when 'ESCALATED' then array['IN_PROGRESS','OPEN','RESOLVED','CANCELLED']
    when 'RESOLVED' then array['CLOSED','IN_PROGRESS']
    when 'CLOSED' then array['IN_PROGRESS']
    else '{}'::text[] end;

  foreach v_target in array v_targets loop
    if v_target in ('CANCELLED','CLOSED') then
      if v_is_requester or public.has_permission('TICKET_UPDATE_STATUS') then v_allowed := v_allowed || v_target; end if;
    elsif v_target = 'RESOLVED' then
      if public.has_permission('TICKET_RESOLVE') then v_allowed := v_allowed || v_target; end if;
    elsif v_target in ('IN_PROGRESS','OPEN','WAITING_FOR_EMPLOYEE','WAITING_FOR_THIRD_PARTY','ESCALATED') then
      if p_ticket.status in ('RESOLVED','CLOSED') then
        if public.has_permission('TICKET_REOPEN') and (v_is_requester or public.has_permission('TICKET_UPDATE_STATUS')) then
          v_allowed := v_allowed || v_target;
        end if;
      elsif public.has_permission('TICKET_UPDATE_STATUS') or (v_target = 'IN_PROGRESS' and p_ticket.assigned_agent_id = v_user) then
        v_allowed := v_allowed || v_target;
      end if;
    end if;
  end loop;
  return v_allowed;
end $$;

create or replace function public.ticket_json(p_ticket public.tickets, p_include_internal boolean default false)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_sla jsonb;
  v_requester jsonb;
  v_agent jsonb;
begin
  v_sla := public.sla_json(p_ticket.id);
  v_requester := public.profile_json(p_ticket.requester_id);
  v_agent := case when p_ticket.assigned_agent_id is not null then public.profile_json(p_ticket.assigned_agent_id) end;

  return to_jsonb(p_ticket) || jsonb_build_object(
    'requester', v_requester,
    'requester_name', coalesce(v_requester->>'full_name', 'Unknown user'),
    'assigned_agent', v_agent,
    'assigned_agent_name', v_agent->>'full_name',
    'team_name', (select t.name from public.teams t where t.id = p_ticket.assigned_team_id),
    'category_name', (select c.name from public.ticket_categories c where c.id = p_ticket.category_id),
    'department_name', (select d.name from public.departments d where d.id = p_ticket.department_id),
    'sla', v_sla,
    'sla_state', public.sla_state_json(v_sla, p_ticket.status),
    'comment_count', (
      select count(*) from public.ticket_comments c
      where c.ticket_id = p_ticket.id and c.deleted_at is null
        and (p_include_internal or c.visibility = 'PUBLIC')
    ),
    'attachment_count', (
      select count(*) from public.ticket_attachments a where a.ticket_id = p_ticket.id and a.deleted_at is null
    ),
    'viewer_team_ids', (select coalesce(array_agg(tm.team_id), '{}'::uuid[]) from public.team_members tm where tm.user_id = auth.uid() and tm.organisation_id = p_ticket.organisation_id),
    'support_access', public.is_support_session()
  );
end $$;

create or replace function public.visible_ticket(p_id uuid)
returns public.tickets language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_ticket public.tickets;
begin
  select * into v_ticket from public.tickets where id = p_id and deleted_at is null;
  if not found then
    perform public.raise_app_error('NOT_FOUND', 'Ticket not found.', 404);
  end if;
  if not public.ticket_is_visible(v_ticket) then
    perform public.raise_app_error('FORBIDDEN', 'You do not have access to this ticket.', 403);
  end if;
  return v_ticket;
end $$;

create or replace function public.ticket_history_add(
  p_ticket public.tickets, p_event text, p_old text, p_new text, p_details text, p_actor uuid default null
) returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.ticket_history (organisation_id, ticket_id, actor_id, event_type, old_value, new_value, details)
  values (p_ticket.organisation_id, p_ticket.id, coalesce(p_actor, auth.uid()), p_event, p_old, p_new, p_details);
$$;

-- ---------------------------------------------------------------------------
-- list_tickets
-- ---------------------------------------------------------------------------
create or replace function public.api_list_tickets(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid := public.active_org_id();
  v_page integer := greatest(1, coalesce((p_payload->>'page')::integer, 1));
  v_size integer := least(100, greatest(1, coalesce((p_payload->>'pageSize')::integer, 20)));
  v_status text[] := public.payload_text_array(p_payload, 'status');
  v_priority text[] := public.payload_text_array(p_payload, 'priority');
  v_type text[] := public.payload_text_array(p_payload, 'type');
  v_q text := lower(trim(coalesce(p_payload->>'q', '')));
  v_sla text := coalesce(p_payload->>'sla', '');
  v_sort text := coalesce(p_payload->>'sort', 'updated_desc');
  v_rows jsonb := '[]'::jsonb;
  v_all jsonb := '[]'::jsonb;
  v_filtered jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_facets jsonb := '{}'::jsonb;
begin
  if v_user is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  if v_org is null then
    return jsonb_build_object('items', '[]'::jsonb, 'total', 0, 'page', 1, 'pages', 1, 'pageSize', v_size,
      'facets', jsonb_build_object('status', '{}'::jsonb, 'priority', '{}'::jsonb, 'type', '{}'::jsonb),
      'viewer', jsonb_build_object('id', v_user, 'can_view_all', false));
  end if;

  with scoped as (
    select t.*, public.ticket_json(t, false) as j
    from public.tickets t
    where t.organisation_id = v_org
      and t.deleted_at is null
      and public.ticket_is_visible(t)
  )
  select
    coalesce(jsonb_agg(to_jsonb(s) order by s.updated_at desc), '[]'::jsonb),
    coalesce(jsonb_agg(s.j order by s.updated_at desc), '[]'::jsonb)
  into v_rows, v_all
  from scoped s;

  -- Apply scalar/array filters in JavaScript-equivalent order.
  select coalesce(jsonb_agg(x.j), '[]'::jsonb)
  into v_filtered
  from (
    select s.j
    from (
      select t.*, public.ticket_json(t, false) as j
      from public.tickets t
      where t.organisation_id = v_org
        and t.deleted_at is null
        and public.ticket_is_visible(t)
        and (coalesce(array_length(v_status, 1), 0) = 0 or t.status::text = any (v_status))
        and (coalesce(array_length(v_priority, 1), 0) = 0 or t.priority::text = any (v_priority))
        and (coalesce(array_length(v_type, 1), 0) = 0 or t.type::text = any (v_type))
        and (p_payload->>'categoryId' is null or t.category_id = (p_payload->>'categoryId')::uuid)
        and (p_payload->>'teamId' is null or t.assigned_team_id = (p_payload->>'teamId')::uuid)
        and (p_payload->>'agentId' is null
             or (p_payload->>'agentId' = 'unassigned' and t.assigned_agent_id is null)
             or t.assigned_agent_id = nullif(p_payload->>'agentId','')::uuid)
        and (p_payload->>'requesterId' is null or t.requester_id = (p_payload->>'requesterId')::uuid)
        and (coalesce((p_payload->>'mine')::boolean, false) = false or t.assigned_agent_id = v_user or t.requester_id = v_user)
        and (v_q = '' or (lower(t.ticket_number) like '%' || v_q || '%'
              or lower(t.title) like '%' || v_q || '%'
              or lower(t.description) like '%' || v_q || '%'))
    ) s
  ) x
  where v_sla = ''
    or (v_sla = 'risk' and x.j#>>'{sla_state,state}' = 'warning')
    or (v_sla = 'breached' and x.j#>>'{sla_state,state}' = 'breached')
    or (v_sla = 'at_risk' and x.j#>>'{sla_state,state}' in ('warning','breached'));

  v_total := jsonb_array_length(v_filtered);

  select coalesce(jsonb_agg(e order by
      case v_sort
        when 'created_desc' then extract(epoch from (e->>'created_at')::timestamptz) * -1
        when 'created_asc' then extract(epoch from (e->>'created_at')::timestamptz)
        when 'priority' then case e->>'priority' when 'CRITICAL' then 0 when 'HIGH' then 1 when 'MEDIUM' then 2 else 3 end
        when 'sla' then coalesce(extract(epoch from (e#>>'{sla_state,dueAt}')::timestamptz), 8.64e15)
        else extract(epoch from (e->>'updated_at')::timestamptz) * -1
      end), '[]'::jsonb)
  into v_items
  from jsonb_array_elements(v_filtered) e
  offset (v_page - 1) * v_size
  limit v_size;

  select jsonb_build_object(
    'status', coalesce((select jsonb_object_agg(k, c) from (
        select e->>'status' as k, count(*) as c from jsonb_array_elements(v_filtered) e group by 1) q), '{}'::jsonb),
    'priority', coalesce((select jsonb_object_agg(k, c) from (
        select e->>'priority' as k, count(*) as c from jsonb_array_elements(v_filtered) e group by 1) q), '{}'::jsonb),
    'type', coalesce((select jsonb_object_agg(k, c) from (
        select e->>'type' as k, count(*) as c from jsonb_array_elements(v_filtered) e group by 1) q), '{}'::jsonb)
  ) into v_facets;

  return jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'page', least(v_page, greatest(1, ceil(v_total::numeric / v_size)::integer)),
    'pages', greatest(1, ceil(v_total::numeric / v_size)::integer),
    'pageSize', v_size,
    'facets', v_facets,
    'viewer', jsonb_build_object('id', v_user, 'can_view_all', public.has_permission('TICKET_VIEW_ORG') or public.is_support_session())
  );
end $$;

-- ---------------------------------------------------------------------------
-- get_ticket
-- ---------------------------------------------------------------------------
create or replace function public.api_get_ticket(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_ticket public.tickets;
  v_can_internal boolean;
  v_comments jsonb;
  v_history jsonb;
  v_attachments jsonb;
  v_request jsonb;
  v_approvals jsonb := '[]'::jsonb;
  v_escalations jsonb;
  v_allowed jsonb;
  v_team_members jsonb := '[]'::jsonb;
  v_related jsonb;
begin
  v_ticket := public.visible_ticket(p_id);
  v_can_internal := public.has_permission('TICKET_ADD_INTERNAL_NOTE');

  select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object('author', public.profile_json(c.author_id)) order by c.created_at), '[]'::jsonb)
  into v_comments
  from public.ticket_comments c
  where c.ticket_id = p_id and c.deleted_at is null and (v_can_internal or c.visibility = 'PUBLIC');

  select coalesce(jsonb_agg(to_jsonb(h) || jsonb_build_object('actor', public.profile_json(h.actor_id)) order by h.created_at desc), '[]'::jsonb)
  into v_history
  from public.ticket_history h where h.ticket_id = p_id;

  select coalesce(jsonb_agg(to_jsonb(a) || jsonb_build_object('uploaded_by_profile', public.profile_json(a.uploaded_by)) order by a.created_at), '[]'::jsonb)
  into v_attachments
  from public.ticket_attachments a where a.ticket_id = p_id and a.deleted_at is null;

  select to_jsonb(sr) into v_request from public.service_requests sr where sr.ticket_id = p_id;

  if v_request is not null then
    select coalesce(jsonb_agg(to_jsonb(s) || jsonb_build_object('approver', public.profile_json(s.approver_user_id)) order by s.step_order), '[]'::jsonb)
    into v_approvals
    from public.approval_steps s where s.request_id = (v_request->>'id')::uuid;
    v_request := v_request || jsonb_build_object('approvals', v_approvals);
  end if;

  select coalesce(jsonb_agg(to_jsonb(e) || jsonb_build_object('previous_owner', public.profile_json(e.previous_owner_id)) order by e.created_at desc), '[]'::jsonb)
  into v_escalations
  from public.ticket_escalations e where e.ticket_id = p_id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'status', s.status,
      'label', case s.status
        when 'OPEN' then 'Accept & open' when 'IN_PROGRESS' then 'Start work'
        when 'WAITING_FOR_EMPLOYEE' then 'Request information'
        when 'WAITING_FOR_THIRD_PARTY' then 'Waiting for third party'
        when 'ESCALATED' then 'Escalate' when 'RESOLVED' then 'Resolve'
        when 'CLOSED' then 'Close' when 'CANCELLED' then 'Cancel' else s.status end,
      'icon', case s.status
        when 'OPEN' then 'inbox' when 'IN_PROGRESS' then 'play'
        when 'WAITING_FOR_EMPLOYEE' then 'message'
        when 'WAITING_FOR_THIRD_PARTY' then 'clock'
        when 'ESCALATED' then 'arrow-up-right' when 'RESOLVED' then 'check-circle'
        when 'CLOSED' then 'check' when 'CANCELLED' then 'x' else 'circle' end,
      'description', case s.status
        when 'OPEN' then 'Move into the support queue'
        when 'IN_PROGRESS' then 'Set the ticket in progress'
        when 'WAITING_FOR_EMPLOYEE' then 'Pause until the employee replies'
        when 'WAITING_FOR_THIRD_PARTY' then 'Pause for a vendor or dependency'
        when 'ESCALATED' then 'Elevate ownership and record a reason'
        when 'RESOLVED' then 'Record a resolution summary'
        when 'CLOSED' then 'Confirm the resolution'
        when 'CANCELLED' then 'Withdraw with a reason' else '' end))
  order by array_position(public.ticket_allowed_transitions(v_ticket), s.status)), '[]'::jsonb)
  into v_allowed
  from unnest(public.ticket_allowed_transitions(v_ticket)) s(status);

  if v_ticket.assigned_team_id is not null then
    select coalesce(jsonb_agg(to_jsonb(tm) || jsonb_build_object('user', public.profile_json(tm.user_id))), '[]'::jsonb)
    into v_team_members
    from public.team_members tm where tm.team_id = v_ticket.assigned_team_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'ticket_number', t.ticket_number, 'title', t.title, 'status', t.status)), '[]'::jsonb)
  into v_related
  from (
    select * from public.tickets
    where id <> p_id and organisation_id = v_ticket.organisation_id
      and requester_id = v_ticket.requester_id and deleted_at is null
    order by created_at desc limit 4
  ) t;

  return jsonb_build_object(
    'ticket', public.ticket_json(v_ticket, v_can_internal),
    'comments', v_comments,
    'history', v_history,
    'attachments', v_attachments,
    'request', v_request,
    'approvals', v_approvals,
    'escalations', v_escalations,
    'allowed_transitions', v_allowed,
    'permissions', jsonb_build_object(
      'add_internal_note', v_can_internal,
      'add_public_comment', public.has_permission('TICKET_ADD_PUBLIC_COMMENT') or v_ticket.requester_id = v_user,
      'assign', public.has_permission('TICKET_ASSIGN') or public.has_permission('TICKET_REASSIGN'),
      'change_priority', public.has_permission('TICKET_CHANGE_PRIORITY'),
      'edit', (not public.is_support_session()) and v_ticket.status not in ('RESOLVED','CLOSED','CANCELLED')
        and (public.has_permission('TICKET_VIEW_ORG') or public.has_permission('TICKET_UPDATE_STATUS')),
      'reopen', public.has_permission('TICKET_REOPEN'),
      'read_only', public.is_support_session()
    ),
    'team_members', v_team_members,
    'related', v_related
  );
end $$;

-- ---------------------------------------------------------------------------
-- create_ticket
-- ---------------------------------------------------------------------------
create or replace function public.resolve_approver(p_rule text, p_org uuid, p_department uuid, p_team uuid)
returns uuid language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_user uuid;
begin
  if p_rule = 'DEPARTMENT_MANAGER' then
    select manager_user_id into v_user from public.departments where id = p_department and organisation_id = p_org;
    if v_user is not null then return v_user; end if;
    return public.first_user_with_role(p_org, 'DEPARTMENT_MANAGER');
  end if;
  if p_rule = 'IT_MANAGER' then
    v_user := public.first_user_with_role(p_org, 'IT_MANAGER');
    return coalesce(v_user, public.first_user_with_role(p_org, 'ORGANISATION_ADMIN'));
  end if;
  if p_rule = 'TEAM_LEADER' then
    select tm.user_id into v_user from public.team_members tm
    where tm.team_id = p_team and tm.is_leader limit 1;
    return coalesce(v_user, public.first_user_with_role(p_org, 'TEAM_LEADER'));
  end if;
  if p_rule = 'ORGANISATION_ADMIN' then
    return public.first_user_with_role(p_org, 'ORGANISATION_ADMIN');
  end if;
  return public.first_user_with_role(p_org, 'IT_MANAGER');
end $$;

create or replace function public.first_user_with_role(p_org uuid, p_code text)
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select ur.user_id
  from public.user_roles ur
  join public.roles r on r.id = ur.role_id
  join public.profiles p on p.id = ur.user_id and p.status = 'ACTIVE'
  where ur.organisation_id = p_org and r.code = p_code
  order by ur.created_at
  limit 1;
$$;

create or replace function public.api_create_ticket(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org public.organisations;
  v_org_id uuid;
  v_title text := trim(coalesce(p_payload->>'title', ''));
  v_description text := trim(coalesce(p_payload->>'description', ''));
  v_category public.ticket_categories;
  v_requester uuid := v_user;
  v_department uuid;
  v_team uuid;
  v_type public.ticket_type;
  v_priority public.ticket_priority;
  v_policy public.sla_policies;
  v_calendar jsonb;
  v_ticket public.tickets;
  v_catalog public.request_catalog;
  v_request_id uuid;
  v_rule jsonb;
  v_step integer := 0;
  v_approver uuid;
  v_pending integer := 0;
  v_att jsonb;
  v_staff boolean;
  v_agent uuid;
  v_number text;
begin
  if v_user is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  v_org_id := public.assert_write();
  perform public.assert_permission('TICKET_CREATE');
  select * into v_org from public.organisations where id = v_org_id;

  if char_length(v_title) < 6 then
    perform public.raise_app_error('VALIDATION', 'Give the ticket a title of at least 6 characters.', 400);
  end if;
  if char_length(v_title) > 160 then
    perform public.raise_app_error('VALIDATION', 'Ticket titles must be 160 characters or fewer.', 400);
  end if;
  if char_length(v_description) < 15 then
    perform public.raise_app_error('VALIDATION', 'Describe the issue in at least 15 characters.', 400);
  end if;
  if char_length(v_description) > 8000 then
    perform public.raise_app_error('VALIDATION', 'Descriptions are limited to 8,000 characters.', 400);
  end if;

  select * into v_category from public.ticket_categories
  where id = nullif(p_payload->>'category_id','')::uuid and organisation_id = v_org_id and active;
  if not found then
    perform public.raise_app_error('VALIDATION', 'Choose an active category for this ticket.', 400);
  end if;

  v_staff := public.has_permission('TICKET_VIEW_ORG') or public.has_permission('TICKET_UPDATE_STATUS');
  if nullif(p_payload->>'requester_id','')::uuid is not null
     and (p_payload->>'requester_id')::uuid <> v_user then
    if not v_staff then
      perform public.raise_app_error('FORBIDDEN', 'You can only raise tickets for yourself.', 403);
    end if;
    v_requester := (p_payload->>'requester_id')::uuid;
    if not exists (select 1 from public.memberships where user_id = v_requester and organisation_id = v_org_id) then
      perform public.raise_app_error('VALIDATION', 'The selected user is not a member of this organisation.', 400);
    end if;
  end if;

  v_department := coalesce(
    nullif(p_payload->>'department_id','')::uuid,
    (select department_id from public.memberships where user_id = v_requester and organisation_id = v_org_id)
  );

  v_type := case when p_payload->>'type' = 'SERVICE_REQUEST' or v_category.kind = 'SERVICE_REQUEST'
                 then 'SERVICE_REQUEST' else 'INCIDENT' end;

  v_priority := upper(coalesce(nullif(p_payload->>'priority',''), v_category.default_priority::text, 'MEDIUM'))::public.ticket_priority;
  if v_priority is null then v_priority := 'MEDIUM'; end if;
  if v_requester = v_user and not v_staff and not coalesce((v_org.settings->>'allow_employee_priority')::boolean, false) then
    v_priority := v_category.default_priority;
  end if;
  if v_priority = 'CRITICAL' and not v_staff then v_priority := 'HIGH'; end if;

  if nullif(p_payload->>'catalog_id','')::uuid is not null then
    select * into v_catalog from public.request_catalog
    where id = (p_payload->>'catalog_id')::uuid and organisation_id = v_org_id and active;
  end if;
  if v_type = 'SERVICE_REQUEST' and v_catalog.id is not null then
    if exists (
      select 1 from jsonb_array_elements(coalesce(v_catalog.form_fields, '[]'::jsonb)) f
      where coalesce((f->>'required')::boolean, false)
        and coalesce(trim(p_payload->'form_data'->>(f->>'key')), '') = ''
    ) then
      perform public.raise_app_error('VALIDATION', 'Complete all required request fields.', 400);
    end if;
  end if;

  v_team := coalesce(
    nullif(p_payload->>'assigned_team_id','')::uuid,
    v_catalog.default_team_id,
    v_category.default_team_id
  );

  v_number := public.next_ticket_number(v_org_id);

  select * into v_policy from public.sla_policies
  where id = v_category.sla_policy_id and active
  limit 1;
  if not found then
    select * into v_policy from public.sla_policies
    where organisation_id = v_org_id and priority = v_priority and active limit 1;
  end if;
  if not found then
    select * into v_policy from public.sla_policies
    where organisation_id = v_org_id and active order by response_minutes limit 1;
  end if;
  if v_policy.id is not null then
    select to_jsonb(c) into v_calendar from public.business_calendars c where c.id = v_policy.calendar_id;
  end if;
  if v_calendar is null then
    select to_jsonb(c) into v_calendar from public.business_calendars c
    where c.organisation_id = v_org_id order by c.is_default desc limit 1;
  end if;

  insert into public.tickets (
    organisation_id, ticket_number, type, title, description, category_id, subcategory,
    requester_id, department_id, assigned_team_id, priority, impact, urgency, status, source,
    affected_service, asset_id, contact, sla_policy_id, created_by, updated_by
  ) values (
    v_org_id, v_number, v_type, v_title, v_description, v_category.id,
    nullif(p_payload->>'subcategory',''),
    v_requester, v_department, v_team, v_priority,
    coalesce(nullif(p_payload->>'impact',''), case when v_priority = 'CRITICAL' then 'HIGH' else v_category.default_priority::text end)::public.ticket_priority,
    coalesce(nullif(p_payload->>'urgency',''), 'MEDIUM')::public.ticket_priority,
    'NEW', coalesce(nullif(p_payload->>'source',''), 'WEB')::public.ticket_source,
    nullif(p_payload->>'affected_service',''),
    nullif(p_payload->>'asset_id','')::uuid,
    nullif(p_payload->>'contact',''),
    v_policy.id, v_user, v_user
  ) returning * into v_ticket;

  if v_policy.id is not null then
    insert into public.sla_tracking (organisation_id, ticket_id, policy_id, response_due_at, resolution_due_at, warning_at)
    select v_org_id, v_ticket.id, v_policy.id, d.response_due_at, d.resolution_due_at, d.warning_at
    from public.compute_sla_deadlines(v_ticket.created_at, v_policy, coalesce(v_calendar, '{}'::jsonb)) d;
  end if;

  perform public.ticket_history_add(v_ticket, 'CREATED', null, 'NEW', 'Ticket submitted', v_user);

  if v_type = 'SERVICE_REQUEST' and v_catalog.id is not null then
    insert into public.service_requests (organisation_id, ticket_id, request_type, catalog_id, form_data, fulfilment_status)
    values (v_org_id, v_ticket.id, v_catalog.name, v_catalog.id, coalesce(p_payload->'form_data', '{}'::jsonb), 'PENDING_APPROVAL')
    returning id into v_request_id;

    for v_rule in select * from jsonb_array_elements(coalesce(v_catalog.approval_chain, '[]'::jsonb)) loop
      v_step := v_step + 1;
      v_approver := public.resolve_approver(v_rule->>'rule', v_org_id, v_department, v_team);
      if v_approver = v_requester then continue; end if;
      insert into public.approval_steps (organisation_id, request_id, step_order, approver_rule, approver_user_id, approver_label, decision)
      values (
        v_org_id, v_request_id, v_step, coalesce(v_rule->>'rule', 'IT_MANAGER'), v_approver,
        case when v_approver is not null
          then (select full_name from public.profiles where id = v_approver) || ' — ' || coalesce(v_rule->>'label', v_rule->>'rule')
          else coalesce(v_rule->>'label', v_rule->>'rule') || ' (no approver configured)' end,
        'PENDING'
      );
    end loop;

    select count(*) into v_pending from public.approval_steps where request_id = v_request_id and decision = 'PENDING';
    if v_pending = 0 then
      update public.service_requests set fulfilment_status = 'IN_FULFILMENT' where id = v_request_id;
    else
      perform public.create_notification(
        v_org_id,
        (select approver_user_id from public.approval_steps where request_id = v_request_id and decision = 'PENDING' order by step_order limit 1),
        'APPROVAL_REQUIRED',
        'Approval required: ' || v_catalog.name,
        (select full_name from public.profiles where id = v_requester) || ' submitted ' || v_ticket.ticket_number || '.',
        '#/approvals'
      );
    end if;
  end if;

  if p_payload ? 'attachments' and jsonb_typeof(p_payload->'attachments') = 'array' then
    for v_att in select * from jsonb_array_elements(p_payload->'attachments') limit 5 loop
      continue when coalesce(v_att->>'data_url', '') = '';
      if coalesce((v_att->>'size_bytes')::bigint, 0) > 5242880 then
        perform public.raise_app_error('VALIDATION', 'Attachments must be 5 MB or smaller.', 400);
      end if;
      insert into public.ticket_attachments (organisation_id, ticket_id, uploaded_by, object_key, file_name, mime_type, size_bytes)
      values (v_org_id, v_ticket.id, v_user,
        v_org_id::text || '/tickets/' || v_ticket.id::text || '/' || coalesce(v_att->>'file_name', 'attachment'),
        coalesce(v_att->>'file_name', 'attachment'),
        coalesce(v_att->>'mime_type', 'application/octet-stream'),
        coalesce((v_att->>'size_bytes')::bigint, 0));
    end loop;
  end if;

  if v_requester <> v_user then
    perform public.create_notification(v_org_id, v_requester, 'TICKET_CREATED',
      'Ticket raised: ' || v_ticket.ticket_number,
      (select full_name from public.profiles where id = v_user) || ' raised this on your behalf.',
      '#/tickets/' || v_ticket.id::text);
  end if;

  if v_team is not null then
    for v_agent in select tm.user_id from public.team_members tm where tm.team_id = v_team and tm.is_leader loop
      if v_agent <> v_user then
        perform public.create_notification(v_org_id, v_agent, 'TICKET_UNASSIGNED',
          'New ' || lower(v_priority::text) || ' ticket in your queue',
          v_ticket.ticket_number || ' — ' || v_title, '#/tickets/' || v_ticket.id::text);
      end if;
    end loop;
  end if;

  perform public.write_audit('TICKET_CREATED', v_org_id, 'ticket', v_ticket.id::text,
    jsonb_build_object('ticket_number', v_ticket.ticket_number, 'type', v_type, 'priority', v_priority), v_user);

  return jsonb_build_object(
    'ticket', public.ticket_json(v_ticket, true),
    'id', v_ticket.id,
    'ticket_number', v_ticket.ticket_number
  );
end $$;

-- ---------------------------------------------------------------------------
-- update_ticket
-- ---------------------------------------------------------------------------
create or replace function public.api_update_ticket(p_id uuid, p_patch jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_ticket public.tickets;
  v_old public.tickets;
  v_changes text[] := '{}'::text[];
  v_field text;
  v_value text;
  v_old_value text;
  v_priority public.ticket_priority;
begin
  v_ticket := public.visible_ticket(p_id);
  if public.is_support_session() then
    perform public.raise_app_error('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
  end if;
  if v_ticket.status in ('RESOLVED','CLOSED','CANCELLED') then
    perform public.raise_app_error('FORBIDDEN', 'This ticket can no longer be edited.', 403);
  end if;
  if not (public.has_permission('TICKET_VIEW_ORG') or public.has_permission('TICKET_UPDATE_STATUS')) then
    perform public.raise_app_error('FORBIDDEN', 'This ticket can no longer be edited.', 403);
  end if;
  if p_patch ? 'version' and (p_patch->>'version')::integer <> v_ticket.version then
    perform public.raise_app_error('CONFLICT', 'This ticket changed since you loaded it. Refresh and try again.', 409);
  end if;

  v_old := v_ticket;

  if p_patch ? 'title' and trim(p_patch->>'title') <> v_ticket.title then
    if char_length(trim(p_patch->>'title')) < 6 or char_length(trim(p_patch->>'title')) > 160 then
      perform public.raise_app_error('VALIDATION', 'Ticket titles must be between 6 and 160 characters.', 400);
    end if;
    v_ticket.title := trim(p_patch->>'title'); v_changes := v_changes || 'title';
  end if;
  if p_patch ? 'description' and trim(p_patch->>'description') <> v_ticket.description then
    if char_length(trim(p_patch->>'description')) < 15 then
      perform public.raise_app_error('VALIDATION', 'Describe the issue in at least 15 characters.', 400);
    end if;
    v_ticket.description := trim(p_patch->>'description'); v_changes := v_changes || 'description';
  end if;
  if p_patch ? 'priority' and (p_patch->>'priority') <> v_ticket.priority::text then
    perform public.assert_permission('TICKET_CHANGE_PRIORITY');
    v_priority := upper(p_patch->>'priority')::public.ticket_priority;
    if v_priority is null then perform public.raise_app_error('VALIDATION', 'Invalid priority.', 400); end if;
    v_ticket.priority := v_priority; v_changes := v_changes || 'priority';
  end if;
  if p_patch ? 'category_id' and nullif(p_patch->>'category_id','')::uuid is distinct from v_ticket.category_id then
    if not exists (select 1 from public.ticket_categories where id = (p_patch->>'category_id')::uuid and organisation_id = v_ticket.organisation_id and active) then
      perform public.raise_app_error('VALIDATION', 'Choose an active category.', 400);
    end if;
    v_ticket.category_id := (p_patch->>'category_id')::uuid; v_changes := v_changes || 'category_id';
  end if;
  if p_patch ? 'impact' and p_patch->>'impact' <> v_ticket.impact::text then
    v_ticket.impact := upper(p_patch->>'impact')::public.ticket_priority; v_changes := v_changes || 'impact';
  end if;
  if p_patch ? 'urgency' and p_patch->>'urgency' <> v_ticket.urgency::text then
    v_ticket.urgency := upper(p_patch->>'urgency')::public.ticket_priority; v_changes := v_changes || 'urgency';
  end if;
  if p_patch ? 'asset_id' and nullif(p_patch->>'asset_id','')::uuid is distinct from v_ticket.asset_id then
    if nullif(p_patch->>'asset_id','') is not null and not exists (
      select 1 from public.assets where id = (p_patch->>'asset_id')::uuid and organisation_id = v_ticket.organisation_id) then
      perform public.raise_app_error('VALIDATION', 'Asset not found in this organisation.', 400);
    end if;
    v_ticket.asset_id := nullif(p_patch->>'asset_id','')::uuid; v_changes := v_changes || 'asset_id';
  end if;
  if p_patch ? 'affected_service' and coalesce(p_patch->>'affected_service','') <> coalesce(v_ticket.affected_service,'') then
    v_ticket.affected_service := nullif(p_patch->>'affected_service',''); v_changes := v_changes || 'affected_service';
  end if;

  if array_length(v_changes, 1) is null then
    return public.ticket_json(v_ticket, true);
  end if;

  v_ticket.version := v_ticket.version + 1;
  v_ticket.updated_at := now();
  v_ticket.updated_by := v_user;

  update public.tickets set
    title = v_ticket.title, description = v_ticket.description, priority = v_ticket.priority,
    category_id = v_ticket.category_id, impact = v_ticket.impact, urgency = v_ticket.urgency,
    asset_id = v_ticket.asset_id, affected_service = v_ticket.affected_service,
    version = v_ticket.version, updated_at = now(), updated_by = v_user,
    sla_policy_id = case when 'priority' = any(v_changes) then coalesce(
      (select id from public.sla_policies where organisation_id = v_ticket.organisation_id and priority = v_ticket.priority and active limit 1),
      sla_policy_id) else sla_policy_id end
  where id = v_ticket.id
  returning * into v_ticket;

  foreach v_field in array v_changes loop
    execute format('select ($1).%I::text, ($2).%I::text', v_field, v_field)
      into v_value, v_old_value using v_ticket, v_old;
    perform public.ticket_history_add(v_ticket, 'FIELD_UPDATED', v_field || ':' || coalesce(v_old_value,''), v_field || ':' || coalesce(v_value,''),
      replace(v_field, '_', ' ') || ' updated', v_user);
  end loop;

  if v_ticket.requester_id <> v_user then
    perform public.create_notification(v_ticket.organisation_id, v_ticket.requester_id, 'TICKET_UPDATED',
      v_ticket.ticket_number || ' was updated',
      (select full_name from public.profiles where id = v_user) || ' updated ' || array_to_string(v_changes, ', ') || '.',
      '#/tickets/' || v_ticket.id::text);
  end if;

  perform public.write_audit('TICKET_UPDATED', v_ticket.organisation_id, 'ticket', v_ticket.id::text,
    jsonb_build_object('fields', to_jsonb(v_changes)), v_user);

  return public.ticket_json(v_ticket, true);
end $$;

-- ---------------------------------------------------------------------------
-- transition / assign / reopen
-- ---------------------------------------------------------------------------
create or replace function public.api_transition_ticket(
  p_id uuid, p_target text, p_reason text default '', p_resolution text default '', p_version integer default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_ticket public.tickets;
  v_from public.ticket_status;
  v_target public.ticket_status;
  v_sla public.sla_tracking;
  v_now timestamptz := now();
  v_paused integer;
  v_actor_staff boolean;
  v_org public.organisations;
  v_recipient uuid;
  v_escalation_level integer;
begin
  v_ticket := public.visible_ticket(p_id);
  if public.is_support_session() then
    perform public.raise_app_error('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
  end if;
  if p_version is not null and p_version <> v_ticket.version then
    perform public.raise_app_error('CONFLICT', 'This ticket changed since you loaded it. Refresh and try again.', 409);
  end if;

  v_from := v_ticket.status;
  v_target := upper(p_target)::public.ticket_status;

  if v_target is null or not (v_target::text = any (case v_from
      when 'NEW' then array['OPEN','ESCALATED','CANCELLED']
      when 'OPEN' then array['IN_PROGRESS','ESCALATED','CANCELLED']
      when 'IN_PROGRESS' then array['WAITING_FOR_EMPLOYEE','WAITING_FOR_THIRD_PARTY','RESOLVED','ESCALATED','CANCELLED']
      when 'WAITING_FOR_EMPLOYEE' then array['IN_PROGRESS','RESOLVED','CANCELLED']
      when 'WAITING_FOR_THIRD_PARTY' then array['IN_PROGRESS','RESOLVED','ESCALATED','CANCELLED']
      when 'ESCALATED' then array['IN_PROGRESS','OPEN','RESOLVED','CANCELLED']
      when 'RESOLVED' then array['CLOSED','IN_PROGRESS']
      when 'CLOSED' then array['IN_PROGRESS']
      else array[]::text[] end)) then
    perform public.raise_app_error('INVALID_TRANSITION', 'A ticket cannot move from ' || v_from::text || ' to ' || upper(p_target) || '.', 409);
  end if;
  if not (v_target::text = any (public.ticket_allowed_transitions(v_ticket))) then
    perform public.raise_app_error('FORBIDDEN', 'You cannot perform that status change.', 403);
  end if;

  if v_target::text in ('ESCALATED','CANCELLED','WAITING_FOR_EMPLOYEE','WAITING_FOR_THIRD_PARTY')
     and char_length(trim(coalesce(p_reason, ''))) < 3 then
    perform public.raise_app_error('VALIDATION', 'A short reason is required for this status change.', 400);
  end if;
  if v_target = 'RESOLVED' and char_length(trim(coalesce(p_resolution, ''))) < 5 then
    perform public.raise_app_error('VALIDATION', 'Add a resolution summary before resolving.', 400);
  end if;

  if v_from in ('RESOLVED','CLOSED') and v_target = 'IN_PROGRESS' then
    select * into v_org from public.organisations where id = v_ticket.organisation_id;
    if v_ticket.requester_id = v_user
       and coalesce(v_ticket.resolved_at, v_ticket.closed_at) < v_now - make_interval(days => coalesce((v_org.settings->>'reopen_window_days')::integer, 7)) then
      perform public.raise_app_error('REOPEN_WINDOW', 'The reopen window has passed. Please create a new ticket.', 409);
    end if;
  end if;

  select * into v_sla from public.sla_tracking where ticket_id = v_ticket.id;
  v_actor_staff := public.has_permission('TICKET_ADD_PUBLIC_COMMENT') and v_ticket.requester_id <> v_user;

  if v_sla.id is not null then
    if v_target::text in ('WAITING_FOR_EMPLOYEE','WAITING_FOR_THIRD_PARTY') and v_sla.paused_at is null then
      v_sla.paused_at := v_now;
    elsif v_sla.paused_at is not null and v_target::text not in ('WAITING_FOR_EMPLOYEE','WAITING_FOR_THIRD_PARTY') then
      v_paused := greatest(0, round(extract(epoch from (v_now - v_sla.paused_at)) / 60)::integer);
      v_sla.paused_minutes := coalesce(v_sla.paused_minutes, 0) + v_paused;
      v_sla.paused_at := null;
      v_sla.resolution_due_at := v_sla.resolution_due_at + make_interval(mins => v_paused);
      v_sla.warning_at := v_sla.warning_at + make_interval(mins => v_paused);
    end if;
    if v_sla.responded_at is null and v_actor_staff then
      v_sla.responded_at := v_now;
      v_ticket.first_response_at := v_now;
      if v_now > v_sla.response_due_at then v_sla.response_breached_at := v_now; end if;
    end if;
    if v_target = 'RESOLVED' then
      v_sla.resolved_at := v_now;
      v_sla.paused_at := null;
      if v_now > v_sla.resolution_due_at then v_sla.resolution_breached_at := v_now; end if;
    end if;
  end if;

  if v_from in ('RESOLVED','CLOSED') and v_target = 'IN_PROGRESS' then
    v_ticket.reopen_count := v_ticket.reopen_count + 1;
  end if;
  if v_target = 'RESOLVED' then
    v_ticket.resolved_at := v_now;
    v_ticket.resolution_summary := trim(p_resolution);
  elsif v_target = 'CLOSED' then
    v_ticket.closed_at := v_now;
  elsif v_target = 'CANCELLED' then
    v_ticket.cancellation_reason := trim(p_reason);
  elsif v_target = 'ESCALATED' then
    select coalesce(max(level), 0) + 1 into v_escalation_level from public.ticket_escalations where ticket_id = v_ticket.id;
    insert into public.ticket_escalations (organisation_id, ticket_id, level, reason, previous_owner_id, new_owner_id, escalation_team_id, due_at)
    values (v_ticket.organisation_id, v_ticket.id, v_escalation_level, trim(p_reason), v_ticket.assigned_agent_id, v_user, v_ticket.assigned_team_id, v_sla.resolution_due_at);
  end if;

  update public.tickets set
    status = v_target,
    first_response_at = v_ticket.first_response_at,
    resolved_at = v_ticket.resolved_at,
    resolution_summary = v_ticket.resolution_summary,
    closed_at = v_ticket.closed_at,
    cancellation_reason = v_ticket.cancellation_reason,
    reopen_count = v_ticket.reopen_count,
    version = version + 1,
    updated_at = now(),
    updated_by = v_user
  where id = v_ticket.id
  returning * into v_ticket;

  if v_sla.id is not null then
    update public.sla_tracking set
      paused_at = v_sla.paused_at,
      paused_minutes = v_sla.paused_minutes,
      resolution_due_at = v_sla.resolution_due_at,
      warning_at = v_sla.warning_at,
      responded_at = v_sla.responded_at,
      resolved_at = v_sla.resolved_at,
      response_breached_at = v_sla.response_breached_at,
      resolution_breached_at = v_sla.resolution_breached_at
    where id = v_sla.id;
  end if;

  perform public.ticket_history_add(v_ticket, 'STATUS_CHANGED', v_from::text, v_target::text,
    coalesce(nullif(trim(p_reason), ''), nullif(trim(p_resolution), ''), null), v_user);

  perform public.write_audit('TICKET_STATUS_CHANGED', v_ticket.organisation_id, 'ticket', v_ticket.id::text,
    jsonb_build_object('from', v_from, 'to', v_target, 'reason', coalesce(nullif(p_reason,''), nullif(p_resolution,''))), v_user);

  for v_recipient in
    select distinct u from unnest(array[v_ticket.requester_id, v_ticket.assigned_agent_id]) u
    where u is not null and u <> v_user
  loop
    perform public.create_notification(
      v_ticket.organisation_id, v_recipient,
      case v_target when 'RESOLVED' then 'TICKET_RESOLVED' when 'ESCALATED' then 'TICKET_ESCALATED' else 'TICKET_UPDATED' end,
      v_ticket.ticket_number || case v_target
        when 'RESOLVED' then ' was resolved' when 'CLOSED' then ' was closed'
        when 'ESCALATED' then ' was escalated' when 'CANCELLED' then ' was cancelled'
        when 'IN_PROGRESS' then ' is in progress' else ' is now ' || lower(replace(v_target::text, '_', ' ')) end,
      left(coalesce(nullif(trim(p_resolution), ''), nullif(trim(p_reason), ''), 'Status changed from ' || v_from::text || ' to ' || v_target::text), 180),
      '#/tickets/' || v_ticket.id::text
    );
  end loop;

  return public.ticket_json(v_ticket, true);
end $$;

create or replace function public.api_assign_ticket(
  p_id uuid, p_team_id uuid default null, p_agent_id uuid default null, p_reason text default '', p_version integer default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_ticket public.tickets;
  v_team public.teams;
  v_agent public.profiles;
  v_team_id uuid;
  v_changes text[] := '{}'::text[];
begin
  v_ticket := public.visible_ticket(p_id);
  if public.is_support_session() then
    perform public.raise_app_error('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
  end if;
  if not (public.has_permission('TICKET_ASSIGN') or public.has_permission('TICKET_REASSIGN')) then
    perform public.raise_app_error('FORBIDDEN', 'You cannot assign tickets.', 403);
  end if;
  if p_version is not null and p_version <> v_ticket.version then
    perform public.raise_app_error('CONFLICT', 'This ticket changed since you loaded it. Refresh and try again.', 409);
  end if;

  v_team_id := coalesce(p_team_id, v_ticket.assigned_team_id);
  select * into v_team from public.teams where id = v_team_id and organisation_id = v_ticket.organisation_id and active;
  if not found then
    perform public.raise_app_error('VALIDATION', 'Choose an active support team.', 400);
  end if;

  if p_agent_id is not null then
    if not exists (select 1 from public.team_members where team_id = v_team_id and user_id = p_agent_id and organisation_id = v_ticket.organisation_id) then
      perform public.raise_app_error('VALIDATION', 'The agent must belong to the selected support team.', 400);
    end if;
    select * into v_agent from public.profiles where id = p_agent_id;
    if v_agent.status <> 'ACTIVE' then
      perform public.raise_app_error('VALIDATION', 'The selected agent is inactive.', 400);
    end if;
  end if;

  if v_ticket.assigned_agent_id is not null
     and public.has_permission('TICKET_ASSIGN') and not public.has_permission('TICKET_REASSIGN')
     and v_ticket.assigned_agent_id is distinct from p_agent_id then
    perform public.raise_app_error('FORBIDDEN', 'Only a manager can reassign an already assigned ticket.', 403);
  end if;

  if v_ticket.assigned_team_id is distinct from v_team_id then
    perform public.ticket_history_add(v_ticket, 'ASSIGNED_TEAM', v_ticket.assigned_team_id::text, v_team_id::text,
      coalesce(nullif(p_reason,''), 'Routed to ' || v_team.name), v_user);
    v_ticket.assigned_team_id := v_team_id;
    v_changes := v_changes || ('team ' || v_team.name);
  end if;
  if v_ticket.assigned_agent_id is distinct from p_agent_id then
    perform public.ticket_history_add(v_ticket, 'ASSIGNED', v_ticket.assigned_agent_id::text, p_agent_id::text,
      coalesce(nullif(p_reason,''), case when p_agent_id is not null then 'Assigned to ' || v_agent.full_name else 'Returned to the team queue' end), v_user);
    v_ticket.assigned_agent_id := p_agent_id;
    v_changes := v_changes || case when p_agent_id is not null then 'agent ' || v_agent.full_name else 'unassigned' end;
  end if;

  if v_ticket.status = 'NEW' and p_agent_id is not null then
    perform public.ticket_history_add(v_ticket, 'STATUS_CHANGED', 'NEW', 'OPEN', 'Assignment accepted', v_user);
    v_ticket.status := 'OPEN';
  end if;

  update public.tickets set
    assigned_team_id = v_ticket.assigned_team_id,
    assigned_agent_id = v_ticket.assigned_agent_id,
    status = v_ticket.status,
    version = version + 1,
    updated_at = now(),
    updated_by = v_user
  where id = v_ticket.id
  returning * into v_ticket;

  if p_agent_id is not null and p_agent_id <> v_user then
    perform public.create_notification(v_ticket.organisation_id, p_agent_id, 'TICKET_ASSIGNED',
      'New assignment: ' || v_ticket.ticket_number,
      v_ticket.title || ' — ' || v_ticket.priority::text || ' priority.',
      '#/tickets/' || v_ticket.id::text);
  end if;
  if array_length(v_changes, 1) is not null then
    perform public.create_notification(v_ticket.organisation_id, v_ticket.requester_id, 'TICKET_UPDATED',
      v_ticket.ticket_number || ' assignment updated',
      case when p_agent_id is not null then v_agent.full_name || ' is now handling your ticket.' else 'Your ticket is back in the support queue.' end,
      '#/tickets/' || v_ticket.id::text);
  end if;

  perform public.write_audit(case when p_agent_id is not null then 'TICKET_ASSIGNED' else 'TICKET_UNASSIGNED' end,
    v_ticket.organisation_id, 'ticket', v_ticket.id::text,
    jsonb_build_object('team', v_team.name, 'agent', v_agent.full_name, 'changes', to_jsonb(v_changes)), v_user);

  return public.ticket_json(v_ticket, true);
end $$;

create or replace function public.api_reopen_ticket(p_id uuid, p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_ticket public.tickets;
begin
  v_ticket := public.visible_ticket(p_id);
  perform public.assert_permission('TICKET_REOPEN');
  if v_ticket.status not in ('RESOLVED','CLOSED') then
    perform public.raise_app_error('VALIDATION', 'Only resolved or closed tickets can be reopened.', 400);
  end if;
  if char_length(trim(coalesce(p_reason, ''))) < 5 then
    perform public.raise_app_error('VALIDATION', 'Tell the team why the issue is not resolved.', 400);
  end if;
  return public.api_transition_ticket(p_id, 'IN_PROGRESS', p_reason, '', v_ticket.version);
end $$;

-- ---------------------------------------------------------------------------
-- Comments and attachments
-- ---------------------------------------------------------------------------
create or replace function public.api_add_comment(
  p_id uuid, p_body text, p_visibility text default 'PUBLIC', p_version integer default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_ticket public.tickets;
  v_text text := trim(coalesce(p_body, ''));
  v_visibility public.comment_visibility;
  v_comment public.ticket_comments;
  v_sla public.sla_tracking;
  v_recipient uuid;
begin
  v_ticket := public.visible_ticket(p_id);
  if public.is_support_session() then
    perform public.raise_app_error('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
  end if;
  if char_length(v_text) < 2 then
    perform public.raise_app_error('VALIDATION', 'Write a comment before sending.', 400);
  end if;
  if char_length(v_text) > 6000 then
    perform public.raise_app_error('VALIDATION', 'Comments are limited to 6,000 characters.', 400);
  end if;
  v_visibility := case when p_visibility = 'INTERNAL' then 'INTERNAL'::public.comment_visibility else 'PUBLIC'::public.comment_visibility end;
  if v_visibility = 'INTERNAL' then
    perform public.assert_permission('TICKET_ADD_INTERNAL_NOTE');
  elsif v_ticket.requester_id <> v_user then
    perform public.assert_permission('TICKET_ADD_PUBLIC_COMMENT');
  end if;
  if p_version is not null and p_version <> v_ticket.version then
    perform public.raise_app_error('CONFLICT', 'This ticket changed since you loaded it. Refresh and try again.', 409);
  end if;

  insert into public.ticket_comments (organisation_id, ticket_id, author_id, visibility, body)
  values (v_ticket.organisation_id, v_ticket.id, v_user, v_visibility, v_text)
  returning * into v_comment;

  select * into v_sla from public.sla_tracking where ticket_id = v_ticket.id;
  if v_visibility = 'PUBLIC' and v_ticket.requester_id <> v_user and v_sla.id is not null and v_sla.responded_at is null then
    update public.sla_tracking set responded_at = now(),
      response_breached_at = case when now() > response_due_at then now() else response_breached_at end
    where id = v_sla.id;
    update public.tickets set first_response_at = now() where id = v_ticket.id;
  end if;

  update public.tickets set version = version + 1, updated_at = now(), updated_by = v_user where id = v_ticket.id;

  perform public.ticket_history_add(v_ticket,
    case when v_visibility = 'INTERNAL' then 'INTERNAL_NOTE_CREATED' else 'COMMENT_ADDED' end,
    null, null,
    case when v_visibility = 'INTERNAL' then 'Internal note added' else 'Public reply added' end, v_user);

  for v_recipient in
    select distinct u from unnest(array[
      v_ticket.requester_id, v_ticket.assigned_agent_id,
      case when v_visibility = 'INTERNAL' then (
        select tm.user_id from public.team_members tm
        where tm.team_id = v_ticket.assigned_team_id and tm.is_leader limit 1) end
    ]) u where u is not null and u <> v_user
  loop
    perform public.create_notification(v_ticket.organisation_id, v_recipient,
      case when v_visibility = 'INTERNAL' then 'TICKET_INTERNAL_NOTE' else 'TICKET_REPLIED' end,
      (select full_name from public.profiles where id = v_user) || ' replied on ' || v_ticket.ticket_number,
      left(v_text, 180), '#/tickets/' || v_ticket.id::text);
  end loop;

  perform public.write_audit(case when v_visibility = 'INTERNAL' then 'INTERNAL_NOTE_CREATED' else 'COMMENT_ADDED' end,
    v_ticket.organisation_id, 'ticket', v_ticket.id::text, jsonb_build_object('visibility', v_visibility), v_user);

  return to_jsonb(v_comment) || jsonb_build_object('author', public.profile_json(v_user));
end $$;

create or replace function public.api_register_attachment(
  p_ticket_id uuid, p_object_key text, p_file_name text, p_mime_type text, p_size_bytes bigint
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_ticket public.tickets;
  v_attachment public.ticket_attachments;
  v_count integer;
begin
  v_ticket := public.visible_ticket(p_ticket_id);
  if public.is_support_session() then
    perform public.raise_app_error('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
  end if;
  if coalesce(p_object_key, '') not like v_ticket.organisation_id::text || '/%' then
    perform public.raise_app_error('VALIDATION', 'The attachment path is invalid.', 400);
  end if;
  if coalesce(p_size_bytes, 0) > 5242880 then
    perform public.raise_app_error('VALIDATION', 'Attachments must be 5 MB or smaller.', 400);
  end if;
  select count(*) into v_count from public.ticket_attachments where ticket_id = p_ticket_id and deleted_at is null;
  if v_count >= 8 then
    perform public.raise_app_error('VALIDATION', 'A ticket can have at most 8 attachments.', 400);
  end if;

  insert into public.ticket_attachments (organisation_id, ticket_id, uploaded_by, object_key, file_name, mime_type, size_bytes)
  values (v_ticket.organisation_id, v_ticket.id, v_user, p_object_key, coalesce(nullif(p_file_name,''), 'attachment'),
    coalesce(nullif(p_mime_type,''), 'application/octet-stream'), coalesce(p_size_bytes, 0))
  returning * into v_attachment;

  perform public.ticket_history_add(v_ticket, 'ATTACHMENT_ADDED', null, v_attachment.file_name, 'Attachment uploaded', v_user);
  perform public.write_audit('ATTACHMENT_UPLOADED', v_ticket.organisation_id, 'ticket', v_ticket.id::text,
    jsonb_build_object('file', v_attachment.file_name), v_user);

  return to_jsonb(v_attachment) || jsonb_build_object('uploaded_by_profile', public.profile_json(v_user));
end $$;

create or replace function public.api_delete_attachment(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_attachment public.ticket_attachments;
begin
  select * into v_attachment from public.ticket_attachments where id = p_id and deleted_at is null;
  if not found then
    perform public.raise_app_error('NOT_FOUND', 'Attachment not found.', 404);
  end if;
  perform public.visible_ticket(v_attachment.ticket_id);
  if public.is_support_session() then
    perform public.raise_app_error('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
  end if;
  if v_attachment.uploaded_by <> v_user and not public.has_permission('TICKET_VIEW_ORG') then
    perform public.raise_app_error('FORBIDDEN', 'You cannot delete this attachment.', 403);
  end if;
  update public.ticket_attachments set deleted_at = now() where id = p_id;
  perform public.write_audit('ATTACHMENT_DELETED', v_attachment.organisation_id, 'ticket', v_attachment.ticket_id::text,
    jsonb_build_object('file', v_attachment.file_name), v_user);
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- Agent suggestion
-- ---------------------------------------------------------------------------
create or replace function public.api_suggest_agent(
  p_ticket_id uuid default null, p_team_id uuid default null, p_category_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_team uuid := p_team_id;
  v_category uuid := p_category_id;
  v_ticket public.tickets;
  v_keywords text[] := '{}'::text[];
  v_category_name text;
begin
  if v_org is null then return '[]'::jsonb; end if;
  if p_ticket_id is not null then
    v_ticket := public.visible_ticket(p_ticket_id);
    v_team := v_ticket.assigned_team_id;
    v_category := v_ticket.category_id;
  end if;
  if v_team is null and v_category is not null then
    select default_team_id, name into v_team, v_category_name from public.ticket_categories where id = v_category;
  end if;
  if v_category_name is null and v_category is not null then
    select name into v_category_name from public.ticket_categories where id = v_category;
  end if;
  if v_category_name is not null then
    v_keywords := array(select w from regexp_split_to_table(lower(v_category_name), '[^a-z]+') w where char_length(w) > 2);
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'user', public.profile_json(c.user_id),
      'user_id', c.user_id,
      'team_id', c.team_id,
      'score', c.score,
      'reasons', c.reasons,
      'open_tickets', c.open_tickets,
      'availability_status', c.availability,
      'capacity', c.capacity
    ) order by c.score desc), '[]'::jsonb)
    from (
      select
        tm.user_id, tm.team_id, tm.availability_status as availability, tm.capacity,
        coalesce(open_count.n, 0) as open_tickets,
        (
          case when tm.team_id = v_team then 35 else 0 end
          + least(24, coalesce(skill_hits.hits, 0) * 12)
          + case tm.availability_status when 'AVAILABLE' then 18 when 'BUSY' then 6 else 0 end
          + least(15, greatest(0, tm.capacity - coalesce(open_count.n, 0)) * 2)
          + case when tm.is_leader then 3 else 0 end
        ) as score,
        jsonb_build_array(
          case when tm.team_id = v_team then 'team match' end,
          case when coalesce(skill_hits.hits,0) > 0 then 'skills' end,
          case when tm.availability_status = 'AVAILABLE' then 'available' end,
          greatest(0, tm.capacity - coalesce(open_count.n, 0))::text || ' slots free'
        ) as reasons
      from public.team_members tm
      join public.profiles p on p.id = tm.user_id and p.status = 'ACTIVE'
      left join lateral (
        select count(*) as n from public.tickets t
        where t.assigned_agent_id = tm.user_id
          and t.status not in ('RESOLVED','CLOSED','CANCELLED') and t.deleted_at is null
      ) open_count on true
      left join lateral (
        select count(*) as hits from unnest(tm.skills) s
        where exists (select 1 from unnest(v_keywords) k where lower(s) like '%' || k || '%' or k like '%' || lower(s) || '%')
      ) skill_hits on true
      where tm.organisation_id = v_org
        and (v_team is null or tm.team_id = v_team)
    ) c
    limit 5
  );
end $$;

-- ---------------------------------------------------------------------------
-- Export
-- ---------------------------------------------------------------------------
create or replace function public.csv_quote(p_value text)
returns text language sql immutable as $$
  select case
    when p_value is null then ''
    when p_value ~ '[",\n\r]' then '"' || replace(p_value, '"', '""') || '"'
    else p_value end;
$$;

create or replace function public.api_export_tickets(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid := public.active_org_id();
  v_include_internal boolean;
  v_lines text[] := array['Ticket,Type,Title,Status,Priority,Requester,Team,Agent,Category,SLA state,Created (UTC),Resolved (UTC)'];
  v_row record;
begin
  perform public.assert_permission('REPORT_VIEW');
  if public.is_support_session() then
    perform public.raise_app_error('READ_ONLY_SUPPORT', 'Exports are disabled during support access sessions.', 403);
  end if;
  if v_org is null then
    perform public.raise_app_error('ORG_REQUIRED', 'Select an organisation workspace first.', 400);
  end if;
  v_include_internal := public.has_permission('TICKET_ADD_INTERNAL_NOTE');

  for v_row in
    select t.*, public.ticket_json(t, v_include_internal) as j
    from public.tickets t
    where t.organisation_id = v_org and t.deleted_at is null and public.ticket_is_visible(t)
    order by t.created_at desc
  loop
    v_lines := v_lines || (
      select string_agg(public.csv_quote(v), ',')
      from unnest(array[
        v_row.ticket_number, v_row.type::text, v_row.title, v_row.status::text, v_row.priority::text,
        v_row.j#>>'{requester,full_name}', coalesce(v_row.j->>'team_name',''), coalesce(v_row.j->>'assigned_agent_name',''),
        coalesce(v_row.j->>'category_name',''), coalesce(v_row.j#>>'{sla_state,state}',''),
        to_char(v_row.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        coalesce(to_char(v_row.resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '')
      ]) v
    );
  end loop;

  perform public.write_audit('TICKETS_EXPORTED', v_org, 'ticket', null,
    jsonb_build_object('format', coalesce(p_payload->>'format','csv'), 'rows', greatest(0, array_length(v_lines,1) - 1)), v_user);
  return jsonb_build_object('csv', array_to_string(v_lines, E'\r\n'));
end $$;
