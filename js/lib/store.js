/**
 * Shared application state.
 *
 * A deliberately small observable store. Server state is fetched through the
 * service layer; this store holds only the current session and workspace
 * context needed by the shell and permission helpers.
 */

import { STORAGE_KEYS } from '../config/env.js';

const listeners = new Set();

const state = {
  session: null,
  bootstrap: null,
  notifications: [],
  config: null,
  route: null,
  bootError: null,
  ready: false
};

export const store = {
  getState() {
    return state;
  },
  get(key) {
    return state[key];
  },
  set(patch) {
    Object.assign(state, patch);
    this.emit();
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  emit() {
    for (const listener of [...listeners]) {
      try { listener(state); } catch (error) { console.error('[store] listener failed', error); }
    }
  },
  reset() {
    Object.assign(state, {
      session: null,
      bootstrap: null,
      notifications: [],
      bootError: null,
      ready: false,
      route: null
    });
    this.emit();
  }
};

// ---------------------------------------------------------------------------
// Workspace / role selection
// ---------------------------------------------------------------------------
export function getMemberships() {
  return store.get('bootstrap')?.memberships || [];
}

export function getRoleOptions() {
  const bootstrap = store.get('bootstrap');
  if (!bootstrap) return [];
  return bootstrap.available_roles || [];
}

export function getActiveRole() {
  return store.get('bootstrap')?.active_role || null;
}

export function setActiveRole(role, scopeOrgId = null) {
  const bootstrap = store.get('bootstrap');
  if (!bootstrap) return false;
  const option = (bootstrap.available_roles || []).find(
    (r) => r.code === role && (scopeOrgId ? r.organisation_id === scopeOrgId : true)
  );
  if (!option) return false;
  bootstrap.active_role = option.code;
  bootstrap.active_organisation_id = option.organisation_id || null;
  bootstrap.active_permissions = option.permissions || [];
  bootstrap.active_role_label = option.label || option.code;
  localStorage.setItem(STORAGE_KEYS.role, option.key || `${option.code}:${option.organisation_id || 'platform'}`);
  store.emit();
  return true;
}

export function permissionSet() {
  const bootstrap = store.get('bootstrap');
  if (!bootstrap) return new Set();
  if (Array.isArray(bootstrap.active_permissions)) return new Set(bootstrap.active_permissions);
  const option = (bootstrap.available_roles || []).find(
    (r) => r.code === bootstrap.active_role && r.organisation_id === bootstrap.active_organisation_id
  );
  return new Set(option?.permissions || []);
}

export function can(permission) {
  if (!permission) return true;
  if (Array.isArray(permission)) return permission.every((p) => permissionSet().has(p));
  return permissionSet().has(permission);
}

export function canAny(permissions = []) {
  return permissions.some((p) => permissionSet().has(p));
}

export function isPlatformAdmin() {
  return getActiveRole() === 'PLATFORM_SUPER_ADMIN';
}

export function currentUser() {
  return store.get('bootstrap')?.profile || store.get('session')?.user || null;
}

export function currentOrg() {
  return store.get('bootstrap')?.organisation || null;
}

export function currentMembership() {
  const bootstrap = store.get('bootstrap');
  if (!bootstrap) return null;
  return (bootstrap.memberships || []).find(
    (m) => m.organisation_id === bootstrap.active_organisation_id
  ) || null;
}

export function unreadCount() {
  return (store.get('notifications') || []).filter((n) => !n.read_at).length;
}
