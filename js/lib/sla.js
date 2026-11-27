/**
 * Business-calendar and SLA calculation.
 *
 * The same algorithm is used by the local demo backend and is mirrored in
 * PostgreSQL (public.add_business_minutes) for the Supabase deployment. All
 * inputs/outputs are UTC ISO timestamps; working hours are wall-clock times in
 * the calendar's IANA timezone.
 */

const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_MS = 86_400_000;

export const DEFAULT_WORKING_HOURS = Object.freeze({
  mon: { start: '09:00', end: '18:00' },
  tue: { start: '09:00', end: '18:00' },
  wed: { start: '09:00', end: '18:00' },
  thu: { start: '09:00', end: '18:00' },
  fri: { start: '09:00', end: '18:00' },
  sat: null,
  sun: null
});

export const DEFAULT_CALENDAR = Object.freeze({
  name: 'Default business hours',
  timezone: 'UTC',
  working_hours: DEFAULT_WORKING_HOURS,
  holidays: []
});

function parseTime(value, fallback) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
  if (!match) return fallback;
  return { h: Math.min(23, Number(match[1])), m: Math.min(59, Number(match[2])) };
}

function pad(n) {
  return String(n).padStart(2, '0');
}

/** Wall-clock parts of an instant in a timezone. */
export function zonedParts(date, timeZone = 'UTC') {
  const d = new Date(date);
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
      hourCycle: 'h23'
    });
  } catch {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short', hourCycle: 'h23'
    });
  }
  const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: String(parts.weekday || '').toLowerCase().slice(0, 3),
    dateKey: `${parts.year}-${parts.month}-${parts.day}`
  };
}

function timeZoneOffsetMs(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(new Date(date).getTime() / 1000) * 1000;
}

/** Convert a wall-clock time in a timezone into a UTC Date. */
export function zonedToUtc(year, month, day, hour, minute, timeZone = 'UTC') {
  const base = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = base;
  for (let i = 0; i < 3; i += 1) {
    const offset = timeZoneOffsetMs(new Date(guess), timeZone);
    const next = base - offset;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

function nextWallDay(p) {
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day));
  d.setUTCDate(d.getUTCDate() + 1);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function dayBounds(p, schedule, timeZone) {
  const start = parseTime(schedule.start, { h: 9, m: 0 });
  const end = parseTime(schedule.end, { h: 18, m: 0 });
  return {
    start: zonedToUtc(p.year, p.month, p.day, start.h, start.m, timeZone),
    end: zonedToUtc(p.year, p.month, p.day, end.h, end.m, timeZone)
  };
}

function isHoliday(p, calendar) {
  const holidays = Array.isArray(calendar?.holidays) ? calendar.holidays : [];
  return holidays.some((h) => (typeof h === 'string' ? h === p.dateKey : h?.date === p.dateKey));
}

function scheduleFor(p, calendar) {
  const hours = calendar?.working_hours || DEFAULT_WORKING_HOURS;
  return hours[p.weekday] || null;
}

/**
 * Add business minutes to an instant, skipping closed days, holidays and
 * non-working hours. Used for first-response and resolution targets.
 *
 * @param {string|Date} start
 * @param {number} minutes
 * @param {object} calendar
 * @returns {string} ISO timestamp
 */
export function addBusinessMinutes(start, minutes, calendar = DEFAULT_CALENDAR) {
  const timeZone = calendar?.timezone || 'UTC';
  const remainingMinutes = Number(minutes);
  if (!Number.isFinite(remainingMinutes) || remainingMinutes <= 0) {
    return new Date(start).toISOString();
  }

  let remaining = remainingMinutes;
  let cursor = new Date(start);
  if (Number.isNaN(cursor.getTime())) return new Date().toISOString();

  for (let guard = 0; guard < 4000; guard += 1) {
    const p = zonedParts(cursor, timeZone);
    const schedule = scheduleFor(p, calendar);

    if (!schedule || isHoliday(p, calendar)) {
      const n = nextWallDay(p);
      cursor = zonedToUtc(n.year, n.month, n.day, 0, 0, timeZone);
      continue;
    }

    const { start: workStart, end: workEnd } = dayBounds(p, schedule, timeZone);
    if (workEnd <= workStart) {
      const n = nextWallDay(p);
      cursor = zonedToUtc(n.year, n.month, n.day, 0, 0, timeZone);
      continue;
    }

    if (cursor < workStart) cursor = workStart;

    if (cursor >= workEnd) {
      const n = nextWallDay(p);
      cursor = zonedToUtc(n.year, n.month, n.day, 0, 0, timeZone);
      continue;
    }

    const available = (workEnd.getTime() - cursor.getTime()) / 60_000;
    if (remaining <= available + 1e-9) {
      return new Date(cursor.getTime() + remaining * 60_000).toISOString();
    }
    remaining -= available;
    const n = nextWallDay(p);
    cursor = zonedToUtc(n.year, n.month, n.day, 0, 0, timeZone);
  }

  // Defensive fallback: should not be reachable with a sane calendar.
  return new Date(new Date(start).getTime() + remainingMinutes * 60_000).toISOString();
}

/**
 * Count business minutes between two instants.
 * @returns {number}
 */
export function businessMinutesBetween(start, end, calendar = DEFAULT_CALENDAR) {
  const timeZone = calendar?.timezone || 'UTC';
  let from = new Date(start);
  const to = new Date(end);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) return 0;

  let total = 0;
  for (let guard = 0; guard < 4000; guard += 1) {
    const p = zonedParts(from, timeZone);
    const schedule = scheduleFor(p, calendar);
    if (!schedule || isHoliday(p, calendar)) {
      const n = nextWallDay(p);
      from = zonedToUtc(n.year, n.month, n.day, 0, 0, timeZone);
      if (from >= to) break;
      continue;
    }
    const { start: workStart, end: workEnd } = dayBounds(p, schedule, timeZone);
    const windowStart = Math.max(from.getTime(), workStart.getTime());
    const windowEnd = Math.min(to.getTime(), workEnd.getTime());
    if (windowEnd > windowStart) total += (windowEnd - windowStart) / 60_000;

    if (to <= workEnd) break;
    const n = nextWallDay(p);
    from = zonedToUtc(n.year, n.month, n.day, 0, 0, timeZone);
  }
  return Math.round(total);
}

/**
 * Whether an instant falls inside business hours.
 */
export function isBusinessTime(date, calendar = DEFAULT_CALENDAR) {
  const timeZone = calendar?.timezone || 'UTC';
  const p = zonedParts(date, timeZone);
  const schedule = scheduleFor(p, calendar);
  if (!schedule || isHoliday(p, calendar)) return false;
  const { start, end } = dayBounds(p, schedule, timeZone);
  const t = new Date(date).getTime();
  return t >= start.getTime() && t < end.getTime();
}

/**
 * Compute SLA targets for a newly created ticket.
 *
 * @param {string|Date} createdAt
 * @param {{response_minutes:number, resolution_minutes:number, warning_percent?:number}} policy
 * @param {object} calendar
 */
export function computeSlaDeadlines(createdAt, policy, calendar = DEFAULT_CALENDAR) {
  const created = new Date(createdAt).toISOString();
  const responseMinutes = Number(policy?.response_minutes ?? 60);
  const resolutionMinutes = Number(policy?.resolution_minutes ?? 480);
  const warningPercent = Math.min(90, Math.max(10, Number(policy?.warning_percent ?? 25)));
  const responseDueAt = addBusinessMinutes(created, responseMinutes, calendar);
  const resolutionDueAt = addBusinessMinutes(created, resolutionMinutes, calendar);
  // Warning is raised when the remaining resolution time drops below this share.
  const warningRemaining = Math.max(15, Math.round(resolutionMinutes * (warningPercent / 100)));
  return {
    started_at: created,
    response_due_at: responseDueAt,
    resolution_due_at: resolutionDueAt,
    warning_at: new Date(new Date(resolutionDueAt).getTime() - warningRemaining * 60_000).toISOString(),
    policy_response_minutes: responseMinutes,
    policy_resolution_minutes: resolutionMinutes
  };
}

/**
 * @returns {'ok'|'warning'|'breached'|'met'}
 */
export function slaState({ dueAt, metAt, now = Date.now(), warningAt = null }) {
  if (metAt) {
    return new Date(metAt) <= new Date(dueAt) ? 'met' : 'breached';
  }
  if (!dueAt) return 'ok';
  const t = new Date(now).getTime();
  if (t > new Date(dueAt).getTime()) return 'breached';
  if (warningAt && t >= new Date(warningAt).getTime()) return 'warning';
  return 'ok';
}

/** Human summary of the most urgent SLA clock on a ticket. */
export function slaSummary(ticket, now = Date.now()) {
  if (!ticket?.sla) return null;
  const sla = ticket.sla;
  if (['RESOLVED', 'CLOSED', 'CANCELLED'].includes(ticket.status)) {
    return {
      state: 'met',
      label: 'Resolution',
      detail: sla.resolved_at
        ? `Resolved ${new Date(sla.resolved_at) <= new Date(sla.resolution_due_at) ? 'within' : 'outside'} target`
        : 'Completed',
      dueAt: sla.resolution_due_at
    };
  }
  const responseMet = Boolean(sla.responded_at);
  if (!responseMet) {
    const state = slaState({ dueAt: sla.response_due_at, now });
    const rel = relativeMinutes(sla.response_due_at, now);
    return {
      state,
      label: 'First response',
      detail: state === 'breached' ? `Breached ${rel}` : `${rel} remaining`,
      dueAt: sla.response_due_at
    };
  }
  const state = slaState({ dueAt: sla.resolution_due_at, now, warningAt: sla.warning_at });
  const rel = relativeMinutes(sla.resolution_due_at, now);
  return {
    state,
    label: 'Resolution',
    detail: state === 'breached' ? `Breached ${rel}` : `${rel} remaining`,
    dueAt: sla.resolution_due_at
  };
}

function relativeMinutes(dueAt, now) {
  const diff = Math.abs(new Date(dueAt).getTime() - now) / 60_000;
  if (diff < 60) return `${Math.max(1, Math.round(diff))} min`;
  if (diff < 1440) return `${Math.round(diff / 60)} hr`;
  return `${Math.round(diff / 1440)} days`;
}

/** Validation used by both the demo adapter and the docs. */
export function validateCalendar(calendar) {
  const errors = [];
  if (!calendar || typeof calendar !== 'object') return ['Calendar must be an object'];
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: calendar.timezone || 'UTC' });
  } catch {
    errors.push('Invalid IANA timezone');
  }
  const hours = calendar.working_hours || {};
  for (const [day, window] of Object.entries(hours)) {
    if (!window) continue;
    if (!/^\d{2}:\d{2}$/.test(window.start) || !/^\d{2}:\d{2}$/.test(window.end)) {
      errors.push(`${day}: times must use HH:MM`);
    } else if (window.end <= window.start) {
      errors.push(`${day}: end time must be after start time`);
    }
  }
  return errors;
}
