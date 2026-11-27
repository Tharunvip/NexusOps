-- ============================================================================
-- NexusOps 0014 — grants and realtime
-- ============================================================================
-- Tighten the default Supabase posture:
--   * anon cannot read tenant tables or execute application functions;
--   * authenticated can read under RLS but cannot write directly;
--   * only `public.api_call` is callable by the browser, plus the small set of
--     helper functions that RLS policies must evaluate;
--   * service_role keeps full access for Edge Functions and operational jobs.
--
-- Anything that mutates data is a SECURITY DEFINER function reached through
-- api_call. Internal helpers are NOT executable by `authenticated`, so a
-- browser cannot call write_audit/create_notification directly through
-- PostgREST and forge audit entries or notifications.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Table and sequence privileges
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
grant select on all tables in schema public to authenticated;
revoke insert, update, delete, truncate on all tables in schema public from authenticated;
revoke all on all sequences in schema public from authenticated;

grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------
-- Start from a closed default: no function is callable unless explicitly
-- granted below. SECURITY DEFINER functions still call each other regardless
-- of the caller's EXECUTE privilege.
revoke execute on all functions in schema public from public, anon, authenticated;

-- The single supported browser entry point.
grant execute on function public.api_call(text, jsonb) to authenticated;

-- Helper functions that appear in RLS/storage policies. PostgreSQL evaluates
-- policy expressions with the caller's privileges, so these must be executable.
grant execute on function public.active_role_code() to authenticated;
grant execute on function public.active_org_id() to authenticated;
grant execute on function public.is_support_session() to authenticated;
grant execute on function public.is_platform_admin() to authenticated;
grant execute on function public.has_permission(text) to authenticated;
grant execute on function public.ticket_is_visible(public.tickets) to authenticated;

-- Read-only helpers used by the Edge Function context check. They do not
-- expose tenant data beyond the caller's own context.
grant execute on function public.current_profile() to authenticated;

-- Service role is the trusted server identity. It must be able to call every
-- helper (including write_audit/create_notification) and every RPC.
grant execute on all functions in schema public to service_role;

-- Future functions should follow the same closed-by-default rule. A new public
-- API function must be granted to authenticated explicitly in its migration.
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges in schema public grant execute on functions to service_role;

-- ---------------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------------
-- Notifications drive the in-app bell; ticket rows keep lists fresh between
-- tabs. Realtime still respects RLS, so subscribers only receive rows they
-- could select.
do $$
begin
  begin
    alter publication supabase_realtime add table public.notifications;
  exception when duplicate_object then null; when undefined_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.tickets;
  exception when duplicate_object then null; when undefined_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.ticket_comments;
  exception when duplicate_object then null; when undefined_object then null;
  end;
end $$;

alter table public.notifications replica identity full;
alter table public.tickets replica identity full;
alter table public.ticket_comments replica identity full;
