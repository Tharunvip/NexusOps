# Deployment and operations

This is the production runbook for NexusOps. The demo runs with no cloud services; the Supabase path below is the real deployment.

> **Verification status:** the migrations, policies, RPCs and Edge Functions in this repository have been statically reviewed and syntax-checked, but they have **not** been executed against a live Supabase project from the development machine that produced them. Docker, the Supabase CLI and project credentials were unavailable. Treat the first deployment as a staging exercise and complete the verification checklist before production.

## 0. Prerequisites

- Node.js 20 or newer (`node --version`).
- Java 17 or newer (`java -version`) for the React/Spring Boot application. The checked-in Maven Wrapper provisions Maven 3.9.9.
- A Supabase project (free tier is enough for staging).
- The project reference, project URL and **publishable/anon** key.
- The database password, used by the CLI for `db push`.
- Supabase CLI. Docker is only required for local Supabase; it is not required to push migrations or deploy functions to a hosted project.

```powershell
node --version
npm install -g supabase
supabase --version
```

If global npm installs are restricted, use `npx supabase <command>` everywhere instead of `supabase <command>`.

## 1. Local demo (no Supabase)

```powershell
cd C:\Users\vipth\OneDrive\Desktop\PS
npm run dev
```

Open <http://127.0.0.1:4173/>. If `js/config/runtime-config.js` is absent, the app runs in demo mode with the seeded accounts in `README.md`.

Useful checks:

```powershell
npm test
npm run test:e2e
npm run seed:demo
```

The dev server binds to `127.0.0.1` by default. Use `$env:HOST="0.0.0.0"` only when you intentionally want LAN access.

## 1a. React and Spring Boot development

The React development server proxies `/api` to the Spring Boot service. Create `.env.local` as described in section 6 and apply the database migrations before using authenticated features.

Start the API from the repository root in one PowerShell terminal:

```powershell
.\backend\mvnw.cmd -f .\backend\pom.xml spring-boot:run
```

In another terminal:

```powershell
npm --prefix web install
npm run dev:react
```

Open <http://127.0.0.1:5173/>. Spring loads `.env.local` when launched from the repository root. The React app obtains its public Supabase config from `/api/config`; all data calls go through `/api/rpc` and carry the current user's bearer token. The legacy full module demo is available separately by running `npm run dev` and opening <http://127.0.0.1:4173/app.html>.

Build the static React bundle into Spring Boot resources, then package the executable JAR:

```powershell
npm run build:react
.\backend\mvnw.cmd -f .\backend\pom.xml package
java -jar backend\target\nexusops-api-1.0.0.jar
```

Set `CORS_ALLOWED_ORIGINS` to the exact production origin when the React frontend and API are hosted on different origins. When Spring Boot serves both the API and React bundle from one origin, no cross-origin access is needed.

## 2. Create and configure the Supabase project

1. Create a project at <https://supabase.com/dashboard>.
2. Save the project reference (`https://supabase.com/dashboard/project/<ref>`).
3. Copy the project URL and publishable/anon key from **Project Settings -> API Keys**.
4. Keep the `service_role` key out of the repository and out of every browser file.

### Link the CLI

```powershell
cd C:\Users\vipth\OneDrive\Desktop\PS
supabase login
supabase link --project-ref <project-ref>
```

`link` asks for the database password. If the project uses the new key format, the CLI may also ask for an access token; `supabase login` creates one.

### Apply migrations

Migrations are additive and must run in filename order:

```text
0001_extensions_enums.sql
0002_schema.sql
0003_reference_data.sql
0004_helpers.sql
0005_rls.sql
0006_triggers.sql
0007_session_rpc.sql
0008_ticket_rpc.sql
0009_admin_rpc.sql
0010_insights_rpc.sql
0011_platform_rpc.sql
0012_api_call.sql
0013_storage.sql
0014_grants_realtime.sql
0015_service_ops.sql
```

```powershell
supabase db push --include-all
```

`--include-all` is useful on a fresh project. Do not edit an already-applied migration in a shared environment; add the next numbered corrective migration instead.

If the CLI cannot reach the database directly, run the files in order in the dashboard **SQL Editor**. Paste one file at a time, run it, confirm success, then continue. Do not skip `0014_grants_realtime.sql`; without it the browser has no function grants.

Check the result:

```sql
select count(*) as tables
from information_schema.tables
where table_schema = 'public' and table_type = 'BASE TABLE';

select proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and proname like 'api\_%' escape '\'
order by proname;

select tablename, rowsecurity
from pg_tables where schemaname = 'public' order by tablename;

select id, name, public from storage.buckets order by id;
```

Expected: 35 application tables, every table with `rowsecurity = true`, and three private buckets (`ticket-attachments`, `knowledge-media`, `avatars`).

## 3. Auth configuration

In **Authentication -> URL Configuration**:

- **Site URL**: `https://your-app.example.com`
- **Redirect URLs** (add every environment):
  - `http://127.0.0.1:4173/**`
  - `http://localhost:4173/**`
  - `http://127.0.0.1:5173/**`
  - `http://localhost:5173/**`
  - `https://your-app.example.com/**`
  - `https://your-app.example.com/login.html`
  - `https://your-app.example.com/reset-password.html`

The invitation and recovery flows redirect to `/login.html` and `/reset-password.html`.

In **Authentication -> Providers -> Email**:

- Enable email/password.
- Decide whether email confirmation is required. If it is, the account must confirm before the workspace is created; the UI shows a pending-confirmation message.
- Configure custom SMTP (sender domain, SPF/DKIM/DMARC) before inviting real users. Default Supabase mail is rate-limited and not suitable for production.
- Review Auth rate limits and enable CAPTCHA if the sign-up page is public.

The app never stores passwords or signs tokens itself; Supabase Auth owns credentials, confirmation and recovery.

## 4. Edge Functions

Deploy each function:

```powershell
supabase functions deploy invite-user --project-ref <project-ref>
supabase functions deploy admin-organisation --project-ref <project-ref>
supabase functions deploy sla-sweep --project-ref <project-ref>
```

The functions use `_shared/context.ts` and `_shared/http.ts` from the same directory; deploy from the repository root so the shared imports are bundled.

### Secrets

Supabase injects `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` into deployed functions. Do not create a project secret that duplicates the service key unless your platform requires it.

Set the application-specific values:

```powershell
supabase secrets set APP_URL="https://your-app.example.com" --project-ref <project-ref>
supabase secrets set APP_ORIGIN="https://your-app.example.com" --project-ref <project-ref>
```

- `APP_URL` builds invitation and recovery links.
- `APP_ORIGIN` is the exact browser origin allowed by CORS. If unset, CORS falls back to `*`; that is acceptable for a short staging test only.

Verify the functions reject unauthenticated calls:

```powershell
Invoke-RestMethod -Method Post `
  -Uri "https://<project-ref>.supabase.co/functions/v1/invite-user" `
  -Headers @{ 'Content-Type' = 'application/json' } `
  -Body '{}'
```

This should return a JSON error with status 401/403, not an HTML page or a stack trace.

### Function responsibilities

| Function | Purpose | Authorization |
| --- | --- | --- |
| `invite-user` | Create/resend invitations using the Auth admin API | `USER_MANAGE`; `ROLE_MANAGE` for privileged roles |
| `admin-organisation` | Approve, reject, suspend, reactivate tenants | Platform `ORG_APPROVE` |
| `sla-sweep` | Evaluate SLA timers and raise warnings/breaches | Service-role scheduler or platform `PLATFORM_MANAGE` |

## 5. Storage

Migration `0013_storage.sql` creates the buckets and policies. Confirm in **Storage**:

- all three buckets are **private**;
- uploads are scoped to `{organisation_id}/tickets/{ticket_id}/...`;
- downloads use signed URLs (300 seconds in the adapter), never public URLs;
- the file size limits are 5 MB (ticket), 10 MB (knowledge) and 2 MB (avatars).

If a bucket is missing, rerun `0013_storage.sql`. If uploads fail with 403, check that the object key starts with the caller's organisation id and that the ticket belongs to that tenant.

## 6. Frontend configuration

Create `.env.local` from `.env.example`:

```powershell
Copy-Item .env.example .env.local
notepad .env.local
```

Set:

```ini
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_ANON_KEY=<publishable or anon key>
NEXUSOPS_MODE=supabase
NEXUSOPS_ENV=production
```

Then generate the browser configuration:

```powershell
npm run config
```

This writes `js/config/runtime-config.js` for the compatibility app. The generator refuses secret keys, legacy service-role JWTs and malformed JWT-shaped keys, as well as `NEXUSOPS_MODE=supabase` without a URL and key. Spring Boot reads the same URL and publishable/anon key from `.env.local` and serves them to React through `/api/config`.

Never place `SUPABASE_SERVICE_ROLE_KEY` in `runtime-config.js`, any browser file or the Spring Boot application configuration. The Spring gateway intentionally uses only the publishable/anon key plus each user's Supabase access token. The service key belongs only in Edge Function secrets and a local shell used by operational scripts.

## 7. Deploy the React and Spring Boot application

Build the React bundle and package the Spring Boot JAR:

```powershell
npm --prefix web install
npm run build:react
.\backend\mvnw.cmd -f .\backend\pom.xml package
```

Deploy `backend\target\nexusops-api-1.0.0.jar` to a Java 17+ runtime and start it with:

```powershell
$env:SUPABASE_URL = "https://<project-ref>.supabase.co"
$env:SUPABASE_ANON_KEY = "<publishable-or-anon-key>"
$env:CORS_ALLOWED_ORIGINS = "https://your-app.example.com"
java -jar backend\target\nexusops-api-1.0.0.jar
```

Put the app behind an HTTPS reverse proxy/load balancer with HSTS. Keep all service-role, database and SMTP credentials out of this API process. The JAR serves the React static bundle and `/api/**` from the same origin.

## 8. Deploy the compatibility static site

Upload only the runtime files:

```text
app.html
index.html
login.html
register.html
forgot-password.html
reset-password.html
js/
css/
assets/
```

Do **not** upload:

```text
.env.local
supabase/
scripts/
tests/
docs/
package.json
.git/
```

These contain repository tooling, migrations and test data and must not be publicly readable. The included dev server enforces this allowlist; configure your static host equivalently.

Recommended host settings:

- HTTPS only, HSTS enabled.
- SPA fallback is unnecessary because routing is hash-based, but `app.html` must be reachable directly.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`.
- A Content-Security-Policy. The app uses some inline `style` attributes, so `style-src 'unsafe-inline'` is currently required unless those attributes are migrated.
- Long cache for `js/vendor/*`; short cache or revalidation for application JS during rollout.

If the site is under a sub-path, set `NEXUSOPS_BASE_PATH` before `npm run config` and ensure the host serves the files at that path.

## 9. First workspace and platform administrator

1. Open the deployed site and register an organisation.
2. Confirm the email if confirmation is enabled, then sign in.
3. The first user becomes `ORGANISATION_ADMIN` for the new tenant.
4. The organisation starts `PENDING`. Approve it from the platform workspace or with the database/Edge tooling described below.
5. Grant platform administration explicitly. This is never automatic.

```powershell
$env:SUPABASE_URL = "https://<project-ref>.supabase.co"
$env:SUPABASE_SERVICE_ROLE_KEY = "<service-role key>"

node scripts/grant-platform-admin.mjs --email owner@example.com --dry-run
node scripts/grant-platform-admin.mjs --email owner@example.com

Remove-Item Env:\SUPABASE_URL
Remove-Item Env:\SUPABASE_SERVICE_ROLE_KEY
```

Revoke with `--revoke`. The script validates the URL, rejects a publishable key, and prints the planned change in dry-run mode.

The first platform administrator can then approve/reject tenants, manage subscriptions, grant time-limited support access and run the SLA sweep from the UI.

## 10. Scheduler for SLA sweep

Choose one scheduler.

### External scheduler

Any cron service that can POST with a bearer token:

```text
POST https://<project-ref>.supabase.co/functions/v1/sla-sweep
Authorization: Bearer <service_role_key>
Content-Type: application/json
{}
```

Run every 5-15 minutes. Keep the service key in the scheduler's secret store, never in the URL.

### pg_cron + pg_net

Enable the `pg_cron` and `pg_net` extensions in the dashboard, store the URL and key in Vault, then schedule:

```sql
select vault.create_secret('https://<project-ref>.supabase.co', 'nexusops_url');
select vault.create_secret('<service_role_key>', 'nexusops_service_key');

select cron.schedule(
  'nexusops-sla-sweep',
  '*/10 * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'nexusops_url')
           || '/functions/v1/sla-sweep',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'nexusops_service_key')
    ),
    body := '{}'::jsonb
  );
  $$
);
```

Check the job and recent runs:

```sql
select jobid, jobname, schedule, active from cron.job;
select status, return_message, start_time
from cron.job_run_details order by start_time desc limit 10;
```

`net.http_post` is asynchronous; the HTTP result appears in `net._http_response`, not in the cron return value. A failure to run the sweep delays warnings and breach timestamps, but does not corrupt data; the next run reconciles.

## 11. Verification checklist

Run these before calling the deployment production-ready.

### Authentication and onboarding

- [ ] Register a new organisation; confirm the email path works.
- [ ] First bootstrap creates exactly one organisation, one subscription, one admin membership and default configuration.
- [ ] The workspace shows `PENDING` and writes are blocked until approval.
- [ ] Password reset delivers a link that opens `reset-password.html` and sets a new password.
- [ ] Sign-out clears the session and a protected URL redirects to `login.html`.

### Tenant isolation

- [ ] Employee A cannot select employee B's ticket by id.
- [ ] Employee cannot select `INTERNAL` comments or internal-only attachments.
- [ ] Agent cannot read a ticket outside their assigned/team scope.
- [ ] Department manager cannot read another department.
- [ ] Tenant administrator cannot read another organisation's rows.
- [ ] Cross-tenant ticket ids return no row or `FORBIDDEN`, never data.

### Direct API hardening

- [ ] `authenticated` has `SELECT` only on application tables.
- [ ] `POST`, `PATCH` and `DELETE` to PostgREST tables return 401/403.
- [ ] Direct execution of `write_audit`, `create_notification` and every `service_*` function is denied for `authenticated`.
- [ ] `anon` cannot execute application functions.

### Tickets and SLA

- [ ] Create an incident and a service request.
- [ ] First staff reply sets first response; employee reply does not.
- [ ] Waiting states pause the resolution clock; resuming extends the due time.
- [ ] A stale `version` returns `CONFLICT` and does not overwrite.
- [ ] Reopen inside and outside the configured window behaves correctly.
- [ ] The SLA sweep returns non-zero counts and records warnings/breaches.
- [ ] A second run does not duplicate the same warning.

### Approvals

- [ ] A catalogue request creates the expected ordered steps and skips a self-approver.
- [ ] A non-approver receives `FORBIDDEN`.
- [ ] An earlier pending step blocks a later decision.
- [ ] Rejection requires a comment, marks later steps skipped and notifies the requester.
- [ ] Final approval moves the request to `IN_FULFILMENT`.
- [ ] Decisions appear in ticket history and audit.

### Invitations and roles

- [ ] A `USER_MANAGE`-only user cannot invite a privileged role.
- [ ] `PLATFORM_SUPER_ADMIN` cannot be invited from a tenant.
- [ ] Seat limit and duplicate membership return `SEAT_LIMIT` / `DUPLICATE_MEMBER`.
- [ ] A failed invitation leaves no orphan auth user.
- [ ] Invitee's first sign-in flips `INVITED` to `ACTIVE` and writes `INVITE_ACCEPTED`.
- [ ] A resend for a confirmed account sends a recovery link.

### Platform and support access

- [ ] A tenant admin cannot open `/platform/*`.
- [ ] Platform admin without a grant is denied inside a tenant.
- [ ] Support grant requires a reason and 15-240 minutes.
- [ ] Entering the grant is read-only; every mutation returns `READ_ONLY_SUPPORT`.
- [ ] Revoking the grant removes access immediately.
- [ ] An expired grant removes access.
- [ ] Grant, entry and revocation appear in audit.
- [ ] Suspend blocks writes; reactivate restores them; both are audited.
- [ ] Subscription seat changes respect active members and plan limits.

### Storage

- [ ] An uploaded attachment downloads through a signed URL.
- [ ] The signed URL expires after 300 seconds.
- [ ] The object cannot be fetched without a signed URL.
- [ ] A user from another tenant cannot upload to the path or download the object.
- [ ] Oversized or disallowed files are rejected before upload and by the bucket limit.

### Operations

- [ ] `sla-sweep` runs from the scheduler with only the service key.
- [ ] `sla-sweep` rejects a normal user without `PLATFORM_MANAGE`.
- [ ] CORS allows only the production origin.
- [ ] No `service_role` key, database password or SMTP credential is present in the deployed static files.
- [ ] Repository files (`.env.local`, `supabase/`, `tests/`, `scripts/`) return 404 from the site.
- [ ] Backups are enabled and a restore drill has been completed (`docs/backup.md`).

## 12. Troubleshooting

### The app still runs in demo mode

- `js/config/runtime-config.js` is missing or cached. Run `npm run config` and hard-refresh.
- `NEXUSOPS_MODE` is neither `supabase` nor `demo`; the generator falls back to detection.
- The URL or key is empty. The generator writes `mode: "demo"` when both are blank.

### Every call returns 401 / "Invalid JWT"

- The anon/publishable key in `runtime-config.js` does not belong to the project URL.
- The user session expired; sign in again.
- A hand-written request omitted the `apikey` and `Authorization` headers.

### `api_call` is missing / 404

Migrations were not applied in order, or `0012_api_call.sql` failed. Check `pg_proc` for `api_call` and rerun the migration in the SQL Editor.

### `permission denied for function ...`

`0014_grants_realtime.sql` did not run, or a new function was created without a grant. The browser should only execute `api_call` and the RLS helper allowlist. Revoke `public`, `anon`, `authenticated` from internal helpers and grant only the intended role.

### Reads return no rows

- The user has no active workspace membership; check `memberships` and `workspace_contexts`.
- The organisation is `PENDING` or `SUSPENDED`; check its status.
- RLS is doing its job: confirm the row belongs to the active tenant and the caller has the required visibility.
- The workspace key points at the wrong tenant; switch workspace and reload.

### Writes return `READ_ONLY_SUPPORT`

The active workspace is a support grant. Leave the support workspace or ask the platform admin to revoke the grant.

### Writes return `ORG_SUSPENDED` / `ORG_PENDING`

The tenant lifecycle status blocks changes. Approve or reactivate the organisation.

### Invitations fail

- `INVITE_FAILED` usually means SMTP is unconfigured or the address already has an auth account. Check Auth logs and the function logs.
- `PROFILE_REQUIRED` means the auth trigger did not create the profile; check the `on_auth_user_created` trigger and the auth user.
- `SEAT_LIMIT` / `DUPLICATE_MEMBER` are intentional; adjust the plan or the member.
- CORS errors mean `APP_ORIGIN` does not match the browser origin exactly (scheme, host and port).

### Storage upload fails

- The bucket is not private or does not exist: rerun `0013_storage.sql`.
- The path does not start with the caller's organisation id.
- The file exceeds the bucket limit.
- The attachment row is written after upload; if the row insert fails, the object may be orphaned. Clean it up from Storage and retry.

### Realtime does not refresh

- Confirm the table is in the `supabase_realtime` publication (`0014_grants_realtime.sql`).
- Confirm RLS allows the row; realtime applies RLS.
- The client also refreshes on window focus and after mutations, so a missing realtime event is a latency issue, not data loss.

### Dates look wrong

All timestamps are stored as UTC `timestamptz`. The UI formats in the organisation or browser timezone. If a business-calendar target looks off, check the calendar's IANA timezone and holiday list, not the timestamp.

### SLA policy cannot be saved

Only one **active** policy per priority is allowed. Deactivate the existing policy first, or create the new one inactive.

### Migration fails halfway

Do not rerun blindly. Read the error, fix the cause, and apply a targeted corrective migration. On a disposable project, reset and reapply from `0001`. Never drop production tables to "fix" a migration without a verified backup.

## 13. Rollback and change management

- Static frontend: keep the previous deployment artifact and repoint the host; configuration is generated per environment, so roll back the generated `runtime-config.js` together with the JS.
- Edge Functions: redeploy the previous version or disable the function. The frontend surfaces the error rather than silently degrading.
- Database: migrations are additive. Prefer a forward corrective migration. For a failed release, restore from the pre-release backup into a new project, verify, then switch traffic.
- Never roll back by deleting an applied migration file; the migration history will disagree with the schema.

## 14. Production readiness gaps

These are deliberate, documented gaps for this build:

1. Live Supabase execution and the full verification checklist above are still required.
2. Email/push delivery is represented by `outbox_events` and `notification_deliveries`; no outbox worker is deployed.
3. Workflow rules are configurable but not executed (see `docs/workflows.md`).
4. No application-level rate limiter; use Supabase Auth limits plus a CDN/WAF in front of the API and functions.
5. No malware scanning for attachments.
6. No automated browser test suite in CI; the demo was tested interactively and with the scripts described in `README.md`.
7. Audit immutability is enforced by grants. Service-role operators can still change rows; export audit records to immutable storage if that threat matters.
