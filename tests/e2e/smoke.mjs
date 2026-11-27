#!/usr/bin/env node
/**
 * End-to-end smoke test for the static application surface.
 *
 * Starts the real development server on a spare port and verifies that every
 * entry point, stylesheet, module and vendored dependency is served with the
 * right content type and security headers, and that repository files are not
 * downloadable. This does not drive a browser; the in-app flows are covered by
 * tests/unit and were additionally verified manually with a headless browser.
 *
 * Usage:
 *   npm run test:e2e
 */

import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.E2E_PORT || 4199);
const HOST = '127.0.0.1';

let failures = 0;
let checks = 0;

function pass(message) {
  checks += 1;
  console.log(`  ok  ${message}`);
}

function fail(message, detail = '') {
  checks += 1;
  failures += 1;
  console.error(`FAIL  ${message}${detail ? ` - ${detail}` : ''}`);
}

function assert(condition, message, detail = '') {
  if (condition) pass(message);
  else fail(message, detail);
}

function get(path) {
  return new Promise((resolvePromise, reject) => {
    const req = request({ host: HOST, port: PORT, path, method: 'GET' }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error(`timeout: ${path}`)));
    req.end();
  });
}

async function waitForHealth(attempts = 60) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await get('/health');
      if (response.status === 200) return true;
    } catch {
      // Server not listening yet.
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  return false;
}

const server = spawn(process.execPath, ['scripts/dev-server.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), HOST, NEXUSOPS_QUIET: '1' },
  stdio: ['ignore', 'pipe', 'pipe']
});

let serverError = '';
server.stderr.on('data', (chunk) => { serverError += chunk.toString(); });

try {
  const healthy = await waitForHealth();
  if (!healthy) {
    throw new Error(`Dev server did not become healthy. ${serverError}`);
  }
  console.log(`NexusOps HTTP smoke test (http://${HOST}:${PORT})`);

  const health = await get('/health');
  let healthBody = {};
  try { healthBody = JSON.parse(health.body); } catch { /* reported below */ }
  assert(health.status === 200 && healthBody.status === 'ok', 'GET /health returns ok JSON');
  assert(/application\/json/.test(health.headers['content-type'] || ''), '/health content type is JSON');

  const index = await get('/');
  assert(index.status === 200, 'GET / serves the landing page');
  assert(/NexusOps/.test(index.body), 'landing page contains the product name');
  assert(index.headers['x-frame-options'] === 'DENY', 'landing page sets X-Frame-Options');
  assert(index.headers['x-content-type-options'] === 'nosniff', 'landing page sets nosniff');

  const app = await get('/app.html');
  assert(app.status === 200 && /js\/app\.js/.test(app.body), 'app shell is served');

  for (const page of ['login', 'register', 'forgot-password', 'reset-password']) {
    const response = await get(`/${page}.html`);
    assert(response.status === 200 && /NexusOps/.test(response.body), `${page}.html is served`);
  }

  const alias = await get('/login');
  assert(alias.status === 200 && /Sign in/.test(alias.body), '/login alias serves the sign-in page');

  const styles = await get('/css/tokens.css');
  assert(styles.status === 200 && /text\/css/.test(styles.headers['content-type'] || ''), 'design tokens stylesheet is served');

  const module = await get('/js/app.js');
  assert(module.status === 200 && /javascript/.test(module.headers['content-type'] || ''), 'application module is served');

  const vendor = await get('/js/vendor/supabase-js.mjs');
  assert(vendor.status === 200 && vendor.body.length > 10_000, 'vendored Supabase client is available');

  const logo = await get('/assets/logo.svg');
  assert(logo.status === 200 && /svg/.test(logo.headers['content-type'] || ''), 'logo asset is served');

  for (const secret of ['/package.json', '/.env.example', '/scripts/dev-server.mjs', '/supabase/config.toml', '/tests/unit/sla.test.mjs']) {
    const response = await get(secret);
    assert(response.status === 404, `${secret} is not publicly served`, `status ${response.status}`);
  }

  const traversal = await get('/..%2fpackage.json');
  assert([403, 404].includes(traversal.status), 'path traversal is rejected', `status ${traversal.status}`);

  const missing = await get('/does-not-exist.html');
  assert(missing.status === 404, 'unknown pages return 404');
} catch (error) {
  fail('smoke suite completed', error.message);
} finally {
  server.kill();
  await new Promise((resolvePromise) => {
    server.once('exit', resolvePromise);
    setTimeout(resolvePromise, 2000);
  });
}

console.log('');
console.log(`${checks - failures}/${checks} checks passed.`);
process.exit(failures ? 1 : 0);
