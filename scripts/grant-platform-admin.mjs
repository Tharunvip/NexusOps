#!/usr/bin/env node
/**
 * Grants or revokes the global PLATFORM_SUPER_ADMIN role for an existing
 * NexusOps account.
 *
 * Platform administration is deliberately NOT auto-granted to the first person
 * who registers. It must be assigned explicitly with the service-role key,
 * which never belongs in frontend code.
 *
 * Prerequisites:
 *   * The person has already registered (or been invited) through the app.
 *   * SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set in the environment.
 *
 * Usage (PowerShell):
 *   $env:SUPABASE_URL="https://<project>.supabase.co"
 *   $env:SUPABASE_SERVICE_ROLE_KEY="<service_role key>"
 *   node scripts/grant-platform-admin.mjs --email ops@example.com
 *
 * Revoke:
 *   node scripts/grant-platform-admin.mjs --email ops@example.com --revoke
 *
 * Options:
 *   --email <address>   Account to promote (or PLATFORM_ADMIN_EMAIL env var)
 *   --revoke            Remove the platform role instead of granting it
 *   --dry-run           Print what would change without writing
 */

const PLATFORM_ROLE = 'PLATFORM_SUPER_ADMIN';
const PLATFORM_PERMISSIONS = [
  'PLATFORM_MANAGE',
  'ORG_APPROVE',
  'SUBSCRIPTION_MANAGE',
  'SUPPORT_ACCESS',
  'AUDIT_VIEW',
  'REPORT_VIEW',
  'USER_MANAGE'
];

function arg(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return null;
  return process.argv[index + 1] || null;
}

const url = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const email = String(arg('--email') || process.env.PLATFORM_ADMIN_EMAIL || '').trim().toLowerCase();
const revoke = process.argv.includes('--revoke');
const dryRun = process.argv.includes('--dry-run');

function die(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

if (!url || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)) {
  die('SUPABASE_URL must be set to https://<project>.supabase.co');
}
if (!serviceKey) {
  die('SUPABASE_SERVICE_ROLE_KEY is not set. This script needs the service_role key; never use the anon key or put this key in the browser.');
}
if (serviceKey.startsWith('sb_publishable_')) {
  die('The supplied key is a publishable key. Use the service_role secret from Project Settings -> API Keys.');
}
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  die('Pass the account email with --email <address> (or set PLATFORM_ADMIN_EMAIL).');
}

async function rest(path, { method = 'GET', body, prefer } = {}) {
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    Accept: 'application/json'
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;

  const response = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!response.ok) {
    const detail = data && typeof data === 'object'
      ? data.message || data.hint || JSON.stringify(data)
      : String(data || response.statusText);
    if (response.status === 401 || response.status === 403) {
      die(`Supabase rejected the key (${response.status}). Confirm SUPABASE_SERVICE_ROLE_KEY is the service_role secret, not the anon key. Details: ${detail}`);
    }
    die(`PostgREST ${method} ${path} failed (${response.status}): ${detail}`);
  }
  return data;
}

const profiles = await rest(`profiles?select=id,email,full_name&email=eq.${encodeURIComponent(email)}&limit=1`);
const profile = Array.isArray(profiles) ? profiles[0] : null;
if (!profile) {
  die(`No profile exists for ${email}. Register the account in the app first, then run this script.`);
}

let roles = await rest(`roles?select=id,code&code=eq.${PLATFORM_ROLE}&organisation_id=is.null&limit=1`);
let role = Array.isArray(roles) ? roles[0] : null;

if (!role) {
  if (dryRun) {
    console.log(`[dry-run] Would create the global ${PLATFORM_ROLE} role.`);
  } else {
    const created = await rest('roles', {
      method: 'POST',
      body: [{
        organisation_id: null,
        code: PLATFORM_ROLE,
        name: 'Platform Super Admin',
        description: 'NexusOps platform administration.',
        is_system: true,
        level: 100
      }],
      prefer: 'return=representation'
    });
    role = Array.isArray(created) ? created[0] : created;
  }
}

if (!role?.id && !dryRun) die(`Could not resolve the ${PLATFORM_ROLE} role.`);
const roleId = role?.id || '<new role>';

const profileId = profile.id;
const existing = role?.id
  ? await rest(`user_roles?select=id&user_id=eq.${profileId}&organisation_id=is.null&role_id=eq.${role.id}`)
  : [];

if (revoke) {
  if (!existing.length) {
    console.log(`${profile.full_name} <${profile.email}> does not hold ${PLATFORM_ROLE}. Nothing to revoke.`);
    process.exit(0);
  }
  if (dryRun) {
    console.log(`[dry-run] Would revoke ${PLATFORM_ROLE} from ${profile.email}.`);
    process.exit(0);
  }
  await rest(`user_roles?id=eq.${existing[0].id}`, { method: 'DELETE' });
  console.log(`Revoked ${PLATFORM_ROLE} from ${profile.full_name} <${profile.email}>.`);
  console.log('Their existing sessions lose platform routes on the next bootstrap refresh.');
  process.exit(0);
}

if (existing.length) {
  console.log(`${profile.full_name} <${profile.email}> already holds ${PLATFORM_ROLE}.`);
} else if (dryRun) {
  console.log(`[dry-run] Would grant ${PLATFORM_ROLE} to ${profile.full_name} <${profile.email}>.`);
} else {
  await rest('user_roles', {
    method: 'POST',
    body: [{
      user_id: profile.id,
      organisation_id: null,
      role_id: roleId
    }],
    prefer: 'return=minimal'
  });
  console.log(`Granted ${PLATFORM_ROLE} to ${profile.full_name} <${profile.email}>.`);
}

if (!dryRun && roleId && roleId !== '<new role>') {
  const permissions = await rest(`permissions?select=id,code&code=in.(${PLATFORM_PERMISSIONS.join(',')})`);
  if (Array.isArray(permissions) && permissions.length) {
    await rest('role_permissions?on_conflict=role_id,permission_id', {
      method: 'POST',
      body: permissions.map((permission) => ({ role_id: roleId, permission_id: permission.id })),
      prefer: 'resolution=ignore-duplicates,return=minimal'
    });
    console.log(`Ensured ${permissions.length} platform permissions on the role.`);
  }
}

console.log('');
console.log('Next steps:');
console.log('  1. Sign in at /login.html with that account.');
console.log(`  2. Use the workspace switcher and choose "NexusOps Platform".`);
console.log('  3. Platform actions are audited. Tenant access requires a time-limited support grant.');
