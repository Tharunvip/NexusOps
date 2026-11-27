import { initBackend } from '../data/backend.js';
import { api } from '../services/api.js';
import { formValues, setBusy, showErrors } from '../lib/dom.js';
import { escapeHtml } from '../components/ui.js';
import { loadSession } from '../services/session.js';

const form = document.querySelector('#register-form');
const alertBox = document.querySelector('#auth-alert');
const submit = document.querySelector('#submit');

const showAlert = (message, type = 'danger') => {
  alertBox.innerHTML = message ? `<div class="alert alert-${type}" role="alert"><div><p class="alert-title">${escapeHtml(message)}</p></div></div>` : '';
};

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  showAlert('');
  const values = formValues(form);
  const errors = {};
  if (!values.organisationName || values.organisationName.trim().length < 2) errors.organisationName = 'Enter your organisation name.';
  if (!values.fullName || values.fullName.trim().length < 2) errors.fullName = 'Enter your full name.';
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(values.email || '')) errors.email = 'Enter a valid work email address.';
  if (String(values.password || '').length < 10) errors.password = 'Use a password of at least 10 characters.';
  showErrors(form, errors);
  const termsError = document.querySelector('#terms-error');
  termsError.textContent = values.terms ? '' : 'Please acknowledge the approval step.';
  if (Object.keys(errors).length || !values.terms) return;

  setBusy(submit, true, 'Creating workspace…');
  try {
    await initBackend();
    const result = await api.signUp({
      organisationName: values.organisationName,
      fullName: values.fullName,
      email: values.email,
      password: values.password,
      timezone: values.timezone || 'Europe/London',
      industry: values.industry || ''
    });
    if (result?.pending_confirmation) {
      setBusy(submit, false);
      form.reset();
      showAlert(result.message || 'Check your email to confirm your account, then sign in.', 'success');
      return;
    }
    await loadSession();
    sessionStorage.setItem('nexusops.just-registered', '1');
    window.location.href = 'app.html#/dashboard';
  } catch (error) {
    setBusy(submit, false);
    showAlert(error.message || 'We could not create the workspace.');
  }
});

initBackend().then(async () => {
  const session = await api.getSession().catch(() => null);
  if (session) window.location.href = 'app.html#/dashboard';
}).catch((error) => showAlert(error.message || 'Could not initialise the application.'));
