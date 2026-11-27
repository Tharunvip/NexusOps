/**
 * Deterministic demo dataset for the local demo adapter.
 *
 * The dataset mirrors the Supabase schema closely enough that every screen,
 * scope rule and workflow can be exercised without a backend. Demo IDs are
 * readable (org_abc, usr_maya) for testability; production uses UUIDs.
 */

import { computeSlaDeadlines } from '../lib/sla.js';
import { addMinutes, isoNow } from '../lib/format.js';
import { ROLE_PERMISSIONS } from '../permissions/permissions.js';

export const DEMO_PASSWORD = 'NexusOps#2026';

export const DEMO_ACCOUNTS = [
  { email: 'platform@nexusops.io', name: 'Priya Raman', role: 'Platform Super Admin', org: 'NexusOps', tone: 1 },
  { email: 'admin@abctech.com', name: 'Daniel Okafor', role: 'Organisation Admin', org: 'ABC Technologies', tone: 2 },
  { email: 'it.manager@abctech.com', name: 'Sarah Chen', role: 'IT Manager', org: 'ABC Technologies', tone: 3 },
  { email: 'dept.manager@abctech.com', name: 'Marcus Webb', role: 'Department Manager', org: 'ABC Technologies', tone: 4 },
  { email: 'team.lead@abctech.com', name: 'Elena Rossi', role: 'Team Leader', org: 'ABC Technologies', tone: 5 },
  { email: 'agent@abctech.com', name: 'Aiden Patel', role: 'Support Agent', org: 'ABC Technologies', tone: 6 },
  { email: 'employee@abctech.com', name: 'Maya Thompson', role: 'Employee', org: 'ABC Technologies', tone: 2 },
  { email: 'admin@northwind.io', name: 'Tom Baker', role: 'Org Admin (pending org)', org: 'Northwind Logistics', tone: 3 }
];

export const DEMO_FILES = [
  {
    id: 'att_laptop_photo',
    file_name: 'laptop-led-indicator.jpg',
    mime_type: 'image/jpeg',
    size_bytes: 184320,
    object_key: 'org_abc/tickets/demo/laptop-led-indicator.jpg',
    data_url: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320"><rect width="480" height="320" fill="#0f172a"/><rect x="120" y="80" width="240" height="150" rx="10" fill="#1e293b" stroke="#334155"/><circle cx="240" cy="250" r="5" fill="#f59e0b"/><text x="240" y="300" fill="#94a3b8" font-family="sans-serif" font-size="14" text-anchor="middle">Demo attachment - LED blinking amber</text></svg>')
  },
  {
    id: 'att_vpn_log',
    file_name: 'vpn-client.log',
    mime_type: 'text/plain',
    size_bytes: 2480,
    object_key: 'org_abc/tickets/demo/vpn-client.log',
    data_url: 'data:text/plain;base64,' + btoa('2026-11-10T09:12:44Z INFO  tunnel established\n2026-11-10T09:22:41Z WARN  keepalive lost\n2026-11-10T09:22:45Z INFO  reconnecting\n2026-11-10T09:22:52Z INFO  tunnel established\n')
  }
];

function hourIso(hoursAgo, base = Date.now()) {
  return new Date(base - hoursAgo * 3_600_000).toISOString();
}

export function seedDemoDatabase() {
  const now = Date.now();
  const at = (h) => new Date(now - h * 3_600_000).toISOString();

  // -----------------------------------------------------------------------
  // Plans, organisations, subscriptions
  // -----------------------------------------------------------------------
  const plans = [
    { id: 'plan_starter', code: 'STARTER', name: 'Starter', price_monthly: 149, user_limit: 25, ticket_limit: 1000, features: ['Incident management', 'SLA tracking', 'Email notifications'], active: true, sort: 1 },
    { id: 'plan_business', code: 'BUSINESS', name: 'Business', price_monthly: 449, user_limit: 250, ticket_limit: 25000, features: ['Everything in Starter', 'Service requests & approvals', 'Advanced analytics', 'Asset management'], active: true, sort: 2, featured: true },
    { id: 'plan_enterprise', code: 'ENTERPRISE', name: 'Enterprise', price_monthly: 1290, user_limit: 5000, ticket_limit: 500000, features: ['Everything in Business', 'SSO & SCIM', 'Audit exports', 'Priority support', 'Custom workflows'], active: true, sort: 3 }
  ];

  const organisations = [
    {
      id: 'org_abc', name: 'ABC Technologies', slug: 'abc-technologies', status: 'ACTIVE',
      timezone: 'Europe/London', plan_id: 'plan_business', industry: 'Technology',
      website: 'https://abctech.example.com', support_email: 'it-support@abctech.example.com',
      phone: '+44 20 7946 0182', address: '14 Finsbury Square, London EC2A 1PQ',
      created_at: at(24 * 90), approved_at: at(24 * 89), approved_by: 'usr_priya',
      settings: {
        ticket_prefix: 'NX', auto_close_days: 7, reopen_window_days: 7,
        allow_employee_priority: false, default_calendar_id: 'cal_abc'
      }
    },
    {
      id: 'org_northwind', name: 'Northwind Logistics', slug: 'northwind-logistics', status: 'PENDING',
      timezone: 'Europe/Amsterdam', plan_id: 'plan_starter', industry: 'Logistics',
      website: 'https://northwind.example.com', support_email: 'helpdesk@northwind.example.com',
      phone: '+31 20 555 0142', address: 'Keizersgracht 241, 1016 EA Amsterdam',
      created_at: at(20), approved_at: null, approved_by: null,
      settings: { ticket_prefix: 'NW', auto_close_days: 5, reopen_window_days: 5, allow_employee_priority: true, default_calendar_id: 'cal_nw' }
    },
    {
      id: 'org_globex', name: 'Globex Manufacturing', slug: 'globex-manufacturing', status: 'SUSPENDED',
      timezone: 'America/New_York', plan_id: 'plan_enterprise', industry: 'Manufacturing',
      website: 'https://globex.example.com', support_email: 'support@globex.example.com',
      phone: '+1 212 555 0177', address: '200 Park Avenue, New York, NY 10166',
      created_at: at(24 * 300), approved_at: at(24 * 298), approved_by: 'usr_priya',
      settings: { ticket_prefix: 'GX', auto_close_days: 10, reopen_window_days: 10, allow_employee_priority: false, default_calendar_id: 'cal_globex' }
    },
    {
      id: 'org_initech', name: 'Initech Financial', slug: 'initech-financial', status: 'ACTIVE',
      timezone: 'America/Chicago', plan_id: 'plan_starter', industry: 'Financial services',
      website: 'https://initech.example.com', support_email: 'it@initech.example.com',
      phone: '+1 312 555 0109', address: '1 South Wacker Drive, Chicago, IL 60606',
      created_at: at(24 * 45), approved_at: at(24 * 44), approved_by: 'usr_priya',
      settings: { ticket_prefix: 'IN', auto_close_days: 5, reopen_window_days: 5, allow_employee_priority: false, default_calendar_id: 'cal_initech' }
    }
  ];

  const subscriptions = [
    { id: 'sub_abc', organisation_id: 'org_abc', plan_id: 'plan_business', status: 'ACTIVE', seats: 84, trial_ends_at: null, period_start: at(24 * 30), period_end: new Date(now + 30 * 86_400_000).toISOString(), created_at: at(24 * 89) },
    { id: 'sub_northwind', organisation_id: 'org_northwind', plan_id: 'plan_starter', status: 'TRIAL', seats: 5, trial_ends_at: new Date(now + 14 * 86_400_000).toISOString(), period_start: at(20), period_end: new Date(now + 14 * 86_400_000).toISOString(), created_at: at(20) },
    { id: 'sub_globex', organisation_id: 'org_globex', plan_id: 'plan_enterprise', status: 'SUSPENDED', seats: 312, trial_ends_at: null, period_start: at(24 * 30), period_end: new Date(now + 5 * 86_400_000).toISOString(), created_at: at(24 * 298) },
    { id: 'sub_initech', organisation_id: 'org_initech', plan_id: 'plan_starter', status: 'ACTIVE', seats: 18, trial_ends_at: null, period_start: at(24 * 30), period_end: new Date(now + 30 * 86_400_000).toISOString(), created_at: at(24 * 44) }
  ];

  // -----------------------------------------------------------------------
  // Profiles and memberships
  // -----------------------------------------------------------------------
  const profiles = [
    { id: 'usr_priya', email: 'platform@nexusops.io', full_name: 'Priya Raman', title: 'Platform Operations Lead', phone: '+44 7700 900001', status: 'ACTIVE', last_login_at: at(2), created_at: at(24 * 365) },
    { id: 'usr_daniel', email: 'admin@abctech.com', full_name: 'Daniel Okafor', title: 'Head of IT Operations', phone: '+44 7700 900010', status: 'ACTIVE', last_login_at: at(5), created_at: at(24 * 89) },
    { id: 'usr_sarah', email: 'it.manager@abctech.com', full_name: 'Sarah Chen', title: 'IT Service Manager', phone: '+44 7700 900011', status: 'ACTIVE', last_login_at: at(1), created_at: at(24 * 88) },
    { id: 'usr_marcus', email: 'dept.manager@abctech.com', full_name: 'Marcus Webb', title: 'Engineering Manager', phone: '+44 7700 900012', status: 'ACTIVE', last_login_at: at(9), created_at: at(24 * 88) },
    { id: 'usr_elena', email: 'team.lead@abctech.com', full_name: 'Elena Rossi', title: 'Hardware Support Team Leader', phone: '+44 7700 900013', status: 'ACTIVE', last_login_at: at(3), created_at: at(24 * 87) },
    { id: 'usr_aiden', email: 'agent@abctech.com', full_name: 'Aiden Patel', title: 'Support Engineer', phone: '+44 7700 900014', status: 'ACTIVE', last_login_at: at(0.5), created_at: at(24 * 60) },
    { id: 'usr_maya', email: 'employee@abctech.com', full_name: 'Maya Thompson', title: 'Product Designer', phone: '+44 7700 900015', status: 'ACTIVE', last_login_at: at(0.2), created_at: at(24 * 80) },
    { id: 'usr_lucas', email: 'agent2@abctech.com', full_name: 'Lucas Meyer', title: 'Network Engineer', phone: '+44 7700 900016', status: 'ACTIVE', last_login_at: at(6), created_at: at(24 * 55) },
    { id: 'usr_nina', email: 'employee2@abctech.com', full_name: 'Nina Alvarez', title: 'Finance Analyst', phone: '+44 7700 900017', status: 'ACTIVE', last_login_at: at(26), created_at: at(24 * 70) },
    { id: 'usr_oliver', email: 'team.lead2@abctech.com', full_name: 'Oliver Grant', title: 'Network Team Leader', phone: '+44 7700 900018', status: 'ACTIVE', last_login_at: at(12), created_at: at(24 * 50) },
    { id: 'usr_tom', email: 'admin@northwind.io', full_name: 'Tom Baker', title: 'IT Coordinator', phone: '+31 6 555 0100', status: 'ACTIVE', last_login_at: at(18), created_at: at(20) },
    { id: 'usr_grace', email: 'admin@initech.com', full_name: 'Grace Lin', title: 'IT Director', phone: '+1 312 555 0110', status: 'ACTIVE', last_login_at: at(30), created_at: at(24 * 44) }
  ];

  const memberships = [
    { id: 'mem_daniel', organisation_id: 'org_abc', user_id: 'usr_daniel', status: 'ACTIVE', department_id: 'dep_it', job_title: 'Head of IT Operations', created_at: at(24 * 89) },
    { id: 'mem_sarah', organisation_id: 'org_abc', user_id: 'usr_sarah', status: 'ACTIVE', department_id: 'dep_it', job_title: 'IT Service Manager', created_at: at(24 * 88) },
    { id: 'mem_marcus', organisation_id: 'org_abc', user_id: 'usr_marcus', status: 'ACTIVE', department_id: 'dep_eng', job_title: 'Engineering Manager', created_at: at(24 * 88) },
    { id: 'mem_elena', organisation_id: 'org_abc', user_id: 'usr_elena', status: 'ACTIVE', department_id: 'dep_it', job_title: 'Team Leader', created_at: at(24 * 87) },
    { id: 'mem_aiden', organisation_id: 'org_abc', user_id: 'usr_aiden', status: 'ACTIVE', department_id: 'dep_it', job_title: 'Support Engineer', created_at: at(24 * 60) },
    { id: 'mem_maya', organisation_id: 'org_abc', user_id: 'usr_maya', status: 'ACTIVE', department_id: 'dep_eng', job_title: 'Product Designer', created_at: at(24 * 80) },
    { id: 'mem_lucas', organisation_id: 'org_abc', user_id: 'usr_lucas', status: 'ACTIVE', department_id: 'dep_it', job_title: 'Network Engineer', created_at: at(24 * 55) },
    { id: 'mem_nina', organisation_id: 'org_abc', user_id: 'usr_nina', status: 'ACTIVE', department_id: 'dep_fin', job_title: 'Finance Analyst', created_at: at(24 * 70) },
    { id: 'mem_oliver', organisation_id: 'org_abc', user_id: 'usr_oliver', status: 'ACTIVE', department_id: 'dep_it', job_title: 'Network Team Leader', created_at: at(24 * 50) },
    { id: 'mem_tom', organisation_id: 'org_northwind', user_id: 'usr_tom', status: 'ACTIVE', department_id: 'dep_nw_it', job_title: 'IT Coordinator', created_at: at(20) },
    { id: 'mem_grace', organisation_id: 'org_initech', user_id: 'usr_grace', status: 'ACTIVE', department_id: 'dep_in_it', job_title: 'IT Director', created_at: at(24 * 44) }
  ];

  const departments = [
    { id: 'dep_it', organisation_id: 'org_abc', name: 'Information Technology', description: 'IT operations and support', manager_user_id: 'usr_sarah', created_at: at(24 * 89) },
    { id: 'dep_eng', organisation_id: 'org_abc', name: 'Engineering', description: 'Product and platform engineering', manager_user_id: 'usr_marcus', created_at: at(24 * 89) },
    { id: 'dep_fin', organisation_id: 'org_abc', name: 'Finance', description: 'Finance and procurement', manager_user_id: 'usr_nina', created_at: at(24 * 89) },
    { id: 'dep_people', organisation_id: 'org_abc', name: 'People & Culture', description: 'People operations', manager_user_id: 'usr_daniel', created_at: at(24 * 89) },
    { id: 'dep_sales', organisation_id: 'org_abc', name: 'Sales', description: 'Revenue teams', manager_user_id: 'usr_daniel', created_at: at(24 * 89) },
    { id: 'dep_nw_it', organisation_id: 'org_northwind', name: 'IT', description: 'Northwind IT', manager_user_id: 'usr_tom', created_at: at(20) },
    { id: 'dep_in_it', organisation_id: 'org_initech', name: 'Technology', description: 'Initech technology', manager_user_id: 'usr_grace', created_at: at(24 * 44) }
  ];

  const roles = [
    { id: 'role_platform_admin', organisation_id: null, code: 'PLATFORM_SUPER_ADMIN', name: 'Platform Super Admin', description: 'Platform-wide administration with audited tenant access.', is_system: true, level: 100 },
    { id: 'role_org_admin', organisation_id: 'org_abc', code: 'ORGANISATION_ADMIN', name: 'Organisation Admin', description: 'Administers one organisation.', is_system: true, level: 90 },
    { id: 'role_it_manager', organisation_id: 'org_abc', code: 'IT_MANAGER', name: 'IT Manager', description: 'Manages IT operations, SLA and escalations.', is_system: true, level: 80 },
    { id: 'role_dept_manager', organisation_id: 'org_abc', code: 'DEPARTMENT_MANAGER', name: 'Department Manager', description: 'Approves department requests.', is_system: true, level: 70 },
    { id: 'role_team_leader', organisation_id: 'org_abc', code: 'TEAM_LEADER', name: 'Support Team Leader', description: 'Runs support queues and assignments.', is_system: true, level: 60 },
    { id: 'role_agent', organisation_id: 'org_abc', code: 'SUPPORT_AGENT', name: 'Support Agent', description: 'Resolves assigned tickets.', is_system: true, level: 50 },
    { id: 'role_employee', organisation_id: 'org_abc', code: 'EMPLOYEE', name: 'Employee', description: 'Raises and tracks requests.', is_system: true, level: 10 },
    { id: 'role_org_admin_nw', organisation_id: 'org_northwind', code: 'ORGANISATION_ADMIN', name: 'Organisation Admin', description: 'Administers Northwind.', is_system: true, level: 90 },
    { id: 'role_org_admin_in', organisation_id: 'org_initech', code: 'ORGANISATION_ADMIN', name: 'Organisation Admin', description: 'Administers Initech.', is_system: true, level: 90 }
  ];

  const allPermissions = [...new Set(Object.values(ROLE_PERMISSIONS).flat())];
  const permissions = allPermissions.map((code) => ({
    id: `perm_${code.toLowerCase()}`,
    code,
    description: code.replaceAll('_', ' ').toLowerCase()
  }));

  const rolePermissions = [];
  for (const role of roles) {
    const perms = ROLE_PERMISSIONS[role.code] || [];
    for (const code of perms) {
      rolePermissions.push({ role_id: role.id, permission_id: `perm_${code.toLowerCase()}` });
    }
  }

  const userRoles = [
    { id: 'ur_priya', user_id: 'usr_priya', organisation_id: null, role_id: 'role_platform_admin' },
    { id: 'ur_daniel', user_id: 'usr_daniel', organisation_id: 'org_abc', role_id: 'role_org_admin' },
    { id: 'ur_sarah', user_id: 'usr_sarah', organisation_id: 'org_abc', role_id: 'role_it_manager' },
    { id: 'ur_marcus', user_id: 'usr_marcus', organisation_id: 'org_abc', role_id: 'role_dept_manager' },
    { id: 'ur_elena', user_id: 'usr_elena', organisation_id: 'org_abc', role_id: 'role_team_leader' },
    { id: 'ur_aiden', user_id: 'usr_aiden', organisation_id: 'org_abc', role_id: 'role_agent' },
    { id: 'ur_maya', user_id: 'usr_maya', organisation_id: 'org_abc', role_id: 'role_employee' },
    { id: 'ur_lucas', user_id: 'usr_lucas', organisation_id: 'org_abc', role_id: 'role_agent' },
    { id: 'ur_nina', user_id: 'usr_nina', organisation_id: 'org_abc', role_id: 'role_employee' },
    { id: 'ur_oliver', user_id: 'usr_oliver', organisation_id: 'org_abc', role_id: 'role_team_leader' },
    { id: 'ur_tom', user_id: 'usr_tom', organisation_id: 'org_northwind', role_id: 'role_org_admin_nw' },
    { id: 'ur_grace', user_id: 'usr_grace', organisation_id: 'org_initech', role_id: 'role_org_admin_in' }
  ];

  const teams = [
    { id: 'team_hardware', organisation_id: 'org_abc', department_id: 'dep_it', name: 'Hardware Support', description: 'Laptops, desktops, peripherals and repairs', active: true, auto_assign: true, created_at: at(24 * 89) },
    { id: 'team_network', organisation_id: 'org_abc', department_id: 'dep_it', name: 'Network & Infrastructure', description: 'Connectivity, VPN, Wi-Fi and servers', active: true, auto_assign: true, created_at: at(24 * 89) },
    { id: 'team_software', organisation_id: 'org_abc', department_id: 'dep_it', name: 'Software & Applications', description: 'Business applications, licences and access', active: true, auto_assign: true, created_at: at(24 * 89) },
    { id: 'team_nw', organisation_id: 'org_northwind', department_id: 'dep_nw_it', name: 'Northwind Service Desk', description: 'General support', active: true, auto_assign: false, created_at: at(20) },
    { id: 'team_in', organisation_id: 'org_initech', department_id: 'dep_in_it', name: 'Initech IT', description: 'General support', active: true, auto_assign: false, created_at: at(24 * 44) }
  ];

  const teamMembers = [
    { id: 'tm_elena_hw', team_id: 'team_hardware', user_id: 'usr_elena', organisation_id: 'org_abc', is_leader: true, skills: ['hardware', 'printing'], availability_status: 'AVAILABLE', capacity: 12, created_at: at(24 * 87) },
    { id: 'tm_aiden_hw', team_id: 'team_hardware', user_id: 'usr_aiden', organisation_id: 'org_abc', is_leader: false, skills: ['hardware', 'printing', 'accounts'], availability_status: 'BUSY', capacity: 10, created_at: at(24 * 60) },
    { id: 'tm_aiden_sw', team_id: 'team_software', user_id: 'usr_aiden', organisation_id: 'org_abc', is_leader: false, skills: ['software', 'accounts'], availability_status: 'BUSY', capacity: 4, created_at: at(24 * 60) },
    { id: 'tm_elena_sw', team_id: 'team_software', user_id: 'usr_elena', organisation_id: 'org_abc', is_leader: true, skills: ['software', 'accounts'], availability_status: 'AVAILABLE', capacity: 8, created_at: at(24 * 87) },
    { id: 'tm_lucas_net', team_id: 'team_network', user_id: 'usr_lucas', organisation_id: 'org_abc', is_leader: false, skills: ['network', 'vpn', 'firewall'], availability_status: 'AVAILABLE', capacity: 8, created_at: at(24 * 55) },
    { id: 'tm_oliver_net', team_id: 'team_network', user_id: 'usr_oliver', organisation_id: 'org_abc', is_leader: true, skills: ['network', 'infrastructure'], availability_status: 'AWAY', capacity: 6, created_at: at(24 * 50) },
    { id: 'tm_aiden_net', team_id: 'team_network', user_id: 'usr_aiden', organisation_id: 'org_abc', is_leader: false, skills: ['network', 'hardware'], availability_status: 'BUSY', capacity: 4, created_at: at(24 * 40) },
    { id: 'tm_tom_nw', team_id: 'team_nw', user_id: 'usr_tom', organisation_id: 'org_northwind', is_leader: true, skills: ['general'], availability_status: 'AVAILABLE', capacity: 10, created_at: at(20) },
    { id: 'tm_grace_in', team_id: 'team_in', user_id: 'usr_grace', organisation_id: 'org_initech', is_leader: true, skills: ['general'], availability_status: 'AVAILABLE', capacity: 10, created_at: at(24 * 44) }
  ];

  // -----------------------------------------------------------------------
  // Calendars and SLA policies
  // -----------------------------------------------------------------------
  const weekday = { start: '09:00', end: '18:00' };
  const calendars = [
    {
      id: 'cal_abc', organisation_id: 'org_abc', name: 'ABC UK business hours', timezone: 'Europe/London',
      working_hours: { mon: weekday, tue: weekday, wed: weekday, thu: weekday, fri: weekday, sat: null, sun: null },
      holidays: ['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-04', '2026-05-25', '2026-08-31', '2026-12-25', '2026-12-28'],
      is_default: true, created_at: at(24 * 89)
    },
    {
      id: 'cal_nw', organisation_id: 'org_northwind', name: 'Northwind office hours', timezone: 'Europe/Amsterdam',
      working_hours: { mon: weekday, tue: weekday, wed: weekday, thu: weekday, fri: weekday, sat: null, sun: null },
      holidays: [], is_default: true, created_at: at(20)
    },
    {
      id: 'cal_globex', organisation_id: 'org_globex', name: 'Globex 24/5', timezone: 'America/New_York',
      working_hours: { mon: weekday, tue: weekday, wed: weekday, thu: weekday, fri: weekday, sat: null, sun: null },
      holidays: [], is_default: true, created_at: at(24 * 298)
    },
    {
      id: 'cal_initech', organisation_id: 'org_initech', name: 'Initech business hours', timezone: 'America/Chicago',
      working_hours: { mon: weekday, tue: weekday, wed: weekday, thu: weekday, fri: weekday, sat: null, sun: null },
      holidays: [], is_default: true, created_at: at(24 * 44)
    }
  ];

  const slaPolicies = [
    { id: 'sla_abc_critical', organisation_id: 'org_abc', name: 'Critical incident', priority: 'CRITICAL', response_minutes: 15, resolution_minutes: 120, calendar_id: 'cal_abc', warning_percent: 25, active: true, created_at: at(24 * 89) },
    { id: 'sla_abc_high', organisation_id: 'org_abc', name: 'High priority', priority: 'HIGH', response_minutes: 30, resolution_minutes: 240, calendar_id: 'cal_abc', warning_percent: 25, active: true, created_at: at(24 * 89) },
    { id: 'sla_abc_medium', organisation_id: 'org_abc', name: 'Standard', priority: 'MEDIUM', response_minutes: 60, resolution_minutes: 480, calendar_id: 'cal_abc', warning_percent: 25, active: true, created_at: at(24 * 89) },
    { id: 'sla_abc_low', organisation_id: 'org_abc', name: 'Low priority', priority: 'LOW', response_minutes: 240, resolution_minutes: 1440, calendar_id: 'cal_abc', warning_percent: 25, active: true, created_at: at(24 * 89) },
    { id: 'sla_nw_medium', organisation_id: 'org_northwind', name: 'Standard', priority: 'MEDIUM', response_minutes: 120, resolution_minutes: 960, calendar_id: 'cal_nw', warning_percent: 25, active: true, created_at: at(20) },
    { id: 'sla_in_medium', organisation_id: 'org_initech', name: 'Standard', priority: 'MEDIUM', response_minutes: 60, resolution_minutes: 480, calendar_id: 'cal_initech', warning_percent: 25, active: true, created_at: at(24 * 44) }
  ];

  const categories = [
    { id: 'cat_hardware', organisation_id: 'org_abc', name: 'Hardware', description: 'Laptops, desktops, monitors, printers', default_team_id: 'team_hardware', kind: 'INCIDENT', default_priority: 'MEDIUM', active: true, sla_policy_id: 'sla_abc_medium' },
    { id: 'cat_network', organisation_id: 'org_abc', name: 'Network & connectivity', description: 'Wi-Fi, VPN, internet and network access', default_team_id: 'team_network', kind: 'INCIDENT', default_priority: 'HIGH', active: true, sla_policy_id: 'sla_abc_high' },
    { id: 'cat_software', organisation_id: 'org_abc', name: 'Software & applications', description: 'Application errors and installations', default_team_id: 'team_software', kind: 'INCIDENT', default_priority: 'MEDIUM', active: true, sla_policy_id: 'sla_abc_medium' },
    { id: 'cat_email', organisation_id: 'org_abc', name: 'Email & collaboration', description: 'Email, calendar, Teams and Slack', default_team_id: 'team_software', kind: 'INCIDENT', default_priority: 'MEDIUM', active: true, sla_policy_id: 'sla_abc_medium' },
    { id: 'cat_access', organisation_id: 'org_abc', name: 'Accounts & access', description: 'Passwords, permissions and MFA', default_team_id: 'team_software', kind: 'INCIDENT', default_priority: 'HIGH', active: true, sla_policy_id: 'sla_abc_high' },
    { id: 'cat_device_request', organisation_id: 'org_abc', name: 'Device request', description: 'New laptop, monitor or peripheral', default_team_id: 'team_hardware', kind: 'SERVICE_REQUEST', default_priority: 'LOW', active: true, sla_policy_id: 'sla_abc_low' },
    { id: 'cat_software_request', organisation_id: 'org_abc', name: 'Software request', description: 'Software licence or installation', default_team_id: 'team_software', kind: 'SERVICE_REQUEST', default_priority: 'MEDIUM', active: true, sla_policy_id: 'sla_abc_medium' },
    { id: 'cat_access_request', organisation_id: 'org_abc', name: 'Access request', description: 'New access or permission', default_team_id: 'team_software', kind: 'SERVICE_REQUEST', default_priority: 'MEDIUM', active: true, sla_policy_id: 'sla_abc_medium' },
    { id: 'cat_nw_general', organisation_id: 'org_northwind', name: 'General support', description: 'Northwind general support', default_team_id: 'team_nw', kind: 'INCIDENT', default_priority: 'MEDIUM', active: true, sla_policy_id: 'sla_nw_medium' },
    { id: 'cat_in_general', organisation_id: 'org_initech', name: 'General support', description: 'Initech general support', default_team_id: 'team_in', kind: 'INCIDENT', default_priority: 'MEDIUM', active: true, sla_policy_id: 'sla_in_medium' }
  ];

  const requestCatalog = [
    {
      id: 'rc_software', organisation_id: 'org_abc', name: 'Software access', description: 'Request a software licence or installation',
      category_id: 'cat_software_request', default_team_id: 'team_software', active: true,
      form_fields: [
        { key: 'software', label: 'Software', type: 'text', required: true },
        { key: 'business_justification', label: 'Business justification', type: 'textarea', required: true },
        { key: 'project', label: 'Project or team', type: 'text', required: true },
        { key: 'duration', label: 'Duration', type: 'select', options: ['One-off', '3 months', '12 months', 'Permanent'], required: true }
      ],
      approval_chain: [{ rule: 'DEPARTMENT_MANAGER', label: 'Department Manager — business need' }, { rule: 'IT_MANAGER', label: 'IT Manager — licensing & security' }]
    },
    {
      id: 'rc_hardware', organisation_id: 'org_abc', name: 'Hardware request', description: 'Request a laptop, monitor or peripheral',
      category_id: 'cat_device_request', default_team_id: 'team_hardware', active: true,
      form_fields: [
        { key: 'device', label: 'Device type', type: 'select', options: ['Laptop', 'Desktop', 'Monitor', 'Headset', 'Printer', 'Other'], required: true },
        { key: 'reason', label: 'Business reason', type: 'textarea', required: true },
        { key: 'urgency', label: 'Needed by', type: 'date', required: false }
      ],
      approval_chain: [{ rule: 'DEPARTMENT_MANAGER', label: 'Department Manager — budget approval' }, { rule: 'IT_MANAGER', label: 'IT Manager — standard specification' }]
    },
    {
      id: 'rc_access', organisation_id: 'org_abc', name: 'Access request', description: 'Request access to a system or shared resource',
      category_id: 'cat_access_request', default_team_id: 'team_software', active: true,
      form_fields: [
        { key: 'system', label: 'System or resource', type: 'text', required: true },
        { key: 'access_level', label: 'Access level', type: 'select', options: ['Read only', 'Standard', 'Administrator'], required: true },
        { key: 'justification', label: 'Business justification', type: 'textarea', required: true }
      ],
      approval_chain: [{ rule: 'DEPARTMENT_MANAGER', label: 'Department Manager — business need' }]
    }
  ];

  // -----------------------------------------------------------------------
  // Tickets
  // -----------------------------------------------------------------------
  const tickets = [];
  const ticketHistory = [];
  const ticketComments = [];
  const ticketAttachments = [];
  const slaTracking = [];
  const escalations = [];
  const serviceRequests = [];
  const approvalSteps = [];
  const notifications = [];
  const auditLogs = [];
  const outbox = [];

  let historySeq = 0;
  let commentSeq = 0;
  let notifSeq = 0;

  function addHistory(ticket, { type, actor, from = null, to = null, detail = null, at: when }) {
    historySeq += 1;
    ticketHistory.push({
      id: `th_${String(historySeq).padStart(4, '0')}`,
      organisation_id: ticket.organisation_id,
      ticket_id: ticket.id,
      actor_id: actor,
      event_type: type,
      old_value: from,
      new_value: to,
      details: detail,
      created_at: when
    });
  }

  function addComment(ticket, { author, body, visibility = 'PUBLIC', at: when }) {
    commentSeq += 1;
    ticketComments.push({
      id: `tc_${String(commentSeq).padStart(4, '0')}`,
      organisation_id: ticket.organisation_id,
      ticket_id: ticket.id,
      author_id: author,
      visibility,
      body,
      created_at: when
    });
  }

  function addNotification({ org, recipient, type, title, body, link, at: when, read = false }) {
    notifSeq += 1;
    notifications.push({
      id: `ntf_${String(notifSeq).padStart(4, '0')}`,
      organisation_id: org,
      recipient_id: recipient,
      event_type: type,
      title,
      body,
      link,
      read_at: read ? when : null,
      created_at: when,
      meta: null
    });
  }

  function addAudit({ org, actor, action, targetType, targetId, metadata = null, at: when }) {
    auditLogs.push({
      id: `aud_${String(auditLogs.length + 1).padStart(4, '0')}`,
      organisation_id: org,
      actor_id: actor,
      action,
      target_type: targetType,
      target_id: targetId,
      metadata,
      created_at: when,
      ip: '10.0.0.0'
    });
  }

  const policyByPriority = (org, priority) =>
    slaPolicies.find((p) => p.organisation_id === org && p.priority === priority)
    || slaPolicies.find((p) => p.organisation_id === org)
    || slaPolicies[0];

  /**
   * Create a seeded ticket plus consistent SLA, history, notifications and audit.
   */
  function seedTicket(input) {
    const created = input.created_at;
    const policy = policyByPriority(input.organisation_id, input.priority);
    const calendar = calendars.find((c) => c.id === policy.calendar_id);
    const deadlines = computeSlaDeadlines(created, policy, calendar);
    const id = input.id;
    const department = memberships.find((m) => m.user_id === input.requester_id && m.organisation_id === input.organisation_id)?.department_id || null;

    const ticket = {
      id,
      organisation_id: input.organisation_id,
      ticket_number: input.ticket_number,
      type: input.type || 'INCIDENT',
      title: input.title,
      description: input.description,
      category_id: input.category_id,
      subcategory: input.subcategory || null,
      requester_id: input.requester_id,
      department_id: department,
      assigned_team_id: input.assigned_team_id ?? null,
      assigned_agent_id: input.assigned_agent_id ?? null,
      priority: input.priority,
      impact: input.impact || 'MEDIUM',
      urgency: input.urgency || 'MEDIUM',
      status: input.status,
      source: input.source || 'WEB',
      affected_service: input.affected_service || null,
      asset_id: input.asset_id || null,
      contact: input.contact || null,
      version: 1,
      created_at: created,
      updated_at: input.updated_at || created,
      first_response_at: input.first_response_at || null,
      resolved_at: input.resolved_at || null,
      closed_at: input.closed_at || null,
      resolution_summary: input.resolution_summary || null,
      cancellation_reason: input.cancellation_reason || null,
      reopen_count: input.reopen_count || 0,
      sla_policy_id: policy.id,
      parent_ticket_id: null,
      created_by: input.requester_id,
      updated_by: input.assigned_agent_id || input.requester_id,
      support_access: false
    };

    tickets.push(ticket);
    addHistory(ticket, { type: 'CREATED', actor: input.requester_id, to: input.status, detail: 'Ticket submitted', at: created });

    const respondedAt = input.responded_hours
      ? new Date(new Date(created).getTime() + input.responded_hours * 3_600_000).toISOString()
      : null;
    if (respondedAt) {
      ticket.first_response_at = respondedAt;
      addHistory(ticket, { type: 'FIRST_RESPONSE', actor: input.assigned_agent_id || 'usr_aiden', detail: 'First response recorded', at: respondedAt });
    }

    if (input.assigned_team_id) {
      addHistory(ticket, { type: 'ASSIGNED_TEAM', actor: 'usr_elena', from: null, to: input.assigned_team_id, detail: 'Routed to support team', at: new Date(new Date(created).getTime() + 5 * 60_000).toISOString() });
    }
    if (input.assigned_agent_id) {
      addHistory(ticket, { type: 'ASSIGNED', actor: 'usr_elena', from: null, to: input.assigned_agent_id, detail: input.assignment_reason || 'Assigned by team leader', at: new Date(new Date(created).getTime() + 12 * 60_000).toISOString() });
    }
    if (input.status !== 'NEW') {
      addHistory(ticket, { type: 'STATUS_CHANGED', actor: input.assigned_agent_id || 'usr_elena', from: 'NEW', to: input.status, detail: input.status_reason || null, at: new Date(new Date(created).getTime() + 18 * 60_000).toISOString() });
    }

    const pausedStatus = ['WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY'].includes(input.status);
    slaTracking.push({
      id: `sla_${id}`,
      organisation_id: input.organisation_id,
      ticket_id: id,
      policy_id: policy.id,
      response_due_at: deadlines.response_due_at,
      resolution_due_at: deadlines.resolution_due_at,
      warning_at: deadlines.warning_at,
      responded_at: respondedAt,
      resolved_at: input.resolved_at || null,
      paused_at: pausedStatus ? new Date(new Date(created).getTime() + 30 * 60_000).toISOString() : null,
      paused_minutes: input.paused_minutes || 0,
      response_breached_at: respondedAt && new Date(respondedAt) > new Date(deadlines.response_due_at) ? respondedAt : null,
      resolution_breached_at: input.resolved_at && new Date(input.resolved_at) > new Date(deadlines.resolution_due_at) ? input.resolved_at : null,
      created_at: created
    });

    if (input.resolution_summary) {
      addHistory(ticket, { type: 'RESOLVED', actor: input.assigned_agent_id || 'usr_aiden', from: 'IN_PROGRESS', to: 'RESOLVED', detail: input.resolution_summary, at: input.resolved_at || created });
    }

    if (input.status === 'ESCALATED') {
      escalations.push({
        id: `esc_${id}`,
        organisation_id: input.organisation_id,
        ticket_id: id,
        level: input.escalation_level || 2,
        reason: input.escalation_reason || 'SLA at risk; requires senior attention',
        previous_owner_id: input.assigned_agent_id || null,
        new_owner_id: 'usr_sarah',
        escalation_team_id: input.assigned_team_id || null,
        acknowledged_at: null,
        due_at: deadlines.resolution_due_at,
        outcome: null,
        created_at: new Date(new Date(created).getTime() + 90 * 60_000).toISOString()
      });
      addHistory(ticket, { type: 'ESCALATED', actor: 'usr_sarah', from: 'OPEN', to: 'ESCALATED', detail: input.escalation_reason, at: new Date(new Date(created).getTime() + 90 * 60_000).toISOString() });
      addNotification({
        org: input.organisation_id, recipient: 'usr_sarah', type: 'TICKET_ESCALATED',
        title: `Escalated: ${input.ticket_number}`,
        body: input.escalation_reason || 'Ticket requires manager attention.',
        link: `#/tickets/${id}`, at: new Date(new Date(created).getTime() + 90 * 60_000).toISOString()
      });
    }

    if (input.comments) {
      for (const c of input.comments) {
        addComment(ticket, {
          author: c.author,
          body: c.body,
          visibility: c.visibility || 'PUBLIC',
          at: new Date(new Date(created).getTime() + (c.hours || 1) * 3_600_000).toISOString()
        });
      }
    }

    if (input.attachments) {
      for (const attachmentId of input.attachments) {
        const file = DEMO_FILES.find((f) => f.id === attachmentId);
        if (file) ticketAttachments.push({
          id: `ta_${id}_${attachmentId}`,
          organisation_id: input.organisation_id,
          ticket_id: id,
          comment_id: null,
          uploaded_by: input.requester_id,
          object_key: file.object_key,
          file_name: file.file_name,
          mime_type: file.mime_type,
          size_bytes: file.size_bytes,
          data_url: file.data_url,
          created_at: created
        });
      }
    }

    addAudit({ org: input.organisation_id, actor: input.requester_id, action: 'TICKET_CREATED', targetType: 'ticket', targetId: id, metadata: { ticket_number: input.ticket_number }, at: created });
    outbox.push({
      id: `ob_${outbox.length + 1}`, aggregate_type: 'ticket', aggregate_id: id, event_type: 'TicketCreated',
      payload: { ticket_id: id, requester_id: input.requester_id }, created_at: created, published_at: created
    });

    return ticket;
  }

  // --- ABC Technologies tickets -----------------------------------------
  seedTicket({
    id: 'tkt_1042', organisation_id: 'org_abc', ticket_number: 'NX-2026-001042', type: 'INCIDENT',
    title: 'Laptop will not power on after Windows update',
    description: 'My ThinkPad X1 will not start after last night\'s Windows update. The power LED blinks amber three times and the screen stays black. I have tried holding the power button and removing the charger. I have a client presentation at 15:00 and need access to the deck on the device.',
    category_id: 'cat_hardware', requester_id: 'usr_maya', assigned_team_id: 'team_hardware', assigned_agent_id: 'usr_aiden',
    priority: 'HIGH', impact: 'HIGH', urgency: 'HIGH', status: 'IN_PROGRESS', affected_service: 'End-user computing',
    created_at: at(20), responded_hours: 0.4, asset_id: 'ast_laptop_014',
    comments: [
      { author: 'usr_aiden', hours: 0.5, body: 'Thanks Maya. The three amber flashes usually indicate a memory training failure. I will arrange a loan device now and run diagnostics on yours.' },
      { author: 'usr_aiden', hours: 1, visibility: 'INTERNAL', body: 'Reseated both SODIMM modules; no POST. Likely mainboard. Loan stock: 2x T14 available. Client deck is synced to OneDrive, so user can access it from the loan device.' },
      { author: 'usr_maya', hours: 2, body: 'The loan laptop is working and I can see my files. Thank you. Happy for you to keep my device for repair.' }
    ],
    attachments: ['att_laptop_photo']
  });

  seedTicket({
    id: 'tkt_1039', organisation_id: 'org_abc', ticket_number: 'NX-2026-001039', type: 'INCIDENT',
    title: 'VPN disconnects every 10 minutes from home',
    description: 'Since Monday the corporate VPN drops every 10 minutes while working from home. Reconnecting works but interrupts calls and file uploads. Home broadband is stable (video calls continue). Using the Windows VPN client version 5.2.1.',
    category_id: 'cat_network', requester_id: 'usr_nina', assigned_team_id: 'team_network', assigned_agent_id: 'usr_lucas',
    priority: 'HIGH', impact: 'HIGH', urgency: 'HIGH', status: 'ESCALATED', affected_service: 'Remote access',
    created_at: at(54), responded_hours: 2, escalation_reason: 'Repeat disconnects persist after client reinstall; impacting month-end close. Escalating to IT Manager.',
    comments: [
      { author: 'usr_lucas', hours: 4, body: 'Could you confirm whether the disconnects also happen on a phone hotspot? That will tell us if it is the ISP path or the client.' },
      { author: 'usr_nina', hours: 6, body: 'Tested on a hotspot for 30 minutes and it stayed connected. So it looks like my home router.' },
      { author: 'usr_lucas', hours: 8, visibility: 'INTERNAL', body: 'MTU black hole suspected. Set MTU to 1350 on the client; monitoring. If it recurs we need network team to adjust the profile.' }
    ],
    attachments: ['att_vpn_log']
  });

  seedTicket({
    id: 'tkt_1081', organisation_id: 'org_abc', ticket_number: 'NX-2026-001081', type: 'INCIDENT',
    title: 'Finance shared drive unavailable for whole team',
    description: 'Nobody in Finance can open the S: drive this morning. Windows reports "The network path was not found". Month-end close is in progress and the team needs the ledger files urgently.',
    category_id: 'cat_network', requester_id: 'usr_nina', assigned_team_id: 'team_network', assigned_agent_id: null,
    priority: 'CRITICAL', impact: 'CRITICAL', urgency: 'CRITICAL', status: 'OPEN', affected_service: 'File services',
    created_at: at(3),
    comments: [
      { author: 'usr_nina', hours: 0.2, body: 'Confirmed with three colleagues — all affected. This is blocking close.' }
    ]
  });

  seedTicket({
    id: 'tkt_1028', organisation_id: 'org_abc', ticket_number: 'NX-2026-001028', type: 'INCIDENT',
    title: '3rd floor printer jams on every duplex job',
    description: 'The Ricoh printer by the kitchen jams whenever double-sided printing is selected. Single-sided is fine. Paper tray 2 appears to be the source.',
    category_id: 'cat_hardware', requester_id: 'usr_maya', assigned_team_id: 'team_hardware', assigned_agent_id: 'usr_aiden',
    priority: 'MEDIUM', impact: 'LOW', urgency: 'MEDIUM', status: 'WAITING_FOR_THIRD_PARTY', affected_service: 'Printing',
    created_at: at(28), responded_hours: 1.5, asset_id: 'ast_printer_03',
    comments: [
      { author: 'usr_aiden', hours: 3, body: 'Logged a call with Ricoh (ref RC-88213). Engineer is booked for tomorrow morning. A temporary workaround is to use printer "3F-Mono" for single-sided jobs.' }
    ]
  });

  seedTicket({
    id: 'tkt_1044', organisation_id: 'org_abc', ticket_number: 'NX-2026-001044', type: 'SERVICE_REQUEST',
    title: 'IntelliJ IDEA Ultimate licence for platform team',
    description: 'Requesting one IntelliJ IDEA Ultimate licence to support the Nexus integration project. Business justification: the community edition lacks database tooling and Spring support required for the platform migration.',
    category_id: 'cat_software_request', requester_id: 'usr_maya', assigned_team_id: 'team_software', assigned_agent_id: null,
    priority: 'MEDIUM', impact: 'MEDIUM', urgency: 'MEDIUM', status: 'OPEN', affected_service: 'Developer tooling',
    created_at: at(26),
    comments: [
      { author: 'usr_maya', hours: 25, body: 'Happy to provide a comparison of the community vs ultimate features if helpful.' }
    ]
  });

  seedTicket({
    id: 'tkt_1045', organisation_id: 'org_abc', ticket_number: 'NX-2026-001045', type: 'SERVICE_REQUEST',
    title: 'New laptop for incoming designer',
    description: 'A new product designer joins on 1 December. Please provide a standard 14" laptop, charger, headset and monitor. Department cost centre ENG-204.',
    category_id: 'cat_device_request', requester_id: 'usr_marcus', assigned_team_id: 'team_hardware', assigned_agent_id: 'usr_aiden',
    priority: 'MEDIUM', impact: 'MEDIUM', urgency: 'MEDIUM', status: 'IN_PROGRESS', affected_service: 'End-user computing',
    created_at: at(70), responded_hours: 5
  });

  seedTicket({
    id: 'tkt_0998', organisation_id: 'org_abc', ticket_number: 'NX-2026-000998', type: 'INCIDENT',
    title: 'Email not syncing on iPhone after password change',
    description: 'Work email stopped syncing on my iPhone after I changed my network password. The mailbox works in Outlook on the web.',
    category_id: 'cat_email', requester_id: 'usr_maya', assigned_team_id: 'team_software', assigned_agent_id: 'usr_elena',
    priority: 'MEDIUM', impact: 'MEDIUM', urgency: 'MEDIUM', status: 'RESOLVED', affected_service: 'Email',
    created_at: at(74), responded_hours: 0.8, resolved_at: at(70),
    resolution_summary: 'Removed the stale Exchange account, recreated the profile and re-authenticated with MFA. Mail, calendar and contacts now sync correctly.',
    comments: [
      { author: 'usr_elena', hours: 3, body: 'Please remove the account from Settings → Mail → Accounts, then re-add it as Exchange. I will approve the MFA prompt.' },
      { author: 'usr_elena', hours: 4, visibility: 'INTERNAL', body: 'Confirmed working on Outlook mobile and native Mail. No profile corruption on the tenant side.' }
    ]
  });

  seedTicket({
    id: 'tkt_1012', organisation_id: 'org_abc', ticket_number: 'NX-2026-001012', type: 'SERVICE_REQUEST',
    title: 'Adobe Creative Cloud licence renewal',
    description: 'Requesting renewal of the Adobe Creative Cloud licence for the brand team.',
    category_id: 'cat_software_request', requester_id: 'usr_maya', assigned_team_id: 'team_software', assigned_agent_id: null,
    priority: 'LOW', impact: 'LOW', urgency: 'LOW', status: 'CANCELLED', affected_service: 'Design tooling',
    created_at: at(96), cancellation_reason: 'Rejected by Department Manager: licence already covered by the marketing budget.',
    comments: []
  });

  seedTicket({
    id: 'tkt_1077', organisation_id: 'org_abc', ticket_number: 'NX-2026-001077', type: 'INCIDENT',
    title: 'Wi-Fi dead zone in meeting room 4B',
    description: 'Teams calls drop consistently in meeting room 4B. Signal shows one bar. The room is used for client meetings every afternoon.',
    category_id: 'cat_network', requester_id: 'usr_marcus', assigned_team_id: 'team_network', assigned_agent_id: null,
    priority: 'MEDIUM', impact: 'MEDIUM', urgency: 'MEDIUM', status: 'OPEN', affected_service: 'Wireless',
    created_at: at(5)
  });

  seedTicket({
    id: 'tkt_1061', organisation_id: 'org_abc', ticket_number: 'NX-2026-001061', type: 'INCIDENT',
    title: 'Password reset loop prevents SAP login',
    description: 'SAP prompts me to reset my password, then rejects the new password as recently used. I have tried three times and am now locked out.',
    category_id: 'cat_access', requester_id: 'usr_nina', assigned_team_id: 'team_software', assigned_agent_id: 'usr_aiden',
    priority: 'HIGH', impact: 'HIGH', urgency: 'HIGH', status: 'WAITING_FOR_EMPLOYEE', affected_service: 'SAP',
    created_at: at(26), responded_hours: 0.6,
    comments: [
      { author: 'usr_aiden', hours: 1, body: 'I have unlocked the account and reset the sync across SAP and AD. Please wait 10 minutes, then try a brand-new password you have never used before. Let me know the result here.' }
    ]
  });

  seedTicket({
    id: 'tkt_0921', organisation_id: 'org_abc', ticket_number: 'NX-2026-000921', type: 'INCIDENT',
    title: 'External monitor flickers when docked',
    description: 'Dell U2723 monitor flickers when connected through the USB-C dock. Direct HDMI works.',
    category_id: 'cat_hardware', requester_id: 'usr_maya', assigned_team_id: 'team_hardware', assigned_agent_id: 'usr_lucas',
    priority: 'LOW', impact: 'LOW', urgency: 'LOW', status: 'CLOSED', affected_service: 'End-user computing',
    created_at: at(196), responded_hours: 2, resolved_at: at(170), closed_at: at(166),
    resolution_summary: 'Replaced the USB-C dock firmware and swapped the DisplayPort cable. Monitor stable for 48 hours.',
    asset_id: 'ast_monitor_07',
    comments: [
      { author: 'usr_maya', hours: 165, body: 'Everything has been stable for two days. Confirming the fix.' }
    ]
  });

  seedTicket({
    id: 'tkt_1058', organisation_id: 'org_abc', ticket_number: 'NX-2026-001058', type: 'INCIDENT',
    title: 'Shared mailbox permissions missing after migration',
    description: 'The engineering shared mailbox no longer appears in Outlook for two team members after the tenant migration.',
    category_id: 'cat_email', requester_id: 'usr_marcus', assigned_team_id: 'team_software', assigned_agent_id: 'usr_lucas',
    priority: 'MEDIUM', impact: 'MEDIUM', urgency: 'MEDIUM', status: 'IN_PROGRESS', affected_service: 'Email',
    created_at: at(48), responded_hours: 1.2
  });

  seedTicket({
    id: 'tkt_1086', organisation_id: 'org_abc', ticket_number: 'NX-2026-001086', type: 'SERVICE_REQUEST',
    title: 'Second 27" monitor for design work',
    description: 'Requesting a second 27-inch monitor to support side-by-side design review and prototyping.',
    category_id: 'cat_device_request', requester_id: 'usr_marcus', assigned_team_id: 'team_hardware', assigned_agent_id: null,
    priority: 'LOW', impact: 'LOW', urgency: 'LOW', status: 'NEW', affected_service: 'End-user computing',
    created_at: at(4)
  });

  seedTicket({
    id: 'tkt_0955', organisation_id: 'org_abc', ticket_number: 'NX-2026-000955', type: 'INCIDENT',
    title: 'Slack notifications delayed by 20 minutes',
    description: 'Slack desktop notifications arrive around 20 minutes late. Messages appear immediately when the app is focused.',
    category_id: 'cat_software', requester_id: 'usr_maya', assigned_team_id: 'team_software', assigned_agent_id: 'usr_lucas',
    priority: 'LOW', impact: 'LOW', urgency: 'LOW', status: 'RESOLVED', affected_service: 'Collaboration',
    created_at: at(150), responded_hours: 3, resolved_at: at(140),
    resolution_summary: 'Disabled Windows Focus Assist during working hours and re-registered the Slack notification helper. Notifications now arrive immediately.'
  });

  seedTicket({
    id: 'tkt_1066', organisation_id: 'org_abc', ticket_number: 'NX-2026-001066', type: 'INCIDENT',
    title: 'Laptop overheating and shutting down during video calls',
    description: 'The laptop fans run at full speed during Teams calls and the device shuts down after around 20 minutes. It is very hot near the hinge.',
    category_id: 'cat_hardware', requester_id: 'usr_marcus', assigned_team_id: 'team_hardware', assigned_agent_id: 'usr_aiden',
    priority: 'HIGH', impact: 'HIGH', urgency: 'HIGH', status: 'IN_PROGRESS', affected_service: 'End-user computing',
    created_at: at(22), responded_hours: 0.7, asset_id: 'ast_laptop_021',
    comments: [
      { author: 'usr_aiden', hours: 2, body: 'Thermal diagnostics show 98°C under load. Booking a thermal paste service and cleaning. Loan device available today if needed.' }
    ]
  });

  seedTicket({
    id: 'tkt_1047', organisation_id: 'org_abc', ticket_number: 'NX-2026-001047', type: 'SERVICE_REQUEST',
    title: 'Additional 500 GB storage for project share',
    description: 'The "Nexus Integration" project share is at 92% capacity. Requesting an additional 500 GB for design assets and test data.',
    category_id: 'cat_access_request', requester_id: 'usr_nina', assigned_team_id: 'team_software', assigned_agent_id: null,
    priority: 'LOW', impact: 'LOW', urgency: 'LOW', status: 'OPEN', affected_service: 'File services',
    created_at: at(36)
  });

  seedTicket({
    id: 'tkt_0742', organisation_id: 'org_abc', ticket_number: 'NX-2026-000742', type: 'INCIDENT',
    title: 'Guest Wi-Fi access for external auditors',
    description: 'Three auditors arrive Monday and need guest Wi-Fi for five days.',
    category_id: 'cat_network', requester_id: 'usr_nina', assigned_team_id: 'team_network', assigned_agent_id: 'usr_lucas',
    priority: 'MEDIUM', impact: 'LOW', urgency: 'MEDIUM', status: 'CLOSED', affected_service: 'Wireless',
    created_at: at(280), responded_hours: 2, resolved_at: at(250), closed_at: at(245),
    resolution_summary: 'Created time-limited guest vouchers valid for five days and sent them to the requester.'
  });

  seedTicket({
    id: 'tkt_1053', organisation_id: 'org_abc', ticket_number: 'NX-2026-001053', type: 'INCIDENT',
    title: 'MFA device replacement - old phone lost',
    description: 'I lost my phone over the weekend and cannot approve MFA prompts. I need the old device removed and a new one enrolled so I can access email and SAP.',
    category_id: 'cat_access', requester_id: 'usr_nina', assigned_team_id: 'team_software', assigned_agent_id: 'usr_aiden',
    priority: 'HIGH', impact: 'HIGH', urgency: 'CRITICAL', status: 'ESCALATED', affected_service: 'Identity',
    created_at: at(44), responded_hours: 5, escalation_reason: 'Identity verification requires manager confirmation; user locked out of SAP. Escalated for urgent approval.',
    comments: [
      { author: 'usr_aiden', hours: 6, visibility: 'INTERNAL', body: 'Identity verified via video call and line manager. Awaiting IT Manager approval to reset MFA per security policy.' }
    ]
  });

  // --- Northwind tickets (isolation fixtures) ----------------------------
  seedTicket({
    id: 'tkt_nw_001', organisation_id: 'org_northwind', ticket_number: 'NW-2026-000001', type: 'INCIDENT',
    title: 'Depot scanner not connecting to Wi-Fi',
    description: 'The handheld scanner at Depot 4 cannot join the warehouse SSID since this morning.',
    category_id: 'cat_nw_general', requester_id: 'usr_tom', assigned_team_id: 'team_nw', assigned_agent_id: 'usr_tom',
    priority: 'MEDIUM', impact: 'MEDIUM', urgency: 'MEDIUM', status: 'IN_PROGRESS', affected_service: 'Warehouse',
    created_at: at(10), responded_hours: 1
  });
  seedTicket({
    id: 'tkt_nw_002', organisation_id: 'org_northwind', ticket_number: 'NW-2026-000002', type: 'INCIDENT',
    title: 'Payroll export failing',
    description: 'The monthly payroll CSV export fails with a timeout.',
    category_id: 'cat_nw_general', requester_id: 'usr_tom', assigned_team_id: 'team_nw', assigned_agent_id: null,
    priority: 'HIGH', impact: 'HIGH', urgency: 'HIGH', status: 'OPEN', affected_service: 'Payroll',
    created_at: at(30)
  });

  // --- Initech ticket ----------------------------------------------------
  seedTicket({
    id: 'tkt_in_001', organisation_id: 'org_initech', ticket_number: 'IN-2026-000001', type: 'INCIDENT',
    title: 'Trading terminal slow at market open',
    description: 'Terminal 7 lags for several minutes at market open.',
    category_id: 'cat_in_general', requester_id: 'usr_grace', assigned_team_id: 'team_in', assigned_agent_id: 'usr_grace',
    priority: 'CRITICAL', impact: 'CRITICAL', urgency: 'CRITICAL', status: 'IN_PROGRESS', affected_service: 'Trading',
    created_at: at(6), responded_hours: 0.3
  });

  // -----------------------------------------------------------------------
  // Service-request records, approval steps, fulfilments
  // -----------------------------------------------------------------------
  function seedRequest(ticketId, { type, formData, status, steps, completedAt = null }) {
    const ticket = tickets.find((t) => t.id === ticketId);
    const requestId = `sr_${ticketId}`;
    serviceRequests.push({
      id: requestId,
      organisation_id: ticket.organisation_id,
      ticket_id: ticketId,
      request_type: type,
      form_data: formData,
      fulfilment_status: status,
      created_at: ticket.created_at,
      completed_at: completedAt
    });
    for (const step of steps) {
      approvalSteps.push({
        id: `ap_${ticketId}_${step.order}`,
        organisation_id: ticket.organisation_id,
        request_id: requestId,
        step_order: step.order,
        approver_rule: step.rule,
        approver_user_id: step.approver,
        approver_label: step.label,
        decision: step.decision || 'PENDING',
        decided_by: step.decidedBy || null,
        decided_at: step.decidedAt || null,
        comment: step.comment || null,
        created_at: ticket.created_at
      });
    }
    return requestId;
  }

  seedRequest('tkt_1044', {
    type: 'Software access',
    formData: { software: 'IntelliJ IDEA Ultimate', business_justification: 'Required database tooling and Spring support for the Nexus integration project.', project: 'Nexus platform migration', duration: '12 months', device: 'MacBook Pro 14"' },
    status: 'PENDING_APPROVAL',
    steps: [
      { order: 1, rule: 'DEPARTMENT_MANAGER', approver: 'usr_marcus', label: 'Marcus Webb — Department Manager', decision: 'PENDING' },
      { order: 2, rule: 'IT_MANAGER', approver: 'usr_sarah', label: 'Sarah Chen — IT Manager', decision: 'PENDING' }
    ]
  });

  seedRequest('tkt_1045', {
    type: 'Hardware request',
    formData: { device: 'Laptop', reason: 'New product designer starting 1 December. Standard design specification.', needed_by: '2026-12-01', cost_centre: 'ENG-204' },
    status: 'IN_FULFILMENT',
    steps: [
      { order: 1, rule: 'DEPARTMENT_MANAGER', approver: 'usr_marcus', label: 'Marcus Webb — Department Manager', decision: 'APPROVED', decidedBy: 'usr_marcus', decidedAt: at(60), comment: 'Approved within FY26 hardware budget.' },
      { order: 2, rule: 'IT_MANAGER', approver: 'usr_sarah', label: 'Sarah Chen — IT Manager', decision: 'APPROVED', decidedBy: 'usr_sarah', decidedAt: at(52), comment: 'Standard T14 specification approved.' }
    ]
  });

  seedRequest('tkt_1012', {
    type: 'Software access',
    formData: { software: 'Adobe Creative Cloud', business_justification: 'Brand team refresh.', project: 'Brand refresh', duration: '12 months' },
    status: 'REJECTED',
    steps: [
      { order: 1, rule: 'DEPARTMENT_MANAGER', approver: 'usr_marcus', label: 'Marcus Webb — Department Manager', decision: 'REJECTED', decidedBy: 'usr_marcus', decidedAt: at(90), comment: 'Already covered by the marketing budget; please request through that cost centre.' }
    ]
  });

  seedRequest('tkt_1047', {
    type: 'Access request',
    formData: { system: 'Nexus Integration project share', access_level: 'Standard', justification: 'Project share is at 92% capacity; additional 500 GB required for design assets and test data.' },
    status: 'PENDING_APPROVAL',
    steps: [
      { order: 1, rule: 'DEPARTMENT_MANAGER', approver: 'usr_marcus', label: 'Marcus Webb — Department Manager', decision: 'APPROVED', decidedBy: 'usr_marcus', decidedAt: at(24), comment: 'Approved — project storage is critical.' },
      { order: 2, rule: 'IT_MANAGER', approver: 'usr_sarah', label: 'Sarah Chen — IT Manager', decision: 'PENDING' }
    ]
  });

  seedRequest('tkt_1086', {
    type: 'Hardware request',
    formData: { device: 'Monitor', reason: 'Second monitor for design review work.', needed_by: '2026-11-30' },
    status: 'PENDING_APPROVAL',
    steps: [
      { order: 1, rule: 'DEPARTMENT_MANAGER', approver: 'usr_marcus', label: 'Marcus Webb — Department Manager', decision: 'PENDING' }
    ]
  });

  // -----------------------------------------------------------------------
  // Assets
  // -----------------------------------------------------------------------
  const assets = [
    { id: 'ast_laptop_014', organisation_id: 'org_abc', asset_tag: 'ABC-LT-014', serial_number: 'PF3XK92L', name: 'Lenovo ThinkPad X1 Carbon', type: 'LAPTOP', model: 'X1 Carbon Gen 11', status: 'ASSIGNED', assigned_user_id: 'usr_maya', department_id: 'dep_eng', purchase_date: '2025-03-14', warranty_until: '2028-03-14', notes: 'Mainboard fault under repair', created_at: at(24 * 200) },
    { id: 'ast_laptop_021', organisation_id: 'org_abc', asset_tag: 'ABC-LT-021', serial_number: 'PF3XK95T', name: 'Dell Latitude 7440', type: 'LAPTOP', model: 'Latitude 7440', status: 'ASSIGNED', assigned_user_id: 'usr_marcus', department_id: 'dep_eng', purchase_date: '2025-06-02', warranty_until: '2028-06-02', notes: 'Thermal service in progress', created_at: at(24 * 180) },
    { id: 'ast_laptop_loan_1', organisation_id: 'org_abc', asset_tag: 'ABC-LT-091', serial_number: 'PF3XK99A', name: 'Lenovo ThinkPad T14 (loan pool)', type: 'LAPTOP', model: 'T14 Gen 4', status: 'ASSIGNED', assigned_user_id: 'usr_maya', department_id: 'dep_it', purchase_date: '2024-11-20', warranty_until: '2027-11-20', notes: 'Temporary loan while ABC-LT-014 is repaired', created_at: at(24 * 300) },
    { id: 'ast_monitor_07', organisation_id: 'org_abc', asset_tag: 'ABC-MN-007', serial_number: 'CN-0K2J3M-74201', name: 'Dell UltraSharp U2723QE', type: 'MONITOR', model: 'U2723QE', status: 'ASSIGNED', assigned_user_id: 'usr_maya', department_id: 'dep_eng', purchase_date: '2024-01-10', warranty_until: '2027-01-10', notes: '', created_at: at(24 * 400) },
    { id: 'ast_printer_03', organisation_id: 'org_abc', asset_tag: 'ABC-PR-003', serial_number: 'RICOH-IMC3000-883', name: 'Ricoh IM C3000 (3rd floor)', type: 'PRINTER', model: 'IM C3000', status: 'REPAIR', assigned_user_id: null, department_id: 'dep_it', purchase_date: '2023-08-15', warranty_until: '2026-08-15', notes: 'Duplex tray fault — Ricoh ref RC-88213', created_at: at(24 * 500) },
    { id: 'ast_switch_02', organisation_id: 'org_abc', asset_tag: 'ABC-NW-002', serial_number: 'CISCO-C9300-42', name: 'Cisco Catalyst 9300 — Floor 3', type: 'NETWORK', model: 'C9300-48P', status: 'ACTIVE', assigned_user_id: null, department_id: 'dep_it', purchase_date: '2023-02-01', warranty_until: '2028-02-01', notes: 'Core access switch', created_at: at(24 * 600) },
    { id: 'ast_lic_intellij', organisation_id: 'org_abc', asset_tag: 'ABC-SW-112', serial_number: 'JB-INT-2025-112', name: 'IntelliJ IDEA Ultimate — 1 seat', type: 'SOFTWARE', model: 'Commercial subscription', status: 'AVAILABLE', assigned_user_id: null, department_id: 'dep_it', purchase_date: '2025-11-01', warranty_until: '2026-11-01', notes: 'Renewal due 1 Nov 2026', created_at: at(24 * 380) },
    { id: 'ast_phone_11', organisation_id: 'org_abc', asset_tag: 'ABC-MB-011', serial_number: 'IMEI-356789012345678', name: 'iPhone 14 — Finance', type: 'MOBILE', model: 'iPhone 14', status: 'ASSIGNED', assigned_user_id: 'usr_nina', department_id: 'dep_fin', purchase_date: '2024-05-12', warranty_until: '2026-05-12', notes: 'Reported lost; replacement pending', created_at: at(24 * 420) },
    { id: 'ast_dock_04', organisation_id: 'org_abc', asset_tag: 'ABC-DK-004', serial_number: 'DELL-WD19S-411', name: 'Dell WD19S Dock', type: 'PERIPHERAL', model: 'WD19S', status: 'ACTIVE', assigned_user_id: 'usr_maya', department_id: 'dep_eng', purchase_date: '2024-07-19', warranty_until: '2027-07-19', notes: '', created_at: at(24 * 350) },
    { id: 'ast_nw_laptop', organisation_id: 'org_northwind', asset_tag: 'NW-LT-001', serial_number: 'NW-SN-001', name: 'Panasonic Toughbook 1', type: 'LAPTOP', model: 'FZ-55', status: 'ASSIGNED', assigned_user_id: 'usr_tom', department_id: 'dep_nw_it', purchase_date: '2024-01-01', warranty_until: '2027-01-01', notes: '', created_at: at(24 * 20) }
  ];

  // -----------------------------------------------------------------------
  // Knowledge base
  // -----------------------------------------------------------------------
  const knowledgeArticles = [
    {
      id: 'kb_vpn', organisation_id: 'org_abc', title: 'Troubleshooting VPN disconnects at home',
      summary: 'Step-by-step checks for unstable corporate VPN connections on home broadband.',
      category: 'Network', status: 'PUBLISHED', visibility: 'ALL', author_id: 'usr_lucas',
      body: `Most VPN drops are caused by the home router, not the corporate gateway. Work through these checks in order.\n\n1. Test on a mobile hotspot for 15 minutes. If the connection is stable, the issue is your home network.\n2. Restart the router and wait two minutes before reconnecting.\n3. If video calls work but VPN drops, lower the VPN adapter MTU to 1350.\n4. Update the corporate VPN client to the latest version from the software portal.\n5. Disable "smart security" or parental controls on the router temporarily.\n\nIf the issue persists, raise an incident with the Network & Infrastructure team and attach the VPN client log.`,
      published_at: at(24 * 40), updated_at: at(24 * 40), created_at: at(24 * 45), helpful_count: 18, not_helpful_count: 2
    },
    {
      id: 'kb_password', organisation_id: 'org_abc', title: 'Reset your network password and re-sync devices',
      summary: 'How to change your password safely and update saved credentials on phones and email clients.',
      category: 'Accounts & access', status: 'PUBLISHED', visibility: 'ALL', author_id: 'usr_aiden',
      body: `Use the self-service password portal to change your network password. The new password must be at least 12 characters and cannot repeat any of your last five passwords.\n\nAfter changing it:\n- Lock and unlock your laptop so the cached credential updates.\n- Update your phone mail profile when prompted. If it keeps failing, remove and re-add the account.\n- SAP and the finance systems sync within 15 minutes.\n\nIf you are locked out entirely, create an incident in the Accounts & access category.`,
      published_at: at(24 * 60), updated_at: at(24 * 60), created_at: at(24 * 65), helpful_count: 41, not_helpful_count: 3
    },
    {
      id: 'kb_printer', organisation_id: 'org_abc', title: 'Fix a paper jam safely',
      summary: 'Clear jams without damaging the fuser, and when to call the printer engineer.',
      category: 'Hardware', status: 'PUBLISHED', visibility: 'ALL', author_id: 'usr_elena',
      body: `1. Open the front cover and remove the toner cartridge only if the jam is in that area.\n2. Pull paper gently in the direction of travel — never backwards.\n3. Check the duplex unit at the back for torn pieces.\n4. Close all covers and print a test page.\n\nDo not use sharp tools or force the fuser area; it reaches 200°C. If the jam repeats on duplex jobs, log a ticket against the printer asset.`,
      published_at: at(24 * 90), updated_at: at(24 * 90), created_at: at(24 * 100), helpful_count: 12, not_helpful_count: 0
    },
    {
      id: 'kb_mfa', organisation_id: 'org_abc', title: 'Replace your MFA device',
      summary: 'What to do when you lose your phone or change devices.',
      category: 'Accounts & access', status: 'PUBLISHED', visibility: 'ALL', author_id: 'usr_sarah',
      body: `Contact the service desk immediately if your MFA device is lost. For security, identity is verified with your line manager before the old device is removed.\n\nPreparation:\n- Have a second form of ID available.\n- Install the authenticator app on the new device before the call if possible.\n- Do not approve any unexpected MFA prompts while your device is missing.\n\nThe service desk will remove the old device, issue temporary access and help you enrol the new one.`,
      published_at: at(24 * 30), updated_at: at(24 * 30), created_at: at(24 * 32), helpful_count: 27, not_helpful_count: 1
    },
    {
      id: 'kb_software', organisation_id: 'org_abc', title: 'Request a software licence or installation',
      summary: 'How software requests are approved and fulfilled.',
      category: 'Software', status: 'PUBLISHED', visibility: 'ALL', author_id: 'usr_daniel',
      body: `Submit a service request in the Software request category. Include the software name, business justification, project/team and requested duration.\n\nApproval path:\n1. Your Department Manager confirms the business need.\n2. IT reviews licensing, security and device compatibility.\n3. The Software & Applications team installs or provisions access.\n\nRequests that need procurement may take longer; you will receive a notification at each decision.`,
      published_at: at(24 * 50), updated_at: at(24 * 50), created_at: at(24 * 55), helpful_count: 33, not_helpful_count: 4
    },
    {
      id: 'kb_phishing', organisation_id: 'org_abc', title: 'Report a suspicious email',
      summary: 'Use the Report Phishing button and what happens next.',
      category: 'Security', status: 'PUBLISHED', visibility: 'ALL', author_id: 'usr_sarah',
      body: `Select the message and click Report Phishing in Outlook. Do not forward the message to colleagues.\n\nIf you already clicked a link or entered credentials:\n1. Change your password immediately.\n2. Create a HIGH priority incident in Accounts & access.\n3. Call the service desk if you cannot sign in.\n\nThe security team reviews every report and will contact you if action is required.`,
      published_at: at(24 * 120), updated_at: at(24 * 120), created_at: at(24 * 125), helpful_count: 22, not_helpful_count: 0
    },
    {
      id: 'kb_draft_1', organisation_id: 'org_abc', title: 'Setting up the new starter laptop',
      summary: 'Draft checklist for the hardware team.',
      category: 'Hardware', status: 'DRAFT', visibility: 'STAFF', author_id: 'usr_elena',
      body: 'Draft — to be reviewed by the IT Manager before publication.\n\nChecklist:\n- Asset tag applied\n- BitLocker and Intune enrolled\n- Standard software baseline\n- Department-specific apps\n- Handover signature',
      published_at: null, updated_at: at(50), created_at: at(60), helpful_count: 0, not_helpful_count: 0
    }
  ];

  // -----------------------------------------------------------------------
  // Notifications
  // -----------------------------------------------------------------------
  addNotification({ org: 'org_abc', recipient: 'usr_maya', type: 'TICKET_UPDATED', title: 'Aiden Patel replied to NX-2026-001042', body: 'The three amber flashes usually indicate a memory training failure...', link: '#/tickets/tkt_1042', at: at(2) });
  addNotification({ org: 'org_abc', recipient: 'usr_maya', type: 'TICKET_RESOLVED', title: 'NX-2026-000998 was resolved', body: 'Email not syncing on iPhone — resolution summary available.', link: '#/tickets/tkt_0998', at: at(70), read: true });
  addNotification({ org: 'org_abc', recipient: 'usr_maya', type: 'REQUEST_APPROVED', title: 'Laptop request approved', body: 'Your new laptop request NX-2026-001045 has been approved and is being prepared.', link: '#/tickets/tkt_1045', at: at(52) });
  addNotification({ org: 'org_abc', recipient: 'usr_maya', type: 'REQUEST_PENDING', title: 'IntelliJ request awaiting approval', body: 'Your request NX-2026-001044 is awaiting Department Manager approval.', link: '#/tickets/tkt_1044', at: at(25), read: true });
  addNotification({ org: 'org_abc', recipient: 'usr_maya', type: 'SLA_APPROACHING', title: 'Your ticket is close to target', body: 'NX-2026-001042 resolution target is approaching.', link: '#/tickets/tkt_1042', at: at(1) });

  addNotification({ org: 'org_abc', recipient: 'usr_aiden', type: 'TICKET_ASSIGNED', title: 'New assignment: NX-2026-001042', body: 'Laptop will not power on — HIGH priority.', link: '#/tickets/tkt_1042', at: at(19) });
  addNotification({ org: 'org_abc', recipient: 'usr_aiden', type: 'TICKET_REPLIED', title: 'Maya Thompson replied on NX-2026-001042', body: 'The loan laptop is working and I can see my files.', link: '#/tickets/tkt_1042', at: at(2) });
  addNotification({ org: 'org_abc', recipient: 'usr_aiden', type: 'SLA_BREACHED', title: 'SLA breached on NX-2026-001039', body: 'Resolution target has been exceeded. IT Manager notified.', link: '#/tickets/tkt_1039', at: at(4) });
  addNotification({ org: 'org_abc', recipient: 'usr_aiden', type: 'TICKET_ASSIGNED', title: 'New assignment: NX-2026-001066', body: 'Laptop overheating — HIGH priority.', link: '#/tickets/tkt_1066', at: at(21), read: true });

  addNotification({ org: 'org_abc', recipient: 'usr_elena', type: 'SLA_APPROACHING', title: '3 tickets approaching SLA in Hardware Support', body: 'Review the team queue to avoid a breach.', link: '#/tickets?filter=sla-risk', at: at(0.5) });
  addNotification({ org: 'org_abc', recipient: 'usr_elena', type: 'TICKET_UNASSIGNED', title: 'Unassigned ticket in your queue', body: 'NX-2026-001081 — Finance shared drive unavailable (CRITICAL).', link: '#/tickets/tkt_1081', at: at(2.5) });

  addNotification({ org: 'org_abc', recipient: 'usr_sarah', type: 'SLA_BREACHED', title: 'Resolution SLA breached: NX-2026-001039', body: 'VPN disconnects — HIGH priority. Escalated to you.', link: '#/tickets/tkt_1039', at: at(4) });
  addNotification({ org: 'org_abc', recipient: 'usr_sarah', type: 'APPROVAL_REQUIRED', title: 'Approval required: Additional storage', body: 'Nina Alvarez — 500 GB project share request is awaiting IT approval.', link: '#/approvals', at: at(24) });
  addNotification({ org: 'org_abc', recipient: 'usr_sarah', type: 'TICKET_ESCALATED', title: 'Escalated: NX-2026-001053', body: 'MFA device replacement requires manager approval.', link: '#/tickets/tkt_1053', at: at(38) });

  addNotification({ org: 'org_abc', recipient: 'usr_marcus', type: 'APPROVAL_REQUIRED', title: 'Approval required: IntelliJ IDEA Ultimate', body: 'Maya Thompson submitted a software request.', link: '#/approvals', at: at(25) });
  addNotification({ org: 'org_abc', recipient: 'usr_marcus', type: 'APPROVAL_REQUIRED', title: 'Approval required: Second monitor', body: 'A hardware request is awaiting your decision.', link: '#/approvals', at: at(3) });

  addNotification({ org: 'org_abc', recipient: 'usr_daniel', type: 'SECURITY_EVENT', title: 'Role assignment recorded', body: 'A support agent role was updated by IT Manager Sarah Chen.', link: '#/audit', at: at(12) });
  addNotification({ org: 'org_abc', recipient: 'usr_nina', type: 'TICKET_UPDATED', title: 'Lucas Meyer replied to NX-2026-001039', body: 'Could you confirm whether the disconnects also happen on a phone hotspot?', link: '#/tickets/tkt_1039', at: at(4) });

  addNotification({ org: null, recipient: 'usr_priya', type: 'ORG_REGISTRATION', title: 'New organisation pending approval', body: 'Northwind Logistics registered and is awaiting review.', link: '#/platform/organisations', at: at(20) });
  addNotification({ org: null, recipient: 'usr_priya', type: 'PLATFORM_HEALTH', title: 'Platform health check completed', body: 'All background jobs completed within target.', link: '#/platform/health', at: at(1), read: true });

  // -----------------------------------------------------------------------
  // Audit seed
  // -----------------------------------------------------------------------
  addAudit({ org: null, actor: 'usr_priya', action: 'ORGANISATION_APPROVED', targetType: 'organisation', targetId: 'org_abc', metadata: { name: 'ABC Technologies' }, at: at(24 * 89) });
  addAudit({ org: null, actor: 'usr_priya', action: 'ORGANISATION_SUSPENDED', targetType: 'organisation', targetId: 'org_globex', metadata: { reason: 'Payment overdue' }, at: at(24 * 12) });
  addAudit({ org: 'org_abc', actor: 'usr_daniel', action: 'ROLE_ASSIGNED', targetType: 'membership', targetId: 'mem_sarah', metadata: { role: 'IT_MANAGER', user: 'Sarah Chen' }, at: at(24 * 80) });
  addAudit({ org: 'org_abc', actor: 'usr_sarah', action: 'SLA_POLICY_CREATED', targetType: 'sla_policy', targetId: 'sla_abc_critical', metadata: { priority: 'CRITICAL', response_minutes: 15 }, at: at(24 * 70) });
  addAudit({ org: 'org_abc', actor: 'usr_elena', action: 'TICKET_ASSIGNED', targetType: 'ticket', targetId: 'tkt_1042', metadata: { agent: 'Aiden Patel', reason: 'Hardware skill match and capacity' }, at: at(19) });
  addAudit({ org: 'org_abc', actor: 'usr_aiden', action: 'INTERNAL_NOTE_CREATED', targetType: 'ticket', targetId: 'tkt_1042', metadata: { ticket_number: 'NX-2026-001042' }, at: at(18) });
  addAudit({ org: 'org_abc', actor: 'usr_aiden', action: 'LOGIN_SUCCEEDED', targetType: 'user', targetId: 'usr_aiden', metadata: { method: 'password' }, at: at(0.5) });
  addAudit({ org: 'org_abc', actor: 'usr_sarah', action: 'TICKET_STATUS_CHANGED', targetType: 'ticket', targetId: 'tkt_1039', metadata: { from: 'OPEN', to: 'ESCALATED', reason: 'Repeat disconnects persist' }, at: at(50) });
  addAudit({ org: 'org_abc', actor: 'usr_daniel', action: 'AUDIT_EXPORTED', targetType: 'audit_log', targetId: null, metadata: { format: 'csv', range: '30d' }, at: at(24 * 5) });
  addAudit({ org: null, actor: 'usr_priya', action: 'LOGIN_FAILED', targetType: 'user', targetId: null, metadata: { email: 'unknown@example.com', reason: 'invalid_credentials' }, at: at(24 * 2) });
  addAudit({ org: 'org_initech', actor: 'usr_grace', action: 'TICKET_CREATED', targetType: 'ticket', targetId: 'tkt_in_001', metadata: { ticket_number: 'IN-2026-000001' }, at: at(6) });

  // -----------------------------------------------------------------------
  // Notification preferences and counters
  // -----------------------------------------------------------------------
  const notificationPreferences = profiles.map((p) => ({
    user_id: p.id,
    organisation_id: p.id === 'usr_priya' ? 'org_abc' : (memberships.find((m) => m.user_id === p.id)?.organisation_id || 'org_abc'),
    in_app_enabled: true,
    email_enabled: p.id !== 'usr_maya',
    sla_alerts: true,
    assignment_alerts: true,
    approval_alerts: true,
    digest_frequency: 'INSTANT'
  }));

  const orgTicketCounters = [
    { organisation_id: 'org_abc', year: 2026, last_number: 1086 },
    { organisation_id: 'org_northwind', year: 2026, last_number: 2 },
    { organisation_id: 'org_initech', year: 2026, last_number: 1 },
    { organisation_id: 'org_globex', year: 2026, last_number: 0 }
  ];

  const supportAccessGrants = [];

  return {
    version: 1,
    seeded_at: isoNow(),
    plans,
    organisations,
    subscriptions,
    profiles,
    memberships,
    departments,
    roles,
    permissions,
    role_permissions: rolePermissions,
    user_roles: userRoles,
    teams,
    team_members: teamMembers,
    ticket_categories: categories,
    request_catalog: requestCatalog,
    tickets,
    ticket_comments: ticketComments,
    ticket_attachments: ticketAttachments,
    ticket_history: ticketHistory,
    ticket_escalations: escalations,
    sla_policies: slaPolicies,
    sla_tracking: slaTracking,
    business_calendars: calendars,
    service_requests: serviceRequests,
    approval_steps: approvalSteps,
    assets,
    knowledge_articles: knowledgeArticles,
    knowledge_feedback: [],
    notifications,
    notification_deliveries: [],
    notification_preferences: notificationPreferences,
    workflow_rules: [
      { id: 'wf_1', organisation_id: 'org_abc', name: 'Critical incident escalation', trigger_type: 'TICKET_CREATED', conditions: { priority: 'CRITICAL' }, actions: { notify: ['IT_MANAGER'], escalate_after_minutes: 60 }, active: true, created_at: at(24 * 80), last_run_at: at(3) },
      { id: 'wf_2', organisation_id: 'org_abc', name: 'Hardware auto-route', trigger_type: 'TICKET_CREATED', conditions: { category: 'Hardware' }, actions: { assign_team: 'team_hardware', suggest_agent: true }, active: true, created_at: at(24 * 80), last_run_at: at(20) },
      { id: 'wf_3', organisation_id: 'org_abc', name: 'SLA warning to team leader', trigger_type: 'SLA_APPROACHING', conditions: { minutes_remaining: 60 }, actions: { notify_role: 'TEAM_LEADER' }, active: true, created_at: at(24 * 60), last_run_at: at(1) }
    ],
    audit_logs: auditLogs,
    outbox_events: outbox,
    org_ticket_counters: orgTicketCounters,
    support_access_grants: supportAccessGrants
  };
}

export { hourIso };
