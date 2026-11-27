import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_CALENDAR,
  addBusinessMinutes,
  businessMinutesBetween,
  computeSlaDeadlines,
  isBusinessTime,
  slaState,
  slaSummary,
  validateCalendar,
  zonedParts
} from '../../js/lib/sla.js';

const FRIDAY_5PM = '2026-11-13T17:00:00.000Z'; // Friday, UTC calendar.

test('business minutes skip the weekend', () => {
  // Friday 17:00 -> 18:00 uses 60 minutes; the remaining 60 resume Monday 09:00.
  assert.equal(addBusinessMinutes(FRIDAY_5PM, 120, DEFAULT_CALENDAR), '2026-11-16T10:00:00.000Z');
});

test('business minutes skip configured holidays', () => {
  const calendar = { ...DEFAULT_CALENDAR, holidays: ['2026-11-16'] };
  assert.equal(addBusinessMinutes(FRIDAY_5PM, 120, calendar), '2026-11-17T10:00:00.000Z');
});

test('business minutes outside working hours start at the next window', () => {
  // Saturday 10:00 -> Monday 09:00 + 30 minutes.
  assert.equal(
    addBusinessMinutes('2026-11-14T10:00:00.000Z', 30, DEFAULT_CALENDAR),
    '2026-11-16T09:30:00.000Z'
  );
});

test('business minutes honour a non-UTC calendar timezone', () => {
  // 08:00 UTC is 09:00 in Europe/London during winter, so 60 minutes end at 10:00 local (10:00 UTC).
  const calendar = { ...DEFAULT_CALENDAR, timezone: 'Europe/London' };
  assert.equal(
    addBusinessMinutes('2026-11-16T08:00:00.000Z', 60, calendar),
    '2026-11-16T10:00:00.000Z'
  );
});

test('businessMinutesBetween counts only working minutes', () => {
  const minutes = businessMinutesBetween(FRIDAY_5PM, '2026-11-16T09:30:00.000Z', DEFAULT_CALENDAR);
  assert.equal(minutes, 90);
});

test('isBusinessTime reflects working hours and holidays', () => {
  assert.equal(isBusinessTime('2026-11-16T10:00:00.000Z', DEFAULT_CALENDAR), true);
  assert.equal(isBusinessTime('2026-11-14T10:00:00.000Z', DEFAULT_CALENDAR), false);
  assert.equal(
    isBusinessTime('2026-11-16T10:00:00.000Z', { ...DEFAULT_CALENDAR, holidays: ['2026-11-16'] }),
    false
  );
});

test('computeSlaDeadlines returns ordered UTC timestamps and a warning point', () => {
  const deadlines = computeSlaDeadlines(
    FRIDAY_5PM,
    { response_minutes: 60, resolution_minutes: 180, warning_percent: 25 },
    DEFAULT_CALENDAR
  );
  assert.equal(deadlines.started_at, FRIDAY_5PM);
  assert.equal(deadlines.response_due_at, '2026-11-13T18:00:00.000Z');
  assert.equal(deadlines.resolution_due_at, '2026-11-16T11:00:00.000Z');
  assert.ok(new Date(deadlines.warning_at) > new Date(FRIDAY_5PM));
  assert.ok(new Date(deadlines.warning_at) < new Date(deadlines.resolution_due_at));
});

test('slaState distinguishes met, due, warning and breached', () => {
  const dueAt = '2026-11-16T10:00:00.000Z';
  const now = new Date('2026-11-16T09:00:00.000Z').getTime();
  assert.equal(slaState({ dueAt, metAt: '2026-11-16T08:00:00.000Z', now }), 'met');
  assert.equal(slaState({ dueAt, now }), 'ok');
  assert.equal(slaState({ dueAt, now, warningAt: '2026-11-16T08:30:00.000Z' }), 'warning');
  assert.equal(slaState({ dueAt, now: new Date('2026-11-16T11:00:00.000Z').getTime() }), 'breached');
});

test('slaSummary reports the first-response clock before a reply', () => {
  const ticket = {
    status: 'OPEN',
    sla: {
      response_due_at: '2026-11-16T10:00:00.000Z',
      resolution_due_at: '2026-11-16T12:00:00.000Z',
      warning_at: '2026-11-16T11:30:00.000Z',
      responded_at: null
    }
  };
  const summary = slaSummary(ticket, new Date('2026-11-16T09:00:00.000Z').getTime());
  assert.equal(summary.label, 'First response');
  assert.equal(summary.state, 'ok');
  assert.match(summary.detail, /remaining/);
});

test('slaSummary reports a completed resolution', () => {
  const ticket = {
    status: 'RESOLVED',
    sla: {
      response_due_at: '2026-11-16T10:00:00.000Z',
      resolution_due_at: '2026-11-16T12:00:00.000Z',
      resolved_at: '2026-11-16T11:00:00.000Z'
    }
  };
  const summary = slaSummary(ticket);
  assert.equal(summary.state, 'met');
  assert.match(summary.detail, /within target/);
});

test('validateCalendar rejects malformed windows and timezones', () => {
  assert.deepEqual(validateCalendar(DEFAULT_CALENDAR), []);
  const errors = validateCalendar({
    timezone: 'Mars/Olympus',
    working_hours: {
      mon: { start: '17:00', end: '09:00' },
      tue: { start: '9am', end: '5pm' }
    }
  });
  assert.ok(errors.some((message) => /timezone/i.test(message)));
  assert.ok(errors.some((message) => /mon.*after start/i.test(message)));
  assert.ok(errors.some((message) => /tue.*HH:MM/i.test(message)));
});

test('zonedParts resolves local wall-clock parts', () => {
  const parts = zonedParts('2026-11-16T00:30:00.000Z', 'Europe/London');
  assert.equal(parts.dateKey, '2026-11-16');
  assert.equal(parts.hour, 0);
  assert.equal(parts.weekday, 'mon');
});
