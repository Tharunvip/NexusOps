/**
 * Subscription book for platform administrators.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { navigate } from '../lib/router.js';
import {
  escapeHtml, pageHeader, emptyTable, errorState, toast, openModal, formError
} from '../components/ui.js';
import { formatCurrency, formatDate, formatDateInput, formatNumber, humanize } from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';

const STATUS_TONES = { ACTIVE: 'success', TRIAL: 'warning', SUSPENDED: 'danger', CANCELLED: 'neutral' };

export async function renderPlatformSubscriptions({ outlet, query = {} }) {
  const filters = { q: query.q || '', status: query.status || 'ALL' };
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:260px;height:22px"></div><div class="skeleton skeleton-card" style="height:480px;margin-top:22px"></div></div>`;

  let result;
  try {
    result = await api.listSubscriptions(filters);
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Platform', title: 'Subscriptions' })}${errorState(error, { retry: 'retry-subs' })}</div>`;
    outlet.querySelector('[data-action="retry-subs"]')?.addEventListener('click', () => renderPlatformSubscriptions({ outlet, query }));
    return;
  }

  const totals = result.totals || {};

  function apply(patch = {}) {
    const next = { ...filters, ...patch };
    const params = {};
    if (next.q) params.q = next.q;
    if (next.status !== 'ALL') params.status = next.status;
    navigate('/platform/subscriptions', { query: params });
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Platform',
        title: 'Subscriptions',
        subtitle: 'Plan allocation, seat limits and billing status for every tenant.'
      })}

      <div class="stat-grid" style="margin-bottom:16px">
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Monthly recurring</span><span class="stat-icon success">${icon('trending-up', { size: 16 })}</span></div><div class="stat-value">${escapeHtml(formatCurrency(totals.mrr || 0))}</div><div class="stat-meta">${escapeHtml(formatCurrency(totals.arr || 0))} annualised</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Active</span><span class="stat-icon brand">${icon('check-circle', { size: 16 })}</span></div><div class="stat-value">${formatNumber(totals.active || 0)}</div><div class="stat-meta">${formatNumber(totals.trial || 0)} on trial</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Seats</span><span class="stat-icon info">${icon('users', { size: 16 })}</span></div><div class="stat-value">${formatNumber(totals.used_seats || 0)}<span class="text-sm text-subtle"> / ${formatNumber(totals.seats || 0)}</span></div><div class="stat-meta">Across all subscriptions</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Suspended</span><span class="stat-icon danger">${icon('shield-alert', { size: 16 })}</span></div><div class="stat-value">${formatNumber(totals.suspended || 0)}</div><div class="stat-meta">Billing or policy hold</div></article>
      </div>

      <form class="filter-bar" id="sub-filters">
        <div class="filter-search">${icon('search', { size: 15 })}<input class="input" type="search" name="q" value="${escapeHtml(filters.q)}" placeholder="Search organisation or plan…" aria-label="Search subscriptions"></div>
        <select class="select filter-select" name="status" aria-label="Subscription status">
          ${['ALL', 'ACTIVE', 'TRIAL', 'SUSPENDED', 'CANCELLED'].map((status) => `<option value="${status}" ${filters.status === status ? 'selected' : ''}>${status === 'ALL' ? 'All statuses' : escapeHtml(humanize(status))}</option>`).join('')}
        </select>
        <button class="btn" type="submit">Apply</button>
        <button class="btn btn-ghost" type="reset" data-action="clear-filters">Clear</button>
      </form>

      <div class="card" style="margin-top:12px">
        <div class="table-wrap flush-top">
          <table class="table">
            <thead><tr><th>Organisation</th><th>Plan</th><th>Status</th><th>Seats used</th><th class="num">MRR</th><th>Renews</th><th class="nowrap"></th></tr></thead>
            <tbody>
              ${result.items.length ? result.items.map((sub) => {
                const usage = Math.min(100, sub.seat_usage || 0);
                return `<tr>
                  <td><a class="cell-title" href="#/platform/organisations/${escapeHtml(sub.organisation.id)}">${escapeHtml(sub.organisation.name)}</a><span class="cell-sub">${escapeHtml(sub.organisation.slug || '')}</span></td>
                  <td class="text-sm">${escapeHtml(sub.plan?.name || '—')}<span class="cell-sub">${sub.plan ? `${escapeHtml(formatCurrency(sub.plan.price_monthly))}/mo · ${formatNumber(sub.plan.user_limit)} seat limit` : ''}</span></td>
                  <td><span class="badge badge-${STATUS_TONES[sub.status] || 'neutral'}">${escapeHtml(humanize(sub.status))}</span>${sub.status === 'TRIAL' && sub.trial_days != null ? `<span class="cell-sub">${sub.trial_days}d left</span>` : ''}</td>
                  <td style="min-width:150px">
                    <div class="seat-meter"><div class="seat-meter-fill ${usage > 95 ? 'danger' : usage > 80 ? 'warning' : ''}" style="width:${Math.max(2, usage)}%"></div></div>
                    <span class="text-xs text-subtle">${formatNumber(sub.member_count)} / ${formatNumber(sub.seats)} (${usage}%)</span>
                  </td>
                  <td class="num">${escapeHtml(formatCurrency(sub.mrr || 0))}</td>
                  <td class="text-xs text-subtle">${sub.period_end ? escapeHtml(formatDate(sub.period_end)) : '—'}</td>
                  <td class="nowrap"><button class="btn btn-sm" type="button" data-edit="${escapeHtml(sub.id)}">${icon('edit', { size: 13 })} Manage</button></td>
                </tr>`;
              }).join('') : emptyTable(7, 'No subscriptions match', 'Adjust the filters to see more tenants.', '<button class="btn" type="button" data-action="clear-filters">Clear filters</button>')}
            </tbody>
          </table>
        </div>
      </div>

      <section class="card" style="margin-top:16px">
        <div class="card-header"><div><h2 class="card-title">Plan catalogue</h2><p class="card-subtitle">Published pricing and entitlements</p></div></div>
        <div class="card-body">
          <div class="grid grid-3">
            ${(result.plans || []).map((plan) => `
              <article class="card ${plan.featured ? 'plan-featured' : ''}" style="box-shadow:none">
                <div class="card-body">
                  <div style="display:flex;align-items:center;justify-content:space-between">
                    <h3 class="card-title">${escapeHtml(plan.name)}</h3>
                    ${plan.featured ? '<span class="badge badge-brand">Popular</span>' : ''}
                  </div>
                  <p class="plan-price">${escapeHtml(formatCurrency(plan.price_monthly))}<span>/month</span></p>
                  <p class="text-xs text-subtle" style="margin-bottom:10px">Up to ${formatNumber(plan.user_limit)} users · ${formatNumber(plan.ticket_limit)} tickets</p>
                  <div class="permission-chips">${(plan.features || []).map((feature) => `<span class="permission-chip">${escapeHtml(feature)}</span>`).join('')}</div>
                </div>
              </article>`).join('')}
          </div>
        </div>
      </section>
    </div>`;

  outlet.querySelector('#sub-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    const values = formValues(event.target);
    apply({ q: values.q.trim(), status: values.status });
  });
  outlet.querySelector('[data-action="clear-filters"]').addEventListener('click', () => navigate('/platform/subscriptions'));
  outlet.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => editModal(result.items.find((sub) => sub.id === button.dataset.edit))));

  function editModal(sub) {
    if (!sub) return;
    const plans = result.plans || [];
    openModal({
      title: `Manage ${sub.organisation.name}`,
      description: `${formatNumber(sub.member_count)} active members currently use this subscription.`,
      size: 'wide',
      body: `
        <form id="subscription-form">
          <div class="form-grid">
            <div class="field"><label class="field-label" for="sub-plan">Plan</label><select class="select" id="sub-plan" name="plan_id">${plans.map((plan) => `<option value="${escapeHtml(plan.id)}" ${sub.plan_id === plan.id ? 'selected' : ''}>${escapeHtml(plan.name)} — ${escapeHtml(formatCurrency(plan.price_monthly))}/mo (max ${formatNumber(plan.user_limit)})</option>`).join('')}</select></div>
            <div class="field"><label class="field-label" for="sub-status">Status</label><select class="select" id="sub-status" name="status">${['ACTIVE', 'TRIAL', 'SUSPENDED', 'CANCELLED'].map((status) => `<option value="${status}" ${sub.status === status ? 'selected' : ''}>${escapeHtml(humanize(status))}</option>`).join('')}</select></div>
            <div class="field"><label class="field-label" for="sub-seats">Seats</label><input class="input" id="sub-seats" name="seats" type="number" min="${Math.max(1, sub.member_count)}" value="${escapeHtml(sub.seats)}"><p class="field-hint">Cannot be below the ${formatNumber(sub.member_count)} active members.</p></div>
            <div class="field"><label class="field-label" for="sub-period">Period end</label><input class="input" id="sub-period" name="period_end" type="date" value="${escapeHtml(formatDateInput(sub.period_end))}"></div>
            <div class="field span-2"><label class="field-label" for="sub-note">Note</label><input class="input" id="sub-note" value="" disabled placeholder="Changes are recorded in the audit log and notify the organisation admin."></div>
          </div>
          <div class="alert alert-info"><div><p class="alert-desc">Billing changes do not reactivate a suspended workspace. Use the organisation page for lifecycle decisions.</p></div></div>
          <div id="subscription-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="subscription-form" type="submit">Save subscription</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#subscription-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const values = formValues(event.target);
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Saving…');
          try {
            await api.updateSubscription(sub.id, {
              plan_id: values.plan_id,
              status: values.status,
              seats: Number(values.seats),
              period_end: values.period_end || undefined
            });
            close();
            toast('Subscription updated.');
            renderPlatformSubscriptions({ outlet, query });
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#subscription-error').innerHTML = formError(error);
          }
        });
      }
    });
  }
}
