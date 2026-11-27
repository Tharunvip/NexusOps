# Database

## Migration order

Migrations are additive and must be applied in filename order. Do not skip or reorder them.

| File | Purpose |
| --- | --- |
| `0001_extensions_enums.sql` | `pgcrypto`, `pg_trgm`, all enum types |
| `0002_schema.sql` | Tables, keys, constraints and indexes |
| `0003_reference_data.sql` | Plans, permissions, role templates, default tenant provisioning |
| `0004_helpers.sql` | Workspace, permission, visibility, audit and notification helpers |
| `0005_rls.sql` | Row-level security, read policies and write revocation |
| `0006_triggers.sql` | `updated_at`, auth profile provisioning, outbox events |
| `0007_session_rpc.sql` | Bootstrap, registration, workspace switching, profile, logout |
| `0008_ticket_rpc.sql` | Ticket lifecycle, comments, attachments, approvals, dashboards, analytics, search |
| `0009_admin_rpc.sql` | Users, invitations, departments, teams, categories, SLA, organisation, workflows |
| `0010_insights_rpc.sql` | Assets, knowledge, notifications, audit, exports |
| `0011_platform_rpc.sql` | Tenant lifecycle, subscriptions, support grants, platform audit and health |
| `0012_api_call.sql` | Single browser dispatcher for all application actions |
| `0013_storage.sql` | Private storage buckets and object policies |
| `0014_grants_realtime.sql` | Closed-by-default function grants and Realtime publication |
| `0015_service_ops.sql` | Service-role RPCs used by Edge Functions |

`supabase/seed.sql` intentionally contains no tenant data. Reference data lives in `0003`; accounts are created through registration or invitations, not by inserting into `auth.users`.

## Conventions

- All identifiers are UUIDs generated with `gen_random_uuid()`.
- All timestamps are `timestamptz`; the database stores UTC and the UI formats in the organisation or browser timezone.
- Money is stored in integer minor units where applicable (`price_monthly` is represented in the plan's currency unit as configured by the seed; treat it as display pricing).
- Mutable aggregates carry `created_at` and `updated_at`. `touch_updated_at()` maintains `updated_at` on the main tables.
- Soft deletion uses `deleted_at` on organisations, tickets, comments, attachments and knowledge articles. Read policies and queries exclude deleted rows.
- Tickets carry `version integer not null default 1`. Mutations compare the supplied version and increment it, producing an explicit `CONFLICT` instead of a lost update.
- Status changes are enum-constrained and validated again by `api_transition_ticket`.
- Foreign keys use `on delete cascade` or `on delete set null` deliberately; tenant-owned rows cascade with the organisation.

## Tables by domain

Identity and tenancy (35 tables total):

- `profiles`, `organisations`, `memberships`, `user_roles`, `workspace_contexts`
- `plans`, `subscriptions`
- `permissions`, `roles`, `role_permissions`

Structure and configuration:

- `departments`, `teams`, `team_members`
- `business_calendars`, `sla_policies`
- `ticket_categories`, `request_catalog`
- `workflow_rules`, `notification_preferences`

Service operations:

- `tickets`, `ticket_comments`, `ticket_history`, `ticket_attachments`
- `sla_tracking`, `ticket_escalations`
- `service_requests`, `approval_steps`
- `org_ticket_counters`

Knowledge and inventory:

- `knowledge_articles`, `knowledge_feedback`
- `assets`

Communication and governance:

- `notifications`, `audit_logs`
- `support_access_grants`, `outbox_events`

## Enumerated types

`ticket_status`: `NEW`, `OPEN`, `IN_PROGRESS`, `WAITING_FOR_EMPLOYEE`, `WAITING_FOR_THIRD_PARTY`, `ESCALATED`, `RESOLVED`, `CLOSED`, `CANCELLED`.

Other enums: `ticket_priority`, `ticket_type`, `ticket_source`, `comment_visibility`, `organisation_status`, `membership_status`, `profile_status`, `approval_decision`, `fulfilment_status`, `subscription_status`, `article_status`, `article_visibility`, `asset_status`, `team_availability`.

Enums are created through guarded `DO` blocks so rerunning a migration on a partially initialised database does not fail.

## Constraints and indexes

Important invariants enforced by the schema:

- unique organisation slug and user email;
- unique `(organisation_id, user_id)` membership;
- unique `(organisation_id, code)` role and unique global platform role;
- unique ticket number per organisation;
- unique ticket comment/attachment relationships and a unique SLA row per ticket;
- unique `(organisation_id, priority)` for active SLA policies is enforced in the RPC, not by a partial index, because inactive policies may share a priority;
- unique `(organisation_id, year)` ticket counter;
- notification preferences unique per user and event type;
- one workspace context per user.

Indexes cover tenant/status lookups, ticket assignee and team queues, comment timelines, article publication, audit filtering, notification recipients and unpublished outbox events. Partial indexes exclude soft-deleted rows where that is the common query pattern.

`pg_trgm` is enabled for tolerant text search. Search RPCs combine exact and pattern matching; review the query plans under realistic volume before scaling.

## RLS model

RLS is enabled and forced on every application table. The browser role `authenticated` receives only `SELECT`:

- `authenticated`: select under RLS, no insert/update/delete/truncate;
- `anon`: no application table access and no application function execution;
- `service_role`: full access for Edge Functions and operations.

Read decisions use helpers such as:

- `active_org_id()` - the tenant from the server-side workspace context;
- `active_role_code()` - the validated active role;
- `has_permission(code)` - role capability, with a read-only subset during support sessions;
- `is_platform_admin()` - global platform role assignment;
- `is_support_session()` - platform role currently inside a valid tenant grant;
- `ticket_is_visible(ticket)` - requester, assignee, team, department or organisation-wide access;
- `assert_write()` - blocks writes for support sessions, suspended/pending/rejected tenants and missing tenants.

Internal comments are filtered by RLS: only users with `TICKET_ADD_INTERNAL_NOTE` can select `INTERNAL` rows. Employees can see public comments on tickets they are entitled to see.

Audit rows are visible to platform administrators and to tenant users with `AUDIT_VIEW`, scoped to the active organisation. Support sessions can view the tenant's audit rows but cannot export them.

## The `api_call` dispatcher

The browser calls one function:

```sql
select public.api_call('list_tickets', '{"page":1,"pageSize":20}'::jsonb);
```

`api_call`:

1. rejects unauthenticated callers;
2. validates that an action was supplied;
3. dispatches to a named `SECURITY DEFINER` function;
4. passes only the JSON payload.

It never accepts an organisation id, user id or role as authority. Functions call `assert_permission`, `assert_write`, `visible_ticket` or the platform equivalents. Errors are raised as `CODE: message` and mapped by the browser adapter to `AppError`.

Supported actions:

```text
preflight_registration, register_organisation, bootstrap, switch_workspace,
update_profile, password_changed, logout,
list_tickets, get_ticket, create_ticket, update_ticket, transition_ticket,
assign_ticket, reopen_ticket, add_comment, register_attachment,
delete_attachment, suggest_agent, export_tickets,
get_dashboard, get_analytics, search,
list_approvals, decide_approval,
list_assets, save_asset, retire_asset,
list_articles, get_article, save_article, delete_article, rate_article,
list_notifications, mark_notification_read, mark_all_notifications_read,
dismiss_notification, get_notification_preferences,
update_notification_preferences,
list_audit, export_audit,
list_members, update_member,
list_departments, save_department, delete_department,
list_teams, save_team, delete_team, add_team_member,
update_team_member, remove_team_member,
list_categories, save_category, delete_category, get_request_catalog,
list_sla_policies, save_sla_policy, save_business_calendar,
get_organisation, update_organisation,
list_workflow_rules, save_workflow_rule, toggle_workflow_rule,
delete_workflow_rule,
list_organisations, get_organisation_detail, list_subscriptions,
update_subscription, list_plans, request_support_access,
revoke_support_access, list_support_grants, get_platform_health,
list_platform_users, get_platform_overview
```

Invitations are not in this list because they require the Auth admin API and run through the `invite-user` Edge Function.

## Atomic operations

These functions run as a single transaction:

- `api_register_organisation` - creates the organisation, subscription, default departments/teams/categories/SLA policies and the first administrator membership;
- `api_create_ticket` - allocates the ticket number, inserts the ticket, SLA tracking, service request and approval steps, writes audit and notifications, queues outbox events;
- `api_transition_ticket` - compares version, validates the status graph, pauses/resumes SLA, records history, audit and notifications;
- `api_decide_approval` - updates the step, advances or completes the service request, changes ticket status where needed, records audit and notifications;
- `service_register_invite` - validates permission, tenant, seat limit, department, duplicate membership and role escalation, then creates the membership, role assignment and audit;
- `service_run_sla_sweep` - evaluates all open tickets, raises warnings, records breaches and writes scheduler-health audit entries;
- platform tenant decisions and support-grant changes.

If any step fails, the whole function rolls back. Edge Functions delete a newly created auth user if the database portion fails, so a failed invitation does not leave an orphaned account.

## Adding a migration

1. Create the next numbered file, for example `0016_feature.sql`.
2. Keep it idempotent where practical (`if not exists`, `create or replace`, guarded types).
3. Add constraints and indexes with the table change, not later.
4. Revoke any new function from `public` and grant only the intended roles.
5. Add the dispatch branch to `api_call` if the browser needs it.
6. Update the adapter and the demo backend so both modes behave identically.
7. Test on a disposable Supabase project before production.

Never edit an already-applied migration in a shared environment. Add a new corrective migration instead.
