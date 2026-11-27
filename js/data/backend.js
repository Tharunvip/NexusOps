/**
 * Backend selector.
 *
 * The application talks to one small domain contract. In demo mode the local
 * adapter is used; in Supabase mode the cloud adapter is loaded dynamically so
 * the Supabase client bundle is only fetched when it is actually needed.
 */

import { CONFIG, IS_DEMO } from '../config/env.js';
import { createDemoBackend } from './demo-backend.js';

let instance = null;
let loading = null;

export async function initBackend() {
  if (instance) return instance;
  if (IS_DEMO) {
    instance = createDemoBackend();
    return instance;
  }
  if (!loading) {
    loading = import('./supabase-backend.js').then(({ createSupabaseBackend }) => {
      instance = createSupabaseBackend();
      return instance;
    });
  }
  return loading;
}

export function getBackend() {
  if (instance) return instance;
  if (IS_DEMO) {
    instance = createDemoBackend();
    return instance;
  }
  throw new Error('The Supabase backend has not been initialised yet.');
}

export function isDemoBackend() {
  return CONFIG.mode === 'demo';
}
