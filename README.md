# NexusOps

NexusOps is a multi-tenant enterprise operations and incident intelligence platform. It combines IT service management, service requests and approvals, SLA tracking, asset and knowledge management, analytics, governance, subscription administration and explicit platform support access in one workspace.

The application has a React frontend, a Java 17 Spring Boot API gateway, and a Supabase backend. Supabase remains authoritative for authentication, PostgreSQL row-level security, RPCs, private storage, realtime and Edge Functions. The original HTML/CSS/vanilla JavaScript application remains available as a compatibility demo while the React screens are brought to feature parity.

## Status

The browser demo was exercised end to end. The Supabase migrations, RLS, RPCs, storage policies and Edge Functions have **not** been executed against a live Supabase project from this machine. React/Spring Boot integration has been built and locally smoke-tested without project credentials, but live authentication, data access, storage and complete screen parity remain unverified. Apply the database changes to a disposable project and complete the checklist in [docs/deployment.md](docs/deployment.md) before production use.

| Area | Status |
| --- | --- |
| Original demo backend and all 15 module screens | Working, browser-tested |
| React workspace | Route coverage for all product areas; core screens, team rosters and SLA calendar management implemented |
| Spring Boot RPC gateway | Implemented; forwards user JWTs to Supabase with the publishable key |
| Unit and HTTP smoke tests | 36/36 unit, 23/23 legacy HTTP |
| Spring Boot tests | 14/14 gateway, validation, key-safety and header tests |
| Authenticated route smoke test | 34/34 across admin, employee and platform roles |
| Admin and platform mutation flows | Browser-tested (10/10 and 8/8 checks) |
| Workflow rule configuration | Working; automatic rule execution engine is not implemented |
| Email and push notification delivery | In-app complete; outbox worker not deployed |
| PostgreSQL migrations, RLS and RPCs | Written and statically reviewed, not executed |
| Edge Functions | Written, not deployed or invoked |
| Live Supabase authentication and storage | Not verified |

## Quick start - demo mode

Requirements: Node.js 20 or newer. No database, Docker or cloud account is needed.

```powershell
cd C:\Users\vipth\OneDrive\Desktop\PS
npm run dev
```

Open <http://127.0.0.1:4173/> and choose **Sign in**. If `js/config/runtime-config.js` is absent, the app starts in demo mode automatically.

Demo password for every account: `NexusOps#2026`

| Email | Role |
| --- | --- |
| `platform@nexusops.io` | Platform Super Admin |
| `admin@abctech.com` | Organisation Admin |
| `it.manager@abctech.com` | IT Manager |
| `dept.manager@abctech.com` | Department Manager |
| `team.lead@abctech.com` | Team Leader |
| `agent@abctech.com` | Support Agent |
| `employee@abctech.com` | Employee |
| `admin@northwind.io` | Organisation Admin, second tenant |

The demo is a deterministic in-browser dataset stored in `localStorage`. It is not the production backend. To reset it, open DevTools -> Application -> Local Storage and delete keys beginning with `nexusops.`, or run this in the browser console:

```js
Object.keys(localStorage).filter((key) => key.startsWith('nexusops.')).forEach((key) => localStorage.removeItem(key));
location.reload();
```

## Run the React + Spring Boot application

Requirements: Node.js 20+, Java 17+, and a Supabase project. The checked-in Maven Wrapper downloads Maven 3.9.9 on first use.

1. Copy `.env.example` to `.env.local` and set `SUPABASE_URL` plus the **publishable/anon** key.
2. Apply the ordered SQL migrations and deploy the Supabase Edge Functions (see [docs/deployment.md](docs/deployment.md)).
3. In one terminal, start the API from the repository root:

   ```powershell
   .\backend\mvnw.cmd -f .\backend\pom.xml spring-boot:run
   ```

4. In another terminal, install and start the React app:

   ```powershell
   npm --prefix web install
   npm run dev:react
   ```

Open <http://127.0.0.1:5173/>. Vite proxies `/api` requests to Spring Boot on port 8080. The API reads `.env.local` when started from the repository root; the React client loads only the public Supabase URL and publishable key from `/api/config`.

To build the React app into Spring Boot's static resources and package the server:

```powershell
npm run build:react
.\backend\mvnw.cmd -f .\backend\pom.xml package
```

The generated site is served by Spring Boot at `/`. Never configure the Supabase `service_role` key in this application; database access must use the caller's Supabase access token and RLS.

Other commands:

```powershell
npm test             # unit tests: SLA, transitions, validation, demo security
npm run test:e2e     # HTTP smoke test against a temporary server
npm run seed:demo    # verify the deterministic demo dataset and accounts
npm run config       # write js/config/runtime-config.js from .env.local
npm run build:react  # build the React UI for Spring Boot
.\backend\mvnw.cmd -f .\backend\pom.xml test  # Java API tests
```

## Connecting a Supabase project

1. Create `.env.local` from `.env.example` and set the project URL and **publishable/anon** key.
2. Run `npm run config`.
3. Apply the migrations in `supabase/migrations` in numeric order.
4. Deploy the Edge Functions and set their secrets.
5. Register the first workspace, then grant platform administration explicitly.

Full PowerShell instructions, migration order, function deployment, scheduler setup and troubleshooting are in [docs/deployment.md](docs/deployment.md).

Never put the `service_role` key in `.env.local`, `js/config/runtime-config.js` or any browser code. The configuration generator refuses keys that look like secrets.

## Modules

1. Role-based dashboards for employees, agents, team leaders, managers, administrators and platform staff.
2. Incident and request ticketing with search, filtering, assignment, optimistic locking and CSV export.
3. Ticket detail with public conversation, internal notes, history, attachments, SLA status, escalation and approval progress.
4. Service request catalogue and multi-step approvals.
5. SLA policies, business calendars, warning and breach tracking, and a scheduled sweep.
6. Asset inventory with assignment, lifecycle status and warranty data.
7. Knowledge base with drafts, publishing, visibility, feedback and article management.
8. Analytics for volume, backlog, SLA, categories, teams and agent performance.
9. In-app notifications with preferences and read state.
10. Immutable tenant audit log with CSV export.
11. User administration: invitations, roles, departments, membership status and seat checks.
12. Department, team and roster administration.
13. Category and request catalogue administration.
14. Organisation profile, plan usage and workflow automation rules.
15. Platform administration: tenant lifecycle, subscriptions, support access grants, platform audit and health.

## Project layout

```text
web/index.html                React application entry point
app.html                     legacy authenticated application shell
index.html                   public landing page
login.html, register.html    authentication pages
forgot-password.html         password reset request
reset-password.html          password update callback

css/                         design tokens, components, page styles
js/app.js                    boot, routes, guards, shell
js/config/                   runtime configuration and helpers
js/permissions/              permission constants and role helpers
js/services/                 API facade, session state, auth helpers
js/data/                     demo backend, Supabase adapter, seed data
js/features/                 feature modules and screens
js/components/               UI primitives, icons, charts
js/layouts/                  application shell and navigation
js/lib/                      router, store, formatters, SLA engine, validation

web/                         React/Vite application and route screens
backend/                     Java 17 Spring Boot API gateway and Maven Wrapper
supabase/migrations/         ordered PostgreSQL migrations 0001-0015
supabase/functions/          Edge Functions and shared server helpers
supabase/seed.sql            intentionally data-free seed file

scripts/                     dev server, config generator, QA utilities
tests/                       unit and HTTP smoke tests
docs/                        architecture, database, security, workflows, deployment, backup
```

## Documentation

- [Architecture](docs/architecture.md)
- [Database](docs/database.md)
- [Security](docs/security.md)
- [Workflows](docs/workflows.md)
- [Deployment and operations](docs/deployment.md)
- [Backup and restore](docs/backup.md)

## Design constraints

- Supabase Auth and Postgres RLS/RPCs remain authoritative; Spring Boot only forwards authenticated RPC requests and never uses a service-role key.
- The browser never supplies an organisation id, user id or role that the database trusts.
- Direct table writes are revoked. Every mutation goes through a `SECURITY DEFINER` RPC or an Edge Function.
- Tenant reads are constrained by RLS; internal notes require an internal-note permission.
- Platform support access is explicit, time-limited, read-only and audited.
- Storage buckets are private and downloads use short-lived signed URLs.
- Timestamps are UTC `timestamptz`; identifiers are UUIDs; ticket updates use an integer version for optimistic locking.
