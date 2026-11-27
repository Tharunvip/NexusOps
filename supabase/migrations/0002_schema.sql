-- ============================================================================
-- NexusOps 0002 — core relational schema
-- ============================================================================
-- Multi-tenant by construction: every tenant-owned row carries
-- `organisation_id` and RLS derives the caller's tenant from the server-side
-- workspace context (never from a client-supplied column).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Identity
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null,
  title text not null default '',
  phone text not null default '',
  avatar_url text,
  status public.profile_status not null default 'ACTIVE',
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_email_shape check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  constraint profiles_name_length check (char_length(full_name) between 2 and 120)
);
create unique index if not exists profiles_email_key on public.profiles (lower(email));

-- ---------------------------------------------------------------------------
-- Plans, organisations, subscriptions
-- ---------------------------------------------------------------------------
create table if not exists public.plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  price_monthly numeric(10,2) not null default 0 check (price_monthly >= 0),
  user_limit integer not null default 25 check (user_limit > 0),
  ticket_limit integer not null default 1000 check (ticket_limit > 0),
  features jsonb not null default '[]'::jsonb,
  active boolean not null default true,
  sort integer not null default 0,
  featured boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.organisations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  status public.organisation_status not null default 'PENDING',
  timezone text not null default 'Europe/London',
  plan_id uuid references public.plans(id),
  industry text not null default '',
  website text not null default '',
  support_email text not null default '',
  phone text not null default '',
  address text not null default '',
  settings jsonb not null default '{"ticket_prefix":"NX","auto_close_days":7,"reopen_window_days":7,"allow_employee_priority":false}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  approved_at timestamptz,
  approved_by uuid references public.profiles(id),
  rejected_at timestamptz,
  rejection_reason text,
  suspended_at timestamptz,
  suspension_reason text,
  deleted_at timestamptz,
  constraint organisations_name_length check (char_length(name) between 2 and 160),
  constraint organisations_slug_shape check (slug ~ '^[a-z0-9][a-z0-9-]{0,80}$')
);
create index if not exists organisations_status_idx on public.organisations (status) where deleted_at is null;

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null unique references public.organisations(id) on delete cascade,
  plan_id uuid not null references public.plans(id),
  status public.subscription_status not null default 'TRIAL',
  seats integer not null default 5 check (seats between 1 and 100000),
  trial_ends_at timestamptz,
  period_start timestamptz not null default now(),
  period_end timestamptz,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz
);
create index if not exists subscriptions_status_idx on public.subscriptions (status);

-- ---------------------------------------------------------------------------
-- Roles and permissions
-- ---------------------------------------------------------------------------
create table if not exists public.permissions (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  description text not null default '',
  category text not null default 'General'
);

create table if not exists public.roles (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid references public.organisations(id) on delete cascade,
  code text not null,
  name text not null,
  description text not null default '',
  is_system boolean not null default false,
  level integer not null default 10,
  created_at timestamptz not null default now(),
  unique (organisation_id, code)
);
-- Platform roles have a null organisation; enforce uniqueness for those too.
create unique index if not exists roles_platform_code_key on public.roles (code) where organisation_id is null;

create table if not exists public.role_permissions (
  role_id uuid not null references public.roles(id) on delete cascade,
  permission_id uuid not null references public.permissions(id) on delete cascade,
  primary key (role_id, permission_id)
);

create table if not exists public.memberships (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status public.membership_status not null default 'INVITED',
  department_id uuid,
  job_title text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, user_id)
);
create index if not exists memberships_user_idx on public.memberships (user_id, status);
create index if not exists memberships_org_idx on public.memberships (organisation_id, status);

create table if not exists public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  organisation_id uuid references public.organisations(id) on delete cascade,
  role_id uuid not null references public.roles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create unique index if not exists user_roles_unique on public.user_roles (user_id, coalesce(organisation_id, '00000000-0000-0000-0000-000000000000'::uuid), role_id);
create index if not exists user_roles_user_idx on public.user_roles (user_id, organisation_id);

-- ---------------------------------------------------------------------------
-- Departments and teams
-- ---------------------------------------------------------------------------
create table if not exists public.departments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  name text not null,
  description text not null default '',
  manager_user_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, name)
);

alter table public.memberships
  drop constraint if exists memberships_department_fk;
alter table public.memberships
  add constraint memberships_department_fk foreign key (department_id)
  references public.departments(id) on delete set null;

create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  department_id uuid references public.departments(id) on delete set null,
  name text not null,
  description text not null default '',
  email text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, name)
);

create table if not exists public.team_members (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  team_id uuid not null references public.teams(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  is_leader boolean not null default false,
  skills text[] not null default '{}',
  capacity integer not null default 10 check (capacity between 1 and 200),
  availability_status public.team_availability not null default 'AVAILABLE',
  created_at timestamptz not null default now(),
  unique (team_id, user_id)
);
create index if not exists team_members_user_idx on public.team_members (user_id, organisation_id);

-- ---------------------------------------------------------------------------
-- Business calendars and SLA policies
-- ---------------------------------------------------------------------------
create table if not exists public.business_calendars (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  name text not null,
  timezone text not null default 'UTC',
  working_hours jsonb not null default '{"mon":{"start":"09:00","end":"18:00"},"tue":{"start":"09:00","end":"18:00"},"wed":{"start":"09:00","end":"18:00"},"thu":{"start":"09:00","end":"18:00"},"fri":{"start":"09:00","end":"18:00"},"sat":null,"sun":null}'::jsonb,
  holidays jsonb not null default '[]'::jsonb,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, name)
);
create unique index if not exists business_calendars_default_key
  on public.business_calendars (organisation_id) where is_default;

create table if not exists public.sla_policies (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  name text not null,
  priority public.ticket_priority not null,
  response_minutes integer not null check (response_minutes between 1 and 100000),
  resolution_minutes integer not null check (resolution_minutes between 1 and 1000000),
  calendar_id uuid references public.business_calendars(id) on delete set null,
  warning_percent integer not null default 25 check (warning_percent between 10 and 90),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, name),
  constraint sla_resolution_after_response check (resolution_minutes >= response_minutes)
);

-- ---------------------------------------------------------------------------
-- Categories and service catalogue
-- ---------------------------------------------------------------------------
create table if not exists public.assets (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  asset_tag text not null,
  name text not null,
  type text not null default 'LAPTOP',
  status public.asset_status not null default 'AVAILABLE',
  assigned_user_id uuid references public.profiles(id) on delete set null,
  department_id uuid references public.departments(id) on delete set null,
  serial_number text not null default '',
  model text not null default '',
  manufacturer text not null default '',
  purchase_date date,
  warranty_until date,
  location text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  retired_at timestamptz,
  unique (organisation_id, asset_tag)
);

create table if not exists public.ticket_categories (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  name text not null,
  description text not null default '',
  kind public.ticket_type not null default 'INCIDENT',
  default_priority public.ticket_priority not null default 'MEDIUM',
  default_team_id uuid references public.teams(id) on delete set null,
  sla_policy_id uuid references public.sla_policies(id) on delete set null,
  icon text not null default 'ticket',
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, name)
);

create table if not exists public.request_catalog (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  category_id uuid references public.ticket_categories(id) on delete set null,
  name text not null,
  description text not null default '',
  form_fields jsonb not null default '[]'::jsonb,
  approval_chain jsonb not null default '[]'::jsonb,
  default_team_id uuid references public.teams(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, name)
);

-- ---------------------------------------------------------------------------
-- Tickets
-- ---------------------------------------------------------------------------
create table if not exists public.tickets (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  ticket_number text not null,
  type public.ticket_type not null default 'INCIDENT',
  title text not null,
  description text not null,
  category_id uuid references public.ticket_categories(id) on delete set null,
  subcategory text,
  requester_id uuid not null references public.profiles(id) on delete restrict,
  department_id uuid references public.departments(id) on delete set null,
  assigned_team_id uuid references public.teams(id) on delete set null,
  assigned_agent_id uuid references public.profiles(id) on delete set null,
  priority public.ticket_priority not null default 'MEDIUM',
  impact public.ticket_priority not null default 'MEDIUM',
  urgency public.ticket_priority not null default 'MEDIUM',
  status public.ticket_status not null default 'NEW',
  source public.ticket_source not null default 'WEB',
  affected_service text,
  asset_id uuid references public.assets(id) on delete set null,
  contact text,
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  first_response_at timestamptz,
  resolved_at timestamptz,
  closed_at timestamptz,
  resolution_summary text,
  cancellation_reason text,
  reopen_count integer not null default 0,
  sla_policy_id uuid references public.sla_policies(id) on delete set null,
  parent_ticket_id uuid references public.tickets(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  support_access boolean not null default false,
  deleted_at timestamptz,
  constraint tickets_title_length check (char_length(title) between 6 and 160),
  constraint tickets_description_length check (char_length(description) between 15 and 8000),
  unique (organisation_id, ticket_number)
);
create index if not exists tickets_org_updated_idx on public.tickets (organisation_id, updated_at desc) where deleted_at is null;
create index if not exists tickets_requester_idx on public.tickets (requester_id, updated_at desc);
create index if not exists tickets_assignee_idx on public.tickets (assigned_agent_id, status) where deleted_at is null;
create index if not exists tickets_team_idx on public.tickets (assigned_team_id, status) where deleted_at is null;
create index if not exists tickets_status_idx on public.tickets (organisation_id, status) where deleted_at is null;
create index if not exists tickets_search_idx on public.tickets using gin ((title || ' ' || description) gin_trgm_ops);

create table if not exists public.ticket_comments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  ticket_id uuid not null references public.tickets(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete restrict,
  visibility public.comment_visibility not null default 'PUBLIC',
  body text not null check (char_length(body) between 2 and 6000),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists ticket_comments_ticket_idx on public.ticket_comments (ticket_id, created_at) where deleted_at is null;

create table if not exists public.ticket_history (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  ticket_id uuid not null references public.tickets(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  event_type text not null,
  old_value text,
  new_value text,
  details text,
  created_at timestamptz not null default now()
);
create index if not exists ticket_history_ticket_idx on public.ticket_history (ticket_id, created_at desc);

create table if not exists public.ticket_attachments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  ticket_id uuid not null references public.tickets(id) on delete cascade,
  comment_id uuid references public.ticket_comments(id) on delete set null,
  uploaded_by uuid not null references public.profiles(id) on delete restrict,
  object_key text not null,
  file_name text not null,
  mime_type text not null default 'application/octet-stream',
  size_bytes bigint not null default 0 check (size_bytes between 0 and 5242880),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists ticket_attachments_ticket_idx on public.ticket_attachments (ticket_id) where deleted_at is null;

create table if not exists public.sla_tracking (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  ticket_id uuid not null unique references public.tickets(id) on delete cascade,
  policy_id uuid references public.sla_policies(id) on delete set null,
  response_due_at timestamptz not null,
  resolution_due_at timestamptz not null,
  warning_at timestamptz,
  responded_at timestamptz,
  resolved_at timestamptz,
  paused_at timestamptz,
  paused_minutes integer not null default 0,
  response_breached_at timestamptz,
  resolution_breached_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists sla_tracking_resolution_idx on public.sla_tracking (resolution_due_at);

-- ---------------------------------------------------------------------------
-- Service requests and approvals
-- ---------------------------------------------------------------------------
create table if not exists public.service_requests (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  ticket_id uuid not null unique references public.tickets(id) on delete cascade,
  request_type text not null,
  catalog_id uuid references public.request_catalog(id) on delete set null,
  form_data jsonb not null default '{}'::jsonb,
  fulfilment_status public.fulfilment_status not null default 'PENDING_APPROVAL',
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create table if not exists public.approval_steps (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  request_id uuid not null references public.service_requests(id) on delete cascade,
  step_order integer not null check (step_order > 0),
  approver_rule text not null,
  approver_user_id uuid references public.profiles(id) on delete set null,
  approver_label text not null default '',
  decision public.approval_decision not null default 'PENDING',
  decided_by uuid references public.profiles(id) on delete set null,
  decided_at timestamptz,
  comment text,
  created_at timestamptz not null default now(),
  unique (request_id, step_order)
);
create index if not exists approval_steps_approver_idx on public.approval_steps (approver_user_id, decision);

create table if not exists public.ticket_escalations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  ticket_id uuid not null references public.tickets(id) on delete cascade,
  level integer not null default 1 check (level > 0),
  reason text not null,
  previous_owner_id uuid references public.profiles(id) on delete set null,
  new_owner_id uuid references public.profiles(id) on delete set null,
  escalation_team_id uuid references public.teams(id) on delete set null,
  acknowledged_at timestamptz,
  due_at timestamptz,
  outcome text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Knowledge base
-- ---------------------------------------------------------------------------
create table if not exists public.knowledge_articles (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  title text not null check (char_length(title) between 5 and 200),
  summary text not null default '',
  body text not null,
  category text not null default 'General',
  status public.article_status not null default 'DRAFT',
  visibility public.article_visibility not null default 'ALL',
  author_id uuid references public.profiles(id) on delete set null,
  helpful_count integer not null default 0,
  not_helpful_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  deleted_at timestamptz
);
create index if not exists knowledge_articles_org_idx on public.knowledge_articles (organisation_id, status) where deleted_at is null;
create index if not exists knowledge_articles_search_idx on public.knowledge_articles using gin ((title || ' ' || summary || ' ' || body) gin_trgm_ops);

create table if not exists public.knowledge_feedback (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  article_id uuid not null references public.knowledge_articles(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  helpful boolean not null,
  created_at timestamptz not null default now(),
  unique (article_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------------
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid references public.organisations(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  event_type text not null,
  title text not null,
  body text not null default '',
  link text,
  read_at timestamptz,
  dismissed_at timestamptz,
  meta jsonb,
  created_at timestamptz not null default now()
);
create index if not exists notifications_recipient_idx on public.notifications (recipient_id, created_at desc) where dismissed_at is null;

create table if not exists public.notification_preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  organisation_id uuid references public.organisations(id) on delete cascade,
  in_app_enabled boolean not null default true,
  email_enabled boolean not null default true,
  sla_alerts boolean not null default true,
  assignment_alerts boolean not null default true,
  approval_alerts boolean not null default true,
  digest_frequency text not null default 'INSTANT' check (digest_frequency in ('INSTANT', 'DAILY', 'WEEKLY', 'NEVER')),
  updated_at timestamptz not null default now(),
  unique (user_id, organisation_id)
);

-- ---------------------------------------------------------------------------
-- Governance and automation
-- ---------------------------------------------------------------------------
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid references public.organisations(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null,
  target_type text,
  target_id text,
  metadata jsonb,
  ip text,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_org_idx on public.audit_logs (organisation_id, created_at desc);
create index if not exists audit_logs_actor_idx on public.audit_logs (actor_id, created_at desc);
create index if not exists audit_logs_action_idx on public.audit_logs (action, created_at desc);

create table if not exists public.workflow_rules (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  name text not null,
  description text not null default '',
  trigger_event text not null,
  conditions jsonb not null default '[]'::jsonb,
  actions jsonb not null default '[]'::jsonb,
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.support_access_grants (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  reason text not null check (char_length(reason) between 10 and 500),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint support_grant_future check (expires_at > created_at)
);
create index if not exists support_grants_active_idx on public.support_access_grants (user_id, organisation_id) where revoked_at is null;

-- ---------------------------------------------------------------------------
-- Server-side workspace context and counters
-- ---------------------------------------------------------------------------
create table if not exists public.workspace_contexts (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  role_key text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.org_ticket_counters (
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  year integer not null,
  last_number bigint not null default 0,
  primary key (organisation_id, year)
);

create table if not exists public.outbox_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid references public.organisations(id) on delete cascade,
  aggregate_type text not null,
  aggregate_id uuid,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  published_at timestamptz
);
create index if not exists outbox_unpublished_idx on public.outbox_events (created_at) where published_at is null;
