/**
 * SLA configuration: response/resolution targets per priority and the business
 * calendar used to measure them.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { escapeHtml, pageHeader, emptyTable, errorState, toast, openModal, formError } from '../components/ui.js';
import { formatNumber, humanize, statusLabel } from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';

const DAYS = [
  ['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'],
  ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']
];
const PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const PRIORITY_TONES = { CRITICAL: 'danger', HIGH: 'warning', MEDIUM: 'info', LOW: 'neutral' };

function minutesLabel(minutes) {
  const total = Number(minutes) || 0;
  if (total < 60) return `${total}m`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

export async function renderAdminSla({ outlet }) {
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:240px;height:22px"></div><div class="skeleton skeleton-card" style="height:440px;margin-top:22px"></div></div>`;

  let data;
  try {
    data = await api.listSlaPolicies();
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Administration', title: 'SLA policies' })}${errorState(error, { retry: 'retry-sla' })}</div>`;
    outlet.querySelector('[data-action="retry-sla"]')?.addEventListener('click', () => renderAdminSla({ outlet }));
    return;
  }

  const policies = (data.policies || []).slice().sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority));
  const calendar = data.calendar || {};
  const workingDays = DAYS.filter(([key]) => calendar.working_hours?.[key]);
  const covered = policies.filter((p) => p.active).reduce((sum, p) => sum + (p.open_tickets || 0), 0);

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Administration',
        title: 'SLA policies',
        subtitle: 'Targets are measured in business minutes against the calendar below. Pausing states stop the clock.',
        actions: `<button class="btn" type="button" data-action="edit-calendar">${icon('calendar', { size: 15 })} Business calendar</button>
          <button class="btn btn-primary" type="button" data-action="new-policy">${icon('plus', { size: 15 })} Add policy</button>`
      })}

      <div class="stat-grid" style="margin-bottom:16px">
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Active policies</span><span class="stat-icon brand">${icon('clock', { size: 16 })}</span></div><div class="stat-value">${policies.filter((p) => p.active).length}</div><div class="stat-meta">One per active priority</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Open tickets tracked</span><span class="stat-icon info">${icon('ticket', { size: 16 })}</span></div><div class="stat-value">${formatNumber(covered)}</div><div class="stat-meta">Subject to these targets</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Business hours</span><span class="stat-icon success">${icon('calendar', { size: 16 })}</span></div><div class="stat-value">${workingDays.length}<span class="text-sm text-subtle"> days</span></div><div class="stat-meta">${escapeHtml(workingDays[0] ? `${calendar.working_hours[workingDays[0][0]].start}–${calendar.working_hours[workingDays[0][0]].end}` : 'No hours')} · ${escapeHtml(calendar.timezone || 'UTC')}</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Public holidays</span><span class="stat-icon warning">${icon('flag', { size: 16 })}</span></div><div class="stat-value">${formatNumber(calendar.holidays?.length || 0)}</div><div class="stat-meta">Excluded from the clock</div></article>
      </div>

      <div class="card">
        <div class="table-wrap flush-top">
          <table class="table">
            <thead><tr><th>Policy</th><th>Priority</th><th class="num">First response</th><th class="num">Resolution</th><th class="num">Warning at</th><th>Calendar</th><th class="num">Open</th><th>State</th><th class="nowrap"></th></tr></thead>
            <tbody>
              ${policies.length ? policies.map((policy) => `
                <tr>
                  <td><span class="cell-title">${escapeHtml(policy.name)}</span><span class="cell-sub">${escapeHtml(policy.description || 'Business-minute targets')}</span></td>
                  <td><span class="badge priority ${PRIORITY_TONES[policy.priority] || 'neutral'}">${escapeHtml(humanize(policy.priority))}</span></td>
                  <td class="num">${escapeHtml(minutesLabel(policy.response_minutes))}</td>
                  <td class="num">${escapeHtml(minutesLabel(policy.resolution_minutes))}</td>
                  <td class="num">${escapeHtml(policy.warning_percent || 25)}%</td>
                  <td class="text-sm">${escapeHtml(policy.calendar?.name || 'Default calendar')}</td>
                  <td class="num">${formatNumber(policy.open_tickets || 0)}</td>
                  <td><span class="badge badge-${policy.active ? 'success' : 'neutral'}">${policy.active ? 'Active' : 'Inactive'}</span></td>
                  <td class="nowrap"><button class="btn btn-sm btn-ghost" type="button" data-edit="${escapeHtml(policy.id)}" title="Edit policy">${icon('edit', { size: 14 })}</button></td>
                </tr>`).join('') : emptyTable(9, 'No SLA policies', 'Create a policy for each priority so response and resolution targets are tracked.', '<button class="btn btn-primary" type="button" data-action="new-policy">Add the first policy</button>')}
            </tbody>
          </table>
        </div>
      </div>

      <section class="card" style="margin-top:16px">
        <div class="card-header">
          <div><h2 class="card-title">Business calendar</h2><p class="card-subtitle">SLA clocks only run during these hours and pause on public holidays.</p></div>
          <button class="btn btn-sm" type="button" data-action="edit-calendar">${icon('edit', { size: 14 })} Edit calendar</button>
        </div>
        <div class="card-body">
          <div class="grid grid-4" style="gap:12px">
            ${DAYS.map(([key, label]) => {
              const window = calendar.working_hours?.[key];
              return `<div class="mini-metric">
                <span class="mini-metric-label">${escapeHtml(label)}</span>
                <span class="mini-metric-value" style="font-size:15px">${window ? `${escapeHtml(window.start)}–${escapeHtml(window.end)}` : 'Closed'}</span>
                <span class="text-xs text-subtle">${window ? 'Open' : 'Not a working day'}</span>
              </div>`;
            }).join('')}
          </div>
          <div style="margin-top:16px">
            <p class="form-section-title">Public holidays</p>
            ${calendar.holidays?.length ? `<div class="permission-chips">${calendar.holidays.map((holiday) => `<span class="permission-chip">${escapeHtml(holiday)}</span>`).join('')}</div>` : '<p class="text-sm text-subtle">No holidays configured.</p>'}
          </div>
        </div>
      </section>
    </div>`;

  outlet.querySelectorAll('[data-action="new-policy"]').forEach((button) => button.addEventListener('click', () => policyModal()));
  outlet.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => policyModal(policies.find((policy) => policy.id === button.dataset.edit))));
  outlet.querySelectorAll('[data-action="edit-calendar"]').forEach((button) => button.addEventListener('click', () => calendarModal(calendar)));

  function policyModal(policy = null) {
    const isEdit = Boolean(policy?.id);
    openModal({
      title: isEdit ? 'Edit SLA policy' : 'Add SLA policy',
      description: 'Targets are business minutes. Only one active policy per priority is allowed.',
      size: 'wide',
      body: `
        <form id="sla-form">
          <div class="form-grid">
            <div class="field span-2"><label class="field-label" for="sla-name">Policy name <span class="required">*</span></label><input class="input" id="sla-name" name="name" value="${escapeHtml(policy?.name || '')}" data-autofocus placeholder="e.g. Critical incident response"></div>
            <div class="field"><label class="field-label" for="sla-priority">Priority</label><select class="select" id="sla-priority" name="priority">${PRIORITIES.map((priority) => `<option value="${priority}" ${(policy?.priority || 'MEDIUM') === priority ? 'selected' : ''}>${escapeHtml(humanize(priority))}</option>`).join('')}</select></div>
            <div class="field"><label class="field-label" for="sla-calendar">Business calendar</label><select class="select" id="sla-calendar" name="calendar_id">${(data.calendars || []).map((row) => `<option value="${escapeHtml(row.id)}" ${policy?.calendar_id === row.id ? 'selected' : ''}>${escapeHtml(row.name)}</option>`).join('')}</select></div>
            <div class="field"><label class="field-label" for="sla-response">First response (minutes) <span class="required">*</span></label><input class="input" id="sla-response" name="response_minutes" type="number" min="5" max="10080" value="${escapeHtml(policy?.response_minutes ?? 60)}"></div>
            <div class="field"><label class="field-label" for="sla-resolution">Resolution (minutes) <span class="required">*</span></label><input class="input" id="sla-resolution" name="resolution_minutes" type="number" min="5" max="43200" value="${escapeHtml(policy?.resolution_minutes ?? 480)}"></div>
            <div class="field"><label class="field-label" for="sla-warning">Warning threshold (%)</label><input class="input" id="sla-warning" name="warning_percent" type="number" min="10" max="90" value="${escapeHtml(policy?.warning_percent ?? 25)}"><p class="field-hint">At-risk state begins when this share of the target remains.</p></div>
            <div class="field" style="display:flex;align-items:flex-end"><label class="check"><input type="checkbox" name="active" ${policy?.active !== false ? 'checked' : ''}> <span>Policy is active</span></label></div>
          </div>
          <div id="sla-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="sla-form" type="submit">Save policy</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#sla-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const form = event.target;
          const values = formValues(form);
          const response = Number(values.response_minutes);
          const resolution = Number(values.resolution_minutes);
          if (!values.name.trim()) {
            node.querySelector('#sla-error').innerHTML = formError({ message: 'Enter a policy name.' });
            return;
          }
          if (resolution < response) {
            node.querySelector('#sla-error').innerHTML = formError({ message: 'Resolution target must be at least the first-response target.' });
            return;
          }
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Saving…');
          try {
            await api.saveSlaPolicy({ ...values, id: policy?.id, active: form.elements.active.checked });
            close();
            toast(isEdit ? 'SLA policy updated.' : 'SLA policy created.');
            renderAdminSla({ outlet });
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#sla-error').innerHTML = formError(error);
          }
        });
      }
    });
  }

  function calendarModal(current) {
    const hours = current.working_hours || {};
    openModal({
      title: 'Business calendar',
      description: 'SLA clocks use this calendar. Changes apply to new tickets and future calculations.',
      size: 'wide',
      body: `
        <form id="calendar-form">
          <div class="form-grid">
            <div class="field span-2"><label class="field-label" for="calendar-name">Calendar name</label><input class="input" id="calendar-name" name="name" value="${escapeHtml(current.name || 'Business hours')}"></div>
            <div class="field"><label class="field-label" for="calendar-timezone">Timezone (IANA)</label><input class="input" id="calendar-timezone" name="timezone" value="${escapeHtml(current.timezone || 'UTC')}" placeholder="Europe/London"></div>
            <div class="field"><label class="field-label" for="calendar-holidays">Public holidays</label><input class="input" id="calendar-holidays" name="holidays" value="${escapeHtml((current.holidays || []).join(', '))}" placeholder="2026-12-25, 2026-12-28"><p class="field-hint">Comma-separated ISO dates.</p></div>
          </div>
          <p class="form-section-title" style="margin-top:16px">Working hours</p>
          <div class="day-editor">
            ${DAYS.map(([key, label]) => {
              const window = hours[key];
              return `<div class="day-row" data-day="${key}">
                <label class="check"><input type="checkbox" name="day_${key}" ${window ? 'checked' : ''}> <span>${escapeHtml(label)}</span></label>
                <input class="input" type="time" name="start_${key}" value="${escapeHtml(window?.start || '09:00')}" aria-label="${escapeHtml(label)} start">
                <span class="text-subtle">to</span>
                <input class="input" type="time" name="end_${key}" value="${escapeHtml(window?.end || '18:00')}" aria-label="${escapeHtml(label)} end">
              </div>`;
            }).join('')}
          </div>
          <div id="calendar-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="calendar-form" type="submit">Save calendar</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#calendar-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const form = event.target;
          const working = {};
          for (const [key] of DAYS) {
            if (form.elements[`day_${key}`].checked) {
              working[key] = { start: form.elements[`start_${key}`].value, end: form.elements[`end_${key}`].value };
              if (working[key].end <= working[key].start) {
                node.querySelector('#calendar-error').innerHTML = formError({ message: `${humanize(key)} must end after it starts.` });
                return;
              }
            } else {
              working[key] = null;
            }
          }
          const holidays = String(form.elements.holidays.value || '')
            .split(',').map((value) => value.trim()).filter(Boolean);
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Saving…');
          try {
            await api.saveBusinessCalendar({
              id: current.id,
              name: form.elements.name.value.trim(),
              timezone: form.elements.timezone.value.trim(),
              working_hours: working,
              holidays
            });
            close();
            toast('Business calendar updated.');
            renderAdminSla({ outlet });
          } catch (error) {
            setBusy(button, false);
            node.querySelector('#calendar-error').innerHTML = formError(error);
          }
        });
      }
    });
  }
}
