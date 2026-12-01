import { createClient } from '@supabase/supabase-js';
import { isPrivilegedSupabaseKey } from '../../js/config/key-utils.js';

let supabase;

export async function initializeSupabase() {
  const response = await fetch('/api/config', { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('The application configuration could not be loaded.');
  const config = await response.json();
  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    throw new Error('Configure SUPABASE_URL and SUPABASE_ANON_KEY before starting the React application.');
  }
  if (isPrivilegedSupabaseKey(config.supabaseAnonKey)) {
    throw new Error('A server secret was returned as the browser key. Check the Spring Boot configuration.');
  }
  supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  const { error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  const recovery = new URLSearchParams(window.location.hash.slice(1)).get('type') === 'recovery';
  if (recovery) {
    window.history.replaceState(null, '', `${window.location.pathname}#/reset-password`);
  }
  return supabase;
}

export function getSupabase() {
  if (!supabase) throw new Error('Supabase has not been initialized.');
  return supabase;
}

async function sendRpc(action, payload, accessToken) {
  const response = await fetch('/api/rpc', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {})
    },
    body: JSON.stringify({ action, payload })
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.message || body?.details || `Request failed (${response.status}).`;
    const error = new Error(message);
    error.code = body?.code || 'REQUEST_FAILED';
    error.status = response.status;
    throw error;
  }
  if (body && typeof body === 'object' && body.__error) {
    const error = new Error(body.__error.message || 'The request failed.');
    error.code = body.__error.code || 'REQUEST_FAILED';
    error.status = body.__error.status || 400;
    throw error;
  }
  return body;
}

export async function rpc(action, payload = {}) {
  const { data: { session } } = await getSupabase().auth.getSession();
  if (!session?.access_token) {
    throw new Error('Your session has expired. Sign in again to continue.');
  }
  return sendRpc(action, payload, session.access_token);
}

export function publicRpc(action, payload = {}) {
  return sendRpc(action, payload, null);
}

export async function signOut() {
  const { error } = await getSupabase().auth.signOut();
  if (error) throw error;
}
