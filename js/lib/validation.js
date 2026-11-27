/**
 * Small, dependency-free validation toolkit.
 * Server-side validation remains authoritative; these checks improve UX.
 */

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const validators = {
  required: (value, label = 'This field') => {
    const empty = value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && value.length === 0);
    return empty ? `${label} is required.` : null;
  },
  email: (value) => {
    if (!value) return 'Email address is required.';
    return EMAIL_RE.test(String(value).trim()) ? null : 'Enter a valid email address.';
  },
  minLength: (value, length, label = 'This field') => {
    if (value == null || String(value).trim() === '') return `${label} is required.`;
    return String(value).trim().length >= length ? null : `${label} must be at least ${length} characters.`;
  },
  maxLength: (value, length, label = 'This field') =>
    value != null && String(value).length > length ? `${label} must be ${length} characters or fewer.` : null,
  min: (value, min) => (Number(value) < Number(min) ? `Value must be at least ${min}.` : null),
  max: (value, max) => (Number(value) > Number(max) ? `Value must be at most ${max}.` : null),
  numeric: (value, label = 'Value') => {
    if (value === '' || value == null) return `${label} is required.`;
    return Number.isFinite(Number(value)) ? null : `${label} must be a number.`;
  },
  pattern: (value, re, message) => (re.test(String(value ?? '')) ? null : message),
  oneOf: (value, allowed, label = 'Value') => (allowed.includes(value) ? null : `Select a valid ${label.toLowerCase()}.`),
  date: (value, label = 'Date') => {
    if (!value) return `${label} is required.`;
    return Number.isNaN(new Date(value).getTime()) ? `Enter a valid ${label.toLowerCase()}.` : null;
  },
  futureDate: (value, label = 'Date') => {
    if (!value) return `${label} is required.`;
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return `Enter a valid ${label.toLowerCase()}.`;
    return d.getTime() < Date.now() - 60_000 ? `${label} cannot be in the past.` : null;
  },
  password: (value) => {
    if (!value) return 'Password is required.';
    if (String(value).length < 8) return 'Password must be at least 8 characters.';
    if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) return 'Password must include a letter and a number.';
    return null;
  },
  match: (value, other, label = 'Values') => (value === other ? null : `${label} do not match.`),
  slug: (value) => {
    if (!value) return 'Workspace URL is required.';
    return SLUG_RE.test(value) ? null : 'Use lowercase letters, numbers and single hyphens only.';
  }
};

/**
 * @param {Record<string, any>} values
 * @param {Record<string, Array<(value:any, values:Record<string,any>)=>string|null>>} schema
 * @returns {Record<string,string>}
 */
export function validate(values, schema) {
  const errors = {};
  for (const [field, rules] of Object.entries(schema)) {
    for (const rule of rules) {
      const message = rule(values[field], values);
      if (message) {
        errors[field] = message;
        break;
      }
    }
  }
  return errors;
}

export function isEmail(value) {
  return EMAIL_RE.test(String(value || '').trim());
}

export function slugify(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function passwordStrength(password) {
  const pw = String(password || '');
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 1;
  if (/\d/.test(pw)) score += 1;
  if (/[^A-Za-z0-9]/.test(pw)) score += 1;
  const labels = ['Very weak', 'Weak', 'Fair', 'Good', 'Strong', 'Very strong'];
  return {
    score,
    label: labels[Math.min(score, labels.length - 1)],
    tone: score <= 1 ? 'danger' : score === 2 ? 'warning' : score === 3 ? 'info' : 'success'
  };
}

/** Guard against unsafe URLs used in href attributes. */
export function safeUrl(value) {
  try {
    const url = new URL(String(value), window.location.origin);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : '#';
  } catch {
    return '#';
  }
}
