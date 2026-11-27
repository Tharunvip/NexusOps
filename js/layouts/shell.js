/**
 * Authenticated application shell: sidebar, topbar, workspace switcher,
 * notification tray and global search.
 */

import { icon } from '../lib/icons.js';
import { store, currentUser, currentOrg, unreadCount } from '../lib/store.js';
import { navigation, getActiveRole } from '../permissions/permissions.js';
import { escapeHtml, avatar, badge, toast, openModal, emptyState } from '../components/ui.js';
import { navigate } from '../lib/router.js';
import { formatDate, roleLabel, statusLabel, ROLE_META } from '../lib/format.js';
import { IS_DEMO } from '../config/env.js';
import { api } from '../services/api.js';
import { refreshNotifications, refreshBootstrap, switchWorkspace } from '../services/session.js';

function brandMark() {
  return `<span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M5 18V6l14 12V6"/></svg></span>`;
}

function roleBadge(role) {
  const meta = ROLE_META[role] || { label: roleLabel(role), tone: 'neutral' };
  return `<span class="badge badge-${meta.tone}" style="font-size:9px;padding:2px 6px">${escapeHtml(meta.label)}</span>`;
}

function navCount(key) {
  const counts = store.get('bootstrap')?.counters || {};
  if (key === 'notifications') return unreadCount();
  return Number(counts[key]) || 0;
}

function navHtml(path) {
  return navigation().map((group) => `
    <div class="nav-group">
      <p class="nav-group-label">${escapeHtml(group.label)}</p>
      ${group.items.map((item) => {
        const count = item.badgeKey ? navCount(item.badgeKey) : 0;
        const active = path === item.path || (item.path !== '/dashboard' && path.startsWith(`${item.path}/`));
        return `<a class="nav-item ${active ? 'active' : ''}" href="#${item.path}" data-nav="${item.path}">
          ${icon(item.icon, { size: 17 })}
          <span>${escapeHtml(item.label)}</span>
          ${count > 0 ? `<span class="nav-badge ${item.badgeKey === 'notifications' ? '' : 'neutral'}">${count > 99 ? '99+' : count}</span>` : ''}
        </a>`;
      }).join('')}
    </div>`).join('');
}

function workspaceSwitcherHtml() {
  const bootstrap = store.get('bootstrap');
  const org = currentOrg();
  const role = getActiveRole();
  const name = org?.name || 'NexusOps Platform';
  const sub = bootstrap?.support_access ? 'Audited support session' : roleLabel(role);
  return `
    <button class="workspace-switcher" type="button" data-action="workspace-switcher" style="text-align:left;width:calc(100% - 24px)">
      <span class="workspace-switcher-label">Workspace ${icon('chevron-down', { size: 11 })}</span>
      <span class="workspace-name">
        <span class="workspace-avatar">${escapeHtml((name || 'N').slice(0, 2).toUpperCase())}</span>
        <span style="min-width:0"><span style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(name)}</span></span>
      </span>
      <span class="workspace-meta"><span class="status-dot success"></span>${escapeHtml(sub)}</span>
    </button>`;
}

function sidebarHtml(path) {
  const user = currentUser();
  return `
    <a class="sidebar-brand" href="#/dashboard" aria-label="NexusOps home">
      ${brandMark()}
      <span><span class="brand-name">Nexus<span>Ops</span></span><span class="brand-sub">Operations intelligence</span></span>
    </a>
    ${workspaceSwitcherHtml()}
    <nav class="sidebar-nav" aria-label="Primary">${navHtml(path)}</nav>
    <div class="sidebar-footer">
      <button class="sidebar-user" type="button" data-action="workspace-switcher">
        ${avatar(user, 'sm')}
        <span class="sidebar-user-info">
          <span class="sidebar-user-name">${escapeHtml(user?.full_name || 'Account')}</span>
          <span class="sidebar-user-role">${escapeHtml(getActiveRole() === 'PLATFORM_SUPER_ADMIN' ? 'Platform Super Admin' : roleLabel(getActiveRole()))}</span>
        </span>
      </button>
    </div>`;
}

function topbarHtml() {
  const user = currentUser();
  const unread = unreadCount();
  return `
    <button class="menu-toggle" type="button" data-action="menu-open" aria-label="Open navigation">${icon('panel-left', { size: 18 })}</button>
    <div class="breadcrumbs" data-breadcrumbs>
      <a href="#/dashboard">Workspace</a>${icon('chevron-right', { size: 13 })}<span class="current">Dashboard</span>
    </div>
    <div class="topbar-search">
      ${icon('search', { size: 15 })}
      <input type="search" placeholder="Search tickets, people, articles…" aria-label="Global search" data-global-search>
      <kbd class="kbd">/</kbd>
    </div>
    <div class="topbar-actions">
      <div class="dropdown" data-dropdown="notifications">
        <button class="icon-btn" type="button" data-action="notifications" aria-label="Notifications" aria-expanded="false">
          ${icon('bell', { size: 18 })}
          ${unread > 0 ? `<span class="notification-dot">${unread > 9 ? '9+' : unread}</span>` : ''}
        </button>
        <div class="dropdown-menu" style="width:340px;padding:0" data-notifications-menu></div>
      </div>
      <span class="topbar-divider"></span>
      <div class="dropdown" data-dropdown="user">
        <button class="user-menu-trigger" type="button" data-action="user-menu" aria-haspopup="menu" aria-expanded="false">
          ${avatar(user, 'sm')}
          <span class="user-meta">
            <span class="user-name">${escapeHtml((user?.full_name || 'Account').split(' ')[0])}</span>
            <span class="user-role">${escapeHtml(roleLabel(getActiveRole()))}</span>
          </span>
          ${icon('chevron-down', { size: 14 })}
        </button>
        <div class="dropdown-menu">
          <div class="dropdown-user">
            ${avatar(user, 'sm')}
            <div><div class="user-name" style="font-size:12px">${escapeHtml(user?.full_name || '')}</div><div class="user-role">${escapeHtml(user?.email || '')}</div></div>
          </div>
          <a class="dropdown-item" href="#/settings">${icon('user', { size: 15 })}Profile & preferences</a>
          <a class="dropdown-item" href="#/notifications">${icon('bell', { size: 15 })}Notifications</a>
          <div class="dropdown-sep"></div>
          <button class="dropdown-item" type="button" data-action="workspace-switcher">${icon('layers', { size: 15 })}Switch workspace</button>
          <button class="dropdown-item" type="button" data-action="sign-out">${icon('logout', { size: 15 })}Sign out</button>
        </div>
      </div>
    </div>`;
}

function envBanner() {
  if (!IS_DEMO) return '';
  return `<div class="env-banner" role="status"><strong>Demo mode</strong> — data is stored in this browser only.${' '}
    <button class="env-reset" type="button" data-action="reset-demo">Reset demo data</button></div>`;
}

export function mountShell(root, { onSignOut } = {}) {
  const path = window.location.hash.replace(/^#/, '').split('?')[0] || '/dashboard';
  root.innerHTML = `
    <div class="app-shell">
      <aside class="sidebar" data-sidebar>${sidebarHtml(path)}</aside>
      <div class="overlay" data-overlay></div>
      <div class="app-main">
        ${envBanner()}
        <header class="topbar">${topbarHtml()}</header>
        <main id="outlet" tabindex="-1"></main>
      </div>
    </div>`;
  const outlet = root.querySelector('#outlet');
  const sidebar = root.querySelector('[data-sidebar]');
  const overlay = root.querySelector('[data-overlay]');
  const topbar = root.querySelector('.topbar');

  const closeMobile = () => {
    sidebar.classList.remove('open');
    overlay.classList.remove('open');
    document.body.style.overflow = '';
  };
  const openMobile = () => {
    sidebar.classList.add('open');
    overlay.classList.add('open');
    document.body.style.overflow = 'hidden';
  };
  overlay.addEventListener('click', closeMobile);

  const closeDropdowns = (except) => {
    for (const dropdown of root.querySelectorAll('.dropdown.open')) {
      if (dropdown !== except) dropdown.classList.remove('open');
    }
  };
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.dropdown')) closeDropdowns();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeDropdowns();
    if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      root.querySelector('[data-global-search]')?.focus();
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      root.querySelector('[data-global-search]')?.focus();
    }
  });

  root.addEventListener('click', async (event) => {
    const actionNode = event.target.closest('[data-action]');
    if (!actionNode) return;
    const action = actionNode.dataset.action;
    if (action === 'menu-open') { openMobile(); return; }
    if (action === 'notifications') {
      const dropdown = actionNode.closest('.dropdown');
      const isOpen = dropdown.classList.contains('open');
      closeDropdowns(dropdown);
      dropdown.classList.toggle('open', !isOpen);
      actionNode.setAttribute('aria-expanded', String(!isOpen));
      if (!isOpen) await renderNotificationMenu(dropdown.querySelector('[data-notifications-menu]'));
      return;
    }
    if (action === 'user-menu') {
      const dropdown = actionNode.closest('.dropdown');
      if (dropdown) {
        closeDropdowns(dropdown);
        dropdown.classList.toggle('open');
        actionNode.setAttribute('aria-expanded', dropdown.classList.contains('open') ? 'true' : 'false');
      }
      return;
    }
    if (action === 'workspace-switcher') { closeDropdowns(); await workspaceModal(); return; }
    if (action === 'sign-out') {
      if (onSignOut) await onSignOut();
      return;
    }
    if (action === 'reset-demo') {
      const { confirmDialog } = await import('../components/ui.js');
      const confirmed = await confirmDialog({
        title: 'Reset demo data?',
        message: 'All changes you made in this browser will be discarded and the seeded dataset restored.',
        confirmLabel: 'Reset demo data',
        onConfirm: async () => {
          const { resetDemoData } = await import('../data/demo-backend.js');
          await resetDemoData();
        }
      });
      if (confirmed) window.location.hash = '#/login';
      return;
    }
    if (action === 'mark-all-read') {
      await api.markAllNotificationsRead();
      await refreshNotifications();
      await refreshBootstrap();
      await renderNotificationMenu(root.querySelector('[data-notifications-menu]'));
      updateShell(path);
      toast('All notifications marked as read.');
      return;
    }
    if (action === 'open-notification') {
      const id = actionNode.dataset.id;
      try { await api.markNotificationRead(id); } catch { /* non-blocking */ }
      closeDropdowns();
      if (actionNode.dataset.href) navigate(actionNode.dataset.href.replace(/^#/, ''));
      await refreshNotifications();
      updateShell(path);
      return;
    }
  });

  // Global search: opens an accessible result panel.
  const searchInput = root.querySelector('[data-global-search]');
  let searchTimer;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    if (q.length < 2) { closeSearchPanel(); return; }
    searchTimer = setTimeout(() => runSearch(q), 240);
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const q = searchInput.value.trim();
      if (q.length >= 2) runSearch(q);
    }
  });

  async function runSearch(query) {
    try {
      const results = await api.search(query);
      showSearchPanel(query, results);
    } catch (error) {
      toast(error.message || 'Search failed.', { type: 'error' });
    }
  }

  function closeSearchPanel() {
    root.querySelector('[data-search-panel]')?.remove();
  }

  function showSearchPanel(query, results) {
    closeSearchPanel();
    const total = Object.values(results).reduce((sum, rows) => sum + rows.length, 0);
    const groups = [
      ['tickets', 'Tickets', (row) => ({ href: `#/tickets/${row.id}`, title: `${row.ticket_number} · ${row.title}`, meta: statusLabel(row.status) })],
      ['articles', 'Knowledge base', (row) => ({ href: `#/knowledge/${row.id}`, title: row.title, meta: row.category })],
      ['assets', 'Assets', (row) => ({ href: '#/assets', title: `${row.asset_tag} · ${row.name}`, meta: row.status })],
      ['users', 'People', (row) => ({ href: '#/admin/users', title: row.full_name, meta: row.email })],
      ['organisations', 'Organisations', (row) => ({ href: `#/platform/organisations/${row.id}`, title: row.name, meta: row.industry || row.status })]
    ];
    const panel = document.createElement('div');
    panel.className = 'card';
    panel.dataset.searchPanel = '';
    panel.style.cssText = 'position:absolute;top:46px;left:0;right:0;z-index:70;max-height:70vh;overflow:auto;box-shadow:var(--shadow-lg)';
    panel.innerHTML = total === 0
      ? `<div style="padding:20px">${emptyState({ iconName: 'search', title: 'No matches', description: `Nothing found for “${query}”.` })}</div>`
      : `<div style="padding:8px">${groups.map(([key, label, map]) => {
        const rows = results[key] || [];
        if (!rows.length) return '';
        return `<p class="dropdown-label">${label}</p>${rows.map((row) => {
          const item = map(row);
          return `<a class="dropdown-item" href="${escapeHtml(item.href)}"><span style="min-width:0;flex:1"><span style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(item.title)}</span><span class="text-xs text-subtle">${escapeHtml(item.meta || '')}</span></span>${icon('arrow-right', { size: 14 })}</a>`;
        }).join('')}`;
      }).join('')}</div>`;
    const searchWrap = root.querySelector('.topbar-search');
    searchWrap.style.position = 'relative';
    searchWrap.appendChild(panel);
    panel.addEventListener('click', () => {
      closeSearchPanel();
      searchInput.value = '';
    });
  }

  async function workspaceModal() {
    const bootstrap = store.get('bootstrap');
    const options = bootstrap?.available_roles || [];
    const active = `${bootstrap?.active_role}:${bootstrap?.active_organisation_id || 'platform'}`;
    openModal({
      title: 'Switch workspace',
      description: 'Your available roles and tenants. Every switch is recorded in the audit log.',
      size: 'wide',
      body: `<div class="row-list">${options.map((option) => `
        <button class="row-list-item" type="button" data-workspace="${escapeHtml(option.key)}" style="width:100%;text-align:left">
          <span class="row-list-main">
            <span class="row-list-title">${escapeHtml(option.organisation_name || 'NexusOps Platform')} ${roleBadge(option.code)}${option.support ? '<span class="badge badge-warning" style="margin-left:6px">Support session</span>' : ''}</span>
            <span class="row-list-meta">${escapeHtml(option.label)}${option.organisation_status ? ` · ${escapeHtml(option.organisation_status)}` : ''}${option.expires_at ? ` · expires ${escapeHtml(formatDate(option.expires_at))}` : ''}</span>
          </span>
          <span class="row-list-end">${option.key === active ? badge('Current', 'success') : icon('chevron-right', { size: 15 })}</span>
        </button>`).join('') || '<p class="text-sm text-subtle">No workspaces available.</p>'}</div>`,
      onMount: (node, close) => {
        node.addEventListener('click', async (event) => {
          const button = event.target.closest('[data-workspace]');
          if (!button) return;
          const key = button.dataset.workspace;
          if (key === active) { close(); return; }
          button.disabled = true;
          try {
            await switchWorkspace(key);
            close();
            toast('Workspace switched.');
            window.location.hash = '#/dashboard';
            window.location.reload();
          } catch (error) {
            button.disabled = false;
            toast(error.message || 'Could not switch workspace.', { type: 'error' });
          }
        });
      }
    });
  }

  function updateShell(pathNow = path) {
    const user = currentUser();
    const sidebarNav = root.querySelector('.sidebar-nav');
    if (sidebarNav) sidebarNav.innerHTML = navHtml(pathNow);
    const switcher = root.querySelector('.workspace-switcher');
    if (switcher) switcher.outerHTML = workspaceSwitcherHtml();
    const userInfo = root.querySelector('.sidebar-user');
    if (userInfo) {
      userInfo.innerHTML = `${avatar(user, 'sm')}<span class="sidebar-user-info"><span class="sidebar-user-name">${escapeHtml(user?.full_name || 'Account')}</span><span class="sidebar-user-role">${escapeHtml(roleLabel(getActiveRole()))}</span></span>`;
    }
    const topbarActions = root.querySelector('.topbar-actions');
    if (topbarActions) {
      const unread = unreadCount();
      const bell = topbarActions.querySelector('[data-action="notifications"]');
      if (bell) {
        bell.innerHTML = `${icon('bell', { size: 18 })}${unread > 0 ? `<span class="notification-dot">${unread > 9 ? '9+' : unread}</span>` : ''}`;
      }
    }
    const breadcrumbs = root.querySelector('[data-breadcrumbs]');
    if (breadcrumbs) breadcrumbs.innerHTML = breadcrumbHtml(pathNow);
    const mobile = window.matchMedia('(max-width: 900px)').matches;
    if (!mobile) closeMobile();
  }

  function breadcrumbHtml(pathNow) {
    const parts = pathNow.split('?')[0].split('/').filter(Boolean);
    if (!parts.length) return '<a href="#/dashboard">Workspace</a>';
    const labels = {
      dashboard: 'Dashboard', tickets: 'Tickets', new: 'New ticket', approvals: 'Approvals', assets: 'Assets',
      knowledge: 'Knowledge base', analytics: 'Analytics', notifications: 'Notifications', audit: 'Audit log',
      settings: 'Settings', admin: 'Administration', users: 'Users', departments: 'Departments', teams: 'Support teams',
      categories: 'Categories', sla: 'SLA policies', organisation: 'Organisation', platform: 'Platform',
      organisations: 'Organisations', subscriptions: 'Subscriptions', health: 'Platform health'
    };
    let href = '';
    return parts.map((part, index) => {
      href += `/${part}`;
      const label = labels[part] || (part.length > 18 ? 'Details' : part.replaceAll('-', ' '));
      const current = index === parts.length - 1;
      return `${index > 0 ? icon('chevron-right', { size: 13 }) : ''}${current ? `<span class="current">${escapeHtml(label)}</span>` : `<a href="#${href}">${escapeHtml(label)}</a>`}`;
    }).join('');
  }

  async function renderNotificationMenu(container) {
    if (!container) return;
    const notifications = store.get('notifications') || [];
    container.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid var(--border)">
        <strong style="font-size:12px">Notifications</strong>
        <button class="btn btn-ghost btn-sm" data-action="mark-all-read">Mark all read</button>
      </div>
      <div style="max-height:360px;overflow:auto">
        ${notifications.length ? notifications.slice(0, 8).map((n) => `
          <button class="dropdown-item" type="button" data-action="open-notification" data-id="${escapeHtml(n.id)}" data-href="${escapeHtml(n.link || '')}" style="align-items:flex-start;white-space:normal">
            <span class="status-dot ${n.read_at ? 'neutral' : 'brand'}" style="margin-top:6px"></span>
            <span style="min-width:0;flex:1"><span style="display:block;font-weight:${n.read_at ? '500' : '600'}">${escapeHtml(n.title)}</span><span class="text-xs text-subtle" style="display:block;margin-top:2px">${escapeHtml(n.body || '')}</span></span>
          </button>`).join('') : '<p class="text-sm text-subtle" style="padding:16px">You are all caught up.</p>'}
      </div>
      <a class="dropdown-item" href="#/notifications" style="justify-content:center;border-top:1px solid var(--border)">View all notifications</a>`;
  }

  function setBreadcrumbs(pathNow) {
    const el = root.querySelector('[data-breadcrumbs]');
    if (el) el.innerHTML = breadcrumbHtml(pathNow);
  }

  return {
    outlet,
    topbar,
    update: () => updateShell(window.location.hash.replace(/^#/, '').split('?')[0] || '/dashboard'),
    setBreadcrumbs,
    closeMobile,
    closeDropdowns
  };
}
