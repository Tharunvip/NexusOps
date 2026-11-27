import { CONFIG, DEMO_PASSWORD, IS_DEMO } from '../config/env.js';
import { initBackend } from '../data/backend.js';
import { DEMO_ACCOUNTS } from '../data/demo-seed.js';
import { api } from '../services/api.js';
import { formValues, setBusy, showErrors } from '../lib/dom.js';
import { escapeHtml, avatar } from '../components/ui.js';
import { loadSession } from '../services/session.js';
import { configErrors } from '../config/env.js';

const form = document.querySelector('#login-form');
const alertBox = document.querySelector('#auth-alert');
const submit = document.querySelector('#submit');

function showAlert(message, type = 'danger') {
  alertBox.innerHTML = message ? `<div class="alert alert-${type}" role="alert"><div><p class="alert-title">${escapeHtml(message)}</p></div></div>` : '';
}

function go() {
  const target = sessionStorage.getItem('nexusops.redirect') || 'app.html#/dashboard';
  sessionStorage.removeItem('nexusops.redirect');
  window.location.href = target;
}

document.querySelector('#toggle-password').addEventListener('click', (event) => {
  const input = document.querySelector('#password');
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  event.currentTarget.textContent = showing ? 'Show' : 'Hide';
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  showAlert('');
  const values = formValues(form);
  const errors = {};
  if (!values.email) errors.email = 'Enter your work email.';
  if (!values.password) errors.password = 'Enter your password.';
  showErrors(form, errors);
  if (Object.keys(errors).length) return;
  setBusy(submit, true, 'Signing in…');
  try {
    await initBackend();
    await api.signIn({ email: values.email, password: values.password });
    await loadSession();
    go();
  } catch (error) {
    setBusy(submit, false);
    showAlert(error.message || 'Sign-in failed.');
    if (error.code === 'INVALID_CREDENTIALS') document.querySelector('#password').select();
  }
});

// Demo account picker. Only shown when the local demo backend is active.
const grid = document.querySelector('#demo-account-grid');
const demoWrap = document.querySelector('#demo-accounts');
if (!IS_DEMO) {
  demoWrap.remove();
} else {
  grid.innerHTML = DEMO_ACCOUNTS.map((account, index) => `
    <button class="demo-account" type="button" data-index="${index}">
      ${avatar({ id: account.email, full_name: account.name }, 'sm')}
      <span style="min-width:0;text-align:left">
        <span style="display:block;font-weight:600;font-size:12px;color:var(--text-primary)">${escapeHtml(account.role)}</span>
        <span style="display:block;font-size:11px;color:var(--text-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(account.email)}</span>
      </span>
    </button>`).join('');
  grid.addEventListener('click', (event) => {
    const button = event.target.closest('[data-index]');
    if (!button) return;
    const account = DEMO_ACCOUNTS[Number(button.dataset.index)];
    document.querySelector('#email').value = account.email;
    document.querySelector('#password').value = DEMO_PASSWORD;
    showAlert(`Selected ${account.role}. Press “Sign in” to continue.`, 'info');
  });
}

const errors = configErrors();
if (errors.length) showAlert(errors.join(' '), 'danger');
else if (IS_DEMO) showAlert('Demo mode: use a seeded account below or type any listed email with the shared demo password.', 'info');

initBackend().then(async () => {
  const session = await api.getSession().catch(() => null);
  if (session) {
    const redirect = sessionStorage.getItem('nexusops.redirect') || 'app.html#/dashboard';
    sessionStorage.removeItem('nexusops.redirect');
    window.location.href = redirect;
  }
}).catch((error) => showAlert(error.message || 'Could not initialise the application.'));
