# Architecture

## Shape of the application

NexusOps now has a React SPA built with Vite and served by Spring Boot. The original HTML/CSS/vanilla JavaScript application remains available at `/app.html` as a compatibility demo. Both clients use the same Supabase Auth and Postgres RPC contract.

```text
React application (web/)
  HashRouter                   React routes and workspace shell
  React pages                  service desk, administration and platform
  Supabase JS                  authentication and session management
       |
       | POST /api/rpc + Supabase user access token
       v
Spring Boot API (backend/)
  /api/config                  publishable Supabase URL/key only
  /api/rpc                     forwards user JWT and anon key
       |
       | PostgREST RPC
       v
Supabase
  PostgreSQL RLS + api_call    authorization and application data
  Edge Functions               Auth admin and service-role operations
  Storage / Realtime            private files and change events

Compatibility application
  app.html -> js/app.js -> demo or existing Supabase adapter
```

React screens call `web/src/api.js`; it sends requests to Spring Boot and includes the current Supabase access token. The compatibility app still uses `js/services/api.js` and its demo/Supabase adapters.

## Routing and guards

React uses hash-based routes (`/#/tickets`), so static hosting needs no rewrite rules. The compatibility client keeps its route table in `js/app.js` (`app.html#/tickets`). Routes declare:

- `path`, including parameters such as `/tickets/:id`;
- the render function;
- a title;
- optionally a permission or role guard.

React startup loads `/api/config`, initializes Supabase Auth, checks the saved session and fetches `bootstrap`. Unauthenticated users are sent to the React sign-in page; users without a workspace receive an explicit blocked-workspace state. Postgres RPCs remain authoritative even when the UI hides restricted routes or actions.

The compatibility shell refreshes workspace context and notifications when the window regains focus. Supabase Realtime emits a lightweight refresh event for notifications, tickets and comments in that app.

## Backend contract

The React API client in `web/src/api.js` is the data boundary for the new UI; the legacy facade in `js/services/api.js` remains for the compatibility app. Together they cover:

- authentication, bootstrap, workspace switching and profile updates;
- tickets, comments, attachments, assignments, transitions and exports;
- dashboards, analytics and global search;
- approvals, assets and knowledge articles;
- notifications and preferences;
- audit logs and exports;
- users, departments, teams, categories and SLA configuration;
- organisation profile and workflow rules;
- platform tenants, subscriptions, grants, audit and health.

Errors are returned with a user-facing message and status. Supabase remains responsible for authorization and tenant scope.

### React / Spring Boot Supabase path

The React client uses Supabase JS directly for Auth and sends application RPC requests through Spring Boot:

1. Supabase Auth issues the browser session and access token.
2. `POST /api/rpc` forwards `{ action, payload }` to `public.api_call` using the user's bearer token and the public anon/publishable key. The only unauthenticated exception is registration preflight, which uses only the publishable key (or the anon JWT for legacy projects) and is checked by the database.
3. PostgREST validates the JWT and invokes the database dispatcher; tenant context, RLS and permissions are resolved in Postgres.
4. Operations that require the Auth admin API use an Edge Function. Private storage remains governed by Supabase Storage policies.

Spring Boot does not use a service-role key, perform privileged database writes, or trust client-supplied tenant/user/role fields. It requires a bearer token for application RPCs and relays it; Supabase is responsible for token validation and authorization. `/api/config` returns only the Supabase project URL and publishable/anon key, and hides service-role-shaped values.

`api_call` is a `SECURITY INVOKER` dispatcher. It checks that a JWT is present, then calls a `SECURITY DEFINER` function for the requested action. The active organisation is read from `workspace_contexts`, not from the payload. The active role is read from `user_roles`, not from a client claim.

### Compatibility demo path

The demo adapter is a complete in-browser implementation with the same permission and workflow rules. It persists to `localStorage` under versioned keys. It exists so the product can be run and reviewed without cloud credentials; it is not a fallback for production. Run it with `npm run dev`; its UI labels demo mode explicitly.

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

`scripts/dev-server.mjs` sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, a restrictive `Permissions-Policy` and `Cross-Origin-Opener-Policy` for the compatibility app. Spring Boot serves the compiled React resources from its classpath. Configure production CORS with only the application origin and use HTTPS.

Production hosting should add HTTPS, HSTS and a Content-Security-Policy appropriate to the chosen domain. The compatibility app uses inline `style` attributes in places, so a CSP needs to allow inline styles or those attributes must be migrated first.

## Intentional trade-offs

- Hash routing is used by both clients so they work on static hosting without server rewrites.
- The compatibility app vendors Supabase JS; the React application bundles its Supabase client dependency with Vite.
- The demo backend duplicates business rules rather than calling PostgreSQL. This keeps the demo honest and offline-capable, at the cost of maintaining two implementations.
- Read access uses RLS; write access is deliberately narrowed to RPCs. This sacrifices generic PostgREST writes for a much smaller and auditable attack surface.
- Spring Boot is an RPC gateway, not a second source of business logic or a privileged database API.
