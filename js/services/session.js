/**
 * Session state orchestration.
 *
 * Fetches the authenticated context once, keeps the observable store in sync,
 * and exposes the small actions used by the shell and guards.
 */

import { store } from '../lib/store.js';
import { STORAGE_KEYS } from '../config/env.js';
import { api } from './api.js';

let loadingPromise = null;

export async function loadSession({ silent = false } = {}) {
  if (loadingPromise) return loadingPromise;
  loadingPromise = (async () => {
    try {
      const bootstrap = await api.getBootstrap();
      if (!bootstrap?.authenticated) {
        store.set({ session: null, bootstrap: null, notifications: [], ready: true, bootError: null });
        return null;
      }
      const notifications = await api.listNotifications({ pageSize: 40 }).catch(() => ({ items: [] }));
      store.set({
        bootstrap,
        session: { user: bootstrap.profile },
        notifications: notifications.items || [],
        ready: true,
        bootError: null
      });
      return bootstrap;
    } catch (error) {
      if (!silent) console.error('[session] bootstrap failed', error);
      store.set({ ready: true, bootError: error });
      return null;
    } finally {
      loadingPromise = null;
    }
  })();
  return loadingPromise;
}

export async function refreshBootstrap() {
  const bootstrap = await api.getBootstrap();
  store.set({ bootstrap, session: bootstrap?.authenticated ? { user: bootstrap.profile } : null });
  return bootstrap;
}

export async function refreshNotifications() {
  const result = await api.listNotifications({ pageSize: 40 });
  store.set({ notifications: result.items || [] });
  return result;
}

export async function refreshCounters() {
  return refreshBootstrap();
}

export async function signIn(email, password) {
  await api.signIn({ email, password });
  return loadSession();
}

export async function signOut() {
  try { await api.signOut(); } catch (error) { console.warn('[session] sign-out failed', error); }
  localStorage.removeItem(STORAGE_KEYS.role);
  store.reset();
}

export async function switchWorkspace(key) {
  await api.switchRole({ key });
  await loadSession();
  return store.get('bootstrap');
}

export function activeRoleKey() {
  const bootstrap = store.get('bootstrap');
  return `${bootstrap?.active_role || ''}:${bootstrap?.active_organisation_id || 'platform'}`;
}
