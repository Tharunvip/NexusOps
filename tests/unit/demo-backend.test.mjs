import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { NEXUSOPS_CONFIG: { mode: 'demo' } };

const { DemoBackend, memoryStorage } = await import('../../js/data/demo-backend.js');
const { DEMO_PASSWORD } = await import('../../js/config/env.js');

function backend() {
  return new DemoBackend({ storage: memoryStorage(), latency: 0 });
}

async function signIn(db, email) {
  await db.signIn({ email, password: DEMO_PASSWORD });
  return db.getBootstrap();
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

test('a new backend starts from the deterministic seed', () => {
  const db = backend();
  assert.equal(db.db.organisations.length, 4);
  assert.equal(db.db.plans.length, 3);
  assert.ok(db.db.tickets.length >= 20);
});

test('employee only sees their own tickets and never internal notes', async () => {
  const db = backend();
  await signIn(db, 'employee@abctech.com');

  const list = await db.listTickets({ pageSize: 100 });
  assert.ok(list.total > 0);
  assert.ok(list.items.every((ticket) => ticket.requester_id === 'usr_maya'));

  const detail = await db.getTicket('tkt_1042');
  assert.ok(detail.comments.length > 0);
  assert.equal(detail.comments.some((comment) => comment.visibility === 'INTERNAL'), false);

  await expectCode(db.getTicket('tkt_nw_001'), 'FORBIDDEN');
  await expectCode(
    db.addComment('tkt_1042', { body: 'Internal only', visibility: 'INTERNAL' }),
    'FORBIDDEN'
  );
});

test('agents can resolve with a summary; employees cannot', async () => {
  const db = backend();
  await signIn(db, 'employee@abctech.com');
  await expectCode(
    db.transitionTicket('tkt_1042', 'RESOLVED', { resolution: 'Employee should not be able to resolve.' }),
    'FORBIDDEN'
  );

  await db.signIn({ email: 'agent@abctech.com', password: DEMO_PASSWORD });
  const detail = await db.getTicket('tkt_1042');
  assert.equal(detail.ticket.status, 'IN_PROGRESS');

  const resolved = await db.transitionTicket('tkt_1042', 'RESOLVED', {
    resolution: 'Replaced the failed power supply and confirmed a full boot cycle.',
    version: detail.ticket.version
  });
  assert.equal(resolved.status, 'RESOLVED');
  assert.ok(resolved.resolved_at);
});

test('optimistic locking rejects stale ticket versions', async () => {
  const db = backend();
  await signIn(db, 'admin@abctech.com');
  const detail = await db.getTicket('tkt_1042');
  await expectCode(
    db.updateTicket('tkt_1042', { title: 'Updated from a stale tab', version: detail.ticket.version - 1 }),
    'CONFLICT'
  );
});

test('approval decisions follow the ordered chain', async () => {
  const db = backend();
  await signIn(db, 'dept.manager@abctech.com');
  const pending = await db.listApprovals({ scope: 'mine' });
  const step = pending.items.find((item) => item.id === 'ap_tkt_1086_1');
  assert.ok(step, 'expected the pending monitor approval for Marcus');
  assert.equal(step.can_decide, true);

  await expectCode(
    db.decideApproval('ap_tkt_1047_2', { decision: 'APPROVED' }),
    'FORBIDDEN'
  );

  const result = await db.decideApproval('ap_tkt_1086_1', { decision: 'APPROVED', comment: '' });
  assert.equal(result.ok, true);
  const request = db.db.service_requests.find((row) => row.id === 'sr_tkt_1086');
  assert.equal(request.fulfilment_status, 'IN_FULFILMENT');
});

test('tenant admins can invite employees but never platform roles', async () => {
  const db = backend();
  await signIn(db, 'admin@abctech.com');

  const invited = await db.inviteUser({
    email: 'new.starter@abctech.com',
    full_name: 'New Starter',
    role_code: 'EMPLOYEE',
    department_id: 'dep_eng',
    job_title: 'Designer',
    send_invite: false
  });
  assert.equal(invited.membership.status, 'ACTIVE');
  assert.equal(invited.membership.organisation_id, 'org_abc');
  assert.equal(invited.role, 'EMPLOYEE');

  await expectCode(
    db.inviteUser({ email: 'platform.evil@abctech.com', full_name: 'Evil Admin', role_code: 'PLATFORM_SUPER_ADMIN' }),
    'FORBIDDEN'
  );
  await expectCode(
    db.inviteUser({ email: 'new.starter@abctech.com', full_name: 'Dup', role_code: 'EMPLOYEE' }),
    'DUPLICATE_MEMBER'
  );
  await expectCode(
    db.inviteUser({ email: 'not-an-email', full_name: 'Bad Email', role_code: 'EMPLOYEE' }),
    'VALIDATION'
  );
});

test('platform admin reviews, suspends and reactivates organisations', async () => {
  const db = backend();
  await signIn(db, 'platform@nexusops.io');

  const pending = await db.listOrganisations({ status: 'PENDING' });
  assert.ok(pending.items.some((org) => org.id === 'org_northwind'));

  await expectCode(
    db.decideOrganisation('org_northwind', { decision: 'REJECTED', reason: 'no' }),
    'VALIDATION'
  );
  const rejected = await db.decideOrganisation('org_northwind', {
    decision: 'REJECTED',
    reason: 'Insufficient company verification documents.'
  });
  assert.equal(rejected.status, 'REJECTED');
  await expectCode(
    db.decideOrganisation('org_northwind', { decision: 'APPROVED' }),
    'CONFLICT'
  );

  await expectCode(db.suspendOrganisation('org_abc', { reason: 'bad' }), 'VALIDATION');
  const suspended = await db.suspendOrganisation('org_abc', { reason: 'Unpaid invoice for two billing cycles.' });
  assert.equal(suspended.status, 'SUSPENDED');
  await expectCode(
    db.suspendOrganisation('org_abc', { reason: 'Attempt to suspend twice.' }),
    'CONFLICT'
  );

  const reactivated = await db.reactivateOrganisation('org_abc');
  assert.equal(reactivated.status, 'ACTIVE');
  await expectCode(db.reactivateOrganisation('org_abc'), 'CONFLICT');
});

test('support access is time-limited, read-only and audited', async () => {
  const db = backend();
  await signIn(db, 'platform@nexusops.io');

  await expectCode(
    db.requestSupportAccess('org_abc', { reason: 'short', minutes: 30 }),
    'VALIDATION'
  );
  const grant = await db.requestSupportAccess('org_abc', {
    reason: 'Investigating escalation ESC-204 for the customer.',
    minutes: 30
  });
  assert.ok(grant.expires_at);
  assert.equal(grant.workspace_key, 'PLATFORM_SUPER_ADMIN:org_abc');

  await db.switchRole({ key: grant.workspace_key });
  const supportBootstrap = await db.getBootstrap();
  assert.equal(supportBootstrap.support_access, true);
  assert.equal(supportBootstrap.active_permissions.includes('TICKET_VIEW_ORG'), true);
  assert.equal(supportBootstrap.active_permissions.includes('USER_MANAGE'), false);

  await expectCode(
    db.updateTicket('tkt_1042', { title: 'Support access must not edit tickets' }),
    'READ_ONLY_SUPPORT'
  );

  await db.switchRole({ key: 'PLATFORM_SUPER_ADMIN:platform' });
  await db.revokeSupportAccess(grant.id);
  await expectCode(db.switchRole({ key: grant.workspace_key }), 'FORBIDDEN');
});

test('SLA sweep is permissioned and reports checked tickets', async () => {
  const db = backend();
  await signIn(db, 'employee@abctech.com');
  await expectCode(db.runSlaSweep(), 'FORBIDDEN');

  await signIn(db, 'platform@nexusops.io');
  const result = await db.runSlaSweep();
  assert.ok(result.checked > 0);
  assert.equal(typeof result.warnings, 'number');
  assert.equal(typeof result.breached, 'number');
  const audit = db.db.audit_logs.find((row) => row.action === 'SLA_SWEEP');
  assert.ok(audit, 'SLA sweep must write an audit entry');
});
