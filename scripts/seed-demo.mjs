#!/usr/bin/env node
/**
 * Verifies the deterministic NexusOps demo dataset.
 *
 * The demo backend seeds itself in the browser (localStorage) the first time it
 * runs, so there is no server-side database to seed here. This command loads
 * the exact same seed into an isolated in-memory store and checks that:
 *
 *   * every documented demo account can sign in and open a workspace;
 *   * tenant isolation holds for an employee;
 *   * internal notes are hidden from employees;
 *   * the dataset contains the organisations, plans and tickets the UI expects.
 *
 * Usage:
 *   npm run seed:demo
 *   npm run seed:demo -- --json
 */

globalThis.window = { NEXUSOPS_CONFIG: { mode: 'demo' } };

const { DemoBackend, memoryStorage } = await import('../js/data/demo-backend.js');
const { DEMO_ACCOUNTS } = await import('../js/data/demo-seed.js');
const { DEMO_PASSWORD } = await import('../js/config/env.js');

const json = process.argv.includes('--json');
const backend = new DemoBackend({ storage: memoryStorage(), latency: 0 });
const failures = [];
const accounts = [];

function check(condition, message) {
  if (!condition) failures.push(message);
}

for (const account of DEMO_ACCOUNTS) {
  try {
    const result = await backend.signIn({ email: account.email, password: DEMO_PASSWORD });
    const bootstrap = await backend.getBootstrap();
    const options = bootstrap.available_roles || [];
    const ok = Boolean(result?.authenticated ?? true) && options.length > 0;
    check(ok, `${account.email} signed in but has no workspace role.`);
    accounts.push({
      email: account.email,
      name: account.name,
      roles: options.map((option) => option.code)
    });
  } catch (error) {
    failures.push(`${account.email}: ${error.code || 'ERROR'} ${error.message}`);
  }
}

// Employee isolation: only own tickets, no internal notes.
await backend.signIn({ email: 'employee@abctech.com', password: DEMO_PASSWORD });
const mine = await backend.listTickets({ pageSize: 100 });
check(mine.total > 0, 'Employee sees no tickets.');
check(mine.items.every((ticket) => ticket.requester_id === 'usr_maya'), 'Employee sees a ticket they did not raise.');

const own = mine.items[0];
if (own) {
  const detail = await backend.getTicket(own.id);
  check(
    !detail.comments.some((comment) => comment.visibility === 'INTERNAL'),
    'Employee can see internal notes.'
  );
}

let crossTenantBlocked = false;
try {
  await backend.getTicket('tkt_nw_001');
} catch (error) {
  crossTenantBlocked = ['FORBIDDEN', 'NOT_FOUND'].includes(error.code);
}
check(crossTenantBlocked, 'Employee can open a ticket from another organisation.');

const db = backend.db;
const summary = {
  organisations: db.organisations.length,
  plans: db.plans.length,
  profiles: db.profiles.length,
  tickets: db.tickets.length,
  comments: db.ticket_comments.length,
  approvals: db.approval_steps.length,
  knowledge_articles: db.knowledge_articles.length,
  assets: db.assets.length,
  audit_entries: db.audit_logs.length,
  notifications: db.notifications.length,
  accounts: accounts.length
};

check(summary.organisations >= 4, 'Expected at least four demo organisations.');
check(summary.plans === 3, 'Expected exactly three plans.');
check(summary.tickets >= 20, 'Expected at least twenty demo tickets.');
check(summary.approvals >= 5, 'Expected seeded approval steps.');

if (json) {
  console.log(JSON.stringify({ ok: failures.length === 0, summary, accounts, failures }, null, 2));
} else {
  console.log('NexusOps demo dataset');
  console.log('---------------------');
  for (const [key, value] of Object.entries(summary)) {
    console.log(`${key.padEnd(18)} ${value}`);
  }
  console.log('');
  console.log('Demo accounts (password: ' + DEMO_PASSWORD + ')');
  for (const account of accounts) {
    console.log(`  ${account.email.padEnd(28)} ${account.roles.join(', ')}`);
  }
  if (failures.length) {
    console.error('\nFAILED checks:');
    for (const failure of failures) console.error(`  - ${failure}`);
  } else {
    console.log('\nAll demo dataset checks passed.');
  }
}

process.exit(failures.length ? 1 : 0);
