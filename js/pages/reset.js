import { initBackend } from '../data/backend.js';
import { api } from '../services/api.js';
import { formValues, setBusy, showErrors } from '../lib/dom.js';
import { escapeHtml } from '../components/ui.js';

const form = document.querySelector('#reset-form');
const alertBox = document.querySelector('#auth-alert');
const submit = document.querySelector('#submit');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  alertBox.innerHTML = '';
  const values = formValues(form);
  const errors = {};
  if (String(values.password || '').length < 10) errors.password = 'Use at least 10 characters.';
  if (values.password !== values.confirm) errors.confirm = 'The passwords do not match.';
  showErrors(form, errors);
  if (Object.keys(errors).length) return;
  setBusy(submit, true, 'Updating…');
  try {
    await initBackend();
    await api.resetPassword({ password: values.password });
    alertBox.innerHTML = `<div class="alert alert-success"><div><p class="alert-title">Password updated</p><p class="alert-desc">You can now sign in with your new password.</p></div></div>`;
    setBusy(submit, false);
    setTimeout(() => { window.location.href = 'login.html'; }, 1400);
  } catch (error) {
    setBusy(submit, false);
    alertBox.innerHTML = `<div class="alert alert-danger"><div><p class="alert-title">${escapeHtml(error.message || 'The password could not be updated.')}</p></div></div>`;
  }
});
