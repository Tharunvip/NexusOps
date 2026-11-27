# Backup and restore

NexusOps stores tenant data in PostgreSQL, files in Supabase Storage and identities in Supabase Auth. A complete recovery plan covers all three, plus the configuration needed to run the application.

> This runbook describes the procedures to use against a real Supabase project. They were not executed against a live project from this build environment; rehearse them on staging before relying on them.

## What must be protected

| Asset | Location | Backup method |
| --- | --- | --- |
| Application schema and data | PostgreSQL `public` schema | Managed backups / PITR, `supabase db dump` |
| Auth users, identities, sessions | Supabase Auth (`auth` schema, managed) | Managed backups; user inventory via Admin API |
| Attachments, knowledge media, avatars | Supabase Storage buckets | Object copy to a separate bucket/account |
| Edge Function source | Repository | Version control and release artifact |
| Edge Function secrets | Supabase project secrets | Password manager / secret store |
| Auth and SMTP configuration | Supabase dashboard | Documented configuration, exported where possible |
| Frontend configuration | `.env.local` + generated `runtime-config.js` | Secret store plus deployment artifact |
| Audit trail | `audit_logs` | Database backup, plus periodic immutable export |

The repository itself should be under version control. This working copy is not a git repository; initialise one and commit migrations, functions, frontend and docs before operating a real deployment.

## Recovery objectives

Agree these with the organisation and record them. Suggested starting points:

| Tier | RPO | RTO | Method |
| --- | --- | --- | --- |
| Development / demo | none | minutes | Reseed; no customer data |
| Staging | 24 hours | 4 hours | Daily managed backup + logical dump |
| Production, standard | 24 hours | 4 hours | Daily managed backup + storage copy |
| Production, critical | 5-15 minutes | 1-2 hours | PITR add-on + frequent storage sync |

RPO is the maximum acceptable data loss; RTO is the maximum acceptable downtime. PITR is a paid add-on and its availability depends on the plan. Confirm the current plan's retention in the Supabase dashboard rather than assuming.

## Supabase managed backups

Supabase can take automatic daily backups of the database. Availability, retention and PITR depend on the project plan.

1. Open **Project Settings -> Database -> Backups** (wording may vary by dashboard version).
2. Confirm automatic backups are enabled and note the retention window.
3. If PITR is required, enable the add-on and confirm the recovery window.
4. Download or restore a backup only into a non-production project first.

Managed backups are the primary recovery path for the database. They do not replace a copy of Storage objects or a copy of your configuration.

## Logical database backup

A logical dump is portable, auditable and useful for staging refreshes. Use the Supabase CLI against the linked project or an explicit connection string.

```powershell
cd C:\Users\vipth\OneDrive\Desktop\PS
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$dir = "C:\Backups\NexusOps\$stamp"
New-Item -ItemType Directory -Force -Path $dir | Out-Null

supabase db dump --linked -f "$dir\roles.sql" --role-only
supabase db dump --linked -f "$dir\schema.sql" --schema public
supabase db dump --linked -f "$dir\data.sql" --data-only --schema public

Get-ChildItem $dir | Get-FileHash -Algorithm SHA256 |
  ForEach-Object { "$($_.Hash)  $($_.Path)" } |
  Set-Content "$dir\SHA256SUMS.txt"
```

If `--linked` is unavailable, pass the connection string:

```powershell
supabase db dump --db-url "postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres" -f "$dir\schema.sql" --schema public
```

Do not put the database password in shell history on a shared machine. Prefer a temporary environment variable or the CLI's prompt:

```powershell
$env:PGPASSWORD = Read-Host "Database password" -AsSecureString
```

### What the dump contains

- `roles.sql` - database roles and grants, useful for a full self-managed restore.
- `schema.sql` - tables, types, functions, policies, triggers and grants in `public`.
- `data.sql` - rows in `public`, including audit logs and reference data.

The dump does **not** include Storage objects or a supported restore of Supabase Auth internals. Treat auth users as a separate asset.

### Restore a logical dump

Logical restore is appropriate for a disposable project or a controlled migration, not for a live production rollback.

```powershell
# Target must be an empty/new project. This overwrites objects.
psql "postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres" `
  -v ON_ERROR_STOP=1 `
  -f "C:\Backups\NexusOps\<stamp>\schema.sql"

psql "postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres" `
  -v ON_ERROR_STOP=1 `
  -f "C:\Backups\NexusOps\<stamp>\data.sql"
```

Notes:

- `psql` is not installed by default on Windows. Install PostgreSQL client tools or use the SQL Editor for smaller restores.
- The `public` schema dump assumes the Supabase-managed roles (`anon`, `authenticated`, `service_role`, `supabase_auth_admin`) already exist. Do not restore `roles.sql` into a managed Supabase project unless you know exactly why.
- Reapply migrations newer than the dump if you are restoring into a project that will continue to receive releases.
- Re-run the RLS and grant checks from `docs/deployment.md` afterwards. A dump can restore tables without the expected grants if it was taken incorrectly.

## Storage backup

Storage objects are not part of the database dump. Copy them to a separate bucket, project or cloud account.

### Option A - Supabase CLI storage commands

Check the commands available in your CLI version first:

```powershell
supabase storage --help
```

Then copy each bucket. The exact syntax varies by CLI version; a typical recursive copy is:

```powershell
supabase storage cp -r "ss:///ticket-attachments" "C:\Backups\NexusOps\$stamp\storage\ticket-attachments" --linked
supabase storage cp -r "ss:///knowledge-media" "C:\Backups\NexusOps\$stamp\storage\knowledge-media" --linked
supabase storage cp -r "ss:///avatars" "C:\Backups\NexusOps\$stamp\storage\avatars" --linked
```

If your CLI does not support recursive copy, use the S3-compatible endpoint described next.

### Option B - S3-compatible copy

Supabase Storage exposes an S3-compatible endpoint. Use `aws-cli`, `rclone` or any S3 client with the project's S3 access keys from the dashboard.

```powershell
$env:AWS_ACCESS_KEY_ID = "<storage access key>"
$env:AWS_SECRET_ACCESS_KEY = "<storage secret key>"
$env:AWS_DEFAULT_REGION = "<project-region>"

aws --endpoint-url "https://<project-ref>.storage.supabase.co" `
  s3 sync "s3://ticket-attachments" "C:\Backups\NexusOps\$stamp\storage\ticket-attachments"

Remove-Item Env:\AWS_ACCESS_KEY_ID
Remove-Item Env:\AWS_SECRET_ACCESS_KEY
```

Bucket and endpoint naming differ by project generation; copy the exact values from **Storage -> S3 Connection** in the dashboard.

### Option C - service-role script

For a one-off backup, a small Node script can list objects with the Storage API and download them using the service-role key. Keep the key in an environment variable, never in source. This is a custom operational tool; test it and store it with the deployment tooling.

Verify a storage backup by comparing object counts and spot-checking checksums for a sample of files. An empty directory is a failed backup, not a successful one.

### Restore storage

1. Create the same three private buckets if they do not exist.
2. Upload objects to the same keys. Attachment rows reference `{organisation_id}/tickets/{ticket_id}/{file_name}`; a different key breaks downloads.
3. Confirm bucket privacy and the policies from `0013_storage.sql`.
4. Open a ticket with an attachment and confirm the signed URL works.
5. Confirm a user from another tenant cannot download the object.

## Auth users

Supabase Auth data is managed separately from the `public` schema. Do not copy `auth.users` rows between projects as a restore strategy; password hashes, identities and sessions are project-specific.

For an inventory and verification:

1. Export the user list from **Authentication -> Users** (CSV where available).
2. Record user id, email, confirmation state, last sign-in and metadata needed to recreate access.
3. On restore, recreate or re-invite users with the same email and let them set a password through the recovery flow.
4. Recreate memberships, roles and workspace contexts from the restored `public` data. Verify that each user's id matches the restored profile id; if you recreate users, ids change and memberships must be remapped.

If you must preserve user ids, use the managed backup/PITR path for the whole project or perform the restore in a project cloned from the original. Document the chosen approach before an incident.

Never place exported password hashes or service keys in an unencrypted backup.

## Configuration backup

Store these in a password manager or secret vault, not in the repository:

- Supabase project reference, URL and publishable key.
- Database password and any pooler connection strings.
- Service-role key (restricted access).
- Storage S3 access keys.
- SMTP credentials.
- Edge Function secrets: `APP_URL`, `APP_ORIGIN`.
- DNS records and TLS certificate ownership.
- Hosting configuration and the exact deployed artifact version.

The `service_role` key can bypass RLS. Limit who can read it, rotate it after any suspected exposure, and never put it in a browser artifact.

## Full restore runbook

Use this sequence for a production incident. Adapt names and approvals to the organisation's incident process.

### 1. Declare and contain

- Declare a recovery incident and name an incident commander.
- Stop writes: put the site in maintenance mode or disable the public app, and pause scheduled jobs that mutate data.
- Record the incident start time and the target recovery point.
- Preserve logs before rotating anything.

### 2. Choose the recovery path

| Situation | Path |
| --- | --- |
| Recent bad deploy, schema intact | Roll back the frontend/functions; corrective migration |
| Data corruption/loss, managed backup available | Restore managed backup or PITR to a new project |
| Whole project lost | Create a new project, restore database, storage and configuration |
| Single tenant bad data | Prefer targeted repair from a dump/export over a full restore |

A full restore is a blunt instrument. For a single tenant or a few rows, a targeted repair is usually faster and less risky.

### 3. Restore the database

- Prefer restoring to a **new** project so the damaged project remains available for forensics.
- Use the managed backup/PITR restore where available, or the logical dump procedure above.
- Apply migrations newer than the recovery point only after confirming they are compatible.
- Do not point production traffic at the restored project until verification passes.

### 4. Restore storage

- Copy objects back to matching bucket keys.
- Confirm bucket privacy and policies.
- Compare object counts with the backup manifest.

### 5. Restore Auth and configuration

- Recreate or re-invite users; map ids if they changed.
- Reapply memberships, roles and workspace contexts.
- Set Auth Site URL and redirect URLs for the new domain.
- Configure SMTP and send a test invitation/recovery email.
- Deploy Edge Functions and set `APP_URL` and `APP_ORIGIN`.
- Regenerate `runtime-config.js` for the restored project and deploy the matching frontend artifact.
- Grant platform administration explicitly with the service-role script.

### 6. Verify

Run the deployment verification checklist. At minimum:

- [ ] Sign-in works for an admin, an agent and an employee.
- [ ] The correct workspace and role load.
- [ ] Tenant isolation spot checks pass (employee cannot read another employee's ticket; tenant cannot read another tenant).
- [ ] Internal notes are hidden from employees.
- [ ] A ticket can be created, transitioned and resolved.
- [ ] Approval and notification flows work.
- [ ] An attachment uploads and downloads through a signed URL.
- [ ] Suspended/pending tenant behaviour is correct.
- [ ] Support grant read-only behaviour is correct.
- [ ] Audit rows from before the incident are present.
- [ ] The SLA sweep runs and reports counts.
- [ ] No browser file contains a service key.

### 7. Switch traffic and monitor

- Update DNS/hosting to the restored deployment.
- Re-enable scheduled jobs and writes.
- Monitor Auth errors, function errors, database connections, SLA sweep results and user reports.
- Record the actual RPO/RTO achieved and the data loss window.

### 8. Close out

- Preserve the damaged project/dump according to policy.
- Write a post-incident review with timeline, cause, recovery path and follow-up actions.
- Rotate secrets if exposure is possible.
- Update this runbook with anything that differed.

## Backup verification and drills

A backup is not a backup until a restore has been tested.

| Frequency | Check |
| --- | --- |
| Every backup | Job completes; file sizes are non-zero; checksums written |
| Weekly | One table count and one recent row exist in the dump |
| Monthly | Restore the latest dump into a disposable project and run smoke tests |
| Quarterly | Full restore drill including Storage, Auth recreation and DNS cutover |
| After schema changes | Re-test dump/restore because new grants or policies may not round-trip |

Record the drill date, backup timestamp, restore duration, failures and fixes. A drill that only restores the schema is not a full drill.

## Retention and deletion

- Align database, storage and audit retention with the organisation's policy and legal requirements.
- Supabase backup retention is plan-dependent; confirm it in the dashboard.
- Audit logs may need a longer retention than application data. Export them to immutable object storage if required.
- Tenant deletion must remove or anonymise database rows, storage objects and auth users, and must be auditable. The schema uses soft deletion for application records; a true erasure requires an explicit operational procedure.
- Do not keep production data in development or demo environments. Demo mode uses seeded fictional data only.

## Local demo backup

The demo backend stores state in browser `localStorage` under `nexusops.demo.db.v1` and the session under `nexusops.demo.session.v1`. This is not a production backup:

```js
// Browser console, demo mode only.
copy(localStorage.getItem('nexusops.demo.db.v1'));
```

Reset by removing keys beginning with `nexusops.`. Never store real customer data in demo mode.

## Known limitations

1. This runbook has not been executed against a live Supabase project from this environment.
2. Managed backup and PITR availability depends on the plan; verify in the dashboard.
3. Storage copy syntax varies by Supabase CLI version; confirm with `supabase storage --help` or use the S3 endpoint.
4. Auth user restoration is identity-provider work, not a SQL table copy. Plan re-invitation and id remapping.
5. No automated backup job is included in this repository. Schedule dumps and storage sync in your operations platform, and alert on failure.
6. No immutable audit export is included; add one if audit retention is a compliance requirement.
