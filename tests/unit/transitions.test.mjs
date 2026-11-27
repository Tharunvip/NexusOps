import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PAUSING_STATUSES,
  ROLE_PERMISSIONS,
  STATUS_ORDER,
  TRANSITIONS,
  TRANSITION_LABELS,
  nextStatuses,
  requiresReason,
  requiresResolution
} from '../../js/permissions/permissions.js';

test('every status has a transition entry and valid targets', () => {
  for (const status of STATUS_ORDER) {
    assert.ok(Array.isArray(TRANSITIONS[status]), `${status} has no transition list`);
    for (const target of TRANSITIONS[status]) {
      assert.ok(STATUS_ORDER.includes(target), `${status} -> ${target} is not a known status`);
    }
  }
});

test('the ticket lifecycle reaches resolved and closed', () => {
  assert.ok(nextStatuses('NEW').includes('OPEN'));
  assert.ok(nextStatuses('OPEN').includes('IN_PROGRESS'));
  assert.ok(nextStatuses('IN_PROGRESS').includes('RESOLVED'));
  assert.ok(nextStatuses('RESOLVED').includes('CLOSED'));
  assert.deepEqual(nextStatuses('CANCELLED'), []);
});

test('waiting states pause the SLA clock', () => {
  assert.deepEqual(PAUSING_STATUSES, ['WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY']);
  assert.ok(nextStatuses('IN_PROGRESS').includes('WAITING_FOR_EMPLOYEE'));
  assert.ok(nextStatuses('IN_PROGRESS').includes('WAITING_FOR_THIRD_PARTY'));
});

test('sensitive transitions require a reason or resolution', () => {
  for (const target of ['ESCALATED', 'CANCELLED', 'WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY']) {
    assert.equal(requiresReason(target), true, `${target} must require a reason`);
  }
  assert.equal(requiresResolution('RESOLVED'), true);
  assert.equal(requiresReason('OPEN'), false);
  assert.equal(requiresResolution('CLOSED'), false);
});

test('every transition has a user-facing label', () => {
  const targets = new Set(Object.values(TRANSITIONS).flat());
  for (const target of targets) {
    assert.ok(TRANSITION_LABELS[target], `Missing label for ${target}`);
    assert.ok(TRANSITION_LABELS[target].label);
  }
});

test('role permission templates are non-empty and include core capabilities', () => {
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    assert.ok(permissions.length > 0, `${role} has no permissions`);
  }
  assert.ok(ROLE_PERMISSIONS.EMPLOYEE.includes('TICKET_CREATE'));
  assert.ok(ROLE_PERMISSIONS.EMPLOYEE.includes('TICKET_VIEW_OWN'));
  assert.equal(ROLE_PERMISSIONS.EMPLOYEE.includes('TICKET_ADD_INTERNAL_NOTE'), false);
  assert.ok(ROLE_PERMISSIONS.SUPPORT_AGENT.includes('TICKET_ADD_INTERNAL_NOTE'));
  assert.ok(ROLE_PERMISSIONS.ORGANISATION_ADMIN.includes('ROLE_MANAGE'));
  assert.ok(ROLE_PERMISSIONS.PLATFORM_SUPER_ADMIN.includes('PLATFORM_MANAGE'));
});
