// Shared Supabase clients and caller-context verification for Edge Functions.
import { createClient, type SupabaseClient, type User } from 'jsr:@supabase/supabase-js@2';
import { fail } from './http.ts';

export type CallerContext = {
  user: User;
  userClient: SupabaseClient;
  bootstrap: Record<string, unknown>;
};

export function serviceClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) {
    fail('CONFIG_MISSING', 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.', 500);
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function appUrl(): string {
  const base = (Deno.env.get('APP_URL') || 'http://localhost:4173').replace(/\/+$/, '');
  return base;
}

/**
 * Verifies the caller's JWT and asks the database for its own workspace context.
 * The Edge Function never trusts an organisation id, user id or role from the
 * request body.
 */
export async function callerContext(request: Request): Promise<CallerContext> {
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !anonKey) {
    fail('CONFIG_MISSING', 'SUPABASE_URL and SUPABASE_ANON_KEY must be configured.', 500);
  }
  const authorization = request.headers.get('Authorization') || '';
  if (!authorization.toLowerCase().startsWith('bearer ')) {
    fail('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  }

  const userClient = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authorization } }
  });

  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData?.user) {
    fail('UNAUTHENTICATED', 'Your session has expired. Please sign in again.', 401);
  }

  const { data: bootstrap, error: bootstrapError } = await userClient.rpc('api_call', {
    p_action: 'bootstrap',
    p_payload: {}
  });
  if (bootstrapError) {
    const message = bootstrapError.message || 'Could not load your workspace.';
    if (/UNAUTHENTICATED/.test(message)) fail('UNAUTHENTICATED', message, 401);
    fail('WORKSPACE_REQUIRED', message, 403);
  }
  if (!bootstrap?.authenticated) {
    fail('WORKSPACE_REQUIRED', 'Select a workspace to continue.', 403);
  }

  return {
    user: userData.user,
    userClient,
    bootstrap: bootstrap as Record<string, unknown>
  };
}

export function permissions(context: CallerContext): string[] {
  return Array.isArray(context.bootstrap.active_permissions) ? context.bootstrap.active_permissions as string[] : [];
}

export function hasPermission(context: CallerContext, code: string): boolean {
  return permissions(context).includes(code);
}

export function requirePermission(context: CallerContext, code: string): void {
  if (!hasPermission(context, code)) {
    fail('FORBIDDEN', 'You do not have permission to perform this action.', 403);
  }
}

export function requireTenant(context: CallerContext): string {
  if (context.bootstrap.support_access) {
    fail('READ_ONLY_SUPPORT', 'This action is not available in a support session.', 403);
  }
  const organisationId = context.bootstrap.active_organisation_id;
  if (!organisationId) {
    fail('WORKSPACE_REQUIRED', 'Select an organisation workspace first.', 403);
  }
  return String(organisationId);
}

export function requirePlatform(context: CallerContext): void {
  const role = String(context.bootstrap.active_role || '');
  const organisationId = context.bootstrap.active_organisation_id;
  if (role !== 'PLATFORM_SUPER_ADMIN' || organisationId) {
    fail('FORBIDDEN', 'Platform administrator access is required.', 403);
  }
  if (context.bootstrap.support_access) {
    fail('FORBIDDEN', 'Platform actions are disabled in a support session.', 403);
  }
}
