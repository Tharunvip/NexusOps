/**
 * Asset register. Employees see the equipment assigned to them; asset managers
 * can maintain the register and retire kit.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { navigate } from '../lib/router.js';
import { currentOrg } from '../lib/store.js';
import {
  escapeHtml, userCell, pageHeader, emptyTable, pagination, errorState,
  toast, openModal, confirmDialog, formError
} from '../components/ui.js';
import { formatDate, formatDateInput, formatNumber, humanize } from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';

const TYPES = ['LAPTOP', 'MONITOR', 'PRINTER', 'NETWORK', 'SOFTWARE', 'MOBILE', 'PERIPHERAL', 'OTHER'];
const STATUSES = ['AVAILABLE', 'ASSIGNED', 'ACTIVE', 'REPAIR', 'RETIRED'];
const STATUS_TONES = { AVAILABLE: 'success', ASSIGNED: 'brand', ACTIVE: 'info', REPAIR: 'warning', RETIRED: 'neutral' };

function warrantyCell(date) {
  if (!date) return '<span class="text-subtle">—</span>';
  const days = Math.ceil((new Date(date).getTime() - Date.now()) / 86_400_000);
  if (Number.isNaN(days)) return escapeHtml(formatDate(date));
  if (days < 0) return `<span class="text-xs badge badge-danger">Expired</span>`;
  if (days <= 90) return `<span class="text-xs badge badge-warning">${days}d left</span>`;
  return `<span class="text-xs text-subtle">${escapeHtml(formatDate(date))}</span>`;
}

export async function renderAssets({ outlet, query = {} }) {
  const tz = currentOrg()?.timezone;
  const filters = {
    q: query.q || '',
    status: query.status || '',
    type: query.type || '',
    page: Number(query.page) || 1
  };

  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:240px;height:22px"></div><div class="skeleton skeleton-card" style="height:460px;margin-top:22px"></div></div>`;

  let result;
  try {
    result = await api.listAssets({ ...filters, pageSize: 15 });
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Service management', title: 'Assets' })}${errorState(error, { retry: 'retry-assets' })}</div>`;
    outlet.querySelector('[data-action="retry-assets"]')?.addEventListener('click', () => renderAssets({ outlet, query }));
    return;
  }

  const counts = result.counts || {};

  function apply(patch = {}) {
    const next = { ...filters, ...patch };
    const params = {};
    if (next.q) params.q = next.q;
    if (next.status) params.status = next.status;
    if (next.type) params.type = next.type;
    if (next.page > 1) params.page = next.page;
    navigate('/assets', { query: params });
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Service management',
        title: 'Assets',
        subtitle: result.can_manage
          ? `${formatNumber(result.total)} assets in the register. Assign, repair and retire equipment with a full audit trail.`
          : 'Equipment currently assigned to you and your tickets.',
        actions: result.can_manage ? `<button class="btn btn-primary" type="button" data-action="new-asset">${icon('plus', { size: 15 })} Add asset</button>` : ''
      })}

      <div class="stat-grid" style="margin-bottom:16px">
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Total assets</span><span class="stat-icon brand">${icon('box', { size: 16 })}</span></div><div class="stat-value">${formatNumber(counts.total)}</div><div class="stat-meta">In your scope</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Assigned</span><span class="stat-icon info">${icon('user-check', { size: 16 })}</span></div><div class="stat-value">${formatNumber(counts.assigned)}</div><div class="stat-meta">In use by people</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">In repair</span><span class="stat-icon warning">${icon('tool', { size: 16 })}</span></div><div class="stat-value">${formatNumber(counts.repair)}</div><div class="stat-meta">Awaiting return</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Warranty expiring</span><span class="stat-icon danger">${icon('shield', { size: 16 })}</span></div><div class="stat-value">${formatNumber(counts.warranty_expiring)}</div><div class="stat-meta">Within 90 days</div></article>
      </div>

      <form class="filter-bar" id="asset-filters">
        <div class="filter-search">
          ${icon('search', { size: 15 })}
          <input class="input" type="search" name="q" value="${escapeHtml(filters.q)}" placeholder="Search name, tag, serial or model…" aria-label="Search assets">
        </div>
        <select class="select filter-select" name="status" aria-label="Status">
          <option value="">All statuses</option>
          ${STATUSES.map((status) => `<option value="${status}" ${filters.status === status ? 'selected' : ''}>${escapeHtml(humanize(status))}</option>`).join('')}
        </select>
        <select class="select filter-select" name="type" aria-label="Asset type">
          <option value="">All types</option>
          ${TYPES.map((type) => `<option value="${type}" ${filters.type === type ? 'selected' : ''}>${escapeHtml(humanize(type))}</option>`).join('')}
        </select>
        <button class="btn" type="submit">Apply</button>
        <button class="btn btn-ghost" type="reset" data-action="clear-filters">Clear</button>
      </form>

      <div class="card" style="margin-top:12px">
        <div class="table-wrap flush-top">
          <table class="table">
            <thead><tr><th>Asset</th><th>Type</th><th>Assigned to</th><th>Department</th><th>Status</th><th>Warranty</th><th class="num">Open tickets</th><th class="nowrap"></th></tr></thead>
            <tbody>
              ${result.items.length ? result.items.map((asset) => `
                <tr>
                  <td>
                    <span class="cell-title">${escapeHtml(asset.name)}</span>
                    <span class="cell-sub mono">${escapeHtml(asset.asset_tag)} · ${escapeHtml(asset.serial_number || 'no serial')}</span>
                  </td>
                  <td class="text-sm">${escapeHtml(humanize(asset.type))}<span class="cell-sub">${escapeHtml(asset.model || '')}</span></td>
                  <td>${asset.assigned_user ? userCell(asset.assigned_user, asset.department?.name || '') : '<span class="text-subtle">Unassigned</span>'}</td>
                  <td class="text-sm">${escapeHtml(asset.department?.name || '—')}</td>
                  <td><span class="badge badge-${STATUS_TONES[asset.status] || 'neutral'}">${escapeHtml(humanize(asset.status))}</span></td>
                  <td>${warrantyCell(asset.warranty_until)}</td>
                  <td class="num">${asset.open_tickets || 0}</td>
                  <td class="nowrap">
                    ${result.can_manage ? `<button class="btn btn-ghost btn-sm" type="button" data-edit="${escapeHtml(asset.id)}" title="Edit asset">${icon('edit', { size: 14 })}</button>
                    ${asset.status !== 'RETIRED' ? `<button class="btn btn-ghost btn-sm" type="button" data-retire="${escapeHtml(asset.id)}" title="Retire asset">${icon('archive', { size: 14 })}</button>` : ''}` : ''}
                  </td>
                </tr>`).join('') : emptyTable(8, 'No assets found', filters.q ? 'Try a different search term.' : 'Assets will appear here once they are added to the register.', result.can_manage ? '<button class="btn btn-primary" type="button" data-action="new-asset">Add the first asset</button>' : '')}
            </tbody>
          </table>
        </div>
        <div class="card-body" style="padding:10px 14px;border-top:1px solid var(--border)">${pagination(result, 'asset-page')}</div>
      </div>
    </div>`;

  outlet.querySelector('#asset-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    const values = formValues(event.target);
    apply({ q: values.q.trim(), status: values.status, type: values.type, page: 1 });
  });
  outlet.querySelector('[data-action="clear-filters"]').addEventListener('click', () => navigate('/assets'));
  outlet.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => apply({ page: Number(button.dataset.page) })));
  outlet.querySelectorAll('[data-action="new-asset"]').forEach((button) => button.addEventListener('click', () => assetModal()));
  outlet.querySelectorAll('[data-edit]').forEach((button) => {
    button.addEventListener('click', () => assetModal(result.items.find((asset) => asset.id === button.dataset.edit)));
  });
  outlet.querySelectorAll('[data-retire]').forEach((button) => {
    button.addEventListener('click', async () => {
      const asset = result.items.find((row) => row.id === button.dataset.retire);
      const confirmed = await confirmDialog({
        title: 'Retire this asset?',
        message: `${asset?.asset_tag} will be marked retired and unassigned. Open tickets must be closed or unlinked first.`,
        confirmLabel: 'Retire asset',
        onConfirm: async () => { await api.retireAsset(asset.id); }
      });
      if (confirmed) { toast('Asset retired.'); apply({}); }
    });
  });

  async function assetModal(asset = null) {
    let members = [];
    let departments = [];
    try {
      [members, departments] = await Promise.all([
        api.listMembers({ pageSize: 100 }).catch(() => ({ items: [] })),
        api.listDepartments().catch(() => [])
      ]);
      members = members.items || [];
    } catch { /* optional lookups */ }
    const isEdit = Boolean(asset?.id);
    openModal({
      title: isEdit ? 'Edit asset' : 'Add asset',
      description: isEdit ? 'Changes are recorded against the asset in the audit log.' : 'Register equipment so it can be linked to tickets and people.',
      size: 'wide',
      body: `
        <form id="asset-form">
          <div class="form-grid">
            <div class="field span-2">
              <label class="field-label" for="asset-name">Asset name <span class="required">*</span></label>
              <input class="input" id="asset-name" name="name" value="${escapeHtml(asset?.name || '')}" data-autofocus placeholder="e.g. Lenovo ThinkPad X1 Carbon">
            </div>
            <div class="field">
              <label class="field-label" for="asset-tag">Asset tag <span class="required">*</span></label>
              <input class="input mono" id="asset-tag" name="asset_tag" value="${escapeHtml(asset?.asset_tag || '')}" placeholder="ABC-LT-014">
            </div>
            <div class="field">
              <label class="field-label" for="asset-serial">Serial number</label>
              <input class="input mono" id="asset-serial" name="serial_number" value="${escapeHtml(asset?.serial_number || '')}">
            </div>
            <div class="field">
              <label class="field-label" for="asset-type">Type</label>
              <select class="select" id="asset-type" name="type">${TYPES.map((type) => `<option value="${type}" ${asset?.type === type ? 'selected' : ''}>${escapeHtml(humanize(type))}</option>`).join('')}</select>
            </div>
            <div class="field">
              <label class="field-label" for="asset-model">Model</label>
              <input class="input" id="asset-model" name="model" value="${escapeHtml(asset?.model || '')}">
            </div>
            <div class="field">
              <label class="field-label" for="asset-status">Status</label>
              <select class="select" id="asset-status" name="status">${STATUSES.map((status) => `<option value="${status}" ${asset?.status === status ? 'selected' : ''}>${escapeHtml(humanize(status))}</option>`).join('')}</select>
            </div>
            <div class="field">
              <label class="field-label" for="asset-assignee">Assigned to</label>
              <select class="select" id="asset-assignee" name="assigned_user_id">
                <option value="">Unassigned</option>
                ${members.map((member) => `<option value="${escapeHtml(member.user_id)}" ${asset?.assigned_user_id === member.user_id ? 'selected' : ''}>${escapeHtml(member.full_name)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="asset-department">Department</label>
              <select class="select" id="asset-department" name="department_id">
                <option value="">No department</option>
                ${departments.map((dept) => `<option value="${escapeHtml(dept.id)}" ${asset?.department_id === dept.id ? 'selected' : ''}>${escapeHtml(dept.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="asset-purchase">Purchase date</label>
              <input class="input" id="asset-purchase" name="purchase_date" type="date" value="${escapeHtml(formatDateInput(asset?.purchase_date))}">
            </div>
            <div class="field">
              <label class="field-label" for="asset-warranty">Warranty until</label>
              <input class="input" id="asset-warranty" name="warranty_until" type="date" value="${escapeHtml(formatDateInput(asset?.warranty_until))}">
            </div>
            <div class="field span-2">
              <label class="field-label" for="asset-notes">Notes</label>
              <textarea class="textarea" id="asset-notes" name="notes" rows="2">${escapeHtml(asset?.notes || '')}</textarea>
            </div>
          </div>
          <div id="asset-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="asset-form" type="submit">Save asset</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#asset-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(event.target);
          if (values.name.trim().length < 2 || !values.asset_tag.trim()) {
            node.querySelector('#asset-error').innerHTML = formError({ message: 'Enter an asset name and unique asset tag.' });
            return;
          }
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Saving…');
          try {
            await api.saveAsset({ ...values, id: asset?.id });
            close();
            toast(isEdit ? 'Asset updated.' : 'Asset added.');
            apply({});
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#asset-error').innerHTML = formError(error);
          }
        });
      }
    });
  }
}
