-- ============================================================================
-- NexusOps 0013 — private storage buckets and object policies
-- ============================================================================
-- Buckets are private. The browser never receives a public URL: the adapter
-- requests a 5-minute signed URL after RLS has authorised the ticket read.
--
-- Attachment object keys are structured as:
--   {organisation_id}/tickets/{ticket_id}/{timestamp}-{file_name}
-- which lets the policies derive tenant and ticket scope from the path itself.
-- ============================================================================

insert into storage.buckets (id, name, public, file_size_limit)
values
  ('ticket-attachments', 'ticket-attachments', false, 5242880),
  ('knowledge-media', 'knowledge-media', false, 10485760),
  ('avatars', 'avatars', false, 2097152)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit;

-- ---------------------------------------------------------------------------
-- ticket-attachments: read
-- ---------------------------------------------------------------------------
drop policy if exists nexusops_ticket_attachment_read on storage.objects;
create policy nexusops_ticket_attachment_read on storage.objects
for select to authenticated
using (
  bucket_id = 'ticket-attachments'
  and split_part(name, '/', 1) = public.active_org_id()::text
  and (
    public.is_support_session()
    or exists (
      select 1 from public.tickets t
      where split_part(name, '/', 3) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and t.id = split_part(name, '/', 3)::uuid
        and t.organisation_id = public.active_org_id()
        and t.deleted_at is null
        and public.ticket_is_visible(t)
    )
  )
);

-- ---------------------------------------------------------------------------
-- ticket-attachments: upload
-- Support sessions are read-only, so they cannot upload either.
-- ---------------------------------------------------------------------------
drop policy if exists nexusops_ticket_attachment_insert on storage.objects;
create policy nexusops_ticket_attachment_insert on storage.objects
for insert to authenticated
with check (
  bucket_id = 'ticket-attachments'
  and split_part(name, '/', 1) = public.active_org_id()::text
  and not public.is_support_session()
  and (
    public.has_permission('TICKET_CREATE')
    or public.has_permission('TICKET_ADD_PUBLIC_COMMENT')
    or public.has_permission('TICKET_ADD_INTERNAL_NOTE')
  )
  and exists (
    select 1 from public.tickets t
    where split_part(name, '/', 3) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and t.id = split_part(name, '/', 3)::uuid
      and t.organisation_id = public.active_org_id()
      and t.deleted_at is null
      and public.ticket_is_visible(t)
  )
);

-- Uploaders may retry/replace their own object while the ticket is visible.
drop policy if exists nexusops_ticket_attachment_update on storage.objects;
create policy nexusops_ticket_attachment_update on storage.objects
for update to authenticated
using (
  bucket_id = 'ticket-attachments'
  and split_part(name, '/', 1) = public.active_org_id()::text
  and not public.is_support_session()
  and exists (
    select 1 from public.ticket_attachments a
    where a.object_key = name and a.uploaded_by = auth.uid() and a.deleted_at is null
  )
)
with check (
  bucket_id = 'ticket-attachments'
  and split_part(name, '/', 1) = public.active_org_id()::text
  and not public.is_support_session()
);

drop policy if exists nexusops_ticket_attachment_delete on storage.objects;
create policy nexusops_ticket_attachment_delete on storage.objects
for delete to authenticated
using (
  bucket_id = 'ticket-attachments'
  and split_part(name, '/', 1) = public.active_org_id()::text
  and not public.is_support_session()
  and exists (
    select 1 from public.ticket_attachments a
    where a.object_key = name and a.uploaded_by = auth.uid() and a.deleted_at is null
  )
);

-- knowledge-media and avatars are populated by trusted server processes only.
-- Authenticated users may read their tenant's knowledge media; there is no
-- browser write policy for either bucket.
drop policy if exists nexusops_knowledge_media_read on storage.objects;
create policy nexusops_knowledge_media_read on storage.objects
for select to authenticated
using (
  bucket_id = 'knowledge-media'
  and split_part(name, '/', 1) = public.active_org_id()::text
);
