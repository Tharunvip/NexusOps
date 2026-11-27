/**
 * Ticket queue with server-side filtering, facets and pagination.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { currentOrg, getActiveRole } from '../lib/store.js';
import { navigate } from '../lib/router.js';
import { downloadFile, formatDateTime, formatNumber, timeAgo, statusLabel } from '../lib/format.js';
import {
  escapeHtml, statusBadge, priorityBadge, typeChip, userCell, slaCell, pageHeader,
  emptyTable, pagination, errorState, toast, formError
} from '../components/ui.js';

const STATUS_OPTIONS = ['NEW', 'OPEN', 'IN_PROGRESS', 'WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY', 'ESCALATED', 'RESOLVED', 'CLOSED', 'CANCELLED'];
const PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

function parseList(value) {
  return String(value || '').split(',').map((v) => v.trim()).filter(Boolean);
}

function filtersFromQuery(query) {
  return {
    q: query.q || '',
    status: query.status || '',
    priority: query.priority || '',
    type: query.type || '',
    categoryId: query.category || '',
    mine: query.mine === 'true' || query.mine === '1',
    sla: query.sla || '',
    agentId: query.agent || '',
    sort: query.sort || 'updated_desc',
    page: Number(query.page) || 1
  };
}

export async function renderTickets({ outlet, query = {} }) {
  const role = getActiveRole();
  const tz = currentOrg()?.timezone;
  const filters = filtersFromQuery(query);

  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:220px;height:20px"></div><div class="skeleton skeleton-card" style="height:520px;margin-top:22px"></div></div>`;

  let categories = [];
  let result;
  try {
    [result, categories] = await Promise.all([
      api.listTickets({
        q: filters.q, status: filters.status, priority: filters.priority, type: filters.type,
        categoryId: filters.categoryId, mine: filters.mine, sla: filters.sla, agentId: filters.agentId,
        sort: filters.sort, page: filters.page, pageSize: 20
      }),
      api.listCategories().catch(() => ({ categories: [] }))
    ]);
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ title: 'Tickets' })}${errorState(error, { retry: 'retry-tickets' })}</div>`;
    outlet.querySelector('[data-action="retry-tickets"]')?.addEventListener('click', () => renderTickets({ outlet, query }));
    return;
  }

  const isEmployee = role === 'EMPLOYEE';
  const canExport = result.viewer?.can_view_all && !result.viewer?.support;
  const statusFacet = result.facets?.status || {};
  const activeCount = Object.entries(statusFacet).filter(([status]) => !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(status)).reduce((sum, [, value]) => sum + value, 0);

  const chips = [
    { label: 'All', value: '', count: Object.values(statusFacet).reduce((a, b) => a + b, 0) },
    { label: 'Active', value: 'NEW,OPEN,IN_PROGRESS,WAITING_FOR_EMPLOYEE,WAITING_FOR_THIRD_PARTY,ESCALATED', count: activeCount },
    { label: 'Resolved', value: 'RESOLVED,CLOSED', count: (statusFacet.RESOLVED || 0) + (statusFacet.CLOSED || 0) },
    { label: 'SLA risk', value: '__sla', count: '' }
  ];

  function apply(patch = {}, resetPage = true) {
    const next = { ...filters, ...patch };
    const params = {};
    if (next.q) params.q = next.q;
    if (next.status) params.status = next.status;
    if (next.priority) params.priority = next.priority;
    if (next.type) params.type = next.type;
    if (next.categoryId) params.category = next.categoryId;
    if (next.mine) params.mine = 'true';
    if (next.sla) params.sla = next.sla;
    if (next.agentId) params.agent = next.agentId;
    if (next.sort && next.sort !== 'updated_desc') params.sort = next.sort;
    if (resetPage) next.page = 1;
    if (next.page && next.page > 1) params.page = next.page;
    navigate('/tickets', { query: params });
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: isEmployee ? 'Your requests' : 'Service operations',
        title: isEmployee ? 'My tickets' : 'Tickets',
        subtitle: isEmployee ? 'Follow every request you have raised and reply to the support team.' : `${formatNumber(result.total)} tickets in your scope${activeCount ? ` · ${activeCount} active` : ''}.`,
        actions: `<a class="btn" href="#/tickets?mine=true">${icon('user', { size: 15 })} My work</a>${canExport ? '<button class="btn" type="button" data-action="export">' + icon('download', { size: 15 }) + ' Export CSV</button>' : ''}<a class="btn btn-primary" href="#/tickets/new">${icon('plus', { size: 15 })} New ticket</a>`
      })}

      <div class="segmented" style="margin-bottom:16px">
        ${chips.map((chip) => {
          const selected = chip.value === '__sla' ? filters.sla === 'at_risk' : (!filters.sla && filters.status === chip.value);
          return `<button class="tab ${selected ? 'active' : ''}" type="button" data-chip="${escapeHtml(chip.value)}">${escapeHtml(chip.label)} ${chip.count ? `<span class="tab-count">${chip.count}</span>` : ''}</button>`;
        }).join('')}
      </div>

      <form class="filter-bar" id="ticket-filters">
        <div class="filter-search">
          ${icon('search', { size: 15 })}
          <input class="input" type="search" name="q" value="${escapeHtml(filters.q)}" placeholder="Search ticket number, subject or description…" aria-label="Search tickets">
        </div>
        <select class="select filter-select" name="status" aria-label="Status">
          <option value="">All statuses</option>
          ${STATUS_OPTIONS.map((status) => `<option value="${status}" ${filters.status === status ? 'selected' : ''}>${escapeHtml(statusLabel(status))}</option>`).join('')}
        </select>
        <select class="select filter-select" name="priority" aria-label="Priority">
          <option value="">All priorities</option>
          ${PRIORITIES.map((priority) => `<option value="${priority}" ${filters.priority === priority ? 'selected' : ''}>${escapeHtml(priority[0] + priority.slice(1).toLowerCase())}</option>`).join('')}
        </select>
        <select class="select filter-select" name="type" aria-label="Type">
          <option value="">All types</option>
          <option value="INCIDENT" ${filters.type === 'INCIDENT' ? 'selected' : ''}>Incident</option>
          <option value="SERVICE_REQUEST" ${filters.type === 'SERVICE_REQUEST' ? 'selected' : ''}>Service request</option>
        </select>
        <select class="select filter-select" name="category" aria-label="Category">
          <option value="">All categories</option>
          ${(categories.categories || []).map((cat) => `<option value="${escapeHtml(cat.id)}" ${filters.categoryId === cat.id ? 'selected' : ''}>${escapeHtml(cat.name)}</option>`).join('')}
        </select>
        <select class="select filter-select" name="sla" aria-label="SLA">
          <option value="">Any SLA state</option>
          <option value="at_risk" ${filters.sla === 'at_risk' ? 'selected' : ''}>At risk or breached</option>
          <option value="breached" ${filters.sla === 'breached' ? 'selected' : ''}>Breached</option>
        </select>
        <select class="select filter-select" name="sort" aria-label="Sort">
          <option value="updated_desc" ${filters.sort === 'updated_desc' ? 'selected' : ''}>Recently updated</option>
          <option value="created_desc" ${filters.sort === 'created_desc' ? 'selected' : ''}>Newest first</option>
          <option value="priority" ${filters.sort === 'priority' ? 'selected' : ''}>Priority</option>
          <option value="sla" ${filters.sort === 'sla' ? 'selected' : ''}>SLA deadline</option>
        </select>
        <button class="btn" type="submit">Apply</button>
        <button class="btn btn-ghost" type="reset" data-action="clear-filters">Clear</button>
      </form>

      <div class="card" style="margin-top:12px">
        <div class="table-wrap flush-top">
          <table class="table clickable">
            <thead><tr>
              <th>Ticket</th><th>Requester</th><th>Assignee</th><th>Priority</th><th>Status</th><th>SLA</th><th class="nowrap">Updated</th>
            </tr></thead>
            <tbody>
              ${result.items.length ? result.items.map((ticket) => `
                <tr data-ticket="${escapeHtml(ticket.id)}" tabindex="0">
                  <td>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap"><span class="ticket-number">${escapeHtml(ticket.ticket_number)}</span>${typeChip(ticket.type)}</div>
                    <span class="cell-title" style="margin-top:2px">${escapeHtml(ticket.title)}</span>
                    <span class="cell-sub">${escapeHtml(ticket.category_name || 'Uncategorised')}${ticket.comment_count ? ` · ${ticket.comment_count} comment${ticket.comment_count === 1 ? '' : 's'}` : ''}</span>
                  </td>
                  <td>${userCell(ticket.requester)}</td>
                  <td>${ticket.assigned_agent ? userCell(ticket.assigned_agent, ticket.team_name || '') : `<span class="text-subtle">${escapeHtml(ticket.team_name || 'Unassigned')}</span>`}</td>
                  <td>${priorityBadge(ticket.priority)}</td>
                  <td>${statusBadge(ticket.status)}</td>
                  <td>${slaCell(ticket.sla_state)}</td>
                  <td class="nowrap text-xs text-subtle" title="${escapeHtml(formatDateTime(ticket.updated_at, { timeZone: tz }))}">${escapeHtml(timeAgo(ticket.updated_at))}</td>
                </tr>`).join('') : emptyTable(7, 'No tickets match these filters', 'Adjust the filters or raise a new ticket.', '<a class="btn btn-primary" href="#/tickets/new">New ticket</a>')}
            </tbody>
          </table>
        </div>
        <div class="card-footer">${pagination(result)}</div>
      </div>
    </div>`;

  const form = outlet.querySelector('#ticket-filters');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(form);
    apply({
      q: String(data.get('q') || '').trim(),
      status: data.get('status') || '',
      priority: data.get('priority') || '',
      type: data.get('type') || '',
      categoryId: data.get('category') || '',
      sla: data.get('sla') || '',
      sort: data.get('sort') || 'updated_desc'
    });
  });
  form.addEventListener('reset', () => { setTimeout(() => navigate('/tickets', { query: {} }), 0); });

  outlet.addEventListener('click', async (event) => {
    const row = event.target.closest('[data-ticket]');
    if (row && !event.target.closest('a,button')) { navigate(`/tickets/${row.dataset.ticket}`); return; }
    const pageButton = event.target.closest('[data-action="page"]');
    if (pageButton) { apply({ page: Number(pageButton.dataset.page) }, false); return; }
    const chip = event.target.closest('[data-chip]');
    if (chip) {
      if (chip.dataset.chip === '__sla') apply({ sla: 'at_risk', status: '' });
      else apply({ status: chip.dataset.chip, sla: '' });
      return;
    }
    if (event.target.closest('[data-action="clear-filters"]')) { setTimeout(() => navigate('/tickets', { query: {} }), 0); return; }
    if (event.target.closest('[data-action="export"]')) {
      const button = event.target.closest('[data-action="export"]');
      button.disabled = true;
      try {
        const csv = await api.exportTickets({ format: 'csv' });
        downloadFile(`nexusops-tickets-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv;charset=utf-8');
        toast('Ticket export downloaded.');
      } catch (error) {
        toast(error.message || 'Export failed.', { type: 'error' });
      } finally { button.disabled = false; }
    }
  });

  outlet.querySelectorAll('[data-ticket]').forEach((row) => {
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') navigate(`/tickets/${row.dataset.ticket}`);
    });
  });
}
