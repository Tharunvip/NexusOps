/**
 * Permission catalogue, navigation model and ticket-scope helpers.
 *
 * These helpers gate the user interface only. PostgreSQL RLS and the RPC
 * functions are the security boundary; see supabase/migrations/0010_rls.sql.
 */

import { store, can, canAny, getActiveRole, currentOrg, getMemberships } from '../lib/store.js';

export const P = Object.freeze({
  TICKET_CREATE: 'TICKET_CREATE',
  TICKET_VIEW_OWN: 'TICKET_VIEW_OWN',
  TICKET_VIEW_TEAM: 'TICKET_VIEW_TEAM',
  TICKET_VIEW_DEPARTMENT: 'TICKET_VIEW_DEPARTMENT',
  TICKET_VIEW_ORG: 'TICKET_VIEW_ORG',
  TICKET_ASSIGN: 'TICKET_ASSIGN',
  TICKET_REASSIGN: 'TICKET_REASSIGN',
  TICKET_CHANGE_PRIORITY: 'TICKET_CHANGE_PRIORITY',
  TICKET_UPDATE_STATUS: 'TICKET_UPDATE_STATUS',
  TICKET_RESOLVE: 'TICKET_RESOLVE',
  TICKET_REOPEN: 'TICKET_REOPEN',
  TICKET_ADD_PUBLIC_COMMENT: 'TICKET_ADD_PUBLIC_COMMENT',
  TICKET_ADD_INTERNAL_NOTE: 'TICKET_ADD_INTERNAL_NOTE',
  SLA_CONFIGURE: 'SLA_CONFIGURE',
  SLA_VIEW: 'SLA_VIEW',
  USER_MANAGE: 'USER_MANAGE',
  ROLE_MANAGE: 'ROLE_MANAGE',
  REPORT_VIEW: 'REPORT_VIEW',
  AUDIT_VIEW: 'AUDIT_VIEW',
  ORG_MANAGE: 'ORG_MANAGE',
  TEAM_MANAGE: 'TEAM_MANAGE',
  CATEGORY_MANAGE: 'CATEGORY_MANAGE',
  ASSET_VIEW: 'ASSET_VIEW',
  ASSET_MANAGE: 'ASSET_MANAGE',
  KB_VIEW: 'KB_VIEW',
  KB_MANAGE: 'KB_MANAGE',
  APPROVAL_VIEW: 'APPROVAL_VIEW',
  APPROVAL_DECIDE: 'APPROVAL_DECIDE',
  WORKFLOW_MANAGE: 'WORKFLOW_MANAGE',
  PLATFORM_MANAGE: 'PLATFORM_MANAGE',
  ORG_APPROVE: 'ORG_APPROVE',
  SUBSCRIPTION_MANAGE: 'SUBSCRIPTION_MANAGE',
  SUPPORT_ACCESS: 'SUPPORT_ACCESS'
});

export const PERMISSION_GROUPS = [
  {
    label: 'Tickets',
    permissions: [
      [P.TICKET_CREATE, 'Create incidents and service requests'],
      [P.TICKET_VIEW_OWN, 'View own tickets'],
      [P.TICKET_VIEW_TEAM, 'View assigned team queue'],
      [P.TICKET_VIEW_DEPARTMENT, 'View department requests'],
      [P.TICKET_VIEW_ORG, 'View organisation-wide tickets'],
      [P.TICKET_ASSIGN, 'Assign tickets'],
      [P.TICKET_REASSIGN, 'Reassign tickets'],
      [P.TICKET_CHANGE_PRIORITY, 'Change ticket priority'],
      [P.TICKET_UPDATE_STATUS, 'Update ticket status'],
      [P.TICKET_RESOLVE, 'Resolve tickets'],
      [P.TICKET_REOPEN, 'Reopen tickets'],
      [P.TICKET_ADD_PUBLIC_COMMENT, 'Add public comments'],
      [P.TICKET_ADD_INTERNAL_NOTE, 'Add internal notes']
    ]
  },
  {
    label: 'Service management',
    permissions: [
      [P.SLA_VIEW, 'View SLA performance'],
      [P.SLA_CONFIGURE, 'Configure SLA policies and calendars'],
      [P.APPROVAL_VIEW, 'View approval requests'],
      [P.APPROVAL_DECIDE, 'Decide approval requests'],
      [P.ASSET_VIEW, 'View assets'],
      [P.ASSET_MANAGE, 'Manage assets'],
      [P.KB_VIEW, 'View knowledge base'],
      [P.KB_MANAGE, 'Manage knowledge base'],
      [P.WORKFLOW_MANAGE, 'Manage workflow rules']
    ]
  },
  {
    label: 'Administration',
    permissions: [
      [P.USER_MANAGE, 'Manage users and memberships'],
      [P.ROLE_MANAGE, 'Manage roles and permissions'],
      [P.ORG_MANAGE, 'Manage organisation settings'],
      [P.TEAM_MANAGE, 'Manage departments and teams'],
      [P.CATEGORY_MANAGE, 'Manage ticket categories'],
      [P.REPORT_VIEW, 'View reports and analytics'],
      [P.AUDIT_VIEW, 'View audit logs']
    ]
  },
  {
    label: 'Platform',
    permissions: [
      [P.PLATFORM_MANAGE, 'Platform administration'],
      [P.ORG_APPROVE, 'Approve and suspend organisations'],
      [P.SUBSCRIPTION_MANAGE, 'Manage subscriptions and plans'],
      [P.SUPPORT_ACCESS, 'Request audited tenant support access']
    ]
  }
];

export const ROLE_PERMISSIONS = {
  PLATFORM_SUPER_ADMIN: [
    P.PLATFORM_MANAGE, P.ORG_APPROVE, P.SUBSCRIPTION_MANAGE, P.SUPPORT_ACCESS,
    P.AUDIT_VIEW, P.REPORT_VIEW, P.USER_MANAGE
  ],
  ORGANISATION_ADMIN: [
    P.TICKET_CREATE, P.TICKET_VIEW_OWN, P.TICKET_VIEW_ORG, P.TICKET_ASSIGN, P.TICKET_REASSIGN,
    P.TICKET_CHANGE_PRIORITY, P.TICKET_UPDATE_STATUS, P.TICKET_REOPEN, P.TICKET_ADD_PUBLIC_COMMENT,
    P.TICKET_ADD_INTERNAL_NOTE, P.SLA_CONFIGURE, P.SLA_VIEW, P.USER_MANAGE, P.ROLE_MANAGE,
    P.REPORT_VIEW, P.AUDIT_VIEW, P.ORG_MANAGE, P.TEAM_MANAGE, P.CATEGORY_MANAGE,
    P.ASSET_VIEW, P.ASSET_MANAGE, P.KB_VIEW, P.KB_MANAGE, P.APPROVAL_VIEW, P.WORKFLOW_MANAGE
  ],
  IT_MANAGER: [
    P.TICKET_CREATE, P.TICKET_VIEW_OWN, P.TICKET_VIEW_ORG, P.TICKET_ASSIGN, P.TICKET_REASSIGN,
    P.TICKET_CHANGE_PRIORITY, P.TICKET_UPDATE_STATUS, P.TICKET_RESOLVE, P.TICKET_REOPEN,
    P.TICKET_ADD_PUBLIC_COMMENT, P.TICKET_ADD_INTERNAL_NOTE, P.SLA_CONFIGURE, P.SLA_VIEW,
    P.REPORT_VIEW, P.AUDIT_VIEW, P.ASSET_VIEW, P.ASSET_MANAGE, P.KB_VIEW, P.KB_MANAGE,
    P.APPROVAL_VIEW, P.APPROVAL_DECIDE, P.WORKFLOW_MANAGE, P.TEAM_MANAGE, P.CATEGORY_MANAGE,
    P.USER_MANAGE
  ],
  DEPARTMENT_MANAGER: [
    P.TICKET_CREATE, P.TICKET_VIEW_OWN, P.TICKET_VIEW_DEPARTMENT, P.TICKET_REOPEN,
    P.TICKET_ADD_PUBLIC_COMMENT, P.REPORT_VIEW, P.APPROVAL_VIEW, P.APPROVAL_DECIDE,
    P.KB_VIEW, P.ASSET_VIEW
  ],
  TEAM_LEADER: [
    P.TICKET_CREATE, P.TICKET_VIEW_OWN, P.TICKET_VIEW_TEAM, P.TICKET_ASSIGN, P.TICKET_REASSIGN,
    P.TICKET_CHANGE_PRIORITY, P.TICKET_UPDATE_STATUS, P.TICKET_RESOLVE, P.TICKET_REOPEN,
    P.TICKET_ADD_PUBLIC_COMMENT, P.TICKET_ADD_INTERNAL_NOTE, P.SLA_VIEW, P.REPORT_VIEW,
    P.ASSET_VIEW, P.KB_VIEW, P.KB_MANAGE
  ],
  SUPPORT_AGENT: [
    P.TICKET_CREATE, P.TICKET_VIEW_OWN, P.TICKET_VIEW_TEAM, P.TICKET_UPDATE_STATUS,
    P.TICKET_RESOLVE, P.TICKET_ADD_PUBLIC_COMMENT, P.TICKET_ADD_INTERNAL_NOTE,
    P.SLA_VIEW, P.ASSET_VIEW, P.KB_VIEW
  ],
  EMPLOYEE: [
    P.TICKET_CREATE, P.TICKET_VIEW_OWN, P.TICKET_ADD_PUBLIC_COMMENT, P.TICKET_REOPEN,
    P.KB_VIEW, P.ASSET_VIEW, P.APPROVAL_VIEW
  ]
};

// ---------------------------------------------------------------------------
// Status machine
// ---------------------------------------------------------------------------
export const STATUS_ORDER = [
  'NEW', 'OPEN', 'IN_PROGRESS', 'WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY',
  'ESCALATED', 'RESOLVED', 'CLOSED', 'CANCELLED'
];

export const TRANSITIONS = {
  NEW: ['OPEN', 'ESCALATED', 'CANCELLED'],
  OPEN: ['IN_PROGRESS', 'ESCALATED', 'CANCELLED'],
  IN_PROGRESS: ['WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY', 'RESOLVED', 'ESCALATED', 'CANCELLED'],
  WAITING_FOR_EMPLOYEE: ['IN_PROGRESS', 'RESOLVED', 'CANCELLED'],
  WAITING_FOR_THIRD_PARTY: ['IN_PROGRESS', 'RESOLVED', 'ESCALATED', 'CANCELLED'],
  ESCALATED: ['IN_PROGRESS', 'OPEN', 'RESOLVED', 'CANCELLED'],
  RESOLVED: ['CLOSED', 'IN_PROGRESS'],
  CLOSED: ['IN_PROGRESS'],
  CANCELLED: []
};

export const PAUSING_STATUSES = ['WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY'];

export const TRANSITION_LABELS = {
  OPEN: { label: 'Accept & open', icon: 'inbox', description: 'Move into the support queue' },
  IN_PROGRESS: { label: 'Start work', icon: 'play', description: 'Set the ticket in progress' },
  WAITING_FOR_EMPLOYEE: { label: 'Request information', icon: 'message', description: 'Pause until the employee replies' },
  WAITING_FOR_THIRD_PARTY: { label: 'Waiting for third party', icon: 'clock', description: 'Pause for a vendor or dependency' },
  ESCALATED: { label: 'Escalate', icon: 'arrow-up-right', description: 'Elevate ownership and record a reason' },
  RESOLVED: { label: 'Resolve', icon: 'check-circle', description: 'Record a resolution summary' },
  CLOSED: { label: 'Close', icon: 'check', description: 'Confirm the resolution' },
  CANCELLED: { label: 'Cancel', icon: 'x', description: 'Withdraw with a reason' }
};

export function nextStatuses(status) {
  return TRANSITIONS[status] || [];
}

export function canTransition(ticket, target, { userId } = {}) {
  if (!ticket) return false;
  if (!nextStatuses(ticket.status).includes(target)) return false;

  const isRequester = ticket.requester_id === userId;

  if (target === 'CANCELLED') {
    return isRequester || can(P.TICKET_UPDATE_STATUS);
  }
  if (target === 'CLOSED') {
    return isRequester || can(P.TICKET_UPDATE_STATUS);
  }
  if (target === 'RESOLVED') {
    return can(P.TICKET_RESOLVE);
  }
  if (['IN_PROGRESS', 'OPEN', 'WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY', 'ESCALATED'].includes(target)) {
    if (ticket.status === 'RESOLVED' || ticket.status === 'CLOSED') return can(P.TICKET_REOPEN);
    return can(P.TICKET_UPDATE_STATUS) || (target === 'IN_PROGRESS' && ticket.assigned_agent_id === userId);
  }
  return can(P.TICKET_UPDATE_STATUS);
}

export function availableTransitions(ticket, userId) {
  return nextStatuses(ticket.status)
    .filter((status) => canTransition(ticket, status, { userId }))
    .map((status) => ({ status, ...TRANSITION_LABELS[status] }));
}

export function requiresReason(target) {
  return ['ESCALATED', 'CANCELLED', 'WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY'].includes(target);
}

export function requiresResolution(target) {
  return target === 'RESOLVED';
}

// ---------------------------------------------------------------------------
// Resource-scope helpers (UI mirror of RLS)
// ---------------------------------------------------------------------------
export function canViewInternalNotes() {
  return can(P.TICKET_ADD_INTERNAL_NOTE);
}

export function canViewTicket(ticket, userId) {
  if (!ticket) return false;
  if (isPlatformAdmin()) return Boolean(ticket.support_access);
  if (ticket.requester_id === userId) return true;
  if (ticket.assigned_agent_id === userId) return true;
  if (can(P.TICKET_VIEW_ORG)) {
    return ticket.organisation_id === currentOrg()?.id;
  }
  if (can(P.TICKET_VIEW_DEPARTMENT)) {
    return ticket.department_id && getMemberships().some(
      (m) => m.department_id === ticket.department_id && m.organisation_id === ticket.organisation_id
    );
  }
  if (can(P.TICKET_VIEW_TEAM)) {
    return Array.isArray(ticket.viewer_team_ids) && ticket.viewer_team_ids.includes(ticket.assigned_team_id);
  }
  return false;
}

export function canAssign(ticket) {
  return can(P.TICKET_ASSIGN) || can(P.TICKET_REASSIGN);
}

export function canReassign(ticket) {
  return can(P.TICKET_REASSIGN) && Boolean(ticket?.assigned_agent_id);
}

export function canChangePriority() {
  return can(P.TICKET_CHANGE_PRIORITY);
}

export function canAddComment(ticket, userId) {
  if (!ticket) return false;
  if (ticket.requester_id === userId) return true;
  return can(P.TICKET_ADD_PUBLIC_COMMENT);
}

export function canDecideApproval(step, userId) {
  if (!step || step.decision !== 'PENDING') return false;
  return can(P.APPROVAL_DECIDE) && step.approver_user_id === userId;
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------
const ROLE_DASHBOARD_NAMES = {
  PLATFORM_SUPER_ADMIN: 'Platform overview',
  ORGANISATION_ADMIN: 'Organisation overview',
  IT_MANAGER: 'IT operations',
  DEPARTMENT_MANAGER: 'Department overview',
  TEAM_LEADER: 'Team overview',
  SUPPORT_AGENT: 'My workspace',
  EMPLOYEE: 'My workspace'
};

export function dashboardLabel() {
  const bootstrap = store.get('bootstrap');
  if (bootstrap?.support_access) return 'Support session';
  return ROLE_DASHBOARD_NAMES[getActiveRole()] || 'Dashboard';
}

export function navigation() {
  const role = getActiveRole();
  // A platform administrator operating inside a tenant support session has an
  // organisation scope and should see the tenant navigation (read-only).
  const platform = role === 'PLATFORM_SUPER_ADMIN' && !currentOrg();
  const groups = [];

  groups.push({
    label: 'Workspace',
    items: [
      { label: 'Dashboard', path: '/dashboard', icon: 'dashboard' },
      ...(platform ? [] : [
        { label: role === 'EMPLOYEE' ? 'My tickets' : 'Tickets', path: '/tickets', icon: 'ticket', badgeKey: 'openTickets' },
        ...(can(P.TICKET_CREATE) ? [{ label: 'New ticket', path: '/tickets/new', icon: 'plus' }] : [])
      ])
    ]
  });

  if (!platform) {
    const service = [];
    if (can(P.APPROVAL_VIEW)) service.push({ label: 'Approvals', path: '/approvals', icon: 'check-square', badgeKey: 'pendingApprovals' });
    if (can(P.ASSET_VIEW)) service.push({ label: 'Assets', path: '/assets', icon: 'box' });
    if (can(P.KB_VIEW)) service.push({ label: 'Knowledge base', path: '/knowledge', icon: 'book' });
    if (service.length) groups.push({ label: 'Service', items: service });
  }

  if (can(P.REPORT_VIEW)) {
    groups.push({
      label: 'Insights',
      items: [
        { label: 'Analytics', path: '/analytics', icon: 'chart' },
        ...(can(P.AUDIT_VIEW) && !platform ? [{ label: 'Audit log', path: '/audit', icon: 'shield' }] : [])
      ]
    });
  }

  const adminItems = [];
  if (!platform) {
    if (can(P.USER_MANAGE)) adminItems.push({ label: 'Users', path: '/admin/users', icon: 'users' });
    if (can(P.TEAM_MANAGE)) {
      adminItems.push({ label: 'Departments', path: '/admin/departments', icon: 'building' });
      adminItems.push({ label: 'Support teams', path: '/admin/teams', icon: 'layers' });
    }
    if (can(P.CATEGORY_MANAGE)) adminItems.push({ label: 'Categories', path: '/admin/categories', icon: 'tag' });
    if (can(P.SLA_CONFIGURE)) adminItems.push({ label: 'SLA policies', path: '/admin/sla', icon: 'clock' });
    if (can(P.ORG_MANAGE)) adminItems.push({ label: 'Organisation', path: '/admin/organisation', icon: 'settings' });
  }
  if (adminItems.length) groups.push({ label: 'Administration', items: adminItems });

  if (platform) {
    groups.push({
      label: 'Platform',
      items: [
        { label: 'Organisations', path: '/platform/organisations', icon: 'building', badgeKey: 'pendingOrgs' },
        { label: 'Subscriptions', path: '/platform/subscriptions', icon: 'credit-card' },
        { label: 'Security & audit', path: '/platform/audit', icon: 'shield' },
        { label: 'Platform health', path: '/platform/health', icon: 'activity' }
      ]
    });
  }

  groups.push({
    label: 'Account',
    items: [
      { label: 'Notifications', path: '/notifications', icon: 'bell', badgeKey: 'notifications' },
      { label: 'Settings', path: '/settings', icon: 'settings' }
    ]
  });

  return groups;
}

export function routePermission(path) {
  const map = {
    '/tickets': [P.TICKET_VIEW_OWN, P.TICKET_VIEW_TEAM, P.TICKET_VIEW_DEPARTMENT, P.TICKET_VIEW_ORG],
    '/tickets/new': P.TICKET_CREATE,
    '/analytics': P.REPORT_VIEW,
    '/audit': P.AUDIT_VIEW,
    '/admin/users': P.USER_MANAGE,
    '/admin/departments': P.TEAM_MANAGE,
    '/admin/teams': P.TEAM_MANAGE,
    '/admin/categories': P.CATEGORY_MANAGE,
    '/admin/sla': P.SLA_CONFIGURE,
    '/admin/organisation': P.ORG_MANAGE,
    '/platform/organisations': P.PLATFORM_MANAGE,
    '/platform/subscriptions': P.SUBSCRIPTION_MANAGE,
    '/platform/audit': P.AUDIT_VIEW,
    '/platform/health': P.PLATFORM_MANAGE,
    '/approvals': P.APPROVAL_VIEW,
    '/assets': P.ASSET_VIEW,
    '/knowledge': P.KB_VIEW
  };
  if (map[path]) return map[path];
  if (path.startsWith('/tickets/')) return [P.TICKET_VIEW_OWN, P.TICKET_VIEW_TEAM, P.TICKET_VIEW_DEPARTMENT, P.TICKET_VIEW_ORG];
  if (path.startsWith('/admin/')) return P.ORG_MANAGE;
  if (path.startsWith('/platform/')) return P.PLATFORM_MANAGE;
  return null;
}

export { canAny, getActiveRole };
