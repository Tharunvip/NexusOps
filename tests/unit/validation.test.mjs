import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EMAIL_RE,
  SLUG_RE,
  UUID_RE,
  isEmail,
  passwordStrength,
  safeUrl,
  slugify,
  validate
} from '../../js/lib/validation.js';

globalThis.window = {
  location: { origin: 'https://app.nexusops.example' },
  NEXUSOPS_CONFIG: { mode: 'demo' }
};

test('email validation accepts normal addresses and rejects junk', () => {
  assert.equal(isEmail('maya.thompson@abctech.com'), true);
  assert.equal(isEmail('  ops@sub.example.co  '), true);
  for (const value of ['', 'not-an-email', 'a@b', 'a@b.', 'a b@c.com', null]) {
    assert.equal(isEmail(value), false, `${value} should be invalid`);
    assert.equal(EMAIL_RE.test(String(value || '')), false);
  }
});

test('slugify produces URL-safe workspace slugs', () => {
  assert.equal(slugify('ABC Technologies Ltd.'), 'abc-technologies-ltd');
  assert.equal(slugify('Café & Co'), 'cafe-co');
  assert.equal(slugify('---'), '');
  assert.ok(SLUG_RE.test(slugify('Northwind Logistics')));
  assert.equal(slugify('x'.repeat(80)).length, 48);
});

test('uuid validation requires a versioned UUID', () => {
  assert.ok(UUID_RE.test('8f14e45f-ceea-467a-9c1a-2b3c4d5e6f70'));
  assert.equal(UUID_RE.test('not-a-uuid'), false);
  assert.equal(UUID_RE.test('8f14e45f-ceea-067a-0c1a-2b3c4d5e6f70'), false);
});

test('validate returns the first error per field', () => {
  const errors = validate(
    { email: 'bad', password: 'short', name: '' },
    {
      name: [(value) => (value ? null : 'Name is required.')],
      email: [(value) => (value.includes('@') ? null : 'Email is invalid.')],
      password: [
        (value) => (value.length >= 8 ? null : 'Too short.'),
        () => 'Never reached.'
      ]
    }
  );
  assert.deepEqual(errors, {
    name: 'Name is required.',
    email: 'Email is invalid.',
    password: 'Too short.'
  });
});

test('passwordStrength scores length and character diversity', () => {
  assert.equal(passwordStrength('abc').label, 'Very weak');
  assert.ok(passwordStrength('NexusOps#2026').score >= 4);
  assert.equal(passwordStrength('NexusOps#2026').tone, 'success');
});

test('safeUrl only allows http, https and mailto', () => {
  assert.equal(safeUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(safeUrl('/tickets'), 'https://app.nexusops.example/tickets');
  assert.equal(safeUrl('mailto:it@example.com'), 'mailto:it@example.com');
  assert.equal(safeUrl('javascript:alert(1)'), '#');
  assert.equal(safeUrl('data:text/html,<script>alert(1)</script>'), '#');
});
