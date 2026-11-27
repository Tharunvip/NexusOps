-- ============================================================================
-- NexusOps 0006 — triggers, identity provisioning and audit outbox
-- ============================================================================

-- ---------------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array[
    'profiles','organisations','memberships','departments','teams','business_calendars',
    'sla_policies','ticket_categories','request_catalog','tickets','knowledge_articles',
    'workflow_rules','notification_preferences'
  ] loop
    execute format('drop trigger if exists %I_touch on public.%I', t, t);
    execute format(
      'create trigger %I_touch before update on public.%I for each row execute function public.touch_updated_at()',
      t, t
    );
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Auth → profile provisioning
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text;
  v_email text;
begin
  v_email := lower(coalesce(new.email, ''));
  v_name := coalesce(
    nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
    nullif(trim(new.raw_user_meta_data->>'name'), ''),
    split_part(v_email, '@', 1)
  );

  insert into public.profiles (id, email, full_name, title, phone, status)
  values (
    new.id,
    v_email,
    left(greatest(v_name, 'New user'), 120),
    coalesce(new.raw_user_meta_data->>'title', ''),
    coalesce(new.raw_user_meta_data->>'phone', ''),
    'ACTIVE'
  )
  on conflict (id) do update
    set email = excluded.email,
        full_name = case when public.profiles.full_name in ('', 'New user') then excluded.full_name else public.profiles.full_name end,
        updated_at = now();
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.handle_user_email_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.email is distinct from old.email then
    update public.profiles set email = lower(new.email), updated_at = now() where id = new.id;
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row execute function public.handle_user_email_change();

-- Platform administrators are granted explicitly with scripts/grant-platform-admin.mjs
-- (service role). There is intentionally no automatic "first user wins" path:
-- a self-registered tenant must never silently receive platform privileges.

-- ---------------------------------------------------------------------------
-- Outbox events for ticket changes (consumed by Edge Functions / workers)
-- ---------------------------------------------------------------------------
create or replace function public.ticket_outbox_trigger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    insert into public.outbox_events (organisation_id, aggregate_type, aggregate_id, event_type, payload)
    values (new.organisation_id, 'ticket', new.id, 'TicketCreated',
      jsonb_build_object('ticket_id', new.id, 'organisation_id', new.organisation_id, 'requester_id', new.requester_id));
    return new;
  end if;
  if new.status is distinct from old.status then
    insert into public.outbox_events (organisation_id, aggregate_type, aggregate_id, event_type, payload)
    values (new.organisation_id, 'ticket', new.id, 'TicketStatusChanged',
      jsonb_build_object('ticket_id', new.id, 'organisation_id', new.organisation_id, 'from', old.status, 'to', new.status, 'actor_id', auth.uid()));
  end if;
  if new.assigned_agent_id is distinct from old.assigned_agent_id then
    insert into public.outbox_events (organisation_id, aggregate_type, aggregate_id, event_type, payload)
    values (new.organisation_id, 'ticket', new.id, 'TicketAssigned',
      jsonb_build_object('ticket_id', new.id, 'organisation_id', new.organisation_id, 'agent_id', new.assigned_agent_id));
  end if;
  return new;
end $$;

drop trigger if exists tickets_outbox on public.tickets;
create trigger tickets_outbox
  after insert or update of status, assigned_agent_id on public.tickets
  for each row execute function public.ticket_outbox_trigger();

-- ---------------------------------------------------------------------------
-- Audit helper trigger for direct SQL changes (defence in depth; RPCs also
-- write richer audit records).
-- ---------------------------------------------------------------------------
create or replace function public.audit_ddl_noop()
returns trigger language plpgsql as $$
begin
  return coalesce(new, old);
end $$;
