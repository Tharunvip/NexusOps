/**
 * Departments group people, teams and reporting scope.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { escapeHtml, pageHeader, emptyState, errorState, userCell, toast, openModal, confirmDialog, formError } from '../components/ui.js';
import { formValues, setBusy } from '../lib/dom.js';

export async function renderAdminDepartments({ outlet }) {
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:240px;height:22px"></div><div class="skeleton skeleton-card" style="height:400px;margin-top:22px"></div></div>`;
  let departments;
  let members = [];
  try {
    [departments, members] = await Promise.all([
      api.listDepartments(),
      api.listMembers({ pageSize: 100 }).catch(() => ({ items: [] }))
    ]);
    members = members.items || [];
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Administration', title: 'Departments' })}${errorState(error, { retry: 'retry-departments' })}</div>`;
    outlet.querySelector('[data-action="retry-departments"]')?.addEventListener('click', () => renderAdminDepartments({ outlet }));
    return;
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Administration',
        title: 'Departments',
        subtitle: 'Departments define reporting scope for department managers and route related tickets together.',
        actions: `<button class="btn btn-primary" type="button" data-action="new-department">${icon('plus', { size: 15 })} Add department</button>`
      })}

      <div class="grid grid-3">
        ${departments.length ? departments.map((department) => `
          <article class="card">
            <div class="card-body">
              <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
                <div class="org-cell">
                  <span class="org-logo">${escapeHtml(initialsOf(department.name))}</span>
                  <div><p class="cell-title">${escapeHtml(department.name)}</p><p class="cell-sub">${escapeHtml(department.description || 'No description')}</p></div>
                </div>
                <div class="dropdown" data-dropdown="dept-${escapeHtml(department.id)}">
                  <button class="icon-btn" type="button" data-action="dept-menu" aria-label="Department actions">${icon('more-horizontal', { size: 16 })}</button>
                  <div class="dropdown-menu">
                    <button class="dropdown-item" type="button" data-edit="${escapeHtml(department.id)}">${icon('edit', { size: 14 })} Edit department</button>
                    <button class="dropdown-item danger" type="button" data-delete="${escapeHtml(department.id)}">${icon('trash', { size: 14 })} Delete department</button>
                  </div>
                </div>
              </div>
              <div class="dept-stats">
                <div><span class="dept-stat-value">${department.members || 0}</span><span class="dept-stat-label">Members</span></div>
                <div><span class="dept-stat-value">${department.teams || 0}</span><span class="dept-stat-label">Teams</span></div>
                <div><span class="dept-stat-value">${department.open_tickets || 0}</span><span class="dept-stat-label">Open tickets</span></div>
              </div>
              <div class="info-row" style="border-top:1px solid var(--border);margin-top:3px;padding-top:10px">
                <span class="info-label">Manager</span>
                <span class="info-value">${department.manager ? userCell(department.manager) : '<span class="text-subtle">Not assigned</span>'}</span>
              </div>
            </div>
          </article>`).join('') : `<div class="card" style="grid-column:1/-1">${emptyState({ iconName: 'building', title: 'No departments yet', description: 'Create departments to group people and reporting scope.', action: '<button class="btn btn-primary" type="button" data-action="new-department">Add the first department</button>' })}</div>`}
      </div>
    </div>`;

  outlet.querySelectorAll('[data-action="new-department"]').forEach((button) => button.addEventListener('click', () => departmentModal()));
  outlet.querySelectorAll('[data-action="dept-menu"]').forEach((button) => button.addEventListener('click', () => {
    const dropdown = button.closest('.dropdown');
    dropdown.classList.toggle('open');
    button.setAttribute('aria-expanded', String(dropdown.classList.contains('open')));
  }));
  outlet.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => departmentModal(departments.find((department) => department.id === button.dataset.edit))));
  outlet.querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', async () => {
    const department = departments.find((row) => row.id === button.dataset.delete);
    const confirmed = await confirmDialog({
      title: 'Delete department?',
      message: `${department?.name} can only be deleted when it has no members or teams.`,
      confirmLabel: 'Delete department',
      onConfirm: async () => { await api.deleteDepartment(department.id); }
    });
    if (confirmed) { toast('Department deleted.'); renderAdminDepartments({ outlet }); }
  }));

  function departmentModal(department = null) {
    const isEdit = Boolean(department?.id);
    openModal({
      title: isEdit ? 'Edit department' : 'Add department',
      description: 'Department managers can see tickets raised by members of their department.',
      body: `
        <form id="department-form">
          <div class="field"><label class="field-label" for="dept-name">Name <span class="required">*</span></label><input class="input" id="dept-name" name="name" value="${escapeHtml(department?.name || '')}" data-autofocus></div>
          <div class="field"><label class="field-label" for="dept-description">Description</label><textarea class="textarea" id="dept-description" name="description" rows="2">${escapeHtml(department?.description || '')}</textarea></div>
          <div class="field"><label class="field-label" for="dept-manager">Department manager</label>
            <select class="select" id="dept-manager" name="manager_user_id"><option value="">Not assigned</option>${members.map((member) => `<option value="${escapeHtml(member.user_id)}" ${department?.manager_user_id === member.user_id ? 'selected' : ''}>${escapeHtml(member.full_name)} (${escapeHtml(member.role_name || 'Member')})</option>`).join('')}</select>
          </div>
          <div id="department-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="department-form" type="submit">Save department</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#department-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(event.target);
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Saving…');
          try {
            await api.saveDepartment({ ...values, id: department?.id });
            close(); toast(isEdit ? 'Department updated.' : 'Department created.');
            renderAdminDepartments({ outlet });
          } catch (error) { setBusy(button, false); node.querySelector('#department-error').innerHTML = formError(error); }
        });
      }
    });
  }
}

function initialsOf(name) {
  return String(name || '?').split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
}
