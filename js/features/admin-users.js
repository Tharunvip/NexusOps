/**
 * Organisation user administration: invitations, roles, departments and
 * membership status.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { navigate } from '../lib/router.js';
import { can } from '../lib/store.js';
import { P } from '../permissions/permissions.js';
import {
  escapeHtml, userCell, pageHeader, emptyTable, pagination, errorState, toast,
  openModal, formError
} from '../components/ui.js';
import { formatDate, formatDateTime, timeAgo, humanize, roleLabel } from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';

const STATUS_TONES = { ACTIVE: 'success', INVITED: 'warning', INACTIVE: 'neutral' };
const ASSIGNABLE_ROLES = ['ORGANISATION_ADMIN', 'IT_MANAGER', 'DEPARTMENT_MANAGER', 'TEAM_LEADER', 'SUPPORT_AGENT', 'EMPLOYEE'];

export async function renderAdminUsers({ outlet, query = {} }) {
  const filters = {
    q: query.q || '',
    status: query.status || 'ALL',
    role: query.role || 'ALL',
    departmentId: query.department || '',
    page: Number(query.page) || 1
  };
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:240px;height:22px"></div><div class="skeleton skeleton-card" style="height:480px;margin-top:22px"></div></div>`;

  let result;
  try {
    result = await api.listMembers({ ...filters, pageSize: 15 });
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Administration', title: 'Users' })}${errorState(error, { retry: 'retry-users' })}</div>`;
    outlet.querySelector('[data-action="retry-users"]')?.addEventListener('click', () => renderAdminUsers({ outlet, query }));
    return;
  }

  const counts = result.counts || {};
  const canManageRoles = can(P.ROLE_MANAGE);

  function apply(patch = {}) {
    const next = { ...filters, ...patch };
    const params = {};
    if (next.q) params.q = next.q;
    if (next.status !== 'ALL') params.status = next.status;
    if (next.role !== 'ALL') params.role = next.role;
    if (next.departmentId) params.department = next.departmentId;
    if (next.page > 1) params.page = next.page;
    navigate('/admin/users', { query: params });
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Administration',
        title: 'Users',
        subtitle: `${counts.active || 0} active members · ${counts.invited || 0} invited · ${counts.seats || 0} plan seats`,
        actions: `<button class="btn btn-primary" type="button" data-action="invite">${icon('user-plus', { size: 15 })} Invite user</button>`
      })}

      <div class="stat-grid" style="margin-bottom:16px">
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Members</span><span class="stat-icon brand">${icon('users', { size: 16 })}</span></div><div class="stat-value">${counts.total || 0}</div><div class="stat-meta">In this organisation</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Active</span><span class="stat-icon success">${icon('user-check', { size: 16 })}</span></div><div class="stat-value">${counts.active || 0}</div><div class="stat-meta">Can sign in</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Invited</span><span class="stat-icon warning">${icon('mail', { size: 16 })}</span></div><div class="stat-value">${counts.invited || 0}</div><div class="stat-meta">Awaiting acceptance</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Seats</span><span class="stat-icon info">${icon('credit-card', { size: 16 })}</span></div><div class="stat-value">${counts.seats || 0}</div><div class="stat-meta">Licensed seats on your plan</div></article>
      </div>

      <form class="filter-bar" id="user-filters">
        <div class="filter-search">${icon('search', { size: 15 })}<input class="input" type="search" name="q" value="${escapeHtml(filters.q)}" placeholder="Search name, email or department…" aria-label="Search users"></div>
        <select class="select filter-select" name="status" aria-label="Membership status">
          ${['ALL', 'ACTIVE', 'INVITED', 'INACTIVE'].map((status) => `<option value="${status}" ${filters.status === status ? 'selected' : ''}>${status === 'ALL' ? 'All statuses' : escapeHtml(humanize(status))}</option>`).join('')}
        </select>
        <select class="select filter-select" name="role" aria-label="Role">
          <option value="ALL">All roles</option>
          ${(result.roles || []).map((role) => `<option value="${escapeHtml(role.code)}" ${filters.role === role.code ? 'selected' : ''}>${escapeHtml(role.label || roleLabel(role.code))}</option>`).join('')}
        </select>
        <select class="select filter-select" name="department" aria-label="Department">
          <option value="">All departments</option>
          ${(result.departments || []).map((dept) => `<option value="${escapeHtml(dept.id)}" ${filters.departmentId === dept.id ? 'selected' : ''}>${escapeHtml(dept.name)}</option>`).join('')}
        </select>
        <button class="btn" type="submit">Apply</button>
        <button class="btn btn-ghost" type="reset" data-action="clear-filters">Clear</button>
      </form>

      <div class="card" style="margin-top:12px">
        <div class="table-wrap flush-top">
          <table class="table">
            <thead><tr><th>Person</th><th>Role</th><th>Department</th><th>Status</th><th class="num">Open tickets</th><th>Last sign-in</th><th class="nowrap"></th></tr></thead>
            <tbody>
              ${result.items.length ? result.items.map((member) => `
                <tr>
                  <td>${userCell(member.profile, member.email)}<span class="cell-sub">${escapeHtml(member.job_title || '')}</span></td>
                  <td><span class="badge badge-neutral">${escapeHtml(member.role_name || 'No role')}</span></td>
                  <td class="text-sm">${escapeHtml(member.department?.name || '—')}</td>
                  <td><span class="badge badge-${STATUS_TONES[member.status] || 'neutral'}">${escapeHtml(humanize(member.status))}</span></td>
                  <td class="num">${member.open_tickets || 0}</td>
                  <td class="text-xs text-subtle">${member.last_login_at ? escapeHtml(timeAgo(member.last_login_at)) : 'Never'}</td>
                  <td class="nowrap">
                    <button class="btn btn-sm btn-ghost" type="button" data-edit="${escapeHtml(member.membership_id)}" title="Edit membership">${icon('edit', { size: 14 })}</button>
                    ${member.status === 'INVITED' ? `<button class="btn btn-sm btn-ghost" type="button" data-resend="${escapeHtml(member.membership_id)}" title="Resend invitation">${icon('send', { size: 14 })}</button>` : ''}
                  </td>
                </tr>`).join('') : emptyTable(7, 'No users match these filters', 'Try clearing the search or choosing a different role.', '<button class="btn btn-primary" type="button" data-action="invite">Invite the first user</button>')}
            </tbody>
          </table>
        </div>
        <div class="card-body" style="padding:10px 14px;border-top:1px solid var(--border)">${pagination(result, 'user-page')}</div>
      </div>
    </div>`;

  outlet.querySelector('#user-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    const values = formValues(event.target);
    apply({ q: values.q.trim(), status: values.status, role: values.role, departmentId: values.department, page: 1 });
  });
  outlet.querySelector('[data-action="clear-filters"]').addEventListener('click', () => navigate('/admin/users'));
  outlet.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => apply({ page: Number(button.dataset.page) })));
  outlet.querySelectorAll('[data-action="invite"]').forEach((button) => button.addEventListener('click', () => inviteModal()));
  outlet.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => editModal(result.items.find((row) => row.membership_id === button.dataset.edit))));
  outlet.querySelectorAll('[data-resend]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try { await api.resendInvite(button.dataset.resend); toast('Invitation resent.'); }
    catch (error) { toast(error.message || 'Could not resend the invitation.', { type: 'error' }); button.disabled = false; }
  }));

  function inviteModal() {
    openModal({
      title: 'Invite a user',
      description: 'They receive a workspace invitation and the role you choose. Seats are checked against your plan.',
      size: 'wide',
      body: `
        <form id="invite-form">
          <div class="form-grid">
            <div class="field"><label class="field-label" for="invite-name">Full name <span class="required">*</span></label><input class="input" id="invite-name" name="full_name" data-autofocus></div>
            <div class="field"><label class="field-label" for="invite-email">Work email <span class="required">*</span></label><input class="input" id="invite-email" name="email" type="email" placeholder="name@company.com"></div>
            <div class="field"><label class="field-label" for="invite-role">Role</label><select class="select" id="invite-role" name="role_code">${ASSIGNABLE_ROLES.map((role) => `<option value="${role}" ${role === 'EMPLOYEE' ? 'selected' : ''}>${escapeHtml(roleLabel(role))}</option>`).join('')}</select>${canManageRoles ? '' : '<p class="field-hint">You can only invite employees.</p>'}</div>
            <div class="field"><label class="field-label" for="invite-department">Department</label><select class="select" id="invite-department" name="department_id"><option value="">No department</option>${(result.departments || []).map((dept) => `<option value="${escapeHtml(dept.id)}">${escapeHtml(dept.name)}</option>`).join('')}</select></div>
            <div class="field span-2"><label class="field-label" for="invite-title">Job title</label><input class="input" id="invite-title" name="job_title" placeholder="e.g. Finance Analyst"></div>
          </div>
          <div class="field" style="margin-top:10px"><label class="check"><input type="checkbox" name="send_invite" checked> <span>Send the invitation notification now</span></label></div>
          <div id="invite-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="invite-form" type="submit">Send invitation</button>',
      onMount: (node, close) => {
        if (!canManageRoles) node.querySelector('#invite-role').value = 'EMPLOYEE';
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#invite-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(event.target);
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Sending…');
          try {
            await api.inviteUser({ ...values, send_invite: event.target.elements.send_invite.checked });
            close(); toast('Invitation created.');
            apply({});
          } catch (error) { setBusy(button, false); node.querySelector('#invite-error').innerHTML = formError(error); }
        });
      }
    });
  }

  function editModal(member) {
    if (!member) return;
    openModal({
      title: 'Edit membership',
      description: `${member.full_name} · ${member.email}`,
      body: `
        <form id="member-form">
          <div class="form-grid">
            <div class="field">
              <label class="field-label" for="member-role">Role</label>
              <select class="select" id="member-role" name="role_code" ${canManageRoles ? '' : 'disabled'}>
                ${(result.roles || []).map((role) => `<option value="${escapeHtml(role.code)}" ${member.role_code === role.code ? 'selected' : ''}>${escapeHtml(role.label || roleLabel(role.code))}</option>`).join('')}
              </select>
              ${canManageRoles ? '' : '<p class="field-hint">Your role cannot change roles.</p>'}
            </div>
            <div class="field">
              <label class="field-label" for="member-status">Status</label>
              <select class="select" id="member-status" name="status">${['ACTIVE', 'INVITED', 'INACTIVE'].map((status) => `<option value="${status}" ${member.status === status ? 'selected' : ''}>${escapeHtml(humanize(status))}</option>`).join('')}</select>
            </div>
            <div class="field">
              <label class="field-label" for="member-department">Department</label>
              <select class="select" id="member-department" name="department_id"><option value="">No department</option>${(result.departments || []).map((dept) => `<option value="${escapeHtml(dept.id)}" ${member.department_id === dept.id ? 'selected' : ''}>${escapeHtml(dept.name)}</option>`).join('')}</select>
            </div>
            <div class="field">
              <label class="field-label" for="member-title">Job title</label>
              <input class="input" id="member-title" name="job_title" value="${escapeHtml(member.job_title || '')}">
            </div>
          </div>
          <div class="alert alert-info" style="margin-top:14px"><div><p class="alert-desc">Deactivating a member removes their team membership and releases their open tickets back to the team queue.</p></div></div>
          <div id="member-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="member-form" type="submit">Save changes</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#member-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(event.target);
          if (!canManageRoles) delete values.role_code;
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Saving…');
          try {
            await api.updateMember(member.membership_id, {
              role_code: values.role_code || undefined,
              status: values.status,
              department_id: values.department_id || null,
              job_title: values.job_title
            });
            close(); toast('Membership updated.'); apply({});
          } catch (error) { setBusy(button, false); node.querySelector('#member-error').innerHTML = formError(error); }
        });
      }
    });
  }
}
