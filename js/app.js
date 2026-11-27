/**
 * Application bootstrap: backend initialisation, authenticated shell, guarded
 * routing and the route table.
 *
 * Every screen reaches data through js/services/api.js. The router guard only
 * improves the experience; PostgreSQL RLS and RPCs enforce the same rules.
 */

import './config/env.js';
import { CONFIG, IS_DEMO, configErrors } from './config/env.js';
import { initBackend } from './data/backend.js';
import { loadSession, signOut } from './services/session.js';
import { createRouter } from './lib/router.js';
import { mountShell } from './layouts/shell.js';
import { can, store, currentUser, getActiveRole } from './lib/store.js';
import { routePermission, dashboardLabel } from './permissions/permissions.js';
import { emptyState, pageHeader, toast, escapeHtml } from './components/ui.js';

import { renderDashboard } from './features/dashboard.js';
import { renderTickets } from './features/tickets-list.js';
import { renderNewTicket } from './features/ticket-new.js';
import { renderTicketDetail } from './features/ticket-detail.js';
import { renderApprovals } from './features/approvals.js';
import { renderAssets } from './features/assets.js';
import { renderKnowledge, renderKnowledgeArticle } from './features/knowledge.js';
import { renderAnalytics } from './features/analytics.js';
import { renderNotifications } from './features/notifications.js';
import { renderAudit } from './features/audit.js';
import { renderSettings } from './features/settings.js';
import { renderAdminUsers } from './features/admin-users.js';
import { renderAdminDepartments } from './features/admin-departments.js';
import { renderAdminTeams } from './features/admin-teams.js';
import { renderAdminCategories } from './features/admin-categories.js';
import { renderAdminSla } from './features/admin-sla.js';
import { renderAdminOrganisation } from './features/admin-organisation.js';
import { renderPlatformOrganisations } from './features/platform-organisations.js';
import { renderPlatformOrganisationDetail } from './features/platform-organisation-detail.js';
import { renderPlatformSubscriptions } from './features/platform-subscriptions.js';
import { renderPlatformHealth } from './features/platform-health.js';

const root = document.querySelector('#app');

window.addEventListener('unhandledrejection', (event) => {
  console.error('[app] unhandled rejection', event.reason);
});

const routes = [
  { path: '/dashboard', render: renderDashboard, title: () => dashboardLabel() },
  { path: '/forbidden', render: accessDenied, title: 'Access denied' },
  { path: '/tickets', render: renderTickets, title: 'Tickets' },
  { path: '/tickets/new', render: renderNewTicket, title: 'New ticket' },
  { path: '/tickets/:id', render: renderTicketDetail, title: 'Ticket' },
  { path: '/approvals', render: renderApprovals, title: 'Approvals' },
  { path: '/assets', render: renderAssets, title: 'Assets' },
  { path: '/knowledge', render: renderKnowledge, title: 'Knowledge base' },
  { path: '/knowledge/:id', render: renderKnowledgeArticle, title: 'Knowledge article' },
  { path: '/analytics', render: renderAnalytics, title: 'Analytics' },
  { path: '/notifications', render: renderNotifications, title: 'Notifications' },
  { path: '/audit', render: renderAudit, title: 'Audit log' },
  { path: '/settings', render: renderSettings, title: 'Settings' },
  { path: '/admin/users', render: renderAdminUsers, title: 'Users' },
  { path: '/admin/departments', render: renderAdminDepartments, title: 'Departments' },
  { path: '/admin/teams', render: renderAdminTeams, title: 'Support teams' },
  { path: '/admin/categories', render: renderAdminCategories, title: 'Categories' },
  { path: '/admin/sla', render: renderAdminSla, title: 'SLA policies' },
  { path: '/admin/organisation', render: renderAdminOrganisation, title: 'Organisation' },
  { path: '/platform/organisations', render: renderPlatformOrganisations, title: 'Organisations' },
  { path: '/platform/organisations/:id', render: renderPlatformOrganisationDetail, title: 'Organisation' },
  { path: '/platform/subscriptions', render: renderPlatformSubscriptions, title: 'Subscriptions' },
  { path: '/platform/audit', render: (context) => renderAudit({ ...context, platform: true }), title: 'Security & audit' },
  { path: '/platform/health', render: renderPlatformHealth, title: 'Platform health' }
];

function loginRedirect() {
  const target = `app.html${window.location.hash || '#/dashboard'}`;
  try { sessionStorage.setItem('nexusops.redirect', target); } catch { /* private mode */ }
  window.location.replace('login.html');
}

function configurationScreen(errors) {
  root.innerHTML = `
    <main class="page" style="max-width:720px;margin:12vh auto">
      ${pageHeader({ eyebrow: 'Configuration', title: 'NexusOps is not configured yet' })}
      <div class="alert alert-danger" role="alert">
        <div>
          <p class="alert-title">The browser build cannot reach Supabase</p>
          <p class="alert-desc">${errors.map((error) => escapeHtml(error)).join(' ')}</p>
        </div>
      </div>
      <div class="card" style="margin-top:16px">
        <div class="card-body">
          <p class="text-sm">Create <span class="mono">.env.local</span> with <span class="mono">SUPABASE_URL</span> and
          <span class="mono">SUPABASE_ANON_KEY</span>, then run <span class="mono">npm run config</span> and reload.</p>
          <p class="text-sm text-subtle" style="margin-top:8px">Never place the service_role key in browser configuration.</p>
        </div>
      </div>
    </main>`;
}

function notFound({ outlet, path }) {
  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({ eyebrow: 'Not found', title: 'This page does not exist' })}
      ${emptyState({
        iconName: 'search',
        title: 'We could not find that page',
        description: path ? `No route is registered for ${path}.` : 'Check the address or return to your dashboard.',
        action: '<a class="btn btn-primary" href="#/dashboard">Back to dashboard</a>'
      })}
    </div>`;
}

function accessDenied({ outlet }) {
  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({ eyebrow: 'Permission required', title: 'You do not have access to this area' })}
      ${emptyState({
        iconName: 'shield',
        title: 'Access is role-based',
        description: 'Ask your organisation administrator if you need a different role or workspace.',
        action: '<a class="btn btn-primary" href="#/dashboard">Back to dashboard</a>'
      })}
    </div>`;
}

async function boot() {
  const configProblems = configErrors();
  if (CONFIG.mode === 'supabase' && configProblems.length) {
    configurationScreen(configProblems);
    return;
  }

  try {
    await initBackend();
  } catch (error) {
    console.error('[app] backend initialisation failed', error);
    root.innerHTML = `
      <main class="page" style="max-width:680px;margin:12vh auto">
        ${pageHeader({ eyebrow: 'Startup', title: 'NexusOps could not start' })}
        <div class="alert alert-danger" role="alert"><div>
          <p class="alert-title">${escapeHtml(error?.message || 'Backend initialisation failed.')}</p>
          <p class="alert-desc">Check your configuration and network connection, then reload.</p>
        </div></div>
      </main>`;
    return;
  }

  const bootstrap = await loadSession();
  if (!bootstrap?.authenticated) {
    loginRedirect();
    return;
  }

  if (bootstrap.workspace_blocked) {
    root.innerHTML = `
      <main class="page" style="max-width:620px;margin:12vh auto">
        ${pageHeader({ eyebrow: 'Workspace access', title: 'No workspace is linked to this account' })}
        <div class="alert alert-warning" role="alert"><div>
          <p class="alert-title">${escapeHtml(bootstrap.workspace_blocked === 'NO_WORKSPACE' ? 'Your invitation may still be pending' : 'This workspace is unavailable')}</p>
          <p class="alert-desc">Ask your organisation administrator to invite you again, or sign in with the account that owns the workspace.</p>
        </div></div>
        <button class="btn btn-primary" type="button" id="blocked-signout">Sign out</button>
      </main>`;
    root.querySelector('#blocked-signout').addEventListener('click', async () => {
      await signOut();
      window.location.replace('login.html');
    });
    return;
  }

  const shell = mountShell(root, {
    onSignOut: async () => {
      await signOut();
      window.location.replace('login.html');
    }
  });

  let routeTitle = '';

  const router = createRouter({
    routes,
    outlet: shell.outlet,
    fallback: { name: 'not-found', render: notFound, title: 'Not found' },
    guard: async (route, context) => {
      const session = store.get('bootstrap');
      if (!session?.authenticated) {
        loginRedirect();
        return { redirect: '/dashboard' };
      }
      const permission = routePermission(context.path);
      const platformInTenantAdmin = context.path.startsWith('/admin/') && getActiveRole() === 'PLATFORM_SUPER_ADMIN';
      const allowed = Array.isArray(permission) ? permission.some((entry) => can(entry)) : can(permission);
      if ((permission && !allowed) || platformInTenantAdmin) {
        toast('Your role does not permit that area.', { type: 'warning' });
        return { redirect: '/forbidden' };
      }
      return null;
    },
    onRoute: (context) => {
      routeTitle = typeof context.route.title === 'function' ? context.route.title(context) : context.route.title;
      shell.update();
      shell.setBreadcrumbs(context.path);
    },
    onError: (error) => {
      console.error('[app] route error', error);
      toast(error?.message || 'Something went wrong while loading this page.', { type: 'error' });
    }
  });

  // Keep the notification badge and permission context fresh without reloading.
  let refreshing = false;
  window.addEventListener('focus', async () => {
    if (refreshing) return;
    refreshing = true;
    try {
      const { refreshBootstrap, refreshNotifications } = await import('./services/session.js');
      await refreshBootstrap();
      await refreshNotifications();
      shell.update();
    } catch (error) {
      console.warn('[app] background refresh failed', error);
    } finally {
      refreshing = false;
    }
  });

  // Real-time updates in the Supabase build arrive as a lightweight event.
  window.addEventListener('nexusops:refresh', () => {
    shell.update();
    if (router.current) router.render();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && router.current) {
      shell.update();
    }
  });

  window.NEXUSOPS_APP = { router, shell, user: currentUser, demo: IS_DEMO, version: CONFIG.version };
  router.start();
}

boot().catch((error) => {
  console.error('[app] fatal boot failure', error);
  root.innerHTML = `
    <main class="page" style="max-width:680px;margin:12vh auto">
      ${pageHeader({ eyebrow: 'Startup', title: 'NexusOps could not start' })}
      <div class="alert alert-danger" role="alert"><div>
        <p class="alert-title">${escapeHtml(error?.message || 'Unexpected error.')}</p>
        <p class="alert-desc">Reload the page. If the problem continues, check the browser console.</p>
      </div></div>
    </main>`;
});
