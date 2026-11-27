/**
 * Ticket categories and the service request catalogue.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { escapeHtml, pageHeader, emptyTable, errorState, toast, openModal, confirmDialog, formError } from '../components/ui.js';
import { humanize, statusLabel } from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';

const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

export async function renderAdminCategories({ outlet }) {
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:240px;height:22px"></div><div class="skeleton skeleton-card" style="height:400px;margin-top:22px"></div></div>`;
  let data;
  let catalog;
  try {
    [data, catalog] = await Promise.all([api.listCategories(), api.getRequestCatalog().catch(() => null)]);
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Administration', title: 'Categories' })}${errorState(error, { retry: 'retry-categories' })}</div>`;
    outlet.querySelector('[data-action="retry-categories"]')?.addEventListener('click', () => renderAdminCategories({ outlet }));
    return;
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Administration',
        title: 'Categories',
        subtitle: 'Categories route tickets to a default team and SLA policy. They also drive service request forms.',
        actions: `<button class="btn btn-primary" type="button" data-action="new-category">${icon('plus', { size: 15 })} Add category</button>`
      })}

      <div class="card">
        <div class="table-wrap flush-top">
          <table class="table">
            <thead><tr><th>Category</th><th>Type</th><th>Default team</th><th>SLA policy</th><th>Default priority</th><th class="num">Open</th><th>State</th><th class="nowrap"></th></tr></thead>
            <tbody>
              ${data.categories.length ? data.categories.map((category) => `
                <tr>
                  <td><span class="cell-title">${escapeHtml(category.name)}</span><span class="cell-sub">${escapeHtml(category.description || 'No description')}</span></td>
                  <td><span class="badge badge-${category.kind === 'SERVICE_REQUEST' ? 'violet' : 'info'}">${escapeHtml(category.kind === 'SERVICE_REQUEST' ? 'Service request' : 'Incident')}</span></td>
                  <td class="text-sm">${escapeHtml(category.default_team?.name || '—')}</td>
                  <td class="text-sm">${category.sla_policy ? `${escapeHtml(category.sla_policy.name)} <span class="text-xs text-subtle">· ${category.sla_policy.response_minutes}m / ${category.sla_policy.resolution_minutes}m</span>` : '<span class="text-subtle">—</span>'}</td>
                  <td class="text-sm">${escapeHtml(humanize(category.default_priority))}</td>
                  <td class="num">${category.open_tickets || 0}</td>
                  <td><span class="badge badge-${category.active ? 'success' : 'neutral'}">${category.active ? 'Active' : 'Inactive'}</span></td>
                  <td class="nowrap">
                    <button class="btn btn-sm btn-ghost" type="button" data-edit="${escapeHtml(category.id)}" title="Edit category">${icon('edit', { size: 14 })}</button>
                    <button class="btn btn-sm btn-ghost" type="button" data-delete="${escapeHtml(category.id)}" title="Delete category">${icon('trash', { size: 14 })}</button>
                  </td>
                </tr>`).join('') : emptyTable(8, 'No categories yet', 'Create a category so tickets can be routed and reported.', '<button class="btn btn-primary" type="button" data-action="new-category">Add the first category</button>')}
            </tbody>
          </table>
        </div>
      </div>

      <section class="card" style="margin-top:16px">
        <div class="card-header">
          <div><h2 class="card-title">Service request catalogue</h2><p class="card-subtitle">Forms and approval chains shown to employees when they raise a request.</p></div>
          <span class="badge badge-neutral">${catalog?.catalog?.length || 0} items</span>
        </div>
        <div class="card-body" style="padding-top:0">
          ${catalog?.catalog?.length ? `<div class="table-wrap flush-top"><table class="table">
            <thead><tr><th>Catalogue item</th><th>Category</th><th>Fields</th><th>Approval chain</th><th>State</th></tr></thead>
            <tbody>${catalog.catalog.map((item) => {
              const category = catalog.categories.find((row) => row.id === item.category_id);
              return `<tr>
                <td><span class="cell-title">${escapeHtml(item.name)}</span><span class="cell-sub">${escapeHtml(item.description || '')}</span></td>
                <td class="text-sm">${escapeHtml(category?.name || '—')}</td>
                <td class="text-sm">${(item.form_fields || []).length} fields</td>
                <td class="text-sm">${(item.approval_chain || []).map((step) => escapeHtml(step.label || step.rule)).join(' → ') || 'No approval needed'}</td>
                <td><span class="badge badge-${item.active ? 'success' : 'neutral'}">${item.active ? 'Active' : 'Inactive'}</span></td>
              </tr>`;
            }).join('')}</tbody>
          </table></div>` : '<p class="text-sm text-subtle" style="padding:16px 0">No catalogue items configured.</p>'}
        </div>
      </section>
    </div>`;

  outlet.querySelectorAll('[data-action="new-category"]').forEach((button) => button.addEventListener('click', () => categoryModal()));
  outlet.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => categoryModal(data.categories.find((category) => category.id === button.dataset.edit))));
  outlet.querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', async () => {
    const category = data.categories.find((row) => row.id === button.dataset.delete);
    const confirmed = await confirmDialog({
      title: 'Delete category?',
      message: `${category?.name} can only be deleted when no open tickets use it. Consider deactivating it instead.`,
      confirmLabel: 'Delete category',
      onConfirm: async () => { await api.deleteCategory(category.id); }
    });
    if (confirmed) { toast('Category deleted.'); renderAdminCategories({ outlet }); }
  }));

  function categoryModal(category = null) {
    const isEdit = Boolean(category?.id);
    openModal({
      title: isEdit ? 'Edit category' : 'Add category',
      description: 'Default routing applies when a ticket is created without a specific assignee.',
      body: `
        <form id="category-form">
          <div class="field"><label class="field-label" for="category-name">Name <span class="required">*</span></label><input class="input" id="category-name" name="name" value="${escapeHtml(category?.name || '')}" data-autofocus></div>
          <div class="field"><label class="field-label" for="category-description">Description</label><textarea class="textarea" id="category-description" name="description" rows="2">${escapeHtml(category?.description || '')}</textarea></div>
          <div class="form-grid">
            <div class="field"><label class="field-label" for="category-kind">Type</label><select class="select" id="category-kind" name="kind">
              <option value="INCIDENT" ${category?.kind !== 'SERVICE_REQUEST' ? 'selected' : ''}>Incident</option>
              <option value="SERVICE_REQUEST" ${category?.kind === 'SERVICE_REQUEST' ? 'selected' : ''}>Service request</option>
            </select></div>
            <div class="field"><label class="field-label" for="category-priority">Default priority</label><select class="select" id="category-priority" name="default_priority">${PRIORITIES.map((priority) => `<option value="${priority}" ${category?.default_priority === priority ? 'selected' : ''}>${escapeHtml(humanize(priority))}</option>`).join('')}</select></div>
            <div class="field"><label class="field-label" for="category-team">Default team</label><select class="select" id="category-team" name="default_team_id"><option value="">No default team</option>${data.teams.map((team) => `<option value="${escapeHtml(team.id)}" ${category?.default_team_id === team.id ? 'selected' : ''}>${escapeHtml(team.name)}</option>`).join('')}</select></div>
            <div class="field"><label class="field-label" for="category-sla">SLA policy</label><select class="select" id="category-sla" name="sla_policy_id"><option value="">Use priority policy</option>${data.policies.map((policy) => `<option value="${escapeHtml(policy.id)}" ${category?.sla_policy_id === policy.id ? 'selected' : ''}>${escapeHtml(policy.name)} (${escapeHtml(statusLabel(policy.priority))})</option>`).join('')}</select></div>
          </div>
          <label class="check" style="margin-top:6px"><input type="checkbox" name="active" ${category?.active !== false ? 'checked' : ''}> <span>Category is active and selectable</span></label>
          <div id="category-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="category-form" type="submit">Save category</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#category-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const form = event.target;
          const values = formValues(form);
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Saving…');
          try {
            await api.saveCategory({ ...values, id: category?.id, active: form.elements.active.checked });
            close(); toast(isEdit ? 'Category updated.' : 'Category created.');
            renderAdminCategories({ outlet });
          } catch (error) { setBusy(button, false); node.querySelector('#category-error').innerHTML = formError(error); }
        });
      }
    });
  }
}
