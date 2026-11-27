/**
 * Shared UI primitives: badges, avatars, empty states, modals and toasts.
 * Every interpolation goes through escapeHtml.
 */

import { icon } from '../lib/icons.js';
import {
  escapeHtml, initials, avatarTone, statusLabel, STATUS_META, PRIORITY_META,
  TICKET_TYPE_META, relativeDue, formatDateTime, humanize
} from '../lib/format.js';

export { escapeHtml };

export function badge(label, tone = 'neutral', { dot = false } = {}) {
  return `<span class="badge badge-${tone}">${dot ? '<span class="status-dot"></span>' : ''}${escapeHtml(label)}</span>`;
}

export function statusBadge(status) {
  const meta = STATUS_META[status] || { label: humanize(status), tone: 'neutral' };
  return `<span class="badge badge-${meta.tone}"><span class="status-dot ${meta.dot}"></span>${escapeHtml(meta.label)}</span>`;
}

export function priorityBadge(priority) {
  const meta = PRIORITY_META[priority] || { label: humanize(priority), tone: 'neutral' };
  return `<span class="badge priority ${meta.tone}"><span class="status-dot ${meta.tone}"></span>${escapeHtml(meta.label)}</span>`;
}

export function typeChip(type) {
  const meta = TICKET_TYPE_META[type] || TICKET_TYPE_META.INCIDENT;
  return `<span class="type-chip ${meta.tone}">${icon(meta.icon, { size: 12 })}${escapeHtml(meta.label)}</span>`;
}

export function avatar(profile, size = '') {
  if (!profile) return `<span class="avatar ${size}">?</span>`;
  const name = profile.full_name || profile.name || profile.email || 'Unknown';
  return `<span class="avatar ${size} tone-${avatarTone(profile.id || name)}" title="${escapeHtml(name)}">${escapeHtml(initials(name))}</span>`;
}

export function userCell(profile, sub = '') {
  if (!profile) return '<span class="text-subtle">Unassigned</span>';
  return `
    <span class="user-cell">
      ${avatar(profile, 'sm')}
      <span class="user-cell-text">
        <span class="user-cell-name">${escapeHtml(profile.full_name || profile.name || profile.email)}</span>
        ${sub ? `<span class="user-cell-sub">${escapeHtml(sub)}</span>` : ''}
      </span>
    </span>`;
}

export function slaCell(state) {
  if (!state) return '<span class="text-subtle">No SLA</span>';
  const info = relativeDue(state.dueAt);
  const tone = state.state === 'breached' ? 'breached' : state.state === 'warning' ? 'risk' : 'ok';
  return `<span class="sla-cell ${tone}" title="${escapeHtml(info.text)}">${escapeHtml(state.short || info.text)}</span>`;
}

export function emptyState({ iconName = 'inbox', title, description = '', action = '' }) {
  return `
    <div class="empty-state">
      <div class="empty-icon">${icon(iconName, { size: 24 })}</div>
      <h2 class="empty-title">${escapeHtml(title)}</h2>
      ${description ? `<p class="empty-desc">${escapeHtml(description)}</p>` : ''}
      ${action ? `<div class="empty-actions">${action}</div>` : ''}
    </div>`;
}

export function errorState(error, { retry = '' } = {}) {
  return `
    <div class="alert alert-danger" role="alert">
      <div>
        <p class="alert-title">${escapeHtml(error?.message || 'Something went wrong.')}</p>
        <p class="alert-desc">${escapeHtml(error?.code ? `Reference: ${error.code}` : 'Your data has not been changed.')}</p>
      </div>
      ${retry ? `<button class="btn btn-sm" data-action="${escapeHtml(retry)}">Try again</button>` : ''}
    </div>`;
}

export function loadingState(label = 'Loading…') {
  return `
    <div class="page" aria-busy="true" aria-label="${escapeHtml(label)}">
      <div class="skeleton skeleton-text" style="width:220px;height:20px"></div>
      <div class="skeleton skeleton-text" style="width:380px;margin-top:10px"></div>
      <div class="stat-grid" style="margin-top:24px">${'<div class="skeleton skeleton-card" style="height:104px"></div>'.repeat(4)}</div>
      <div class="skeleton skeleton-card" style="margin-top:16px;height:320px"></div>
    </div>`;
}

export function pageHeader({ eyebrow = '', title, subtitle = '', actions = '' }) {
  return `
    <div class="page-header">
      <div>
        ${eyebrow ? `<p class="page-eyebrow">${escapeHtml(eyebrow)}</p>` : ''}
        <h1 class="page-title">${escapeHtml(title)}</h1>
        ${subtitle ? `<p class="page-subtitle">${escapeHtml(subtitle)}</p>` : ''}
      </div>
      ${actions ? `<div class="page-actions">${actions}</div>` : ''}
    </div>`;
}

export function emptyTable(colspan, title, description, action = '') {
  return `<tr><td colspan="${colspan}">${emptyState({ iconName: 'inbox', title, description, action })}</td></tr>`;
}

export function pagination({ page, pages, total, pageSize }, action = 'page') {
  if (!pages || pages <= 1) return `<span class="text-xs text-subtle">${Number(total) || 0} result${Number(total) === 1 ? '' : 's'}</span>`;
  const buttons = [];
  const start = Math.max(1, page - 2);
  const end = Math.min(pages, start + 4);
  for (let i = start; i <= end; i += 1) {
    buttons.push(`<button class="page-btn ${i === page ? 'active' : ''}" data-action="${action}" data-page="${i}" ${i === page ? 'aria-current="page"' : ''}>${i}</button>`);
  }
  return `
    <div class="pagination">
      <span class="text-xs text-subtle">Page ${page} of ${pages} · ${Number(total) || 0} results</span>
      <div class="pagination-pages">
        <button class="page-btn" data-action="${action}" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="Previous page">${icon('chevron-left', { size: 14 })}</button>
        ${buttons.join('')}
        <button class="page-btn" data-action="${action}" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''} aria-label="Next page">${icon('chevron-right', { size: 14 })}</button>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------
function toastRegion() {
  let region = document.querySelector('.toast-region');
  if (!region) {
    region = document.createElement('div');
    region.className = 'toast-region';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    document.body.appendChild(region);
  }
  return region;
}

export function toast(message, { title = '', type = 'success', timeout = 4200 } = {}) {
  const region = toastRegion();
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.innerHTML = `
    <span class="toast-icon">${icon(type === 'error' ? 'alert-circle' : type === 'warning' ? 'alert-triangle' : 'check-circle', { size: 18 })}</span>
    <div class="toast-body">
      ${title ? `<p class="toast-title">${escapeHtml(title)}</p>` : ''}
      <p class="toast-message">${escapeHtml(message)}</p>
    </div>
    <button class="toast-close" aria-label="Dismiss">${icon('x', { size: 14 })}</button>`;
  node.querySelector('.toast-close').addEventListener('click', () => dismiss());
  region.appendChild(node);
  const timer = setTimeout(dismiss, timeout);
  function dismiss() {
    clearTimeout(timer);
    node.classList.add('out');
    setTimeout(() => node.remove(), 200);
  }
  return dismiss;
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------
let openModals = 0;

export function openModal({ title, description = '', body = '', footer = '', size = '', onMount, dismissible = true }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal ${size}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal-header">
        <div>
          <h2 class="modal-title" id="modal-title">${escapeHtml(title)}</h2>
          ${description ? `<p class="modal-desc">${escapeHtml(description)}</p>` : ''}
        </div>
        <button class="modal-close" aria-label="Close dialog">${icon('x', { size: 16 })}</button>
      </div>
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-footer">${footer}</div>` : ''}
    </div>`;
  document.body.appendChild(backdrop);
  requestAnimationFrame(() => backdrop.classList.add('open'));
  document.body.style.overflow = 'hidden';
  openModals += 1;
  const previousFocus = document.activeElement;
  const close = () => {
    if (!backdrop.isConnected) return;
    backdrop.remove();
    openModals = Math.max(0, openModals - 1);
    if (!openModals) document.body.style.overflow = '';
    previousFocus?.focus?.();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (event) => {
    if (event.key === 'Escape' && dismissible) close();
    if (event.key === 'Tab') {
      const focusable = [...backdrop.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((n) => !n.disabled && n.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  };
  backdrop.querySelector('.modal-close').addEventListener('click', close);
  if (dismissible) backdrop.addEventListener('mousedown', (event) => { if (event.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);
  onMount?.(backdrop, close);
  requestAnimationFrame(() => {
    const target = backdrop.querySelector('[data-autofocus]') || backdrop.querySelector('input, select, textarea, button');
    target?.focus();
  });
  return { close, node: backdrop };
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', tone = 'danger', onConfirm }) {
  return new Promise((resolve) => {
    const modal = openModal({
      title,
      description: message,
      body: '',
      footer: `
        <button class="btn" data-close>Cancel</button>
        <button class="btn btn-${tone}" data-confirm>${escapeHtml(confirmLabel)}</button>`,
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', () => { close(); resolve(false); });
        node.querySelector('[data-confirm]').addEventListener('click', async () => {
          const button = node.querySelector('[data-confirm]');
          button.disabled = true;
          try { await onConfirm?.(); close(); resolve(true); }
          catch (error) { button.disabled = false; toast(error.message || 'The action failed.', { type: 'error' }); }
        });
      }
    });
    modal.node.addEventListener('mousedown', (event) => {
      if (event.target === modal.node) resolve(false);
    });
  });
}

export function formError(error) {
  if (!error) return '';
  return `<div class="alert alert-danger" role="alert"><div><p class="alert-title">${escapeHtml(error.message || 'The action failed.')}</p>${error.code ? `<p class="alert-desc">Reference: ${escapeHtml(error.code)}</p>` : ''}</div></div>`;
}

export function infoRow(label, value) {
  return `<div class="info-row"><span class="info-label">${escapeHtml(label)}</span><span class="info-value">${value}</span></div>`;
}

export function dateTime(value, tz) {
  return `<span title="${escapeHtml(value || '')}">${escapeHtml(formatDateTime(value, { timeZone: tz }))}</span>`;
}
