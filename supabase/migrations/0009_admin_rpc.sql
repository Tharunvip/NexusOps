-- ============================================================================
-- NexusOps 0009 — tenant administration RPCs
-- ============================================================================
-- Approvals, assets, knowledge, notifications, audit, users, departments,
-- teams, categories, SLA configuration, organisation settings and workflow
-- rules. Every function derives the tenant and role from the server-side
-- workspace context; the browser never supplies them.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Pagination helper (returns the same envelope as the demo adapter)
-- ---------------------------------------------------------------------------
create or replace function public.paginate_json(p_rows jsonb, p_page integer default 1, p_size integer default 20)
returns jsonb language plpgsql immutable as $$
declare
  v_total integer := coalesce(jsonb_array_length(coalesce(p_rows, '[]'::jsonb)), 0);
  v_size integer := greatest(1, coalesce(p_size, 20));
  v_pages integer := greatest(1, ceil(v_total::numeric / v_size)::integer);
  v_page integer := least(greatest(1, coalesce(p_page, 1)), v_pages);
  v_items jsonb;
begin
  select coalesce(jsonb_agg(e), '[]'::jsonb) into v_items
  from (
    select e from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) e
    offset (v_page - 1) * v_size
    limit v_size
  ) s;
  return jsonb_build_object(
    'items', v_items, 'total', v_total, 'page', v_page, 'pages', v_pages, 'pageSize', v_size
  );
end $$;

-- ---------------------------------------------------------------------------
-- Approvals
-- ---------------------------------------------------------------------------
create or replace function public.approval_json(p_step public.approval_steps)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_request public.service_requests;
  v_ticket public.tickets;
  v_prior boolean;
  v_steps jsonb;
begin
  select * into v_request from public.service_requests where id = p_step.request_id;
  if v_request.id is not null then
    select * into v_ticket from public.tickets where id = v_request.ticket_id;
  end if;

  select exists (
    select 1 from public.approval_steps s
    where s.request_id = p_step.request_id
      and s.step_order < p_step.step_order
      and s.decision <> 'APPROVED'
  ) into v_prior;

  select coalesce(jsonb_agg(to_jsonb(s) || jsonb_build_object(
      'approver', case when s.approver_user_id is not null then public.profile_json(s.approver_user_id) end
    ) order by s.step_order), '[]'::jsonb)
  into v_steps
  from public.approval_steps s where s.request_id = p_step.request_id;

  return to_jsonb(p_step) || jsonb_build_object(
    'approver', case when p_step.approver_user_id is not null then public.profile_json(p_step.approver_user_id) end,
    'request', case when v_request.id is not null then to_jsonb(v_request) end,
    'ticket', case when v_ticket.id is not null then public.ticket_json(v_ticket, false) end,
    'requester', case when v_ticket.id is not null then public.profile_json(v_ticket.requester_id) end,
    'steps', v_steps,
    'can_decide', (
      p_step.decision = 'PENDING'
      and p_step.approver_user_id = auth.uid()
      and public.has_permission('APPROVAL_DECIDE')
      and not public.is_support_session()
      and not v_prior
    ),
    'is_current', p_step.decision = 'PENDING' and not v_prior
  );
end $$;

create or replace function public.api_list_approvals(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_user uuid := auth.uid();
  v_scope text := coalesce(p_payload->>'scope', 'mine');
  v_status text := coalesce(p_payload->>'status', 'ALL');
  v_rows jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  perform public.assert_permission('APPROVAL_VIEW');
  if v_org is null then
    return public.paginate_json('[]'::jsonb, 1, 20) || jsonb_build_object(
      'counts', jsonb_build_object('pending', 0, 'approved', 0, 'rejected', 0, 'can_decide', 0));
  end if;

  select coalesce(jsonb_agg(x.e order by (x.e->>'created_at')::timestamptz desc), '[]'::jsonb)
  into v_rows
  from (
    select public.approval_json(s) as e
    from public.approval_steps s
    join public.service_requests sr on sr.id = s.request_id
    join public.tickets t on t.id = sr.ticket_id
    where s.organisation_id = v_org
      and (
        (v_scope = 'all' and public.has_permission('APPROVAL_VIEW'))
        or (public.has_permission('APPROVAL_DECIDE') and s.approver_user_id = v_user)
        or (not public.has_permission('APPROVAL_DECIDE') and t.requester_id = v_user)
      )
      and (v_status = 'ALL' or s.decision::text = v_status)
  ) x;

  v_result := public.paginate_json(
    v_rows,
    coalesce((p_payload->>'page')::integer, 1),
    coalesce((p_payload->>'pageSize')::integer, 20)
  );

  return v_result || jsonb_build_object(
    'counts', jsonb_build_object(
      'pending', (select count(*) from jsonb_array_elements(v_rows) e where e->>'decision' = 'PENDING'),
      'approved', (select count(*) from jsonb_array_elements(v_rows) e where e->>'decision' = 'APPROVED'),
      'rejected', (select count(*) from jsonb_array_elements(v_rows) e where e->>'decision' = 'REJECTED'),
      'can_decide', (select count(*) from jsonb_array_elements(v_rows) e where (e->>'can_decide')::boolean)
    )
  );
end $$;

create or replace function public.api_decide_approval(
  p_step_id uuid, p_decision text, p_comment text default ''
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_step public.approval_steps;
  v_request public.service_requests;
  v_ticket public.tickets;
  v_next uuid;
  v_prior boolean;
  v_text text := trim(coalesce(p_comment, ''));
begin
  perform public.assert_permission('APPROVAL_DECIDE');
  v_org := public.assert_write();
  if upper(coalesce(p_decision, '')) not in ('APPROVED', 'REJECTED') then
    perform public.raise_app_error('VALIDATION', 'Choose approve or reject.', 400);
  end if;
  if upper(p_decision) = 'REJECTED' and char_length(v_text) < 5 then
    perform public.raise_app_error('VALIDATION', 'Add a short reason when rejecting a request.', 400);
  end if;

  select * into v_step from public.approval_steps where id = p_step_id and organisation_id = v_org for update;
  if v_step.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Approval step not found.', 404);
  end if;
  if v_step.approver_user_id is distinct from v_user then
    perform public.raise_app_error('FORBIDDEN', 'This approval is assigned to another approver.', 403);
  end if;
  if v_step.decision <> 'PENDING' then
    perform public.raise_app_error('CONFLICT', 'This approval has already been decided.', 409);
  end if;

  select exists (
    select 1 from public.approval_steps s
    where s.request_id = v_step.request_id
      and s.step_order < v_step.step_order
      and s.decision <> 'APPROVED'
  ) into v_prior;
  if v_prior then
    perform public.raise_app_error('CONFLICT', 'An earlier approval step must be completed first.', 409);
  end if;

  select * into v_request from public.service_requests where id = v_step.request_id;
  if v_request.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Linked service request was not found.', 404);
  end if;
  select * into v_ticket from public.tickets where id = v_request.ticket_id;

  update public.approval_steps
  set decision = upper(p_decision)::public.approval_decision,
      decided_by = v_user,
      decided_at = now(),
      comment = nullif(v_text, '')
  where id = v_step.id;

  if upper(p_decision) = 'REJECTED' then
    update public.service_requests set fulfilment_status = 'REJECTED' where id = v_request.id;
    update public.approval_steps
    set decision = 'SKIPPED'
    where request_id = v_request.id and step_order > v_step.step_order and decision = 'PENDING';
    perform public.create_notification(v_org, v_ticket.requester_id, 'REQUEST_REJECTED',
      'Request rejected: ' || v_ticket.ticket_number,
      trim((select full_name from public.profiles where id = v_user) || ' rejected this request. ' || v_text),
      '#/tickets/' || v_ticket.id::text);
  else
    select s.approver_user_id into v_next
    from public.approval_steps s
    where s.request_id = v_request.id and s.step_order > v_step.step_order and s.decision = 'PENDING'
    order by s.step_order limit 1;

    if v_next is not null then
      perform public.create_notification(v_org, v_next, 'APPROVAL_REQUIRED',
        'Approval required: ' || v_ticket.ticket_number,
        (select full_name from public.profiles where id = v_user) || ' approved the previous step. Your decision is now required.',
        '#/approvals');
    else
      update public.service_requests set fulfilment_status = 'IN_FULFILMENT' where id = v_request.id;
      perform public.create_notification(v_org, v_ticket.requester_id, 'REQUEST_APPROVED',
        'Request approved: ' || v_ticket.ticket_number,
        'All approvals are complete. The support team will now fulfil your request.',
        '#/tickets/' || v_ticket.id::text);
    end if;
  end if;

  perform public.ticket_history_add(v_ticket,
    case when upper(p_decision) = 'APPROVED' then 'APPROVAL_APPROVED' else 'APPROVAL_REJECTED' end,
    null, upper(p_decision),
    coalesce(nullif(v_text, ''), v_step.approver_label || ' ' || lower(p_decision)), v_user);

  perform public.write_audit(
    case when upper(p_decision) = 'APPROVED' then 'APPROVAL_APPROVED' else 'APPROVAL_REJECTED' end,
    v_org, 'approval_step', v_step.id::text,
    jsonb_build_object('request_id', v_request.id, 'ticket_id', v_ticket.id, 'comment', nullif(v_text, '')),
    v_user);

  return jsonb_build_object(
    'ok', true,
    'request', (select to_jsonb(r) from public.service_requests r where r.id = v_request.id),
    'ticket', v_ticket.id
  );
end $$;

-- ---------------------------------------------------------------------------
-- Assets
-- ---------------------------------------------------------------------------
create or replace function public.api_list_assets(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid := public.active_org_id();
  v_can_manage boolean;
  v_rows jsonb := '[]'::jsonb;
  v_counts jsonb := '{}'::jsonb;
begin
  perform public.assert_permission('ASSET_VIEW');
  if v_org is null then
    return public.paginate_json('[]'::jsonb, 1, 20) || jsonb_build_object('can_manage', false,
      'counts', jsonb_build_object('total', 0, 'assigned', 0, 'repair', 0, 'available', 0, 'warranty_expiring', 0));
  end if;
  v_can_manage := public.has_permission('ASSET_MANAGE') and not public.is_support_session();

  with scoped as (
    select a.*
    from public.assets a
    where a.organisation_id = v_org
      and (v_can_manage or public.has_permission('TICKET_VIEW_ORG') or a.assigned_user_id = v_user)
      and (coalesce(p_payload->>'q', '') = '' or (
        lower(a.name) like '%' || lower(p_payload->>'q') || '%'
        or lower(a.asset_tag) like '%' || lower(p_payload->>'q') || '%'
        or lower(a.serial_number) like '%' || lower(p_payload->>'q') || '%'
        or lower(a.model) like '%' || lower(p_payload->>'q') || '%'))
      and (coalesce(nullif(p_payload->>'status', ''), 'ALL') = 'ALL' or a.status::text = p_payload->>'status')
      and (coalesce(nullif(p_payload->>'type', ''), 'ALL') = 'ALL' or a.type = p_payload->>'type')
      and (coalesce(p_payload->>'assignedTo', '') = '' or a.assigned_user_id = (p_payload->>'assignedTo')::uuid)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'organisation_id', s.organisation_id, 'asset_tag', s.asset_tag, 'name', s.name,
      'type', s.type, 'status', s.status, 'assigned_user_id', s.assigned_user_id,
      'department_id', s.department_id, 'serial_number', s.serial_number, 'model', s.model,
      'manufacturer', s.manufacturer, 'purchase_date', s.purchase_date, 'warranty_until', s.warranty_until,
      'location', s.location, 'notes', s.notes, 'created_at', s.created_at,
      'assigned_user', case when s.assigned_user_id is not null then public.profile_json(s.assigned_user_id) end,
      'department', (select to_jsonb(d) from public.departments d where d.id = s.department_id),
      'open_tickets', (select count(*) from public.tickets t where t.asset_id = s.id
        and t.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and t.deleted_at is null)
    ) order by s.created_at desc), '[]'::jsonb)
  into v_rows
  from scoped s;

  select jsonb_build_object(
    'total', (select count(*) from jsonb_array_elements(v_rows)),
    'assigned', (select count(*) from jsonb_array_elements(v_rows) e where e->>'status' = 'ASSIGNED'),
    'repair', (select count(*) from jsonb_array_elements(v_rows) e where e->>'status' = 'REPAIR'),
    'available', (select count(*) from jsonb_array_elements(v_rows) e where e->>'status' = 'AVAILABLE'),
    'warranty_expiring', (
      select count(*) from jsonb_array_elements(v_rows) e
      where nullif(e->>'warranty_until', '') is not null
        and (e->>'warranty_until')::timestamptz < now() + interval '90 days'
        and (e->>'warranty_until')::timestamptz > now())
  ) into v_counts;

  return public.paginate_json(
    v_rows,
    coalesce((p_payload->>'page')::integer, 1),
    coalesce((p_payload->>'pageSize')::integer, 20)
  ) || jsonb_build_object('can_manage', v_can_manage, 'counts', v_counts);
end $$;

create or replace function public.api_save_asset(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_id uuid := nullif(p_payload->>'id', '')::uuid;
  v_name text := trim(coalesce(p_payload->>'name', ''));
  v_tag text := upper(trim(coalesce(p_payload->>'asset_tag', '')));
  v_asset public.assets;
begin
  perform public.assert_permission('ASSET_MANAGE');
  v_org := public.assert_write();
  if char_length(v_name) < 2 then
    perform public.raise_app_error('VALIDATION', 'Enter an asset name.', 400);
  end if;
  if v_tag = '' then
    perform public.raise_app_error('VALIDATION', 'Enter a unique asset tag.', 400);
  end if;
  if exists (
    select 1 from public.assets a
    where a.organisation_id = v_org and lower(a.asset_tag) = lower(v_tag) and a.id is distinct from v_id
  ) then
    perform public.raise_app_error('DUPLICATE_ASSET_TAG', 'That asset tag is already in use.', 409);
  end if;
  if nullif(p_payload->>'assigned_user_id', '') is not null and not exists (
    select 1 from public.memberships m
    where m.user_id = (p_payload->>'assigned_user_id')::uuid and m.organisation_id = v_org
  ) then
    perform public.raise_app_error('VALIDATION', 'The selected user is not a member of this organisation.', 400);
  end if;
  if nullif(p_payload->>'department_id', '') is not null and not exists (
    select 1 from public.departments d
    where d.id = (p_payload->>'department_id')::uuid and d.organisation_id = v_org
  ) then
    perform public.raise_app_error('VALIDATION', 'Choose a department in this organisation.', 400);
  end if;

  if v_id is not null then
    update public.assets set
      name = v_name,
      asset_tag = v_tag,
      serial_number = trim(coalesce(p_payload->>'serial_number', '')),
      type = upper(coalesce(nullif(p_payload->>'type', ''), 'LAPTOP')),
      model = trim(coalesce(p_payload->>'model', '')),
      status = upper(coalesce(nullif(p_payload->>'status', ''), 'AVAILABLE'))::public.asset_status,
      assigned_user_id = nullif(p_payload->>'assigned_user_id', '')::uuid,
      department_id = nullif(p_payload->>'department_id', '')::uuid,
      purchase_date = nullif(p_payload->>'purchase_date', '')::date,
      warranty_until = nullif(p_payload->>'warranty_until', '')::date,
      notes = trim(coalesce(p_payload->>'notes', '')),
      updated_at = now()
    where id = v_id and organisation_id = v_org
    returning * into v_asset;
    if v_asset.id is null then
      perform public.raise_app_error('NOT_FOUND', 'Asset not found.', 404);
    end if;
    perform public.write_audit('ASSET_UPDATED', v_org, 'asset', v_asset.id::text,
      jsonb_build_object('asset_tag', v_asset.asset_tag), v_user);
  else
    insert into public.assets (
      organisation_id, name, asset_tag, serial_number, type, model, status,
      assigned_user_id, department_id, purchase_date, warranty_until, notes
    ) values (
      v_org, v_name, v_tag, trim(coalesce(p_payload->>'serial_number', '')),
      upper(coalesce(nullif(p_payload->>'type', ''), 'LAPTOP')),
      trim(coalesce(p_payload->>'model', '')),
      upper(coalesce(nullif(p_payload->>'status', ''), 'AVAILABLE'))::public.asset_status,
      nullif(p_payload->>'assigned_user_id', '')::uuid,
      nullif(p_payload->>'department_id', '')::uuid,
      nullif(p_payload->>'purchase_date', '')::date,
      nullif(p_payload->>'warranty_until', '')::date,
      trim(coalesce(p_payload->>'notes', ''))
    ) returning * into v_asset;
    perform public.write_audit('ASSET_CREATED', v_org, 'asset', v_asset.id::text,
      jsonb_build_object('asset_tag', v_asset.asset_tag), v_user);
  end if;

  if v_asset.assigned_user_id is not null then
    perform public.create_notification(v_org, v_asset.assigned_user_id, 'ASSET_ASSIGNED',
      'Asset assigned: ' || v_asset.asset_tag,
      v_asset.name || ' is now assigned to you.', '#/assets');
  end if;
  return to_jsonb(v_asset);
end $$;

create or replace function public.api_retire_asset(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_asset public.assets;
begin
  perform public.assert_permission('ASSET_MANAGE');
  v_org := public.assert_write();
  select * into v_asset from public.assets where id = p_id and organisation_id = v_org for update;
  if v_asset.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Asset not found.', 404);
  end if;
  if exists (
    select 1 from public.tickets t where t.asset_id = p_id
      and t.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and t.deleted_at is null
  ) then
    perform public.raise_app_error('ASSET_IN_USE', 'Close or unlink the open tickets linked to this asset first.', 409);
  end if;
  update public.assets
  set status = 'RETIRED', assigned_user_id = null, retired_at = now(), updated_at = now()
  where id = p_id returning * into v_asset;

  perform public.write_audit('ASSET_RETIRED', v_org, 'asset', v_asset.id::text,
    jsonb_build_object('asset_tag', v_asset.asset_tag), v_user);
  return to_jsonb(v_asset);
end $$;

-- ---------------------------------------------------------------------------
-- Knowledge base
-- ---------------------------------------------------------------------------
create or replace function public.api_list_articles(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid := public.active_org_id();
  v_manage boolean;
  v_rows jsonb := '[]'::jsonb;
  v_categories jsonb := '[]'::jsonb;
begin
  perform public.assert_permission('KB_VIEW');
  if v_org is null then
    return public.paginate_json('[]'::jsonb, 1, 12) || jsonb_build_object('categories', '[]'::jsonb, 'can_manage', false);
  end if;
  v_manage := public.has_permission('KB_MANAGE') and not public.is_support_session();

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'organisation_id', a.organisation_id, 'title', a.title, 'summary', a.summary,
      'body', a.body, 'category', a.category, 'status', a.status, 'visibility', a.visibility,
      'author_id', a.author_id, 'helpful_count', a.helpful_count, 'not_helpful_count', a.not_helpful_count,
      'created_at', a.created_at, 'updated_at', a.updated_at, 'published_at', a.published_at,
      'author', public.profile_json(a.author_id)
    ) order by a.updated_at desc), '[]'::jsonb)
  into v_rows
  from public.knowledge_articles a
  where a.organisation_id = v_org
    and a.deleted_at is null
    and (v_manage or (a.status = 'PUBLISHED' and a.visibility = 'ALL'))
    and (coalesce(p_payload->>'q', '') = '' or (
      lower(a.title) like '%' || lower(p_payload->>'q') || '%'
      or lower(a.summary) like '%' || lower(p_payload->>'q') || '%'
      or lower(a.body) like '%' || lower(p_payload->>'q') || '%'
      or lower(a.category) like '%' || lower(p_payload->>'q') || '%'))
    and (coalesce(nullif(p_payload->>'category', ''), 'ALL') = 'ALL' or a.category = p_payload->>'category')
    and (coalesce(nullif(p_payload->>'status', ''), 'ALL') = 'ALL' or a.status::text = p_payload->>'status')
    and (not coalesce((p_payload->>'mine')::boolean, false) or a.author_id = v_user);

  select coalesce(jsonb_agg(category), '[]'::jsonb) into v_categories
  from (
    select distinct a.category
    from public.knowledge_articles a
    where a.organisation_id = v_org and a.deleted_at is null
      and (v_manage or a.status = 'PUBLISHED')
  ) c;

  return public.paginate_json(
    v_rows,
    coalesce((p_payload->>'page')::integer, 1),
    coalesce((p_payload->>'pageSize')::integer, 12)
  ) || jsonb_build_object('categories', v_categories, 'can_manage', v_manage);
end $$;

create or replace function public.api_get_article(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_article public.knowledge_articles;
  v_manage boolean;
  v_related jsonb;
begin
  perform public.assert_permission('KB_VIEW');
  select * into v_article from public.knowledge_articles
  where id = p_id and organisation_id = v_org and deleted_at is null;
  if v_article.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Article not found.', 404);
  end if;
  v_manage := public.has_permission('KB_MANAGE');
  if not v_manage and (v_article.status <> 'PUBLISHED' or v_article.visibility = 'STAFF') then
    perform public.raise_app_error('FORBIDDEN', 'This article is not published.', 403);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title, 'summary', a.summary) order by a.updated_at desc), '[]'::jsonb)
  into v_related
  from (
    select * from public.knowledge_articles
    where organisation_id = v_org and id <> p_id and status = 'PUBLISHED'
      and visibility = 'ALL' and deleted_at is null and category = v_article.category
    order by updated_at desc limit 4
  ) a;

  return jsonb_build_object(
    'article', to_jsonb(v_article) || jsonb_build_object('author', public.profile_json(v_article.author_id)),
    'related', v_related,
    'can_manage', v_manage
  );
end $$;

create or replace function public.api_save_article(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_id uuid := nullif(p_payload->>'id', '')::uuid;
  v_title text := trim(coalesce(p_payload->>'title', ''));
  v_body text := trim(coalesce(p_payload->>'body', ''));
  v_summary text := trim(coalesce(p_payload->>'summary', ''));
  v_status text := upper(coalesce(nullif(p_payload->>'status', ''), 'DRAFT'));
  v_visibility text := case when p_payload->>'visibility' = 'STAFF' then 'STAFF' else 'ALL' end;
  v_article public.knowledge_articles;
begin
  perform public.assert_permission('KB_MANAGE');
  v_org := public.assert_write();
  if char_length(v_title) < 6 then
    perform public.raise_app_error('VALIDATION', 'Give the article a title of at least 6 characters.', 400);
  end if;
  if char_length(v_body) < 40 then
    perform public.raise_app_error('VALIDATION', 'Add at least 40 characters of guidance.', 400);
  end if;
  if v_status not in ('DRAFT', 'PUBLISHED', 'ARCHIVED') then v_status := 'DRAFT'; end if;
  if v_summary = '' then v_summary := left(v_body, 130) || '…'; end if;

  if v_id is not null then
    update public.knowledge_articles set
      title = v_title, summary = v_summary, category = coalesce(nullif(trim(p_payload->>'category'), ''), 'General'),
      body = v_body, visibility = v_visibility::public.article_visibility,
      status = v_status::public.article_status,
      published_at = case when v_status = 'PUBLISHED' then coalesce(published_at, now()) else published_at end,
      updated_at = now()
    where id = v_id and organisation_id = v_org
    returning * into v_article;
    if v_article.id is null then
      perform public.raise_app_error('NOT_FOUND', 'Article not found.', 404);
    end if;
    perform public.write_audit('KB_ARTICLE_UPDATED', v_org, 'knowledge_article', v_article.id::text,
      jsonb_build_object('title', v_title), v_user);
  else
    insert into public.knowledge_articles (
      organisation_id, title, summary, category, body, visibility, status, author_id, published_at
    ) values (
      v_org, v_title, v_summary, coalesce(nullif(trim(p_payload->>'category'), ''), 'General'),
      v_body, v_visibility::public.article_visibility, v_status::public.article_status, v_user,
      case when v_status = 'PUBLISHED' then now() end
    ) returning * into v_article;
    perform public.write_audit('KB_ARTICLE_CREATED', v_org, 'knowledge_article', v_article.id::text,
      jsonb_build_object('title', v_title), v_user);
  end if;
  return to_jsonb(v_article);
end $$;

create or replace function public.api_delete_article(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_article public.knowledge_articles;
begin
  perform public.assert_permission('KB_MANAGE');
  v_org := public.assert_write();
  select * into v_article from public.knowledge_articles
  where id = p_id and organisation_id = v_org and deleted_at is null;
  if v_article.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Article not found.', 404);
  end if;
  update public.knowledge_articles set deleted_at = now(), updated_at = now() where id = p_id;
  perform public.write_audit('KB_ARTICLE_DELETED', v_org, 'knowledge_article', p_id::text,
    jsonb_build_object('title', v_article.title), v_user);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.api_rate_article(p_id uuid, p_helpful boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid := public.active_org_id();
  v_article public.knowledge_articles;
begin
  perform public.assert_permission('KB_VIEW');
  if public.is_support_session() then
    perform public.raise_app_error('READ_ONLY_SUPPORT', 'Support access sessions are read-only.', 403);
  end if;
  select * into v_article from public.knowledge_articles
  where id = p_id and organisation_id = v_org and deleted_at is null;
  if v_article.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Article not found.', 404);
  end if;

  insert into public.knowledge_feedback (organisation_id, article_id, user_id, helpful)
  values (v_org, p_id, v_user, coalesce(p_helpful, false))
  on conflict (article_id, user_id) do update set helpful = excluded.helpful;

  update public.knowledge_articles a set
    helpful_count = (select count(*) from public.knowledge_feedback f where f.article_id = p_id and f.helpful),
    not_helpful_count = (select count(*) from public.knowledge_feedback f where f.article_id = p_id and not f.helpful)
  where a.id = p_id;

  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------------
create or replace function public.api_list_notifications(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_rows jsonb;
  v_unread integer;
begin
  if v_user is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;

  select coalesce(jsonb_agg(to_jsonb(n) order by n.created_at desc), '[]'::jsonb) into v_rows
  from public.notifications n
  where n.recipient_id = v_user
    and n.dismissed_at is null
    and (not coalesce((p_payload->>'unread')::boolean, false) or n.read_at is null);

  select count(*) into v_unread from public.notifications
  where recipient_id = v_user and read_at is null and dismissed_at is null;

  return public.paginate_json(
    v_rows,
    coalesce((p_payload->>'page')::integer, 1),
    coalesce((p_payload->>'pageSize')::integer, 20)
  ) || jsonb_build_object(
    'unread', v_unread,
    'groups', jsonb_build_object(
      'today', (select count(*) from jsonb_array_elements(v_rows) e
        where (e->>'created_at')::timestamptz >= date_trunc('day', now())),
      'week', (select count(*) from jsonb_array_elements(v_rows) e
        where (e->>'created_at')::timestamptz > now() - interval '7 days')
    )
  );
end $$;

create or replace function public.api_mark_notification_read(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.notifications set read_at = coalesce(read_at, now())
  where id = p_id and recipient_id = auth.uid();
  if not found then
    perform public.raise_app_error('NOT_FOUND', 'Notification not found.', 404);
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.api_mark_all_notifications_read()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_count integer;
begin
  update public.notifications set read_at = now()
  where recipient_id = auth.uid() and read_at is null and dismissed_at is null;
  get diagnostics v_count = row_count;
  return jsonb_build_object('ok', true, 'count', v_count);
end $$;

create or replace function public.api_dismiss_notification(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.notifications set dismissed_at = now()
  where id = p_id and recipient_id = auth.uid() and dismissed_at is null;
  if not found then
    perform public.raise_app_error('NOT_FOUND', 'Notification not found.', 404);
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.ensure_notification_preferences()
returns public.notification_preferences language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid := public.active_org_id();
  v_prefs public.notification_preferences;
begin
  if v_user is null then
    perform public.raise_app_error('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  end if;
  select * into v_prefs from public.notification_preferences
  where user_id = v_user and organisation_id is not distinct from v_org
  limit 1;
  if v_prefs.id is null then
    select * into v_prefs from public.notification_preferences
    where user_id = v_user order by organisation_id nulls last limit 1;
  end if;
  if v_prefs.id is null then
    insert into public.notification_preferences (user_id, organisation_id)
    values (v_user, v_org)
    returning * into v_prefs;
  end if;
  return v_prefs;
end $$;

create or replace function public.api_get_notification_preferences()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return to_jsonb(public.ensure_notification_preferences());
end $$;

create or replace function public.api_update_notification_preferences(p_patch jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_prefs public.notification_preferences;
  v_digest text := upper(coalesce(nullif(p_patch->>'digest_frequency', ''), 'INSTANT'));
begin
  v_prefs := public.ensure_notification_preferences();
  if v_digest not in ('INSTANT', 'DAILY', 'WEEKLY', 'NEVER') then v_digest := v_prefs.digest_frequency; end if;

  update public.notification_preferences set
    in_app_enabled = case when p_patch ? 'in_app_enabled' then (p_patch->>'in_app_enabled')::boolean else in_app_enabled end,
    email_enabled = case when p_patch ? 'email_enabled' then (p_patch->>'email_enabled')::boolean else email_enabled end,
    sla_alerts = case when p_patch ? 'sla_alerts' then (p_patch->>'sla_alerts')::boolean else sla_alerts end,
    assignment_alerts = case when p_patch ? 'assignment_alerts' then (p_patch->>'assignment_alerts')::boolean else assignment_alerts end,
    approval_alerts = case when p_patch ? 'approval_alerts' then (p_patch->>'approval_alerts')::boolean else approval_alerts end,
    digest_frequency = v_digest,
    updated_at = now()
  where id = v_prefs.id
  returning * into v_prefs;

  perform public.write_audit('NOTIFICATION_PREFERENCES_UPDATED', public.active_org_id(), 'user', v_user::text, null, v_user);
  return to_jsonb(v_prefs);
end $$;

-- ---------------------------------------------------------------------------
-- Audit log
-- ---------------------------------------------------------------------------
create or replace function public.audit_scope(p_payload jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid := public.active_org_id();
  v_platform boolean := public.is_platform_admin() and v_org is null;
  v_support boolean := public.is_support_session();
  v_rows jsonb;
begin
  perform public.assert_permission('AUDIT_VIEW');
  if not v_platform and v_org is null then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'organisation_id', a.organisation_id, 'actor_id', a.actor_id,
      'action', a.action, 'target_type', a.target_type, 'target_id', a.target_id,
      'metadata', a.metadata, 'ip', a.ip, 'created_at', a.created_at,
      'actor', public.profile_json(a.actor_id)
    ) order by a.created_at desc), '[]'::jsonb)
  into v_rows
  from public.audit_logs a
  where (case when v_platform then true else a.organisation_id = v_org end)
    and (not v_support or a.organisation_id = v_org)
    and (coalesce(p_payload->>'q', '') = '' or (
      lower(a.action) like '%' || lower(p_payload->>'q') || '%'
      or lower(coalesce(a.target_type, '')) like '%' || lower(p_payload->>'q') || '%'
      or lower(coalesce(a.target_id, '')) like '%' || lower(p_payload->>'q') || '%'
      or lower(coalesce((select p.full_name from public.profiles p where p.id = a.actor_id), '')) like '%' || lower(p_payload->>'q') || '%'
      or lower(coalesce(a.metadata::text, '')) like '%' || lower(p_payload->>'q') || '%'))
    and (coalesce(nullif(p_payload->>'action', ''), 'ALL') = 'ALL' or a.action = p_payload->>'action')
    and (coalesce(p_payload->>'actorId', '') = '' or a.actor_id = (p_payload->>'actorId')::uuid)
    and (coalesce(p_payload->>'from', '') = '' or a.created_at >= (p_payload->>'from')::timestamptz)
    and (coalesce(p_payload->>'to', '') = '' or a.created_at <= ((p_payload->>'to')::date + interval '1 day' - interval '1 second'));

  return v_rows;
end $$;

create or replace function public.api_list_audit(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_platform boolean := public.is_platform_admin() and v_org is null;
  v_rows jsonb;
  v_actions jsonb;
  v_actors jsonb;
begin
  v_rows := public.audit_scope(p_payload);

  select coalesce(jsonb_agg(a.action order by a.action), '[]'::jsonb) into v_actions
  from (select distinct action from public.audit_logs
        where (v_platform or organisation_id = v_org)) a;

  select coalesce(jsonb_agg(jsonb_build_object('id', x.actor_id, 'name', x.name) order by x.name), '[]'::jsonb)
  into v_actors
  from (
    select distinct e->>'actor_id' as actor_id, e#>>'{actor,full_name}' as name
    from jsonb_array_elements(v_rows) e
    where e->>'actor_id' is not null
  ) x;

  return public.paginate_json(
    v_rows,
    coalesce((p_payload->>'page')::integer, 1),
    coalesce((p_payload->>'pageSize')::integer, 25)
  ) || jsonb_build_object('actions', v_actions, 'actors', v_actors);
end $$;

create or replace function public.api_export_audit(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid := public.active_org_id();
  v_rows jsonb;
  v_lines text[] := array['Timestamp (UTC),Actor,Action,Target type,Target id,Organisation,Details'];
  v_row jsonb;
begin
  perform public.assert_permission('AUDIT_VIEW');
  if public.is_support_session() then
    perform public.raise_app_error('READ_ONLY_SUPPORT', 'Audit exports are disabled during support access sessions.', 403);
  end if;
  v_rows := public.audit_scope(p_payload);

  for v_row in select e from jsonb_array_elements(v_rows) e loop
    v_lines := v_lines || (
      select string_agg(public.csv_quote(v), ',')
      from unnest(array[
        to_char((v_row->>'created_at')::timestamptz at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        coalesce(v_row#>>'{actor,full_name}', 'System'),
        v_row->>'action',
        coalesce(v_row->>'target_type', ''),
        coalesce(v_row->>'target_id', ''),
        coalesce(v_row->>'organisation_id', 'platform'),
        coalesce(v_row->>'metadata', '')
      ]) v
    );
  end loop;

  perform public.write_audit('AUDIT_EXPORTED', v_org, 'audit_log', null,
    jsonb_build_object('rows', greatest(0, array_length(v_lines, 1) - 1),
      'from', coalesce(p_payload->>'from', ''), 'to', coalesce(p_payload->>'to', '')), v_user);
  return jsonb_build_object('csv', array_to_string(v_lines, E'\r\n'));
end $$;

-- ---------------------------------------------------------------------------
-- Members and roles
-- ---------------------------------------------------------------------------
create or replace function public.api_list_members(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_rows jsonb;
  v_roles jsonb;
  v_departments jsonb;
  v_seats integer := 0;
begin
  perform public.assert_permission('USER_MANAGE');
  if v_org is null then
    return public.paginate_json('[]'::jsonb, 1, 20) || jsonb_build_object(
      'counts', jsonb_build_object('total', 0, 'active', 0, 'invited', 0, 'inactive', 0, 'seats', 0),
      'roles', '[]'::jsonb, 'departments', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(x.e order by lower(x.e->>'full_name')), '[]'::jsonb)
  into v_rows
  from (
    select jsonb_build_object(
      'id', m.id, 'membership_id', m.id, 'organisation_id', m.organisation_id, 'user_id', m.user_id,
      'status', m.status, 'department_id', m.department_id, 'job_title', m.job_title, 'created_at', m.created_at,
      'profile', public.profile_json(m.user_id),
      'full_name', p.full_name, 'email', p.email, 'last_login_at', p.last_login_at, 'profile_status', p.status,
      'roles', coalesce((
        select jsonb_agg(jsonb_build_object('id', r.id, 'code', r.code, 'name', r.name, 'label', public.role_label(r.code)) order by r.level desc)
        from public.user_roles ur join public.roles r on r.id = ur.role_id
        where ur.user_id = m.user_id and ur.organisation_id = v_org
      ), '[]'::jsonb),
      'role_code', (
        select r.code from public.user_roles ur join public.roles r on r.id = ur.role_id
        where ur.user_id = m.user_id and ur.organisation_id = v_org order by r.level desc limit 1
      ),
      'role_name', (
        select public.role_label(r.code) from public.user_roles ur join public.roles r on r.id = ur.role_id
        where ur.user_id = m.user_id and ur.organisation_id = v_org order by r.level desc limit 1
      ),
      'department', (select to_jsonb(d) from public.departments d where d.id = m.department_id),
      'open_tickets', (
        select count(*) from public.tickets t
        where t.assigned_agent_id = m.user_id and t.organisation_id = v_org
          and t.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and t.deleted_at is null
      )
    ) as e
    from public.memberships m
    join public.profiles p on p.id = m.user_id
    where m.organisation_id = v_org
      and (coalesce(p_payload->>'q', '') = '' or (
        lower(p.full_name) like '%' || lower(p_payload->>'q') || '%'
        or lower(p.email) like '%' || lower(p_payload->>'q') || '%'
        or lower(m.job_title) like '%' || lower(p_payload->>'q') || '%'
        or lower(coalesce((select d.name from public.departments d where d.id = m.department_id), '')) like '%' || lower(p_payload->>'q') || '%'))
      and (coalesce(nullif(p_payload->>'status', ''), 'ALL') = 'ALL' or m.status::text = p_payload->>'status')
      and (coalesce(nullif(p_payload->>'departmentId', ''), '') = '' or m.department_id = (p_payload->>'departmentId')::uuid)
      and (coalesce(nullif(p_payload->>'role', ''), 'ALL') = 'ALL' or (
        select r.code from public.user_roles ur join public.roles r on r.id = ur.role_id
        where ur.user_id = m.user_id and ur.organisation_id = v_org order by r.level desc limit 1
      ) = p_payload->>'role')
  ) x;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'code', r.code, 'name', r.name
    ) order by r.level desc), '[]'::jsonb)
  into v_roles
  from (
    select code, id, name, level from public.roles where organisation_id = v_org
    union all
    select c.code, null::uuid, public.role_label(c.code), public.role_level(c.code)
    from unnest(array['ORGANISATION_ADMIN', 'IT_MANAGER', 'DEPARTMENT_MANAGER', 'TEAM_LEADER', 'SUPPORT_AGENT', 'EMPLOYEE']) c(code)
    where not exists (select 1 from public.roles r where r.organisation_id = v_org and r.code = c.code)
  ) r;

  select coalesce(jsonb_agg(to_jsonb(d) order by d.name), '[]'::jsonb) into v_departments
  from public.departments d where d.organisation_id = v_org;

  select coalesce(seats, 0) into v_seats from public.subscriptions where organisation_id = v_org;

  return public.paginate_json(
    v_rows,
    coalesce((p_payload->>'page')::integer, 1),
    coalesce((p_payload->>'pageSize')::integer, 20)
  ) || jsonb_build_object(
    'counts', jsonb_build_object(
      'total', (select count(*) from jsonb_array_elements(v_rows)),
      'active', (select count(*) from jsonb_array_elements(v_rows) e where e->>'status' = 'ACTIVE'),
      'invited', (select count(*) from jsonb_array_elements(v_rows) e where e->>'status' = 'INVITED'),
      'inactive', (select count(*) from jsonb_array_elements(v_rows) e where e->>'status' = 'INACTIVE'),
      'seats', v_seats
    ),
    'roles', v_roles,
    'departments', v_departments
  );
end $$;

create or replace function public.last_org_admin(p_org uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select not exists (
    select 1
    from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    where ur.organisation_id = p_org and r.code = 'ORGANISATION_ADMIN' and ur.user_id <> p_user
  );
$$;

create or replace function public.api_update_member(p_membership_id uuid, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_member public.memberships;
  v_profile public.profiles;
  v_role_code text := nullif(p_payload->>'role_code', '');
  v_status text := nullif(p_payload->>'status', '');
  v_role_id uuid;
begin
  perform public.assert_permission('USER_MANAGE');
  v_org := public.assert_write();
  select * into v_member from public.memberships
  where id = p_membership_id and organisation_id = v_org for update;
  if v_member.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Membership not found.', 404);
  end if;
  select * into v_profile from public.profiles where id = v_member.user_id;

  if p_payload ? 'department_id' then
    if nullif(p_payload->>'department_id', '') is not null and not exists (
      select 1 from public.departments d where d.id = (p_payload->>'department_id')::uuid and d.organisation_id = v_org
    ) then
      perform public.raise_app_error('VALIDATION', 'Choose a department in this organisation.', 400);
    end if;
    v_member.department_id := nullif(p_payload->>'department_id', '')::uuid;
  end if;
  if p_payload ? 'job_title' then
    v_member.job_title := trim(coalesce(p_payload->>'job_title', ''));
  end if;

  if v_status is not null and v_status in ('ACTIVE', 'INACTIVE', 'INVITED') then
    if v_status = 'INACTIVE' and v_member.user_id = v_user then
      perform public.raise_app_error('VALIDATION', 'You cannot deactivate your own membership.', 400);
    end if;
    if v_status = 'INACTIVE' and public.last_org_admin(v_org, v_member.user_id) then
      perform public.raise_app_error('LAST_ADMIN', 'Promote another organisation admin before deactivating this one.', 409);
    end if;
    v_member.status := v_status::public.membership_status;

    if v_status = 'INACTIVE' then
      delete from public.team_members where user_id = v_member.user_id and organisation_id = v_org;
      update public.tickets
      set assigned_agent_id = null, updated_at = now(), version = version + 1, updated_by = v_user
      where organisation_id = v_org and assigned_agent_id = v_member.user_id
        and status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and deleted_at is null;
    end if;
  end if;

  if v_role_code is not null then
    perform public.assert_permission('ROLE_MANAGE');
    if v_role_code not in ('ORGANISATION_ADMIN', 'IT_MANAGER', 'DEPARTMENT_MANAGER', 'TEAM_LEADER', 'SUPPORT_AGENT', 'EMPLOYEE') then
      perform public.raise_app_error('VALIDATION', 'Invalid role.', 400);
    end if;
    if v_member.user_id = v_user and v_role_code <> 'ORGANISATION_ADMIN'
       and public.last_org_admin(v_org, v_user) then
      perform public.raise_app_error('LAST_ADMIN', 'You are the last organisation admin. Promote another admin first.', 409);
    end if;
    v_role_id := public.ensure_role(v_org, v_role_code);
    delete from public.user_roles where user_id = v_member.user_id and organisation_id = v_org;
    insert into public.user_roles (user_id, organisation_id, role_id)
    values (v_member.user_id, v_org, v_role_id);

    if v_role_code not in ('SUPPORT_AGENT', 'TEAM_LEADER') then
      delete from public.team_members where user_id = v_member.user_id and organisation_id = v_org;
    end if;
  end if;

  update public.memberships set
    status = v_member.status,
    department_id = v_member.department_id,
    job_title = v_member.job_title,
    updated_at = now()
  where id = v_member.id
  returning * into v_member;

  perform public.write_audit(
    case when v_role_code is not null then 'ROLE_ASSIGNED' else 'MEMBER_UPDATED' end,
    v_org, 'membership', v_member.id::text,
    jsonb_build_object('user', v_profile.full_name, 'role', v_role_code, 'status', v_member.status,
      'department', v_member.department_id), v_user);

  perform public.create_notification(v_org, v_member.user_id, 'MEMBERSHIP_UPDATED',
    'Your workspace profile was updated',
    (select full_name from public.profiles where id = v_user) || ' updated your membership details.',
    '#/settings');

  return to_jsonb(v_member);
end $$;

-- ---------------------------------------------------------------------------
-- Departments
-- ---------------------------------------------------------------------------
create or replace function public.api_list_departments()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_rows jsonb;
begin
  perform public.assert_permission('TEAM_MANAGE');
  if v_org is null then return '[]'::jsonb; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', d.id, 'organisation_id', d.organisation_id, 'name', d.name, 'description', d.description,
      'manager_user_id', d.manager_user_id, 'created_at', d.created_at,
      'manager', case when d.manager_user_id is not null then public.profile_json(d.manager_user_id) end,
      'members', (select count(*) from public.memberships m where m.organisation_id = v_org
        and m.department_id = d.id and m.status <> 'INACTIVE'),
      'open_tickets', (select count(*) from public.tickets t where t.organisation_id = v_org
        and t.department_id = d.id and t.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and t.deleted_at is null),
      'teams', (select count(*) from public.teams t where t.department_id = d.id)
    ) order by d.name), '[]'::jsonb)
  into v_rows
  from public.departments d where d.organisation_id = v_org;
  return v_rows;
end $$;

create or replace function public.api_save_department(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_id uuid := nullif(p_payload->>'id', '')::uuid;
  v_name text := trim(coalesce(p_payload->>'name', ''));
  v_dept public.departments;
begin
  perform public.assert_permission('TEAM_MANAGE');
  v_org := public.assert_write();
  if char_length(v_name) < 2 then
    perform public.raise_app_error('VALIDATION', 'Enter a department name.', 400);
  end if;
  if exists (select 1 from public.departments d
    where d.organisation_id = v_org and lower(d.name) = lower(v_name) and d.id is distinct from v_id) then
    perform public.raise_app_error('DUPLICATE_DEPARTMENT', 'A department with that name already exists.', 409);
  end if;
  if nullif(p_payload->>'manager_user_id', '') is not null and not exists (
    select 1 from public.memberships m
    where m.user_id = (p_payload->>'manager_user_id')::uuid and m.organisation_id = v_org
  ) then
    perform public.raise_app_error('VALIDATION', 'The selected manager is not a member of this organisation.', 400);
  end if;

  if v_id is not null then
    update public.departments set
      name = v_name,
      description = trim(coalesce(p_payload->>'description', '')),
      manager_user_id = nullif(p_payload->>'manager_user_id', '')::uuid,
      updated_at = now()
    where id = v_id and organisation_id = v_org
    returning * into v_dept;
    if v_dept.id is null then
      perform public.raise_app_error('NOT_FOUND', 'Department not found.', 404);
    end if;
    perform public.write_audit('DEPARTMENT_UPDATED', v_org, 'department', v_dept.id::text,
      jsonb_build_object('name', v_name), v_user);
  else
    insert into public.departments (organisation_id, name, description, manager_user_id)
    values (v_org, v_name, trim(coalesce(p_payload->>'description', '')), nullif(p_payload->>'manager_user_id', '')::uuid)
    returning * into v_dept;
    perform public.write_audit('DEPARTMENT_CREATED', v_org, 'department', v_dept.id::text,
      jsonb_build_object('name', v_name), v_user);
  end if;
  return to_jsonb(v_dept);
end $$;

create or replace function public.api_delete_department(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_dept public.departments;
  v_members integer;
  v_teams integer;
begin
  perform public.assert_permission('TEAM_MANAGE');
  v_org := public.assert_write();
  select * into v_dept from public.departments where id = p_id and organisation_id = v_org;
  if v_dept.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Department not found.', 404);
  end if;
  select count(*) into v_members from public.memberships
  where department_id = p_id and status <> 'INACTIVE';
  if v_members > 0 then
    perform public.raise_app_error('DEPARTMENT_IN_USE',
      'Move ' || v_members || ' member' || case when v_members = 1 then '' else 's' end || ' to another department first.', 409);
  end if;
  select count(*) into v_teams from public.teams where department_id = p_id;
  if v_teams > 0 then
    perform public.raise_app_error('DEPARTMENT_IN_USE', 'Delete or reassign the teams in this department first.', 409);
  end if;
  delete from public.departments where id = p_id;
  perform public.write_audit('DEPARTMENT_DELETED', v_org, 'department', p_id::text,
    jsonb_build_object('name', v_dept.name), v_user);
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- Teams
-- ---------------------------------------------------------------------------
create or replace function public.api_list_teams()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_rows jsonb;
begin
  perform public.assert_permission('TEAM_MANAGE');
  if v_org is null then return '[]'::jsonb; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'organisation_id', t.organisation_id, 'department_id', t.department_id,
      'name', t.name, 'description', t.description, 'email', t.email, 'active', t.active,
      'created_at', t.created_at,
      'department', (select to_jsonb(d) from public.departments d where d.id = t.department_id),
      'members', coalesce((
        select jsonb_agg((to_jsonb(tm) - 'skills') || jsonb_build_object(
          'skills', tm.skills, 'user', public.profile_json(tm.user_id)) order by tm.is_leader desc, tm.created_at)
        from public.team_members tm where tm.team_id = t.id
      ), '[]'::jsonb),
      'member_count', (select count(*) from public.team_members tm where tm.team_id = t.id),
      'open_tickets', (select count(*) from public.tickets k where k.assigned_team_id = t.id
        and k.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and k.deleted_at is null),
      'unassigned', (select count(*) from public.tickets k where k.assigned_team_id = t.id
        and k.assigned_agent_id is null and k.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and k.deleted_at is null)
    ) order by t.name), '[]'::jsonb)
  into v_rows
  from public.teams t where t.organisation_id = v_org;
  return v_rows;
end $$;

create or replace function public.api_save_team(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_id uuid := nullif(p_payload->>'id', '')::uuid;
  v_name text := trim(coalesce(p_payload->>'name', ''));
  v_team public.teams;
begin
  perform public.assert_permission('TEAM_MANAGE');
  v_org := public.assert_write();
  if char_length(v_name) < 2 then
    perform public.raise_app_error('VALIDATION', 'Enter a team name.', 400);
  end if;
  if nullif(p_payload->>'department_id', '') is not null and not exists (
    select 1 from public.departments d
    where d.id = (p_payload->>'department_id')::uuid and d.organisation_id = v_org
  ) then
    perform public.raise_app_error('VALIDATION', 'Choose a department in this organisation.', 400);
  end if;

  if v_id is not null then
    update public.teams set
      name = v_name,
      description = trim(coalesce(p_payload->>'description', '')),
      department_id = nullif(p_payload->>'department_id', '')::uuid,
      active = coalesce((p_payload->>'active')::boolean, true),
      updated_at = now()
    where id = v_id and organisation_id = v_org
    returning * into v_team;
    if v_team.id is null then
      perform public.raise_app_error('NOT_FOUND', 'Team not found.', 404);
    end if;
    perform public.write_audit('TEAM_UPDATED', v_org, 'team', v_team.id::text,
      jsonb_build_object('name', v_name), v_user);
  else
    insert into public.teams (organisation_id, name, description, department_id, active)
    values (v_org, v_name, trim(coalesce(p_payload->>'description', '')),
      nullif(p_payload->>'department_id', '')::uuid, true)
    returning * into v_team;
    perform public.write_audit('TEAM_CREATED', v_org, 'team', v_team.id::text,
      jsonb_build_object('name', v_name), v_user);
  end if;
  return to_jsonb(v_team);
end $$;

create or replace function public.api_delete_team(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_team public.teams;
begin
  perform public.assert_permission('TEAM_MANAGE');
  v_org := public.assert_write();
  select * into v_team from public.teams where id = p_id and organisation_id = v_org;
  if v_team.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Team not found.', 404);
  end if;
  if exists (select 1 from public.tickets t where t.assigned_team_id = p_id
    and t.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and t.deleted_at is null) then
    perform public.raise_app_error('TEAM_IN_USE', 'Reassign the open tickets owned by this team first.', 409);
  end if;
  delete from public.teams where id = p_id;
  update public.ticket_categories set default_team_id = null where default_team_id = p_id;
  perform public.write_audit('TEAM_DELETED', v_org, 'team', p_id::text,
    jsonb_build_object('name', v_team.name), v_user);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.api_add_team_member(p_team_id uuid, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_team public.teams;
  v_target uuid := nullif(p_payload->>'user_id', '')::uuid;
  v_member public.team_members;
  v_skills text[];
begin
  perform public.assert_permission('TEAM_MANAGE');
  v_org := public.assert_write();
  select * into v_team from public.teams where id = p_team_id and organisation_id = v_org;
  if v_team.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Team not found.', 404);
  end if;
  if v_target is null or not exists (
    select 1 from public.memberships m where m.user_id = v_target and m.organisation_id = v_org
  ) then
    perform public.raise_app_error('VALIDATION', 'The selected user is not a member of this organisation.', 400);
  end if;
  if exists (select 1 from public.team_members tm where tm.team_id = p_team_id and tm.user_id = v_target) then
    perform public.raise_app_error('DUPLICATE_MEMBER', 'That person is already in this team.', 409);
  end if;

  v_skills := case
    when p_payload ? 'skills' and jsonb_typeof(p_payload->'skills') = 'array'
      then array(select jsonb_array_elements_text(p_payload->'skills'))
    else public.payload_text_array(p_payload, 'skills')
  end;

  insert into public.team_members (
    organisation_id, team_id, user_id, is_leader, skills, capacity, availability_status
  ) values (
    v_org, p_team_id, v_target, coalesce((p_payload->>'is_leader')::boolean, false), coalesce(v_skills, '{}'),
    greatest(1, coalesce((p_payload->>'capacity')::integer, 10)),
    coalesce(nullif(p_payload->>'availability_status', ''), 'AVAILABLE')::public.team_availability
  ) returning * into v_member;

  perform public.write_audit('TEAM_MEMBER_ADDED', v_org, 'team', p_team_id::text,
    jsonb_build_object('user_id', v_target, 'is_leader', v_member.is_leader), v_user);
  return to_jsonb(v_member) || jsonb_build_object('user', public.profile_json(v_target));
end $$;

create or replace function public.api_update_team_member(p_team_member_id uuid, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_member public.team_members;
  v_skills text[];
begin
  perform public.assert_permission('TEAM_MANAGE');
  v_org := public.assert_write();
  select * into v_member from public.team_members
  where id = p_team_member_id and organisation_id = v_org for update;
  if v_member.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Team member not found.', 404);
  end if;

  v_skills := case
    when p_payload ? 'skills' and jsonb_typeof(p_payload->'skills') = 'array'
      then array(select jsonb_array_elements_text(p_payload->'skills'))
    else public.payload_text_array(p_payload, 'skills')
  end;

  update public.team_members set
    is_leader = case when p_payload ? 'is_leader' then (p_payload->>'is_leader')::boolean else is_leader end,
    skills = case when p_payload ? 'skills' then coalesce(v_skills, '{}') else skills end,
    capacity = case when p_payload ? 'capacity' then greatest(1, coalesce((p_payload->>'capacity')::integer, 10)) else capacity end,
    availability_status = case when p_payload->>'availability_status' in ('AVAILABLE', 'BUSY', 'AWAY')
      then (p_payload->>'availability_status')::public.team_availability else availability_status end
  where id = v_member.id
  returning * into v_member;

  perform public.write_audit('TEAM_MEMBER_UPDATED', v_org, 'team_member', v_member.id::text, null, v_user);
  return to_jsonb(v_member);
end $$;

create or replace function public.api_remove_team_member(p_team_member_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_member public.team_members;
begin
  perform public.assert_permission('TEAM_MANAGE');
  v_org := public.assert_write();
  select * into v_member from public.team_members
  where id = p_team_member_id and organisation_id = v_org;
  if v_member.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Team member not found.', 404);
  end if;
  if exists (
    select 1 from public.tickets t
    where t.assigned_agent_id = v_member.user_id and t.assigned_team_id = v_member.team_id
      and t.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and t.deleted_at is null
  ) then
    perform public.raise_app_error('MEMBER_IN_USE', 'Reassign this person’s open tickets before removing them from the team.', 409);
  end if;
  delete from public.team_members where id = v_member.id;
  perform public.write_audit('TEAM_MEMBER_REMOVED', v_org, 'team', v_member.team_id::text,
    jsonb_build_object('user_id', v_member.user_id), v_user);
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- Categories and service catalogue
-- ---------------------------------------------------------------------------
create or replace function public.api_list_categories()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_categories jsonb;
  v_teams jsonb;
  v_policies jsonb;
begin
  if not (public.has_permission('CATEGORY_MANAGE') or public.has_permission('TICKET_CREATE')
    or public.has_permission('TICKET_VIEW_ORG') or public.has_permission('KB_MANAGE')) then
    perform public.raise_app_error('FORBIDDEN', 'You do not have permission to perform this action.', 403);
  end if;
  if v_org is null then
    return jsonb_build_object('categories', '[]'::jsonb, 'teams', '[]'::jsonb, 'policies', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'organisation_id', c.organisation_id, 'name', c.name, 'description', c.description,
      'kind', c.kind, 'default_priority', c.default_priority, 'default_team_id', c.default_team_id,
      'sla_policy_id', c.sla_policy_id, 'icon', c.icon, 'active', c.active, 'sort', c.sort,
      'default_team', (select to_jsonb(t) from public.teams t where t.id = c.default_team_id),
      'sla_policy', (select to_jsonb(p) from public.sla_policies p where p.id = c.sla_policy_id),
      'open_tickets', (select count(*) from public.tickets k where k.category_id = c.id
        and k.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and k.deleted_at is null)
    ) order by c.sort, c.name), '[]'::jsonb)
  into v_categories
  from public.ticket_categories c where c.organisation_id = v_org;

  select coalesce(jsonb_agg(to_jsonb(t) order by t.name), '[]'::jsonb) into v_teams
  from public.teams t where t.organisation_id = v_org and t.active;
  select coalesce(jsonb_agg(to_jsonb(p) order by p.priority), '[]'::jsonb) into v_policies
  from public.sla_policies p where p.organisation_id = v_org and p.active;

  return jsonb_build_object('categories', v_categories, 'teams', v_teams, 'policies', v_policies);
end $$;

create or replace function public.api_save_category(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_id uuid := nullif(p_payload->>'id', '')::uuid;
  v_name text := trim(coalesce(p_payload->>'name', ''));
  v_category public.ticket_categories;
begin
  perform public.assert_permission('CATEGORY_MANAGE');
  v_org := public.assert_write();
  if char_length(v_name) < 2 then
    perform public.raise_app_error('VALIDATION', 'Enter a category name.', 400);
  end if;
  if exists (select 1 from public.ticket_categories c
    where c.organisation_id = v_org and lower(c.name) = lower(v_name) and c.id is distinct from v_id) then
    perform public.raise_app_error('DUPLICATE_CATEGORY', 'A category with that name already exists.', 409);
  end if;
  if nullif(p_payload->>'default_team_id', '') is not null and not exists (
    select 1 from public.teams t where t.id = (p_payload->>'default_team_id')::uuid and t.organisation_id = v_org
  ) then
    perform public.raise_app_error('VALIDATION', 'Choose a team in this organisation.', 400);
  end if;
  if nullif(p_payload->>'sla_policy_id', '') is not null and not exists (
    select 1 from public.sla_policies p
    where p.id = (p_payload->>'sla_policy_id')::uuid and p.organisation_id = v_org and p.active
  ) then
    perform public.raise_app_error('VALIDATION', 'Choose an active SLA policy.', 400);
  end if;

  if v_id is not null then
    update public.ticket_categories set
      name = v_name,
      description = trim(coalesce(p_payload->>'description', '')),
      kind = case when p_payload->>'kind' = 'SERVICE_REQUEST' then 'SERVICE_REQUEST' else 'INCIDENT' end::public.ticket_type,
      default_priority = case when p_payload->>'default_priority' in ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')
        then (p_payload->>'default_priority')::public.ticket_priority else default_priority end,
      default_team_id = nullif(p_payload->>'default_team_id', '')::uuid,
      sla_policy_id = nullif(p_payload->>'sla_policy_id', '')::uuid,
      active = coalesce((p_payload->>'active')::boolean, true),
      updated_at = now()
    where id = v_id and organisation_id = v_org
    returning * into v_category;
    if v_category.id is null then
      perform public.raise_app_error('NOT_FOUND', 'Category not found.', 404);
    end if;
    perform public.write_audit('CATEGORY_UPDATED', v_org, 'ticket_category', v_category.id::text,
      jsonb_build_object('name', v_name), v_user);
  else
    insert into public.ticket_categories (
      organisation_id, name, description, kind, default_priority, default_team_id, sla_policy_id, active
    ) values (
      v_org, v_name, trim(coalesce(p_payload->>'description', '')),
      case when p_payload->>'kind' = 'SERVICE_REQUEST' then 'SERVICE_REQUEST' else 'INCIDENT' end::public.ticket_type,
      case when p_payload->>'default_priority' in ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')
        then (p_payload->>'default_priority')::public.ticket_priority else 'MEDIUM' end,
      nullif(p_payload->>'default_team_id', '')::uuid,
      nullif(p_payload->>'sla_policy_id', '')::uuid,
      coalesce((p_payload->>'active')::boolean, true)
    ) returning * into v_category;
    perform public.write_audit('CATEGORY_CREATED', v_org, 'ticket_category', v_category.id::text,
      jsonb_build_object('name', v_name), v_user);
  end if;
  return to_jsonb(v_category);
end $$;

create or replace function public.api_delete_category(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_category public.ticket_categories;
begin
  perform public.assert_permission('CATEGORY_MANAGE');
  v_org := public.assert_write();
  select * into v_category from public.ticket_categories where id = p_id and organisation_id = v_org;
  if v_category.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Category not found.', 404);
  end if;
  if exists (select 1 from public.tickets t where t.category_id = p_id
    and t.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and t.deleted_at is null) then
    perform public.raise_app_error('CATEGORY_IN_USE',
      'Reassign or deactivate instead: open tickets still use this category.', 409);
  end if;
  delete from public.ticket_categories where id = p_id;
  delete from public.request_catalog where category_id = p_id;
  perform public.write_audit('CATEGORY_DELETED', v_org, 'ticket_category', p_id::text,
    jsonb_build_object('name', v_category.name), v_user);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.api_get_request_catalog()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_categories jsonb;
  v_catalog jsonb;
  v_teams jsonb;
begin
  if v_org is null then
    return jsonb_build_object('categories', '[]'::jsonb, 'catalog', '[]'::jsonb, 'teams', '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object(
      'default_team', (select to_jsonb(t) from public.teams t where t.id = c.default_team_id)
    ) order by c.sort, c.name), '[]'::jsonb)
  into v_categories
  from public.ticket_categories c where c.organisation_id = v_org and c.active;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.name), '[]'::jsonb) into v_catalog
  from public.request_catalog r where r.organisation_id = v_org and r.active;

  select coalesce(jsonb_agg(to_jsonb(t) order by t.name), '[]'::jsonb) into v_teams
  from public.teams t where t.organisation_id = v_org and t.active;

  return jsonb_build_object('categories', v_categories, 'catalog', v_catalog, 'teams', v_teams);
end $$;

-- ---------------------------------------------------------------------------
-- SLA policies and business calendar
-- ---------------------------------------------------------------------------
create or replace function public.api_list_sla_policies()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_policies jsonb;
  v_calendars jsonb;
  v_calendar jsonb;
begin
  perform public.assert_permission('SLA_CONFIGURE');
  if v_org is null then
    return jsonb_build_object('policies', '[]'::jsonb, 'calendars', '[]'::jsonb, 'calendar', null);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'organisation_id', p.organisation_id, 'name', p.name, 'priority', p.priority,
      'response_minutes', p.response_minutes, 'resolution_minutes', p.resolution_minutes,
      'calendar_id', p.calendar_id, 'warning_percent', p.warning_percent, 'active', p.active,
      'created_at', p.created_at,
      'calendar', coalesce(
        (select to_jsonb(c) from public.business_calendars c where c.id = p.calendar_id),
        (select to_jsonb(c) from public.business_calendars c where c.organisation_id = v_org and c.is_default limit 1)),
      'open_tickets', (select count(*) from public.tickets t where t.sla_policy_id = p.id
        and t.status not in ('RESOLVED', 'CLOSED', 'CANCELLED') and t.deleted_at is null)
    ) order by p.priority), '[]'::jsonb)
  into v_policies
  from public.sla_policies p where p.organisation_id = v_org;

  select coalesce(jsonb_agg(to_jsonb(c) order by c.is_default desc, c.name), '[]'::jsonb) into v_calendars
  from public.business_calendars c where c.organisation_id = v_org;

  select to_jsonb(c) into v_calendar from public.business_calendars c
  where c.organisation_id = v_org order by c.is_default desc limit 1;

  return jsonb_build_object('policies', v_policies, 'calendars', v_calendars, 'calendar', v_calendar);
end $$;

create or replace function public.api_save_sla_policy(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_id uuid := nullif(p_payload->>'id', '')::uuid;
  v_name text := trim(coalesce(p_payload->>'name', ''));
  v_priority public.ticket_priority;
  v_response integer;
  v_resolution integer;
  v_calendar uuid;
  v_policy public.sla_policies;
begin
  perform public.assert_permission('SLA_CONFIGURE');
  v_org := public.assert_write();
  if char_length(v_name) < 2 then
    perform public.raise_app_error('VALIDATION', 'Enter a policy name.', 400);
  end if;
  if p_payload->>'priority' not in ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL') then
    perform public.raise_app_error('VALIDATION', 'Choose a priority.', 400);
  end if;
  v_priority := (p_payload->>'priority')::public.ticket_priority;
  v_response := greatest(5, coalesce((p_payload->>'response_minutes')::integer, 60));
  v_resolution := greatest(v_response, coalesce((p_payload->>'resolution_minutes')::integer, 480));

  if coalesce((p_payload->>'active')::boolean, true) and exists (select 1 from public.sla_policies p
    where p.organisation_id = v_org and p.priority = v_priority and p.active and p.id is distinct from v_id) then
    perform public.raise_app_error('DUPLICATE_SLA',
      'An active policy already exists for that priority. Deactivate it first.', 409);
  end if;

  select id into v_calendar from public.business_calendars
  where id = nullif(p_payload->>'calendar_id', '')::uuid and organisation_id = v_org;
  if v_calendar is null then
    select id into v_calendar from public.business_calendars
    where organisation_id = v_org order by is_default desc limit 1;
  end if;

  if v_id is not null then
    update public.sla_policies set
      name = v_name, priority = v_priority,
      response_minutes = v_response, resolution_minutes = v_resolution,
      calendar_id = v_calendar,
      warning_percent = least(90, greatest(10, coalesce((p_payload->>'warning_percent')::integer, 25))),
      active = coalesce((p_payload->>'active')::boolean, true),
      updated_at = now()
    where id = v_id and organisation_id = v_org
    returning * into v_policy;
    if v_policy.id is null then
      perform public.raise_app_error('NOT_FOUND', 'SLA policy not found.', 404);
    end if;
    perform public.write_audit('SLA_POLICY_UPDATED', v_org, 'sla_policy', v_policy.id::text,
      jsonb_build_object('priority', v_priority, 'response_minutes', v_response, 'resolution_minutes', v_resolution), v_user);
  else
    insert into public.sla_policies (
      organisation_id, name, priority, response_minutes, resolution_minutes, calendar_id, warning_percent, active
    ) values (
      v_org, v_name, v_priority, v_response, v_resolution, v_calendar,
      least(90, greatest(10, coalesce((p_payload->>'warning_percent')::integer, 25))),
      coalesce((p_payload->>'active')::boolean, true)
    ) returning * into v_policy;
    perform public.write_audit('SLA_POLICY_CREATED', v_org, 'sla_policy', v_policy.id::text,
      jsonb_build_object('priority', v_priority, 'response_minutes', v_response, 'resolution_minutes', v_resolution), v_user);
  end if;
  return to_jsonb(v_policy);
end $$;

create or replace function public.api_save_business_calendar(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_calendar public.business_calendars;
  v_day text;
  v_slot jsonb;
  v_working jsonb;
  v_holidays jsonb;
  v_timezone text;
begin
  perform public.assert_permission('SLA_CONFIGURE');
  v_org := public.assert_write();

  select * into v_calendar from public.business_calendars
  where (id = nullif(p_payload->>'id', '')::uuid and organisation_id = v_org)
     or (organisation_id = v_org and is_default)
  order by is_default desc limit 1;
  if v_calendar.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Business calendar not found.', 404);
  end if;

  v_timezone := coalesce(nullif(p_payload->>'timezone', ''), v_calendar.timezone);
  if not exists (select 1 from pg_timezone_names where name = v_timezone) then
    perform public.raise_app_error('VALIDATION', 'Choose a valid IANA timezone.', 400);
  end if;

  v_working := coalesce(p_payload->'working_hours', v_calendar.working_hours);
  if v_working is null or jsonb_typeof(v_working) <> 'object' then
    perform public.raise_app_error('VALIDATION', 'Working hours must be an object for each weekday.', 400);
  end if;
  foreach v_day in array array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] loop
    v_slot := v_working->v_day;
    if v_slot is not null and jsonb_typeof(v_slot) = 'object' then
      if coalesce(v_slot->>'start', '') !~ '^[0-2][0-9]:[0-5][0-9]$'
         or coalesce(v_slot->>'end', '') !~ '^[0-2][0-9]:[0-5][0-9]$' then
        perform public.raise_app_error('VALIDATION', 'Working hours must use HH:MM (24-hour) format.', 400);
      end if;
      if v_slot->>'end' <= v_slot->>'start' then
        perform public.raise_app_error('VALIDATION', 'A working day must end after it starts.', 400);
      end if;
    elsif v_slot is not null and jsonb_typeof(v_slot) <> 'null' then
      perform public.raise_app_error('VALIDATION', 'Working hours must be an object or null for each day.', 400);
    end if;
  end loop;

  v_holidays := coalesce(p_payload->'holidays', v_calendar.holidays);
  if v_holidays is null or jsonb_typeof(v_holidays) <> 'array' then
    perform public.raise_app_error('VALIDATION', 'Holidays must be a list of dates.', 400);
  end if;

  update public.business_calendars set
    name = coalesce(nullif(trim(p_payload->>'name'), ''), name),
    timezone = v_timezone,
    working_hours = v_working,
    holidays = v_holidays,
    updated_at = now()
  where id = v_calendar.id
  returning * into v_calendar;

  perform public.write_audit('CALENDAR_UPDATED', v_org, 'business_calendar', v_calendar.id::text,
    jsonb_build_object('timezone', v_calendar.timezone), v_user);
  return to_jsonb(v_calendar);
end $$;

-- ---------------------------------------------------------------------------
-- Organisation settings and usage
-- ---------------------------------------------------------------------------
create or replace function public.api_get_organisation()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org public.organisations;
  v_sub public.subscriptions;
  v_plan public.plans;
begin
  if public.is_support_session() then
    perform public.raise_app_error('FORBIDDEN', 'Organisation settings are not available in a support session.', 403);
  end if;
  select * into v_org from public.organisations where id = public.active_org_id();
  if v_org.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Organisation not found.', 404);
  end if;
  select * into v_sub from public.subscriptions where organisation_id = v_org.id;
  if v_sub.id is not null then
    select * into v_plan from public.plans where id = v_sub.plan_id;
  end if;

  return jsonb_build_object(
    'organisation', to_jsonb(v_org),
    'subscription', case when v_sub.id is not null then to_jsonb(v_sub) end,
    'plan', case when v_plan.id is not null then to_jsonb(v_plan) end,
    'plans', (select coalesce(jsonb_agg(to_jsonb(p) order by p.sort), '[]'::jsonb) from public.plans p),
    'usage', jsonb_build_object(
      'members', (select count(*) from public.memberships m where m.organisation_id = v_org.id and m.status <> 'INACTIVE'),
      'departments', (select count(*) from public.departments d where d.organisation_id = v_org.id),
      'teams', (select count(*) from public.teams t where t.organisation_id = v_org.id),
      'tickets', (select count(*) from public.tickets t where t.organisation_id = v_org.id and t.deleted_at is null),
      'storage_mb', round(coalesce((select sum(a.size_bytes) from public.ticket_attachments a
        where a.organisation_id = v_org.id and a.deleted_at is null), 0) / 1048576.0, 1)
    )
  );
end $$;

create or replace function public.api_update_organisation(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org public.organisations;
  v_name text;
  v_email text;
  v_timezone text;
  v_prefix text;
  v_auto_close integer;
  v_reopen integer;
begin
  perform public.assert_permission('ORG_MANAGE');
  perform public.assert_write();
  select * into v_org from public.organisations where id = public.active_org_id() for update;
  if v_org.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Organisation not found.', 404);
  end if;

  v_name := case when p_payload ? 'name' then trim(p_payload->>'name') else v_org.name end;
  if char_length(v_name) < 2 then
    perform public.raise_app_error('VALIDATION', 'Enter an organisation name.', 400);
  end if;

  v_email := case when p_payload ? 'support_email' then lower(trim(p_payload->>'support_email')) else v_org.support_email end;
  if v_email <> '' and v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    perform public.raise_app_error('VALIDATION', 'Enter a valid support email address.', 400);
  end if;

  v_timezone := coalesce(nullif(p_payload->>'timezone', ''), v_org.timezone);
  if not exists (select 1 from pg_timezone_names where name = v_timezone) then
    perform public.raise_app_error('VALIDATION', 'Choose a valid IANA timezone.', 400);
  end if;

  v_prefix := upper(regexp_replace(coalesce(nullif(p_payload->>'ticket_prefix', ''), v_org.settings->>'ticket_prefix', 'NX'), '[^A-Za-z0-9]', '', 'g'));
  v_prefix := left(coalesce(nullif(v_prefix, ''), 'NX'), 4);
  v_auto_close := least(60, greatest(1, coalesce((p_payload->>'auto_close_days')::integer, (v_org.settings->>'auto_close_days')::integer, 7)));
  v_reopen := least(60, greatest(1, coalesce((p_payload->>'reopen_window_days')::integer, (v_org.settings->>'reopen_window_days')::integer, 7)));

  update public.organisations set
    name = v_name,
    industry = case when p_payload ? 'industry' then trim(p_payload->>'industry') else industry end,
    website = case when p_payload ? 'website' then trim(p_payload->>'website') else website end,
    support_email = v_email,
    phone = case when p_payload ? 'phone' then trim(p_payload->>'phone') else phone end,
    address = case when p_payload ? 'address' then trim(p_payload->>'address') else address end,
    timezone = v_timezone,
    settings = v_org.settings || jsonb_build_object(
      'ticket_prefix', v_prefix,
      'auto_close_days', v_auto_close,
      'reopen_window_days', v_reopen,
      'allow_employee_priority', case when p_payload ? 'allow_employee_priority'
        then (p_payload->>'allow_employee_priority')::boolean
        else coalesce((v_org.settings->>'allow_employee_priority')::boolean, false) end
    ),
    updated_at = now()
  where id = v_org.id
  returning * into v_org;

  perform public.write_audit('ORGANISATION_UPDATED', v_org.id, 'organisation', v_org.id::text,
    jsonb_build_object('name', v_name, 'timezone', v_timezone, 'prefix', v_prefix), v_user);
  return to_jsonb(v_org);
end $$;

-- ---------------------------------------------------------------------------
-- Workflow rules
-- ---------------------------------------------------------------------------
create or replace function public.api_list_workflow_rules()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_org uuid := public.active_org_id();
  v_rules jsonb;
  v_teams jsonb;
begin
  perform public.assert_permission('WORKFLOW_MANAGE');
  if v_org is null then return jsonb_build_object('rules', '[]'::jsonb, 'teams', '[]'::jsonb); end if;

  select coalesce(jsonb_agg((to_jsonb(r) - 'trigger_event') || jsonb_build_object(
      'trigger_type', r.trigger_event,
      'team', (select to_jsonb(t) from public.teams t where t.id = nullif(r.actions->>'assign_team', '')::uuid)
    ) order by r.sort, r.created_at), '[]'::jsonb)
  into v_rules
  from public.workflow_rules r where r.organisation_id = v_org;

  select coalesce(jsonb_agg(to_jsonb(t) order by t.name), '[]'::jsonb) into v_teams
  from public.teams t where t.organisation_id = v_org;
  return jsonb_build_object('rules', v_rules, 'teams', v_teams);
end $$;

create or replace function public.api_save_workflow_rule(p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_id uuid := nullif(p_payload->>'id', '')::uuid;
  v_name text := trim(coalesce(p_payload->>'name', ''));
  v_trigger text := case when p_payload->>'trigger_type' in ('TICKET_CREATED', 'SLA_APPROACHING', 'TICKET_ESCALATED')
    then p_payload->>'trigger_type' else 'TICKET_CREATED' end;
  v_rule public.workflow_rules;
begin
  perform public.assert_permission('WORKFLOW_MANAGE');
  v_org := public.assert_write();
  if char_length(v_name) < 3 then
    perform public.raise_app_error('VALIDATION', 'Give the rule a name.', 400);
  end if;

  if v_id is not null then
    update public.workflow_rules set
      name = v_name, trigger_event = v_trigger,
      conditions = case when jsonb_typeof(p_payload->'conditions') = 'object' then p_payload->'conditions' else '{}'::jsonb end,
      actions = case when jsonb_typeof(p_payload->'actions') = 'object' then p_payload->'actions' else '{}'::jsonb end,
      active = coalesce((p_payload->>'active')::boolean, true),
      updated_at = now()
    where id = v_id and organisation_id = v_org
    returning * into v_rule;
    if v_rule.id is null then
      perform public.raise_app_error('NOT_FOUND', 'Workflow rule not found.', 404);
    end if;
  else
    insert into public.workflow_rules (organisation_id, name, trigger_event, conditions, actions, active)
    values (v_org, v_name, v_trigger,
      case when jsonb_typeof(p_payload->'conditions') = 'object' then p_payload->'conditions' else '{}'::jsonb end,
      case when jsonb_typeof(p_payload->'actions') = 'object' then p_payload->'actions' else '{}'::jsonb end,
      coalesce((p_payload->>'active')::boolean, true))
    returning * into v_rule;
  end if;

  perform public.write_audit('WORKFLOW_RULE_SAVED', v_org, 'workflow_rule', v_rule.id::text,
    jsonb_build_object('name', v_name, 'trigger', v_trigger), v_user);
  return (to_jsonb(v_rule) - 'trigger_event') || jsonb_build_object('trigger_type', v_rule.trigger_event);
end $$;

create or replace function public.api_toggle_workflow_rule(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_rule public.workflow_rules;
begin
  perform public.assert_permission('WORKFLOW_MANAGE');
  v_org := public.assert_write();
  select * into v_rule from public.workflow_rules where id = p_id and organisation_id = v_org for update;
  if v_rule.id is null then
    perform public.raise_app_error('NOT_FOUND', 'Workflow rule not found.', 404);
  end if;
  update public.workflow_rules set active = not active, updated_at = now()
  where id = p_id returning * into v_rule;
  perform public.write_audit('WORKFLOW_RULE_TOGGLED', v_org, 'workflow_rule', v_rule.id::text,
    jsonb_build_object('active', v_rule.active), v_user);
  return (to_jsonb(v_rule) - 'trigger_event') || jsonb_build_object('trigger_type', v_rule.trigger_event);
end $$;

create or replace function public.api_delete_workflow_rule(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
begin
  perform public.assert_permission('WORKFLOW_MANAGE');
  v_org := public.assert_write();
  delete from public.workflow_rules where id = p_id and organisation_id = v_org;
  perform public.write_audit('WORKFLOW_RULE_DELETED', v_org, 'workflow_rule', p_id::text, null, v_user);
  return jsonb_build_object('ok', true);
end $$;
