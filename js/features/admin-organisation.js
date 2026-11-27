/**
 * Organisation profile, ticket settings, plan usage and workflow automation.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { currentOrg } from '../lib/store.js';
import { escapeHtml, pageHeader, errorState, emptyState, toast, openModal, confirmDialog, formError } from '../components/ui.js';
import { formatCurrency, formatDate, formatNumber, humanize, timeAgo } from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';

const TRIGGERS = ['TICKET_CREATED', 'SLA_APPROACHING', 'TICKET_ESCALATED'];
const TRIGGER_LABELS = {
  TICKET_CREATED: 'Ticket created',
  SLA_APPROACHING: 'SLA approaching',
  TICKET_ESCALATED: 'Ticket escalated'
};
const NOTIFY_ROLES = ['IT_MANAGER', 'DEPARTMENT_MANAGER', 'TEAM_LEADER'];

function ruleSummary(rule) {
  const parts = [];
  const conditions = rule.conditions || {};
  const actions = rule.actions || {};
  if (conditions.priority) parts.push(`priority is ${humanize(conditions.priority)}`);
  if (conditions.category) parts.push(`category is ${conditions.category}`);
  if (conditions.minutes_remaining) parts.push(`${conditions.minutes_remaining} minutes remaining`);
  if (actions.assign_team) parts.push(`assign to ${rule.team?.name || 'a team'}`);
  if (actions.notify_role) parts.push(`notify ${humanize(actions.notify_role)}`);
  if (actions.notify?.length) parts.push(`notify ${actions.notify.map((role) => humanize(role)).join(', ')}`);
  if (actions.suggest_agent) parts.push('suggest an agent');
  if (actions.escalate_after_minutes) parts.push(`escalate after ${actions.escalate_after_minutes} minutes`);
  return parts.join(' · ') || 'No conditions configured';
}

export async function renderAdminOrganisation({ outlet }) {
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:240px;height:22px"></div><div class="skeleton skeleton-card" style="height:440px;margin-top:22px"></div></div>`;

  let data;
  let workflow;
  try {
    [data, workflow] = await Promise.all([
      api.getOrganisation(),
      api.listWorkflowRules().catch(() => ({ rules: [], teams: [] }))
    ]);
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Administration', title: 'Organisation' })}${errorState(error, { retry: 'retry-org' })}</div>`;
    outlet.querySelector('[data-action="retry-org"]')?.addEventListener('click', () => renderAdminOrganisation({ outlet }));
    return;
  }

  const org = data.organisation;
  const plan = data.plan;
  const subscription = data.subscription;
  const usage = data.usage || {};
  const settings = org.settings || {};
  const rules = workflow.rules || [];
  const tz = currentOrg()?.timezone || org.timezone;

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Administration',
        title: 'Organisation',
        subtitle: 'Workspace profile, ticket numbering, automatic closure and automation rules.'
      })}

      <div class="dash-grid">
        <section class="card col-8">
          <div class="card-header"><div><h2 class="card-title">Organisation profile</h2><p class="card-subtitle">Shown to your members and on outbound notifications</p></div></div>
          <div class="card-body">
            <form id="org-form">
              <div class="form-grid">
                <div class="field span-2"><label class="field-label" for="org-name">Organisation name <span class="required">*</span></label><input class="input" id="org-name" name="name" value="${escapeHtml(org.name)}" data-autofocus></div>
                <div class="field"><label class="field-label" for="org-industry">Industry</label><input class="input" id="org-industry" name="industry" value="${escapeHtml(org.industry || '')}"></div>
                <div class="field"><label class="field-label" for="org-website">Website</label><input class="input" id="org-website" name="website" value="${escapeHtml(org.website || '')}" placeholder="https://"></div>
                <div class="field"><label class="field-label" for="org-support-email">Support email</label><input class="input" id="org-support-email" name="support_email" type="email" value="${escapeHtml(org.support_email || '')}"></div>
                <div class="field"><label class="field-label" for="org-phone">Phone</label><input class="input" id="org-phone" name="phone" value="${escapeHtml(org.phone || '')}"></div>
                <div class="field span-2"><label class="field-label" for="org-address">Address</label><input class="input" id="org-address" name="address" value="${escapeHtml(org.address || '')}"></div>
                <div class="field"><label class="field-label" for="org-timezone">Timezone (IANA)</label><input class="input" id="org-timezone" name="timezone" value="${escapeHtml(org.timezone || 'UTC')}" placeholder="Europe/London"></div>
                <div class="field"><label class="field-label" for="org-prefix">Ticket prefix</label><input class="input mono" id="org-prefix" name="ticket_prefix" maxlength="4" value="${escapeHtml(settings.ticket_prefix || 'NX')}"><p class="field-hint">Up to 4 letters or digits, e.g. ABC.</p></div>
                <div class="field"><label class="field-label" for="org-auto-close">Auto-close resolved after (days)</label><input class="input" id="org-auto-close" name="auto_close_days" type="number" min="1" max="60" value="${escapeHtml(settings.auto_close_days ?? 7)}"></div>
                <div class="field"><label class="field-label" for="org-reopen">Reopen window (days)</label><input class="input" id="org-reopen" name="reopen_window_days" type="number" min="1" max="60" value="${escapeHtml(settings.reopen_window_days ?? 7)}"></div>
                <div class="field span-2"><label class="check"><input type="checkbox" name="allow_employee_priority" ${settings.allow_employee_priority ? 'checked' : ''}> <span>Allow employees to choose the priority of their own incidents</span></label></div>
              </div>
              <div id="org-error"></div>
              <button class="btn btn-primary" type="submit" style="margin-top:14px">Save organisation</button>
            </form>
          </div>
        </section>

        <aside class="col-4">
          <section class="card">
            <div class="card-header"><div><h2 class="card-title">Subscription</h2><p class="card-subtitle">${escapeHtml(plan?.name || 'No plan')}</p></div><span class="badge badge-${subscription?.status === 'ACTIVE' ? 'success' : subscription?.status === 'TRIAL' ? 'warning' : 'neutral'}">${escapeHtml(humanize(subscription?.status || 'NONE'))}</span></div>
            <div class="card-body" style="padding-top:4px">
              <div class="info-row"><span class="info-label">Plan</span><span class="info-value">${escapeHtml(plan?.name || '—')}</span></div>
              <div class="info-row"><span class="info-label">Seats</span><span class="info-value">${formatNumber(usage.members || 0)} / ${formatNumber(subscription?.seats || 0)}</span></div>
              <div class="info-row"><span class="info-label">Monthly price</span><span class="info-value">${plan ? escapeHtml(formatCurrency(plan.price_monthly, plan.currency || 'USD')) : '—'}</span></div>
              <div class="info-row"><span class="info-label">Renews</span><span class="info-value">${subscription?.current_period_end ? escapeHtml(formatDate(subscription.current_period_end, { timeZone: tz })) : '—'}</span></div>
              ${subscription?.status === 'TRIAL' && subscription.trial_ends_at ? `<div class="alert alert-warning" style="margin-top:12px"><div><p class="alert-title">Trial ends ${escapeHtml(formatDate(subscription.trial_ends_at, { timeZone: tz }))}</p><p class="alert-desc">Contact your platform administrator to move to a paid plan.</p></div></div>` : ''}
              <p class="text-xs text-subtle" style="margin-top:12px">Plans, seats and billing are managed by the NexusOps platform team. Raise a support request if your plan needs to change.</p>
            </div>
          </section>

          <section class="card" style="margin-top:12px">
            <div class="card-header"><div><h2 class="card-title">Usage</h2><p class="card-subtitle">Current workspace footprint</p></div></div>
            <div class="card-body">
              <div class="grid grid-2" style="gap:10px">
                <div class="mini-metric"><span class="mini-metric-label">Members</span><span class="mini-metric-value">${formatNumber(usage.members || 0)}</span></div>
                <div class="mini-metric"><span class="mini-metric-label">Departments</span><span class="mini-metric-value">${formatNumber(usage.departments || 0)}</span></div>
                <div class="mini-metric"><span class="mini-metric-label">Support teams</span><span class="mini-metric-value">${formatNumber(usage.teams || 0)}</span></div>
                <div class="mini-metric"><span class="mini-metric-label">Tickets</span><span class="mini-metric-value">${formatNumber(usage.tickets || 0)}</span></div>
                <div class="mini-metric" style="grid-column:1/-1"><span class="mini-metric-label">Attachment storage</span><span class="mini-metric-value">${formatNumber(usage.storage_mb || 0)} MB</span><span class="text-xs text-subtle">Signed URLs only</span></div>
              </div>
            </div>
          </section>

          <section class="card" style="margin-top:12px">
            <div class="card-body">
              <p class="text-sm" style="font-weight:600;margin-bottom:4px">Workspace status</p>
              <div class="info-row" style="border-top:none"><span class="info-label">State</span><span class="info-value"><span class="badge badge-${org.status === 'ACTIVE' ? 'success' : 'warning'}">${escapeHtml(humanize(org.status))}</span></span></div>
              <div class="info-row"><span class="info-label">Created</span><span class="info-value">${escapeHtml(formatDate(org.created_at, { timeZone: tz }))}</span></div>
              <div class="info-row"><span class="info-label">Slug</span><span class="info-value mono text-xs">${escapeHtml(org.slug || '—')}</span></div>
            </div>
          </section>
        </aside>
      </div>

      <section class="card" style="margin-top:16px">
        <div class="card-header">
          <div><h2 class="card-title">Workflow automation</h2><p class="card-subtitle">Rules run server-side when their trigger fires. Toggles are audited.</p></div>
          <button class="btn btn-sm btn-primary" type="button" data-action="new-rule">${icon('plus', { size: 14 })} Add rule</button>
        </div>
        <div class="card-body" style="padding-top:0">
          ${rules.length ? `<div class="row-list">${rules.map((rule) => `
            <div class="row-list-item" style="cursor:default">
              <span class="notification-type-icon">${icon('zap', { size: 15 })}</span>
              <span class="row-list-main">
                <span class="row-list-title">${escapeHtml(rule.name)} ${rule.active ? '' : '<span class="badge badge-neutral" style="font-size:9px">Paused</span>'}</span>
                <span class="row-list-meta">${escapeHtml(TRIGGER_LABELS[rule.trigger_type] || humanize(rule.trigger_type))} · ${escapeHtml(ruleSummary(rule))}</span>
                <span class="row-list-meta">${rule.last_run_at ? `Last ran ${escapeHtml(timeAgo(rule.last_run_at))}` : 'Never run'}</span>
              </span>
              <span class="row-list-end" style="display:flex;gap:4px;align-items:center">
                <button class="btn btn-sm btn-ghost" type="button" data-toggle="${escapeHtml(rule.id)}" title="${rule.active ? 'Pause rule' : 'Activate rule'}">${icon(rule.active ? 'pause' : 'play', { size: 14 })}</button>
                <button class="btn btn-sm btn-ghost" type="button" data-edit-rule="${escapeHtml(rule.id)}" title="Edit rule">${icon('edit', { size: 14 })}</button>
                <button class="btn btn-sm btn-ghost danger" type="button" data-delete-rule="${escapeHtml(rule.id)}" title="Delete rule">${icon('trash', { size: 14 })}</button>
              </span>
            </div>`).join('')}</div>` : emptyState({
                iconName: 'zap',
                title: 'No automation rules',
                description: 'Route tickets by category, escalate critical incidents and warn team leaders before an SLA breach.',
                action: '<button class="btn btn-primary" type="button" data-action="new-rule">Create the first rule</button>'
              })}
        </div>
      </section>
    </div>`;

  outlet.querySelector('#org-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    const values = formValues(form);
    const button = form.querySelector('button[type="submit"]');
    setBusy(button, true, 'Saving…');
    try {
      await api.updateOrganisation({ ...values, allow_employee_priority: form.elements.allow_employee_priority.checked });
      toast('Organisation settings saved.');
      renderAdminOrganisation({ outlet });
    } catch (error) {
      setBusy(button, false);
      outlet.querySelector('#org-error').innerHTML = formError(error);
    }
  });

  outlet.querySelectorAll('[data-action="new-rule"]').forEach((button) => button.addEventListener('click', () => ruleModal()));
  outlet.querySelectorAll('[data-edit-rule]').forEach((button) => button.addEventListener('click', () => ruleModal(rules.find((rule) => rule.id === button.dataset.editRule))));
  outlet.querySelectorAll('[data-toggle]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try { await api.toggleWorkflowRule(button.dataset.toggle); toast('Rule updated.'); renderAdminOrganisation({ outlet }); }
    catch (error) { toast(error.message || 'Could not update the rule.', { type: 'error' }); button.disabled = false; }
  }));
  outlet.querySelectorAll('[data-delete-rule]').forEach((button) => button.addEventListener('click', async () => {
    const rule = rules.find((row) => row.id === button.dataset.deleteRule);
    const confirmed = await confirmDialog({
      title: 'Delete automation rule?',
      message: `${rule?.name} will stop running immediately. This cannot be undone.`,
      confirmLabel: 'Delete rule',
      onConfirm: async () => { await api.deleteWorkflowRule(rule.id); }
    });
    if (confirmed) { toast('Workflow rule deleted.'); renderAdminOrganisation({ outlet }); }
  }));

  function ruleModal(rule = null) {
    const isEdit = Boolean(rule?.id);
    const conditions = rule?.conditions || {};
    const actions = rule?.actions || {};
    openModal({
      title: isEdit ? 'Edit automation rule' : 'Add automation rule',
      description: 'Conditions are combined with AND. Actions run in the order shown.',
      size: 'wide',
      body: `
        <form id="rule-form">
          <div class="form-grid">
            <div class="field span-2"><label class="field-label" for="rule-name">Rule name <span class="required">*</span></label><input class="input" id="rule-name" name="name" value="${escapeHtml(rule?.name || '')}" data-autofocus placeholder="e.g. Critical incident escalation"></div>
            <div class="field"><label class="field-label" for="rule-trigger">When</label><select class="select" id="rule-trigger" name="trigger_type">${TRIGGERS.map((trigger) => `<option value="${trigger}" ${(rule?.trigger_type || 'TICKET_CREATED') === trigger ? 'selected' : ''}>${escapeHtml(TRIGGER_LABELS[trigger])}</option>`).join('')}</select></div>
            <div class="field"><label class="field-label" for="rule-priority">Priority condition</label><select class="select" id="rule-priority" name="condition_priority"><option value="">Any priority</option>${['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((priority) => `<option value="${priority}" ${conditions.priority === priority ? 'selected' : ''}>${escapeHtml(humanize(priority))}</option>`).join('')}</select></div>
            <div class="field"><label class="field-label" for="rule-category">Category condition</label><input class="input" id="rule-category" name="condition_category" value="${escapeHtml(conditions.category || '')}" placeholder="e.g. Hardware"></div>
            <div class="field"><label class="field-label" for="rule-minutes">Minutes remaining (SLA)</label><input class="input" id="rule-minutes" name="condition_minutes" type="number" min="1" max="10080" value="${escapeHtml(conditions.minutes_remaining || '')}" placeholder="60"></div>
            <div class="field"><label class="field-label" for="rule-team">Assign to team</label><select class="select" id="rule-team" name="action_team"><option value="">Do not assign</option>${(workflow.teams || []).map((team) => `<option value="${escapeHtml(team.id)}" ${actions.assign_team === team.id ? 'selected' : ''}>${escapeHtml(team.name)}</option>`).join('')}</select></div>
            <div class="field"><label class="field-label" for="rule-notify">Notify role</label><select class="select" id="rule-notify" name="action_notify"><option value="">No notification</option>${NOTIFY_ROLES.map((role) => `<option value="${role}" ${actions.notify_role === role ? 'selected' : ''}>${escapeHtml(humanize(role))}</option>`).join('')}</select></div>
            <div class="field"><label class="field-label" for="rule-escalate">Escalate after (minutes)</label><input class="input" id="rule-escalate" name="action_escalate" type="number" min="1" max="43200" value="${escapeHtml(actions.escalate_after_minutes || '')}" placeholder="60"></div>
            <div class="field" style="display:flex;align-items:flex-end"><label class="check"><input type="checkbox" name="active" ${rule?.active !== false ? 'checked' : ''}> <span>Rule is active</span></label></div>
          </div>
          <div id="rule-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="rule-form" type="submit">Save rule</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#rule-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const form = event.target;
          const values = formValues(form);
          const nextConditions = {};
          if (values.condition_priority) nextConditions.priority = values.condition_priority;
          if (values.condition_category.trim()) nextConditions.category = values.condition_category.trim();
          if (values.condition_minutes) nextConditions.minutes_remaining = Number(values.condition_minutes);
          const nextActions = {};
          if (values.action_team) nextActions.assign_team = values.action_team;
          if (values.action_notify) nextActions.notify_role = values.action_notify;
          if (values.action_escalate) nextActions.escalate_after_minutes = Number(values.action_escalate);
          if (!values.name.trim() || values.name.trim().length < 3) {
            node.querySelector('#rule-error').innerHTML = formError({ message: 'Give the rule a descriptive name.' });
            return;
          }
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Saving…');
          try {
            await api.saveWorkflowRule({
              id: rule?.id,
              name: values.name.trim(),
              trigger_type: values.trigger_type,
              conditions: nextConditions,
              actions: nextActions,
              active: form.elements.active.checked
            });
            close();
            toast(isEdit ? 'Workflow rule updated.' : 'Workflow rule created.');
            renderAdminOrganisation({ outlet });
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#rule-error').innerHTML = formError(error);
          }
        });
      }
    });
  }
}
