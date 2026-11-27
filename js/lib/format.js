/**
 * Formatting and display helpers shared across features.
 */

export const STATUS_META = {
  NEW: { label: 'New', tone: 'neutral', dot: 'neutral' },
  OPEN: { label: 'Open', tone: 'brand', dot: 'brand' },
  IN_PROGRESS: { label: 'In progress', tone: 'info', dot: 'info' },
  WAITING_FOR_EMPLOYEE: { label: 'Waiting for employee', tone: 'warning', dot: 'warning' },
  WAITING_FOR_THIRD_PARTY: { label: 'Waiting for third party', tone: 'warning', dot: 'warning' },
  ESCALATED: { label: 'Escalated', tone: 'danger', dot: 'danger' },
  RESOLVED: { label: 'Resolved', tone: 'success', dot: 'success' },
  CLOSED: { label: 'Closed', tone: 'neutral', dot: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral', dot: 'neutral' }
};

export const PRIORITY_META = {
  LOW: { label: 'Low', tone: 'low' },
  MEDIUM: { label: 'Medium', tone: 'medium' },
  HIGH: { label: 'High', tone: 'high' },
  CRITICAL: { label: 'Critical', tone: 'critical' }
};

export const ROLE_META = {
  PLATFORM_SUPER_ADMIN: { label: 'Platform Super Admin', short: 'Platform Admin', tone: 'violet' },
  ORGANISATION_ADMIN: { label: 'Organisation Admin', short: 'Org Admin', tone: 'brand' },
  IT_MANAGER: { label: 'IT Manager', short: 'IT Manager', tone: 'info' },
  DEPARTMENT_MANAGER: { label: 'Department Manager', short: 'Dept Manager', tone: 'warning' },
  TEAM_LEADER: { label: 'Support Team Leader', short: 'Team Leader', tone: 'violet' },
  SUPPORT_AGENT: { label: 'Support Agent', short: 'Agent', tone: 'success' },
  EMPLOYEE: { label: 'Employee', short: 'Employee', tone: 'neutral' }
};

export const TICKET_TYPE_META = {
  INCIDENT: { label: 'Incident', icon: 'alert-triangle', tone: 'incident' },
  SERVICE_REQUEST: { label: 'Service request', icon: 'clipboard', tone: 'request' }
};

const ONE_MINUTE = 60_000;
const ONE_HOUR = 60 * ONE_MINUTE;
const ONE_DAY = 24 * ONE_HOUR;

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDate(value, { timeZone, style = 'medium' } = {}) {
  const d = toDate(value);
  if (!d) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: style === 'long' ? 'long' : 'short',
      year: 'numeric',
      timeZone
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function formatDateTime(value, { timeZone } = {}) {
  const d = toDate(value);
  if (!d) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false, timeZone
    }).format(d);
  } catch {
    return d.toISOString().replace('T', ' ').slice(0, 16);
  }
}

export function formatTime(value, { timeZone } = {}) {
  const d = toDate(value);
  if (!d) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(d);
  } catch {
    return d.toISOString().slice(11, 16);
  }
}

export function formatDateInput(value) {
  const d = toDate(value);
  if (!d) return '';
  return d.toISOString().slice(0, 10);
}

export function formatDateTimeInput(value) {
  const d = toDate(value);
  if (!d) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function timeAgo(value, now = Date.now()) {
  const d = toDate(value);
  if (!d) return '—';
  const diff = now - d.getTime();
  const abs = Math.abs(diff);
  if (abs < ONE_MINUTE) return diff >= 0 ? 'just now' : 'in a moment';
  if (abs < ONE_HOUR) {
    const m = Math.round(abs / ONE_MINUTE);
    return diff >= 0 ? `${m}m ago` : `in ${m}m`;
  }
  if (abs < ONE_DAY) {
    const h = Math.round(abs / ONE_HOUR);
    return diff >= 0 ? `${h}h ago` : `in ${h}h`;
  }
  if (abs < 30 * ONE_DAY) {
    const days = Math.round(abs / ONE_DAY);
    return diff >= 0 ? `${days}d ago` : `in ${days}d`;
  }
  return formatDate(d);
}

export function durationWords(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  if (total < 60) return `${total} min`;
  const days = Math.floor(total / (60 * 24));
  const hours = Math.floor((total % (60 * 24)) / 60);
  const mins = total % 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (mins && !days) parts.push(`${mins}m`);
  return parts.join(' ') || '0 min';
}

export function relativeDue(value, now = Date.now()) {
  const d = toDate(value);
  if (!d) return { text: 'No target', state: 'none', ms: null };
  const ms = d.getTime() - now;
  const abs = Math.abs(ms);
  const text = abs < ONE_HOUR
    ? `${Math.max(1, Math.round(abs / ONE_MINUTE))} min`
    : abs < ONE_DAY
      ? `${Math.round(abs / ONE_HOUR)} hr`
      : `${Math.round(abs / ONE_DAY)} day${Math.round(abs / ONE_DAY) === 1 ? '' : 's'}`;
  return {
    text: ms >= 0 ? `Due in ${text}` : `Overdue by ${text}`,
    state: ms < 0 ? 'breached' : abs < 2 * ONE_HOUR ? 'risk' : 'ok',
    ms
  };
}

export function formatCurrency(value, currency = 'USD', { maximumFractionDigits = 0 } = {}) {
  const amount = Number(value) || 0;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits }).format(amount);
  } catch {
    return `$${amount.toFixed(maximumFractionDigits)}`;
  }
}

export function formatNumber(value) {
  return new Intl.NumberFormat('en-US').format(Number(value) || 0);
}

export function formatPercent(value, digits = 1) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${n.toFixed(digits).replace(/\.0$/, '')}%`;
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function initials(name) {
  const clean = String(name || '').trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function avatarTone(seed) {
  const s = String(seed || '');
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  return (hash % 6) + 1;
}

export function humanize(value) {
  return String(value || '')
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function titleCase(value) {
  return String(value || '').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function statusLabel(status) {
  return STATUS_META[status]?.label || humanize(status);
}

export function roleLabel(code) {
  return ROLE_META[code]?.label || humanize(code);
}

export function truncate(value, length = 100) {
  const s = String(value || '');
  return s.length > length ? `${s.slice(0, length - 1)}…` : s;
}

export function pluralize(count, singular, plural) {
  return Number(count) === 1 ? singular : (plural || `${singular}s`);
}

export function isoNow() {
  return new Date().toISOString();
}

export function addMinutes(date, minutes) {
  return new Date(new Date(date).getTime() + minutes * ONE_MINUTE);
}

export function addDays(date, days) {
  return new Date(new Date(date).getTime() + days * ONE_DAY);
}

export function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function isSameDay(a, b) {
  const d1 = toDate(a);
  const d2 = toDate(b);
  if (!d1 || !d2) return false;
  return d1.getFullYear() === d2.getFullYear() && d1.getMonth() === d2.getMonth() && d1.getDate() === d2.getDate();
}

export function secondsToClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return { h, m, text: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
}

export function csvEscape(value) {
  const s = String(value ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

export function toCsv(rows, columns) {
  const header = columns.map((c) => csvEscape(c.label)).join(',');
  const body = rows.map((row) => columns.map((c) => csvEscape(typeof c.value === 'function' ? c.value(row) : row[c.key])).join(',')).join('\r\n');
  return `${header}\r\n${body}`;
}

export function downloadFile(filename, content, type = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function uid(prefix = '') {
  const raw = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return prefix ? `${prefix}_${raw}` : raw;
}

export function debounce(fn, wait = 250) {
  let timer;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function safeJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

export function pick(obj, keys) {
  const out = {};
  for (const key of keys) if (obj && key in obj) out[key] = obj[key];
  return out;
}
