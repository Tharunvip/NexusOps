import { isPrivilegedSupabaseKey } from './key-utils.js';

/**
 * Runtime configuration.
 *
 * Only the Supabase publishable/anon key may live in the browser. The
 * service_role key is intentionally never referenced by frontend code.
 */

const raw = globalThis.window?.NEXUSOPS_CONFIG || {};

function normaliseBasePath(value) {
  const path = String(value || '/').trim();
  if (!path.startsWith('/')) return '/';
  return path.endsWith('/') ? path : `${path}/`;
}

export const CONFIG = Object.freeze({
  mode: raw.mode === 'supabase' ? 'supabase' : 'demo',
  supabaseUrl: String(raw.supabaseUrl || '').trim(),
  supabaseAnonKey: String(raw.supabaseAnonKey || '').trim(),
  environment: String(raw.environment || 'development'),
  basePath: normaliseBasePath(raw.basePath),
  version: String(raw.version || '1.0.0'),
  buildTime: String(raw.buildTime || '')
});

export const IS_DEMO = CONFIG.mode === 'demo';
export const APP_NAME = 'NexusOps';
export const APP_TAGLINE = 'Enterprise Operations & Incident Intelligence';
export const APP_VERSION = CONFIG.version;
export const DEMO_PASSWORD = 'NexusOps#2026';

export const STORAGE_KEYS = Object.freeze({
  demoDb: 'nexusops.demo.db.v1',
  role: 'nexusops.workspace.role',
  lastOrg: 'nexusops.workspace.org',
  sidebar: 'nexusops.ui.sidebar',
  notificationsSeen: 'nexusops.ui.notificationsSeen',
  theme: 'nexusops.ui.theme',
  tour: 'nexusops.ui.tour'
});

export const SESSION_STORAGE_KEY = IS_DEMO ? 'nexusops.demo.session.v1' : 'nexusops.auth.session';

export function configErrors() {
  const errors = [];
  if (CONFIG.mode === 'supabase') {
    if (!CONFIG.supabaseUrl) errors.push('SUPABASE_URL is missing. Run npm run config after editing .env.local.');
    else if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(CONFIG.supabaseUrl)) {
      errors.push('SUPABASE_URL does not look like a Supabase project URL (https://<project>.supabase.co).');
    }
    if (!CONFIG.supabaseAnonKey) errors.push('SUPABASE_ANON_KEY is missing. Use the publishable/anon key, never the service_role key.');
    if (isPrivilegedSupabaseKey(CONFIG.supabaseAnonKey)) errors.push('A secret key was supplied to the browser. Replace it with the publishable/anon key immediately.');
  }
  return errors;
}

export function isConfigured() {
  return configErrors().length === 0;
}

export function appPath(path = '') {
  const clean = String(path).replace(/^\/+/, '');
  return `${CONFIG.basePath}${clean}`;
}
