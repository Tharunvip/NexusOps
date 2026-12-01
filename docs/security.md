# Security

## Trust boundaries

```text
React browser (untrusted)
  Supabase Auth session
  publishable/anon key
  user JWT
        |
        |  /api/rpc(action, payload, bearer JWT)
        v
Spring Boot gateway (untrusted relay)
  public anon key only
  forwards user JWT to PostgREST
        |
        |  RLS-protected api_call(action, payload)
        |  Edge Function POST with bearer JWT
        v
PostgreSQL (trusted)
  derives user from auth.uid()
  derives tenant from workspace_contexts
  derives role from user_roles
  re-checks every permission and invariant
        |
        v
service_role operations (Edge Functions only)
```

The browser is treated as hostile. It can modify JavaScript, replay requests, tamper with localStorage, change route hashes and call the Supabase REST endpoint directly. Nothing in a request body is treated as authority.

The Spring Boot API is also treated as an untrusted relay: it never has a database password or service-role key and forwards the user's JWT with the public Supabase key. PostgREST validates the JWT and Postgres re-checks tenant scope and permissions. `/api/config` exposes only the project URL and publishable/anon key; secret-key formats and legacy JWTs with a `service_role` claim are withheld.

## Authentication

Supabase Auth owns credentials, email confirmation, recovery and JWT issuance. The browser only uses the publishable/anon key.

- Sign-up records the organisation name, timezone and industry in user metadata.
- If email confirmation is enabled, the account is confirmed before the workspace is created.
- On the first authenticated bootstrap with no workspace, the adapter completes self-service registration from that metadata once.
- Invitation acceptance is defined as the invitee's first successful bootstrap: `api_bootstrap` flips `INVITED` memberships to `ACTIVE` and writes an `INVITE_ACCEPTED` audit entry.
- Password reset uses Supabase recovery links and the dedicated `reset-password.html` callback.
- Sign-out clears the Supabase session and the server-side workspace context is revalidated on the next bootstrap.

The application does not implement its own password store, token signing or session cookie.

## Authorisation

Roles are data, not client claims. `user_roles` links a user to a role within an organisation; the global platform role has a null organisation. The active role is selected server-side through `workspace_contexts`.

Every RPC calls at least one of:

- `assert_permission(code)`;
- `assert_write()` for tenant writes;
- `assert_platform_permission(code)` for platform operations;
- `visible_ticket(id)` / `assert_same_org(id)` for record-level scope.

The UI permission checks exist only to hide actions the user cannot perform. Removing a button does not grant anything, and forging a request does not bypass the database checks.

## Row-level security

RLS is forced on every application table. Reads are permitted only when the row belongs to the active tenant and the caller has the required visibility. Employees see their own tickets. Agents see assigned and team tickets. Team leaders see their team. Department managers see their department. Organisation-wide viewers see the tenant. Platform administrators see platform records, and tenant records only through explicit support grants.

Internal comments are a separate policy. A user without `TICKET_ADD_INTERNAL_NOTE` cannot select internal rows even if they guess the ticket id. Attachments and history inherit ticket visibility.

The browser cannot insert, update or delete any table directly. `authenticated` receives `SELECT` only. This removes an entire class of IDOR and tenant-confusion bugs because writes cannot name a different organisation in the first place.

## RPC hardening

- Functions are `SECURITY DEFINER` with `set search_path = public, pg_temp`.
- Arguments are validated before use: UUID casts, enum membership, string lengths, numeric bounds and date parsing.
- Tenant and actor identifiers are never accepted as authority; they are derived from `auth.uid()` and `workspace_contexts`.
- Optimistic locking prevents stale overwrites.
- Unique constraints and explicit conflict errors handle races.
- Mutating functions write audit rows and notifications in the same transaction.
- Errors are stable codes, not raw SQL or stack traces.
- Internal helpers such as `write_audit` and `create_notification` are not executable by `authenticated`; only `api_call` and the RLS helper allowlist are granted.

## Platform administration

Platform privileges are never auto-granted to the first registrant. A platform super admin must be provisioned explicitly with the service-role script:

```powershell
$env:SUPABASE_URL="https://<project>.supabase.co"
$env:SUPABASE_SERVICE_ROLE_KEY="<service_role key>"
node scripts/grant-platform-admin.mjs --email ops@example.com --dry-run
node scripts/grant-platform-admin.mjs --email ops@example.com
```

The script validates the URL, refuses a publishable key, prints what it will change in dry-run mode and supports `--revoke`.

## Support access

Platform staff cannot browse a tenant just because they are platform administrators. Access requires a grant:

1. The platform admin records a reason and a duration (30, 60, 120 or 240 minutes).
2. A `support_access_grants` row is created with `granted_at`, `expires_at`, `revoked_at` and the actor.
3. The workspace key `PLATFORM_SUPER_ADMIN:<orgId>` becomes available.
4. The session is read-only: `has_permission` returns only the support read subset, and every write RPC calls `assert_write()` which rejects it.
5. Grants can be revoked immediately and expire automatically.
6. Grant creation, entry and revocation are audited.

Support sessions cannot run platform lifecycle actions, cannot export audit logs and cannot invite or change users.

## Storage

Three buckets are created as private:

| Bucket | Limit | Purpose |
| --- | --- | --- |
| `ticket-attachments` | 5 MB | Ticket files |
| `knowledge-media` | 10 MB | Knowledge article media |
| `avatars` | 2 MB | Profile images |

Object keys are structured as `{organisation_id}/tickets/{ticket_id}/{timestamp}-{file_name}`. Storage policies derive tenant and ticket scope from that path and from RLS visibility. Downloads use signed URLs with a 300-second lifetime. No public bucket URL is used.

Uploads are checked in the adapter for type and size before the storage call; the bucket limits are the backstop. HTML and SVG uploads should be treated as untrusted content if they are ever rendered.

## Secrets

Only the Supabase URL and publishable/anon key belong in the browser. The configuration generator rejects values that look like a `service_role` or secret key.

Server-only secrets:

- `SUPABASE_SERVICE_ROLE_KEY` - Edge Functions and operational scripts;
- `APP_URL` - public application base URL used in invitation and recovery links;
- `APP_ORIGIN` - exact browser origin allowed by Edge Function CORS.

`APP_ORIGIN` defaults to `*` if unset. Set it explicitly in production, for example `https://nexusops.example.com`.

Never commit `.env.local`, service keys, database passwords or SMTP credentials. Rotate any secret that has been exposed.

## Auditability

Audit entries record actor, organisation, action, target, metadata, timestamp and source IP where available. Events include login outcomes, ticket creation and transitions, internal notes, role changes, invitations, SLA and category changes, organisation profile changes, platform decisions, subscription changes and support access.

The browser can only read audit rows. The UI provides CSV export for authorised tenant users; support sessions cannot export. Retention should be configured with the organisation's policy and the storage/backup plan.

## Residual risks and required production checks

These are known gaps or items that must be verified against the real project:

1. **Migrations have not been executed here.** Apply them to a disposable Supabase project and inspect for SQL errors, missing grants and policy mistakes.
2. **Edge Functions have not been invoked here.** Deploy them and test authenticated, unauthenticated, cross-tenant and support-session requests.
3. **CORS defaults to `*`.** Set `APP_ORIGIN` to the exact production origin.
4. **No application-level rate limiter.** Rely on Supabase Auth rate limits and put a CDN/WAF rate limit in front of the Edge Functions and REST endpoint.
5. **No CSP in the bundled server.** Configure HTTPS, HSTS and Content-Security-Policy at the host. Inline style attributes currently require a permissive style policy.
6. **Audit immutability is grant-based.** The browser cannot mutate audit rows, but service-role operators can. Restrict service-role usage and export audit records to immutable storage if required.
7. **Demo mode is not secure storage.** It is local browser data with a fixed demo password. Never treat demo mode as production.
8. **Storage scanning is not included.** Add malware scanning or a quarantined upload flow if attachments are accepted from external users.
9. **Email deliverability depends on project SMTP.** Configure a verified sender and test invitation and recovery links.
10. **Realtime policies should be re-checked.** Confirm that only the intended tables are published and that RLS applies to realtime subscriptions.

## Verification checklist

Run these against a disposable project before launch:

- Employee cannot read another employee's ticket by id.
- Employee cannot read internal notes or internal-only attachments.
- Agent cannot read a ticket outside their team.
- Department manager cannot read another department.
- Tenant admin cannot read another organisation.
- Platform admin without a grant is redirected to `/forbidden` inside a tenant.
- Support session can read the tenant dashboard but every mutation returns `READ_ONLY_SUPPORT`.
- Support grant expires and access disappears.
- Revoked grant disappears immediately.
- A non-`ROLE_MANAGE` inviter cannot invite a privileged role.
- A seat limit rejects an invitation.
- Duplicate invitation returns `DUPLICATE_MEMBER`.
- Stale ticket update returns `CONFLICT`.
- Suspended organisation rejects writes.
- Private bucket objects cannot be fetched without a signed URL.
- Signed URL expires.
- Direct `POST`/`PATCH`/`DELETE` to PostgREST tables is rejected for `authenticated`.
- Direct execution of `write_audit` and `create_notification` is rejected.
- `service_register_invite` and other `service_*` functions are rejected for `authenticated`.
