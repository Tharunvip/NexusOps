import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivilegedSupabaseKey } from '../../js/config/key-utils.js';

function jwt(role) {
  const payload = Buffer.from(JSON.stringify({ role })).toString('base64url');
  return `header.${payload}.signature`;
}

test('rejects Supabase secret keys and service-role JWTs', () => {
  assert.equal(isPrivilegedSupabaseKey('sb_secret_private'), true);
  assert.equal(isPrivilegedSupabaseKey(jwt('service_role')), true);
});

test('accepts publishable keys and anon JWTs', () => {
  assert.equal(isPrivilegedSupabaseKey('sb_publishable_public'), false);
  assert.equal(isPrivilegedSupabaseKey(jwt('anon')), false);
});

test('rejects malformed JWT-shaped browser keys', () => {
  assert.equal(isPrivilegedSupabaseKey('header.not-base64-json.signature'), true);
});
