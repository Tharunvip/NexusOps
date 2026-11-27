/**
 * Personal account settings: profile, notification delivery, workspace context
 * and the effective permissions of the active role.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { store, currentUser, currentOrg, getActiveRole, getRoleOptions } from '../lib/store.js';
import { PERMISSION_GROUPS } from '../permissions/permissions.js';
import { refreshBootstrap } from '../services/session.js';
import { escapeHtml, avatar, pageHeader, toast, formError } from '../components/ui.js';
import { formatDateTime, humanize, roleLabel, ROLE_META } from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';
import { navigate } from '../lib/router.js';
import { IS_DEMO } from '../config/env.js';

export async function renderSettings({ outlet }) {
  const user = currentUser();
  const org = currentOrg();
  const role = getActiveRole();
  const bootstrap = store.get('bootstrap');
  const roleMeta = ROLE_META[role] || { label: roleLabel(role), tone: 'neutral' };
  const activePermissions = new Set(bootstrap?.active_permissions || []);

  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:220px;height:22px"></div><div class="skeleton skeleton-card" style="height:380px;margin-top:22px"></div></div>`;

  let preferences;
  try {
    preferences = await api.getNotificationPreferences().catch(() => null);
  } catch { preferences = null; }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Account',
        title: 'Settings',
        subtitle: 'Manage your profile, notification preferences and the workspace you are signed in to.'
      })}

      <div class="dash-grid">
        <div class="col-8">
          <section class="card">
            <div class="card-header"><div><h2 class="card-title">Profile</h2><p class="card-subtitle">Visible to people you work with on tickets</p></div></div>
            <div class="card-body">
              <div class="profile-summary" style="margin-bottom:18px">
                ${avatar(user, 'lg')}
                <div>
                  <p style="font-weight:650;font-size:16px">${escapeHtml(user?.full_name || 'Account')}</p>
                  <p class="text-sm text-subtle">${escapeHtml(user?.email || '')}${user?.title ? ` · ${escapeHtml(user.title)}` : ''}</p>
                </div>
              </div>
              <form id="profile-form">
                <div class="form-grid">
                  <div class="field">
                    <label class="field-label" for="profile-name">Full name <span class="required">*</span></label>
                    <input class="input" id="profile-name" name="full_name" value="${escapeHtml(user?.full_name || '')}" data-autofocus>
                  </div>
                  <div class="field">
                    <label class="field-label" for="profile-title">Job title</label>
                    <input class="input" id="profile-title" name="title" value="${escapeHtml(user?.title || '')}" placeholder="e.g. Finance Analyst">
                  </div>
                  <div class="field">
                    <label class="field-label" for="profile-phone">Phone</label>
                    <input class="input" id="profile-phone" name="phone" value="${escapeHtml(user?.phone || '')}" placeholder="+44 20 7946 0000">
                  </div>
                  <div class="field">
                    <label class="field-label">Email</label>
                    <input class="input" value="${escapeHtml(user?.email || '')}" disabled>
                    <p class="field-hint">Email changes require an administrator.</p>
                  </div>
                </div>
                <div id="profile-error"></div>
                <button class="btn btn-primary" type="submit" style="margin-top:14px">Save profile</button>
              </form>
            </div>
          </section>

          ${preferences ? `
            <section class="card" style="margin-top:16px">
              <div class="card-header"><div><h2 class="card-title">Notification delivery</h2><p class="card-subtitle">Security notices cannot be disabled.</p></div></div>
              <div class="card-body">
                <form id="preferences-form">
                  ${toggle('in_app_enabled', 'In-app notifications', 'Bell menu and notification centre', preferences.in_app_enabled)}
                  ${toggle('email_enabled', 'Email notifications', 'Delivery to your work email', preferences.email_enabled)}
                  ${toggle('sla_alerts', 'SLA alerts', 'Warnings and breaches', preferences.sla_alerts)}
                  ${toggle('assignment_alerts', 'Assignment alerts', 'When work is assigned to you', preferences.assignment_alerts)}
                  ${toggle('approval_alerts', 'Approval alerts', 'Requests needing your decision', preferences.approval_alerts)}
                  <div class="field" style="margin-top:12px;max-width:280px">
                    <label class="field-label" for="digest_frequency">Digest frequency</label>
                    <select class="select" id="digest_frequency" name="digest_frequency">${['INSTANT', 'DAILY', 'WEEKLY', 'NEVER'].map((value) => `<option value="${value}" ${preferences.digest_frequency === value ? 'selected' : ''}>${escapeHtml(humanize(value))}</option>`).join('')}</select>
                  </div>
                  <button class="btn btn-primary" type="submit" style="margin-top:14px">Save preferences</button>
                </form>
              </div>
            </section>` : ''}

          <section class="card" style="margin-top:16px">
            <div class="card-header"><div><h2 class="card-title">Effective permissions</h2><p class="card-subtitle">Granted by your ${escapeHtml(roleMeta.label)} role in this workspace</p></div></div>
            <div class="card-body">
              ${PERMISSION_GROUPS.map((group) => {
                const granted = group.permissions.filter(([code]) => activePermissions.has(code));
                return `<div style="margin-bottom:14px">
                  <p class="form-section-title">${escapeHtml(group.label)}</p>
                  <div class="permission-chips">
                    ${granted.length ? granted.map(([, label]) => `<span class="permission-chip">${icon('check', { size: 11 })} ${escapeHtml(label)}</span>`).join('') : '<span class="text-xs text-subtle">No permissions in this group.</span>'}
                  </div>
                </div>`;
              }).join('')}
              <p class="text-xs text-subtle">The interface mirrors these permissions. The database enforces the same rules with row-level security and RPC checks.</p>
            </div>
          </section>
        </div>

        <aside class="col-4">
          <section class="card">
            <div class="card-header"><div><h2 class="card-title">Workspace</h2><p class="card-subtitle">Current session context</p></div></div>
            <div class="card-body" style="padding-top:4px">
              <div class="info-row"><span class="info-label">Organisation</span><span class="info-value">${escapeHtml(org?.name || 'NexusOps Platform')}</span></div>
              <div class="info-row"><span class="info-label">Role</span><span class="info-value"><span class="badge badge-${roleMeta.tone}">${escapeHtml(roleMeta.label)}</span></span></div>
              <div class="info-row"><span class="info-label">Timezone</span><span class="info-value">${escapeHtml(org?.timezone || 'UTC')}</span></div>
              <div class="info-row"><span class="info-label">Plan</span><span class="info-value">${escapeHtml(bootstrap?.plan?.name || '—')}</span></div>
              <div class="info-row"><span class="info-label">Last sign-in</span><span class="info-value">${escapeHtml(formatDateTime(bootstrap?.profile?.last_login_at))}</span></div>
              ${bootstrap?.support_access ? `<div class="alert alert-warning" style="margin-top:12px"><div><p class="alert-title">Support access session</p><p class="alert-desc">Read-only, time-limited and audited. Expires ${escapeHtml(formatDateTime(bootstrap.support_access.expires_at))}.</p></div></div>` : ''}
              <button class="btn btn-sm" type="button" data-action="switch" style="margin-top:12px;width:100%;justify-content:center">${icon('layers', { size: 14 })} Switch workspace</button>
            </div>
          </section>

          <section class="card" style="margin-top:12px">
            <div class="card-header"><div><h2 class="card-title">Your roles</h2><p class="card-subtitle">Across all workspaces</p></div></div>
            <div class="card-body" style="padding-top:4px">
              ${(getRoleOptions() || []).map((option) => `
                <div class="row-list-item" style="padding:8px 0">
                  <span class="row-list-main">
                    <span class="row-list-title">${escapeHtml(option.organisation_name || 'NexusOps Platform')}</span>
                    <span class="row-list-meta">${escapeHtml(option.label)}${option.support ? ' · support session' : ''}</span>
                  </span>
                  ${option.key === `${bootstrap?.active_role}:${bootstrap?.active_organisation_id || 'platform'}` ? '<span class="badge badge-success">Current</span>' : ''}
                </div>`).join('') || '<p class="text-sm text-subtle">No workspace roles.</p>'}
            </div>
          </section>

          <section class="card" style="margin-top:12px">
            <div class="card-header"><div><h2 class="card-title">Security</h2></div></div>
            <div class="card-body">
              <p class="text-sm" style="font-weight:600;margin-bottom:4px">Password & sessions</p>
              <p class="text-xs text-subtle" style="margin-bottom:12px">Use the password reset flow to rotate your credentials. Sessions are revoked when you sign out.</p>
              <a class="btn btn-sm" href="#/forgot-password" style="width:100%;justify-content:center">Request password reset</a>
              <button class="btn btn-sm" type="button" data-action="sign-out" style="width:100%;justify-content:center;margin-top:8px">${icon('logout', { size: 14 })} Sign out</button>
              ${IS_DEMO ? `<p class="text-xs text-subtle" style="margin-top:12px">Demo mode: data is stored in this browser. Reset it from the banner above the top bar.</p>` : ''}
            </div>
          </section>
        </aside>
      </div>
    </div>`;

  outlet.querySelector('#profile-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    const values = formValues(event.target);
    if (values.full_name.trim().length < 2) {
      outlet.querySelector('#profile-error').innerHTML = formError({ message: 'Enter your full name.' });
      return;
    }
    setBusy(button, true, 'Saving…');
    try {
      await api.updateProfile({ full_name: values.full_name.trim(), title: values.title.trim(), phone: values.phone.trim() });
      await refreshBootstrap();
      toast('Profile updated.');
      renderSettings({ outlet });
    } catch (error) {
      setBusy(button, false);
      outlet.querySelector('#profile-error').innerHTML = formError(error);
    }
  });

  outlet.querySelector('#preferences-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    try {
      await api.updateNotificationPreferences({
        in_app_enabled: form.elements.in_app_enabled.checked,
        email_enabled: form.elements.email_enabled.checked,
        sla_alerts: form.elements.sla_alerts.checked,
        assignment_alerts: form.elements.assignment_alerts.checked,
        approval_alerts: form.elements.approval_alerts.checked,
        digest_frequency: form.elements.digest_frequency.value
      });
      toast('Notification preferences saved.');
    } catch (error) { toast(error.message || 'Could not save preferences.', { type: 'error' }); }
  });

  outlet.querySelector('[data-action="switch"]').addEventListener('click', () => document.querySelector('[data-action="workspace-switcher"]')?.click());
  outlet.querySelector('[data-action="sign-out"]').addEventListener('click', async () => {
    try { await api.signOut(); } catch { /* best effort */ }
    store.reset();
    localStorage.removeItem('nexusops.workspace.role');
    navigate('/login', { replace: true });
  });
}

function toggle(name, label, description, checked) {
  return `<label class="pref-row">
    <span><span class="pref-label">${escapeHtml(label)}</span><span class="pref-desc">${escapeHtml(description)}</span></span>
    <input class="switch" type="checkbox" name="${escapeHtml(name)}" ${checked ? 'checked' : ''}>
  </label>`;
}
