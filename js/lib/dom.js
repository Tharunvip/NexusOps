/**
 * Minimal DOM helpers. All dynamic content is passed through escapeHtml at the
 * point of interpolation; these helpers intentionally do not sanitise HTML.
 */

export function qs(selector, root = document) {
  return root.querySelector(selector);
}

export function qsa(selector, root = document) {
  return Array.from(root.querySelectorAll(selector));
}

export function el(html) {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  return template.content.firstElementChild;
}

export function frag(html) {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  return template.content;
}

export function setHTML(target, html) {
  const node = typeof target === 'string' ? qs(target) : target;
  if (node) node.innerHTML = html;
  return node;
}

export function on(root, eventName, selector, handler) {
  const node = typeof root === 'string' ? qs(root) : root;
  if (!node) return () => {};
  const listener = (event) => {
    const target = event.target.closest(selector);
    if (target && node.contains(target)) handler(event, target);
  };
  node.addEventListener(eventName, listener);
  return () => node.removeEventListener(eventName, listener);
}

export function delegate(root, handlers) {
  const node = typeof root === 'string' ? qs(root) : root;
  if (!node) return () => {};
  const listeners = [];
  for (const [eventName, selector, handler] of handlers) {
    const listener = (event) => {
      const target = event.target.closest(selector);
      if (target && node.contains(target)) handler(event, target);
    };
    node.addEventListener(eventName, listener);
    listeners.push(() => node.removeEventListener(eventName, listener));
  }
  return () => listeners.forEach((off) => off());
}

/**
 * Serialise a form into a plain object.
 * - checkboxes with the same name become arrays
 * - unchecked checkboxes are omitted
 * - File inputs return FileList
 */
export function formValues(form) {
  const fd = new FormData(form);
  const out = {};
  for (const [key, value] of fd.entries()) {
    if (value instanceof File) {
      if (!value.name) continue;
      if (!out[key]) out[key] = [];
      out[key].push(value);
      continue;
    }
    if (key in out) {
      if (!Array.isArray(out[key])) out[key] = [out[key]];
      out[key].push(value);
    } else {
      out[key] = value;
    }
  }
  // Include unchecked booleans explicitly when a data-boolean attribute is set.
  for (const input of form.querySelectorAll('input[type="checkbox"][data-boolean]')) {
    if (!input.checked) out[input.name] = false;
    else if (!(input.name in out)) out[input.name] = true;
  }
  return out;
}

export function clearErrors(form) {
  if (!form) return;
  for (const field of form.querySelectorAll('.field.has-error')) field.classList.remove('has-error');
  for (const error of form.querySelectorAll('.field-error')) error.textContent = '';
}

export function showErrors(form, errors) {
  if (!form) return;
  clearErrors(form);
  let first = null;
  for (const [name, message] of Object.entries(errors || {})) {
    const input = form.querySelector(`[name="${CSS.escape(name)}"]`);
    const field = input?.closest('.field');
    if (!field) continue;
    field.classList.add('has-error');
    const errorEl = field.querySelector('.field-error');
    if (errorEl) errorEl.textContent = message;
    if (!first) first = input;
  }
  if (first) {
    first.focus({ preventScroll: true });
    first.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

export function setBusy(button, busy, label = 'Working…') {
  if (!button) return;
  if (busy) {
    button.dataset.originalHtml = button.innerHTML;
    button.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${label}</span>`;
    button.disabled = true;
    button.classList.add('is-loading');
  } else {
    if (button.dataset.originalHtml) button.innerHTML = button.dataset.originalHtml;
    button.disabled = false;
    button.classList.remove('is-loading');
  }
}

export function scrollToTop() {
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
}

export function focusFirst(root = document) {
  const target = root.querySelector('input:not([type="hidden"]), select, textarea, button');
  target?.focus();
}

export function isVisible(node) {
  return Boolean(node && (node.offsetWidth || node.offsetHeight || node.getClientRects().length));
}

export function closestData(node, key) {
  return node?.closest(`[data-${key}]`)?.dataset?.[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] || null;
}

export function positionDropdowns() {
  // Closes open dropdowns when clicking anywhere outside them.
  document.addEventListener('click', (event) => {
    for (const dropdown of document.querySelectorAll('.dropdown.open')) {
      if (!dropdown.contains(event.target)) dropdown.classList.remove('open');
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      for (const dropdown of document.querySelectorAll('.dropdown.open')) dropdown.classList.remove('open');
    }
  });
}
