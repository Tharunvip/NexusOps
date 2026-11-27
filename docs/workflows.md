# Workflows

This document describes how work moves through NexusOps: ticket state, SLA clocks, approvals, notifications, invitations, tenant lifecycle and support access. It also marks the one workflow capability that is configured but not executed in this build.

## Ticket lifecycle

Tickets use an explicit state machine. Both the demo backend and PostgreSQL reject any transition that is not in the table below, so a forged request cannot skip stages.

```text
NEW -> OPEN -> IN_PROGRESS -> RESOLVED -> CLOSED
                   |  |
                   |  +-> WAITING_FOR_EMPLOYEE -> IN_PROGRESS | RESOLVED | CANCELLED
                   |  +-> WAITING_FOR_THIRD_PARTY -> IN_PROGRESS | RESOLVED | ESCALATED | CANCELLED
                   +----> ESCALATED -> IN_PROGRESS | OPEN | RESOLVED | CANCELLED

NEW / OPEN / IN_PROGRESS / WAITING_* / ESCALATED -> CANCELLED
RESOLVED -> IN_PROGRESS (reopen)
CLOSED   -> IN_PROGRESS (reopen)
CANCELLED is terminal
```

| From | Allowed targets |
| --- | --- |
| `NEW` | `OPEN`, `ESCALATED`, `CANCELLED` |
| `OPEN` | `IN_PROGRESS`, `ESCALATED`, `CANCELLED` |
| `IN_PROGRESS` | `WAITING_FOR_EMPLOYEE`, `WAITING_FOR_THIRD_PARTY`, `RESOLVED`, `ESCALATED`, `CANCELLED` |
| `WAITING_FOR_EMPLOYEE` | `IN_PROGRESS`, `RESOLVED`, `CANCELLED` |
| `WAITING_FOR_THIRD_PARTY` | `IN_PROGRESS`, `RESOLVED`, `ESCALATED`, `CANCELLED` |
| `ESCALATED` | `IN_PROGRESS`, `OPEN`, `RESOLVED`, `CANCELLED` |
| `RESOLVED` | `CLOSED`, `IN_PROGRESS` |
| `CLOSED` | `IN_PROGRESS` |
| `CANCELLED` | none |

### Who can move a ticket

| Target | Requirement |
| --- | --- |
| `RESOLVED` | `TICKET_RESOLVE` |
| `CLOSED` | requester or `TICKET_UPDATE_STATUS` |
| `CANCELLED` | requester or `TICKET_UPDATE_STATUS` |
| Reopen from `RESOLVED` / `CLOSED` | `TICKET_REOPEN` |
| `IN_PROGRESS`, `OPEN`, waiting states, `ESCALATED` | `TICKET_UPDATE_STATUS`, or the assigned agent for `IN_PROGRESS` |

The requester may close their own resolved ticket. An employee cannot resolve, assign, change priority or read internal notes.

### Transition side effects

A successful transition runs as one transaction and:

1. compares the supplied ticket `version`; a stale version returns `CONFLICT` and the UI asks the user to refresh;
2. validates the status graph and the required evidence;
3. records `ticket_history` with actor, old and new value, and the reason or resolution text;
4. writes an audit entry (`TICKET_STATUS_CHANGED`, `TICKET_ESCALATED`, `TICKET_RESOLVED`, ...);
5. notifies the requester and relevant staff;
6. queues an outbox event for integrations;
7. increments the ticket version.

`ESCALATED`, `CANCELLED`, `WAITING_FOR_EMPLOYEE` and `WAITING_FOR_THIRD_PARTY` require a reason. `RESOLVED` requires a resolution summary.

### Assignment and priority

Assignment updates the agent and/or team, writes history and audit, notifies the new assignee and queues an outbox event. Reassignment requires `TICKET_REASSIGN`. Priority changes require `TICKET_CHANGE_PRIORITY`; employees cannot raise their own priority to `CRITICAL` unless the organisation enables employee priority selection.

### Reopening

A requester can reopen within the organisation's `reopen_window_days` (default 7). Reopening returns the ticket to `IN_PROGRESS`, clears the resolution timestamp, increments `reopen_count`, restarts the resolution clock from the reopen time and records history and audit. Outside the window the user is asked to create a new ticket.

## SLA engine

SLA targets are business minutes, not wall-clock minutes. The same algorithm exists in `js/lib/sla.js` (demo) and `public.add_business_minutes` (PostgreSQL).

### Targets

When a ticket is created:

- the active policy for the ticket priority is selected, with the category's policy preferred when configured;
- `response_due_at` = creation time + `response_minutes` of business time;
- `resolution_due_at` = creation time + `resolution_minutes` of business time;
- `warning_at` = `resolution_due_at` minus `max(15, resolution_minutes * warning_percent / 100)` minutes.

A ticket shows `ok`, `warning`, `breached` or `met`. First response is met by the first staff reply, not by an employee reply. Resolution is met when the ticket is resolved before the target.

### Business calendars

A calendar defines an IANA timezone, a working window per weekday and a holiday list. Closed days, holidays and out-of-hours time are skipped. For example, a 4-hour target raised at 17:00 on a 09:00-18:00 calendar is due at 12:00 the next working day.

Only one **active** SLA policy per priority is allowed. Inactive policies may share a priority; they are kept for history and can be activated later. Deactivate the current policy before activating a duplicate.

### Pausing

`WAITING_FOR_EMPLOYEE` and `WAITING_FOR_THIRD_PARTY` pause the resolution clock. On resume, the paused duration is added to `resolution_due_at` and `warning_at`, and accumulated in `paused_minutes`. The first-response clock is not paused.

### Breach detection and sweep

The database does not push timers. A scheduled sweep evaluates open tickets:

- raises an `SLA_APPROACHING` notification once per ticket per six hours when the warning threshold is crossed;
- records `response_breached_at` / `resolution_breached_at` once;
- returns `checked`, `warnings` and `breached` counts;
- writes a scheduler-health audit record.

The `sla-sweep` Edge Function accepts either:

1. a scheduler presenting the service-role key as its bearer token, or
2. a signed-in platform administrator with `PLATFORM_MANAGE`.

Example scheduler request:

```powershell
$serviceKey = $env:SUPABASE_SERVICE_ROLE_KEY
Invoke-RestMethod -Method Post `
  -Uri "https://<project>.supabase.co/functions/v1/sla-sweep" `
  -Headers @{ Authorization = "Bearer $serviceKey" }
```

Schedule it every 5-15 minutes. Failure to schedule the sweep degrades warning and breach detection but does not corrupt tickets; the next sweep catches up.

## Service requests and approvals

A service request is a ticket linked to a catalogue item. The catalogue item defines required form fields, a default team and an ordered approval chain.

### Creation

1. The employee picks an active catalogue item and completes its required fields. Missing fields are rejected before the ticket is written.
2. The ticket and `service_requests` row are created together.
3. Approval steps are created in order from the catalogue chain. An approver who is also the requester is skipped to avoid self-approval.
4. The first pending approver is notified.
5. If no approval step exists, the request moves directly to `IN_FULFILMENT`.

Supported approver rules are `DEPARTMENT_MANAGER`, `IT_MANAGER`, `TEAM_LEADER` and `ORGANISATION_ADMIN`, resolved from the requester's department and organisation. A rule with no configured approver falls back to the next responsible role; the step is still recorded, labelled with the rule, so it is visible rather than silently skipped.

### Decisions

- Only the assigned approver can decide; another manager receives `FORBIDDEN`.
- Only `PENDING` steps can be decided.
- Steps are sequential: an earlier step must be `APPROVED` before a later one can be decided.
- A rejection requires a comment of at least 5 characters.
- Approval advances to the next pending step and notifies that approver.
- Final approval sets the request to `IN_FULFILMENT` and notifies the requester.
- Rejection sets the request to `REJECTED`, marks later steps `SKIPPED` and notifies the requester. The workflow never silently continues.
- Decisions are immutable history: each decision writes ticket history and audit. A correction requires a new authorised decision/rework, not an edit of the old row.

Fulfilment is tracked separately from approval. Approving a request does not resolve the ticket; support staff still complete the work and resolve it through the normal lifecycle.

## Notifications

Notifications are in-app rows with a recipient, event type, title, body, deep link and read timestamp. The bell menu and notification centre read the same data.

| Event | Typical recipient |
| --- | --- |
| `TICKET_CREATED` | requester or affected employee |
| `TICKET_UNASSIGNED` | team leader for the receiving queue |
| `TICKET_ASSIGNED` | assigned agent |
| `TICKET_UPDATED`, `TICKET_RESOLVED`, `TICKET_ESCALATED` | requester and watchers |
| `SLA_APPROACHING`, `SLA_BREACHED` | assignee and team leader |
| `APPROVAL_REQUIRED` | current approver |
| `REQUEST_APPROVED`, `REQUEST_REJECTED` | requester |
| `WELCOME` | invited member |
| `ORG_APPROVED`, `ORG_SUSPENDED` | tenant administrators |
| `SUPPORT_ACCESS_GRANTED` | tenant administrators |

Users can disable in-app or email delivery, SLA alerts, assignment alerts and approval alerts, and choose instant/daily/weekly/never digests. Security notices are always delivered. The demo stores preferences; the Supabase schema includes `notification_deliveries` for a delivery worker and `outbox_events` for reliable dispatch. No external email worker is deployed in this build, so production email requires connecting the outbox to a provider.

## Invitations and onboarding

### Self-service registration

1. The visitor submits organisation name, timezone, industry, name, email and password.
2. `preflight_registration` checks slug availability and returns validation errors before an auth account is created.
3. Supabase Auth creates the user. If email confirmation is enabled, the account is confirmed first.
4. On the first authenticated bootstrap with no workspace, `api_register_organisation` creates the organisation, subscription, default department, team, categories, calendars, SLA policies and the first `ORGANISATION_ADMIN` membership.
5. The organisation starts `PENDING`; platform staff may review it. Tenant writes are blocked while pending until an administrator approves it (or the project is configured to auto-approve on registration).

Platform administration is **not** granted to the first registrant. It is assigned explicitly with `scripts/grant-platform-admin.mjs`.

### Invitations

Only `USER_MANAGE` holders can invite. Raising a role above `EMPLOYEE` additionally requires `ROLE_MANAGE`. The `invite-user` Edge Function:

1. derives the caller's tenant and permissions from the database, ignoring any org or role in the request body;
2. validates the email, name, role code and department;
3. rejects `PLATFORM_SUPER_ADMIN` and unknown roles;
4. checks the plan seat limit and duplicate membership;
5. creates or reuses the auth account and sends the invitation;
6. calls `service_register_invite`, which re-checks every invariant and writes the membership, role assignment, notification preferences and audit;
7. deletes a newly created auth user if the database step fails, so no orphan account remains.

A resend either re-sends the invitation or, for an already-confirmed account, sends a recovery link instead of pretending an invitation was delivered.

Invitation acceptance is the invitee's first successful bootstrap: the membership moves from `INVITED` to `ACTIVE` and `INVITE_ACCEPTED` is audited.

## Tenant lifecycle

```text
PENDING --approve--> ACTIVE --suspend--> SUSPENDED --reactivate--> ACTIVE
   |
   +--reject--> REJECTED
```

| Status | Behaviour |
| --- | --- |
| `PENDING` | Workspace exists; tenant writes are blocked until approved |
| `ACTIVE` | Normal operation |
| `SUSPENDED` | Reads and sign-in may continue; every write is rejected with `ORG_SUSPENDED`; the subscription is marked suspended |
| `REJECTED` | Registration refused; writes blocked |

Approval, rejection, suspension and reactivation run through the `admin-organisation` Edge Function and the `service_decide_organisation`, `service_suspend_organisation` and `service_reactivate_organisation` RPCs. The caller's platform role and permission are re-derived in the database. Each decision writes audit and notifies tenant administrators with the reason.

Suspension preserves data and disables changes. Reactivation does not silently restore a cancelled subscription; subscriptions are managed separately.

## Subscriptions and plans

A subscription links one organisation to a plan and records status, seats and billing period. Plan changes, seat changes and status changes require `SUBSCRIPTION_MANAGE` and are audited.

- Seats cannot be set below the number of non-inactive members.
- Seats cannot exceed the plan's `user_limit`.
- Suspending an organisation suspends its subscription.
- The UI shows seat usage, MRR and trial days. This is subscription administration, not a payment processor; no card data is handled.

## Support access

Platform administrators cannot browse a tenant by default.

1. The platform admin opens the tenant and records a reason (at least 10 characters) and a duration (15-240 minutes; the UI offers 30/60/120/240).
2. A `support_access_grants` row is created. Tenant administrators are notified.
3. The workspace key `PLATFORM_SUPER_ADMIN:<orgId>` appears for that admin only while the grant is unrevoked and unexpired.
4. Entering the workspace moves the server-side workspace context. The session receives only the read subset: organisation tickets, assets, knowledge, reports and audit.
5. Every write RPC calls `assert_write()` and returns `READ_ONLY_SUPPORT`.
6. Revocation is immediate; expiry is enforced on every request.
7. Grant, entry and revocation are audited. Support sessions cannot export audit logs or change users.

The grant is per platform admin and per tenant. A grant for one tenant does not open any other tenant.

## Workflow rule configuration

Organisation administrators can create rules with:

- trigger: `TICKET_CREATED`, `SLA_APPROACHING` or `TICKET_ESCALATED`;
- conditions: priority, category, department, request type or remaining SLA minutes;
- actions: assign team, suggest an agent, notify a role, set priority, request approval, escalate after N minutes;
- active/inactive state.

Rules are validated and stored in `workflow_rules`, support create/edit/toggle/delete, and are visible in the organisation settings screen with last-run timestamps.

**Implementation status:** the configuration UI and persistence are complete, but this build does **not** include the rule evaluation engine, execution log, retry queue or loop protection described in the blueprint's milestone 8. Rules are therefore configuration records, not active automation. Do not present them as executing automation. A production engine should run inside the ticket RPCs and SLA sweep, write a `workflow_executions` row per evaluation, cap chained actions and be covered by tests before enabling it.

## Scheduled jobs and realtime

- `sla-sweep` should run every 5-15 minutes from an external scheduler, `pg_cron` + `pg_net`, or a hosting cron.
- Realtime publishes notifications, tickets and comments; the client refreshes the current screen rather than patching rows in place. RLS still applies to subscriptions.
- A future outbox worker should drain `outbox_events` for email/push delivery with retries and a dead-letter path.

## Failure behaviour

- A stale ticket version returns `CONFLICT`; nothing is overwritten.
- A duplicate invitation returns `DUPLICATE_MEMBER`; a full plan returns `SEAT_LIMIT`.
- A suspended tenant returns `ORG_SUSPENDED`; a pending tenant returns `ORG_PENDING`.
- A support session returns `READ_ONLY_SUPPORT`.
- An expired support grant removes the workspace and returns the user to their platform workspace.
- A failed approval decision changes nothing; the transaction rolls back.
- A failed invitation removes the newly created auth user where possible.
- A missed SLA sweep delays notifications and breach timestamps but does not corrupt the ticket; the next sweep reconciles.
