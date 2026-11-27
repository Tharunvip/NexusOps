# Architecture

## Shape of the application

NexusOps is a static, hash-routed single-page application. There is no build step and no server-side rendering. The same files can be served by the included Node development server, a CDN, object storage or any static host.

```text
Public pages
  index.html / login.html / register.html / forgot-password.html / reset-password.html

Authenticated shell
  app.html
    js/app.js                  boot, route table, auth guard, shell mount
    js/layouts/shell.js        navigation, workspace switcher, notifications
    js/services/session.js     bootstrap and session state
    js/components/ui.js        modal, toast, tables, empty and error states
    js/features/*              one module per screen or sub-screen

Data boundary
  js/services/api.js           UI-facing facade only
  js/data/backend.js           selects demo or Supabase adapter
  js/data/demo-*.js            localStorage demo implementation
  js/data/supabase-backend.js  RPC / Auth / Storage / Edge Function adapter

Trusted boundary
  PostgreSQL RLS              read-only browser access
  public.api_call             all browser mutations, SECURITY DEFINER
  public.service_*            service-role operations used by Edge Functions
  Edge Functions              Auth admin, platform lifecycle, SLA sweep
```

UI modules never import a concrete backend. Every screen calls the `api` facade, so the demo and Supabase implementations stay interchangeable.

## Routing and guards

`js/app.js` owns the route table. Routes are hash-based (`app.html#/tickets`) so static hosting needs no rewrite rules. Each route declares:

- `path`, including parameters such as `/tickets/:id`;
- the render function;
- a title;
- optionally a permission or role guard.

Startup order:

1. Load runtime configuration.
2. Initialise the selected backend.
3. Fetch the bootstrap payload (`getBootstrap`).
4. If unauthenticated, redirect to `login.html`.
5. If authenticated but without a workspace, render the blocked-workspace screen.
6. Mount the shell and render the current route.
7. Re-check permissions on every route and show `/forbidden` rather than a broken screen.

The shell refreshes workspace context and notifications when the window regains focus. Supabase Realtime emits a lightweight refresh event for notifications, tickets and comments; the current route is re-rendered rather than patched in place.

## Backend contract

The facade in `js/services/api.js` is the only data API visible to screens. It covers:

- authentication, bootstrap, workspace switching and profile updates;
- tickets, comments, attachments, assignments, transitions and exports;
- dashboards, analytics and global search;
- approvals, assets and knowledge articles;
- notifications and preferences;
- audit logs and exports;
- users, departments, teams, categories and SLA configuration;
- organisation profile and workflow rules;
- platform tenants, subscriptions, grants, audit and health.

Both adapters implement the same method names and result shapes. Errors use the same `AppError` shape with `code`, `message` and HTTP-like `status`. Screens render `errorState(error)` and never parse backend-specific errors.

### Supabase path

Every adapter method maps to one of three transports:

1. `supabase.rpc('api_call', { action, payload })` for normal application work.
2. An Edge Function for operations that need the Auth admin API or service-role credentials.
3. Supabase Storage for private attachment upload and signed download URLs.

`api_call` is a `SECURITY INVOKER` dispatcher. It checks that a JWT is present, then calls a `SECURITY DEFINER` function for the requested action. The active organisation is read from `workspace_contexts`, not from the payload. The active role is read from `user_roles`, not from a client claim.

### Demo path

The demo adapter is a complete in-browser implementation with the same permission and workflow rules. It persists to `localStorage` under versioned keys. It exists so the product can be run and reviewed without cloud credentials; it is not a fallback for production. The UI labels demo mode explicitly.

## Multi-tenancy

Tenant identity is established server-side:

```text
auth.uid()
  -> workspace_contexts.role_key        (one active workspace per user)
  -> workspace_options()                (validated memberships, roles and grants)
  -> active_org_id() / active_role_code()
```

`workspace_options()` only lists:

- tenant memberships with `ACTIVE` status and a matching role assignment;
- the global platform role, when assigned;
- time-limited support grants for platform administrators.

Switching workspace writes the chosen key to `workspace_contexts` after re-validating that the key is still available. A client cannot point itself at another tenant by editing a request.

RLS policies use `active_org_id()` and `ticket_is_visible()`. A record from another tenant is invisible even if its UUID is known.

## Permission model

Seven roles are provisioned as system roles:

| Role | Level | Primary scope |
| --- | --- | --- |
| Platform Super Admin | 100 | Global platform and support access |
| Organisation Admin | 90 | Full tenant administration |
| IT Manager | 80 | Service operations, SLA, staff and reporting |
| Department Manager | 60 | Department tickets, approvals, reports |
| Team Leader | 50 | Team queue, assignment, resolution |
| Support Agent | 40 | Assigned and team tickets |
| Employee | 10 | Own tickets, knowledge, own approvals |

Permissions are stored in `permissions` and attached to roles through `role_permissions`. The browser mirrors the list in `js/permissions/permissions.js` for navigation and affordances only. The database is authoritative: every RPC calls `assert_permission`, and RLS helpers re-check the same capability for reads.

Support sessions receive a read-only permission subset regardless of the platform role's normal permissions. `assert_write()` rejects every write when `is_support_session()` is true.

## Data and workflow boundaries

- **Tickets** are the central aggregate. Comments, history, attachments, SLA tracking, service requests, approvals and escalations reference a ticket.
- **Atomic operations** such as ticket creation, transitions, approval decisions, invitation registration, tenant decisions and the SLA sweep run inside a single database function and transaction.
- **Optimistic locking** uses `tickets.version`. A stale transition or update returns `CONFLICT` and asks the user to refresh.
- **Ticket numbers** are allocated per organisation and year from `org_ticket_counters` inside the same transaction.
- **Audit records** are written by RPCs and triggers. The browser can select audit rows it is authorised to see but cannot insert, update or delete them.
- **Outbox events** record ticket creation, status changes and assignment for future workers or integrations.

## Rendering and resilience

Every screen implements three states:

- skeleton or loading indicators while data is fetched;
- explicit empty states with a relevant next action;
- error states with the returned message and a retry action where appropriate.

Destructive actions use a confirmation dialog. Mutations disable their submit button while in flight and re-render from server data afterwards. Toasts confirm success.

The application is responsive from mobile widths to large desktop layouts. Navigation collapses, tables scroll horizontally, and forms stack into a single column.

## Security headers and hosting

`scripts/dev-server.mjs` sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, a restrictive `Permissions-Policy` and `Cross-Origin-Opener-Policy`. It serves only HTML entry points and the `js/`, `css/` and `assets/` trees; repository files such as `.env.example`, `package.json`, tests and migrations return 404.

Production hosting should add HTTPS, HSTS and a Content-Security-Policy appropriate to the chosen domain. The app uses inline `style` attributes in places, so a CSP needs to allow inline styles or those attributes must be migrated first.

## Intentional trade-offs

- Hash routing was chosen over history routing so the app works on any static host without server rewrites.
- Supabase JS is vendored as an ES module because there is no bundler and the browser must load the same dependency in development and production.
- The demo backend duplicates business rules rather than calling PostgreSQL. This keeps the demo honest and offline-capable, at the cost of maintaining two implementations.
- Read access uses RLS; write access is deliberately narrowed to RPCs. This sacrifices generic PostgREST writes for a much smaller and auditable attack surface.
