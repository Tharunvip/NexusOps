import { initBackend } from '../data/backend.js';
import { api } from '../services/api.js';
import { formValues, setBusy, showErrors } from '../lib/dom.js';
import { escapeHtml } from '../components/ui.js';

const form = document.querySelector('#forgot-form');
const alertBox = document.querySelector('#auth-alert');
const successBox = document.querySelector('#success-box');
const submit = document.querySelector('#submit');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  alertBox.innerHTML = '';
  const values = formValues(form);
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(values.email || '')) {
    showErrors(form, { email: 'Enter a valid email address.' });
    return;
  }
  setBusy(submit, true, 'Sending…');
  try {
    await initBackend();
    const result = await api.requestPasswordReset(values.email);
    form.style.display = 'none';
    successBox.innerHTML = `
      <div class="alert alert-success" role="status"><div><p class="alert-title">Check your inbox</p>
      <p class="alert-desc">If an account exists for ${escapeHtml(values.email)}, a reset link is on its way.</p>
      ${result?.demo_hint ? `<p class="alert-desc" style="margin-top:8px">${escapeHtml(result.demo_hint)}</p>` : ''}</div></div>
      <a class="btn btn-block" href="login.html" style="margin-top:12px">Return to sign in</a>`;
  } catch (error) {
    alertBox.innerHTML = `<div class="alert alert-danger"><div><p class="alert-title">${escapeHtml(error.message || 'The request failed.')}</p></div></div>`;
    setBusy(submit, false);
  }
});
