/**
 * Notification centre and per-user delivery preferences.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { navigate } from '../lib/router.js';
import { refreshNotifications } from '../services/session.js';
import { escapeHtml, pageHeader, emptyState, errorState, pagination, toast } from '../components/ui.js';
import { formatDateTime, timeAgo, humanize } from '../lib/format.js';
import { formValues } from '../lib/dom.js';

const TYPE_ICONS = {
  TICKET_ASSIGNED: 'user-check', TICKET_REPLIED: 'message', TICKET_UPDATED: 'refresh',
  TICKET_RESOLVED: 'check-circle', TICKET_ESCALATED: 'arrow-up-right', SLA_APPROACHING: 'clock',
  SLA_BREACHED: 'alert-triangle', APPROVAL_REQUIRED: 'check-square', REQUEST_APPROVED: 'check-circle',
  REQUEST_REJECTED: 'x-circle', REQUEST_PENDING: 'clock', ASSET_ASSIGNED: 'box',
  SUPPORT_ACCESS_GRANTED: 'shield', SECURITY_EVENT: 'shield', ORG_REGISTRATION: 'building',
  ORG_APPROVED: 'check-circle', ORG_REJECTED: 'x-circle', WELCOME: 'sparkles',
  MEMBERSHIP_UPDATED: 'users', SUBSCRIPTION_UPDATED: 'credit-card', PLATFORM_HEALTH: 'activity'
};

export async function renderNotifications({ outlet, query = {} }) {
  const filters = { unread: query.unread === 'true', page: Number(query.page) || 1 };
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:240px;height:22px"></div><div class="skeleton skeleton-card" style="height:420px;margin-top:22px"></div></div>`;

  let result;
  let preferences;
  try {
    [result, preferences] = await Promise.all([
      api.listNotifications({ unread: filters.unread, page: filters.page, pageSize: 20 }),
      api.getNotificationPreferences().catch(() => null)
    ]);
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Account', title: 'Notifications' })}${errorState(error, { retry: 'retry-notifications' })}</div>`;
    outlet.querySelector('[data-action="retry-notifications"]')?.addEventListener('click', () => renderNotifications({ outlet, query }));
    return;
  }

  function apply(patch = {}) {
    const next = { ...filters, ...patch };
    const params = {};
    if (next.unread) params.unread = 'true';
    if (next.page > 1) params.page = next.page;
    navigate('/notifications', { query: params });
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Account',
        title: 'Notifications',
        subtitle: `${result.unread || 0} unread · ${result.groups?.today || 0} today · ${result.groups?.week || 0} in the last week`,
        actions: `<button class="btn" type="button" data-action="mark-all" ${result.unread ? '' : 'disabled'}>${icon('check', { size: 15 })} Mark all read</button>`
      })}

      <div class="dash-grid">
        <section class="card col-8">
          <div class="card-header" style="gap:10px;flex-wrap:wrap">
            <div><h2 class="card-title">Your activity</h2><p class="card-subtitle">Ticket updates, approvals and security events</p></div>
            <div class="segmented">
              <button class="tab ${filters.unread ? '' : 'active'}" type="button" data-filter="all">All</button>
              <button class="tab ${filters.unread ? 'active' : ''}" type="button" data-filter="unread">Unread ${result.unread ? `<span class="tab-count">${result.unread}</span>` : ''}</button>
            </div>
          </div>
          <div class="card-body" style="padding:0">
            ${result.items.length ? `<div class="notification-list">${result.items.map((notification) => `
              <article class="notification-row ${notification.read_at ? '' : 'unread'}" data-notification="${escapeHtml(notification.id)}">
                <span class="notification-type-icon">${icon(TYPE_ICONS[notification.event_type] || 'bell', { size: 16 })}</span>
                <div class="notification-main">
                  <div class="notification-head">
                    <span class="notification-title">${escapeHtml(notification.title)}</span>
                    ${notification.read_at ? '' : '<span class="status-dot brand" aria-label="Unread"></span>'}
                  </div>
                  <p class="notification-body">${escapeHtml(notification.body || '')}</p>
                  <div class="notification-meta">
                    <span title="${escapeHtml(formatDateTime(notification.created_at))}">${escapeHtml(timeAgo(notification.created_at))}</span>
                    ${notification.link ? `<button class="link-btn" type="button" data-open="${escapeHtml(notification.id)}">Open ${icon('arrow-right', { size: 12 })}</button>` : ''}
                    ${notification.read_at ? '' : `<button class="link-btn" type="button" data-read="${escapeHtml(notification.id)}">Mark read</button>`}
                    <button class="link-btn" type="button" data-dismiss="${escapeHtml(notification.id)}">Dismiss</button>
                  </div>
                </div>
              </article>`).join('')}</div>` : emptyState({
                  iconName: 'bell',
                  title: filters.unread ? 'No unread notifications' : 'Nothing here yet',
                  description: filters.unread ? 'You have read everything in your inbox.' : 'Updates about your tickets and requests will appear here.'
                })}
          </div>
          ${result.pages > 1 ? `<div class="card-body" style="padding:10px 14px;border-top:1px solid var(--border)">${pagination(result, 'notification-page')}</div>` : ''}
        </section>

        <aside class="col-4">
          ${preferences ? `
            <section class="card">
              <div class="card-header"><div><h2 class="card-title">Delivery preferences</h2><p class="card-subtitle">Applies to your account</p></div></div>
              <div class="card-body">
                <form id="notification-preferences">
                  ${prefToggle('in_app_enabled', 'In-app notifications', 'Show updates in the bell menu', preferences.in_app_enabled)}
                  ${prefToggle('email_enabled', 'Email notifications', 'Send a copy to your work email', preferences.email_enabled)}
                  ${prefToggle('sla_alerts', 'SLA alerts', 'Warnings and breaches on your tickets', preferences.sla_alerts)}
                  ${prefToggle('assignment_alerts', 'Assignment alerts', 'When a ticket is assigned to you', preferences.assignment_alerts)}
                  ${prefToggle('approval_alerts', 'Approval alerts', 'Requests needing your decision', preferences.approval_alerts)}
                  <div class="field" style="margin-top:12px">
                    <label class="field-label" for="digest">Digest frequency</label>
                    <select class="select" id="digest" name="digest_frequency">
                      ${['INSTANT', 'DAILY', 'WEEKLY', 'NEVER'].map((value) => `<option value="${value}" ${preferences.digest_frequency === value ? 'selected' : ''}>${escapeHtml(humanize(value))}</option>`).join('')}
                    </select>
                  </div>
                  <button class="btn btn-primary btn-sm" type="submit" style="margin-top:12px;width:100%;justify-content:center">Save preferences</button>
                </form>
              </div>
            </section>` : ''}
          <section class="card" style="margin-top:12px">
            <div class="card-body">
              <p class="text-sm" style="font-weight:600;margin-bottom:6px">Stay in control</p>
              <p class="text-xs text-subtle">Email delivery is queued by the backend and respects your preferences. Security notices cannot be disabled.</p>
              <a class="btn btn-sm" href="#/settings" style="margin-top:12px;width:100%;justify-content:center">${icon('settings', { size: 14 })} Account settings</a>
            </div>
          </section>
        </aside>
      </div>
    </div>`;

  outlet.querySelectorAll('[data-filter]').forEach((button) => button.addEventListener('click', () => apply({ unread: button.dataset.filter === 'unread', page: 1 })));
  outlet.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => apply({ page: Number(button.dataset.page) })));
  outlet.querySelector('[data-action="mark-all"]')?.addEventListener('click', async () => {
    try {
      await api.markAllNotificationsRead();
      await refreshNotifications();
      toast('All notifications marked as read.');
      apply({});
    } catch (error) { toast(error.message || 'Could not mark notifications as read.', { type: 'error' }); }
  });
  outlet.querySelectorAll('[data-read]').forEach((button) => button.addEventListener('click', async () => {
    try { await api.markNotificationRead(button.dataset.read); await refreshNotifications(); apply({}); }
    catch (error) { toast(error.message || 'Could not update the notification.', { type: 'error' }); }
  }));
  outlet.querySelectorAll('[data-dismiss]').forEach((button) => button.addEventListener('click', async () => {
    try { await api.dismissNotification(button.dataset.dismiss); await refreshNotifications(); apply({}); }
    catch (error) { toast(error.message || 'Could not dismiss the notification.', { type: 'error' }); }
  }));
  outlet.querySelectorAll('[data-open]').forEach((button) => button.addEventListener('click', async () => {
    const notification = result.items.find((row) => row.id === button.dataset.open);
    try { await api.markNotificationRead(notification.id); } catch { /* non-blocking */ }
    await refreshNotifications().catch(() => {});
    if (notification?.link) navigate(notification.link.replace(/^#/, ''));
  }));
  outlet.querySelector('#notification-preferences')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    const values = formValues(form);
    const patch = {
      in_app_enabled: form.elements.in_app_enabled.checked,
      email_enabled: form.elements.email_enabled.checked,
      sla_alerts: form.elements.sla_alerts.checked,
      assignment_alerts: form.elements.assignment_alerts.checked,
      approval_alerts: form.elements.approval_alerts.checked,
      digest_frequency: values.digest_frequency
    };
    try {
      await api.updateNotificationPreferences(patch);
      toast('Notification preferences saved.');
    } catch (error) { toast(error.message || 'Could not save preferences.', { type: 'error' }); }
  });
}

function prefToggle(name, label, description, checked) {
  return `<label class="pref-row">
    <span><span class="pref-label">${escapeHtml(label)}</span><span class="pref-desc">${escapeHtml(description)}</span></span>
    <input class="switch" type="checkbox" name="${escapeHtml(name)}" ${checked ? 'checked' : ''}>
  </label>`;
}
