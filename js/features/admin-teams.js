/**
 * Support teams and their membership rosters.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { escapeHtml, pageHeader, emptyState, errorState, avatar, toast, openModal, confirmDialog, formError } from '../components/ui.js';
import { humanize } from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';

const AVAILABILITY = ['AVAILABLE', 'BUSY', 'AWAY'];
const AVAILABILITY_TONES = { AVAILABLE: 'success', BUSY: 'warning', AWAY: 'neutral' };

export async function renderAdminTeams({ outlet }) {
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:240px;height:22px"></div><div class="skeleton skeleton-card" style="height:400px;margin-top:22px"></div></div>`;
  let teams;
  let departments;
  let members = [];
  try {
    [teams, departments, members] = await Promise.all([
      api.listTeams(),
      api.listDepartments().catch(() => []),
      api.listMembers({ pageSize: 100 }).catch(() => ({ items: [] }))
    ]);
    members = members.items || [];
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Administration', title: 'Support teams' })}${errorState(error, { retry: 'retry-teams' })}</div>`;
    outlet.querySelector('[data-action="retry-teams"]')?.addEventListener('click', () => renderAdminTeams({ outlet }));
    return;
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Administration',
        title: 'Support teams',
        subtitle: 'Teams own queues. Assignment suggestions rank members by skills, availability and capacity.',
        actions: `<button class="btn btn-primary" type="button" data-action="new-team">${icon('plus', { size: 15 })} Add team</button>`
      })}

      <div class="grid grid-2">
        ${teams.length ? teams.map((team) => `
          <article class="card">
            <div class="card-header">
              <div>
                <h2 class="card-title">${escapeHtml(team.name)} ${team.active ? '' : '<span class="badge badge-neutral">Inactive</span>'}</h2>
                <p class="card-subtitle">${escapeHtml(team.department?.name || 'No department')} · ${team.member_count} members${team.auto_assign ? ' · auto-assign on' : ''}</p>
              </div>
              <div style="display:flex;gap:4px">
                <button class="btn btn-sm" type="button" data-manage="${escapeHtml(team.id)}">${icon('users', { size: 14 })} Members</button>
                <button class="btn btn-sm btn-ghost" type="button" data-edit="${escapeHtml(team.id)}" title="Edit team">${icon('edit', { size: 14 })}</button>
                <button class="btn btn-sm btn-ghost" type="button" data-delete="${escapeHtml(team.id)}" title="Delete team">${icon('trash', { size: 14 })}</button>
              </div>
            </div>
            <div class="card-body">
              <div class="dept-stats" style="margin-top:0">
                <div><span class="dept-stat-value">${team.open_tickets}</span><span class="dept-stat-label">Open tickets</span></div>
                <div><span class="dept-stat-value">${team.unassigned}</span><span class="dept-stat-label">Unassigned</span></div>
                <div><span class="dept-stat-value">${team.member_count}</span><span class="dept-stat-label">Members</span></div>
              </div>
              <div class="team-roster">
                ${team.members.length ? team.members.slice(0, 6).map((teamMember) => `
                  <div class="team-roster-item">
                    ${avatar(teamMember.user, 'sm')}
                    <span class="row-list-main"><span class="row-list-title">${escapeHtml(teamMember.user?.full_name || 'Unknown')}${teamMember.is_leader ? ' <span class="badge badge-violet" style="font-size:9px">Lead</span>' : ''}</span><span class="row-list-meta">${(teamMember.skills || []).map((skill) => escapeHtml(humanize(skill))).join(' · ') || 'No skills recorded'}</span></span>
                    <span class="badge badge-${AVAILABILITY_TONES[teamMember.availability_status] || 'neutral'}">${escapeHtml(humanize(teamMember.availability_status || 'AVAILABLE'))}</span>
                  </div>`).join('') : '<p class="text-sm text-subtle">No members yet. Add support agents so tickets can be assigned.</p>'}
                ${team.members.length > 6 ? `<p class="text-xs text-subtle" style="margin-top:8px">+${team.members.length - 6} more members</p>` : ''}
              </div>
            </div>
          </article>`).join('') : `<div class="card" style="grid-column:1/-1">${emptyState({ iconName: 'layers', title: 'No support teams', description: 'Create a team so tickets can be routed to a queue of agents.', action: '<button class="btn btn-primary" type="button" data-action="new-team">Create the first team</button>' })}</div>`}
      </div>
    </div>`;

  outlet.querySelectorAll('[data-action="new-team"]').forEach((button) => button.addEventListener('click', () => teamModal()));
  outlet.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => teamModal(teams.find((team) => team.id === button.dataset.edit))));
  outlet.querySelectorAll('[data-manage]').forEach((button) => button.addEventListener('click', () => rosterModal(teams.find((team) => team.id === button.dataset.manage))));
  outlet.querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', async () => {
    const team = teams.find((row) => row.id === button.dataset.delete);
    const confirmed = await confirmDialog({
      title: 'Delete support team?',
      message: `${team?.name} must have no open tickets and no members before it can be removed.`,
      confirmLabel: 'Delete team',
      onConfirm: async () => { await api.deleteTeam(team.id); }
    });
    if (confirmed) { toast('Team deleted.'); renderAdminTeams({ outlet }); }
  }));

  function teamModal(team = null) {
    const isEdit = Boolean(team?.id);
    openModal({
      title: isEdit ? 'Edit support team' : 'Add support team',
      description: 'Teams route tickets to the right group of agents.',
      body: `
        <form id="team-form">
          <div class="field"><label class="field-label" for="team-name">Team name <span class="required">*</span></label><input class="input" id="team-name" name="name" value="${escapeHtml(team?.name || '')}" data-autofocus></div>
          <div class="field"><label class="field-label" for="team-department">Department</label><select class="select" id="team-department" name="department_id"><option value="">No department</option>${departments.map((dept) => `<option value="${escapeHtml(dept.id)}" ${team?.department_id === dept.id ? 'selected' : ''}>${escapeHtml(dept.name)}</option>`).join('')}</select></div>
          <div class="field"><label class="field-label" for="team-description">Description</label><textarea class="textarea" id="team-description" name="description" rows="2">${escapeHtml(team?.description || '')}</textarea></div>
          <label class="check"><input type="checkbox" name="auto_assign" ${team?.auto_assign ? 'checked' : ''} ${!team && !isEdit ? 'checked' : ''}> <span>Enable auto-assignment suggestions for new tickets</span></label>
          <label class="check" style="margin-top:8px"><input type="checkbox" name="active" ${team?.active !== false ? 'checked' : ''}> <span>Team is active and can receive tickets</span></label>
          <div id="team-error"></div>
        </form>`,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-submit form="team-form" type="submit">Save team</button>',
      onMount: (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);
        node.querySelector('#team-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const form = event.target;
          const values = formValues(form);
          const button = node.querySelector('[data-submit]');
          setBusy(button, true, 'Saving…');
          try {
            await api.saveTeam({
              ...values,
              id: team?.id,
              auto_assign: form.elements.auto_assign.checked,
              active: form.elements.active.checked
            });
            close(); toast(isEdit ? 'Team updated.' : 'Team created.');
            renderAdminTeams({ outlet });
          } catch (error) { setBusy(button, false); node.querySelector('#team-error').innerHTML = formError(error); }
        });
      }
    });
  }

  function rosterModal(team) {
    if (!team) return;
    const existingIds = new Set(team.members.map((member) => member.user_id));
    const available = members.filter((member) => !existingIds.has(member.user_id));

    function body() {
      return `
        <div class="row-list" id="roster-list">
          ${team.members.length ? team.members.map((teamMember) => `
            <div class="row-list-item" style="cursor:default">
              ${avatar(teamMember.user, 'sm')}
              <span class="row-list-main"><span class="row-list-title">${escapeHtml(teamMember.user?.full_name || 'Unknown')} ${teamMember.is_leader ? '<span class="badge badge-violet" style="font-size:9px">Lead</span>' : ''}</span><span class="row-list-meta">${(teamMember.skills || []).join(', ') || 'No skills'} · capacity ${teamMember.capacity}</span></span>
              <span class="row-list-end" style="display:flex;gap:4px">
                <select class="select" data-availability="${escapeHtml(teamMember.id)}" style="width:auto;padding:4px 8px;font-size:11px">${AVAILABILITY.map((status) => `<option value="${status}" ${teamMember.availability_status === status ? 'selected' : ''}>${escapeHtml(humanize(status))}</option>`).join('')}</select>
                <button class="btn btn-sm btn-ghost" type="button" data-leader="${escapeHtml(teamMember.id)}" title="${teamMember.is_leader ? 'Remove leader' : 'Make leader'}">${icon('star', { size: 14 })}</button>
                <button class="btn btn-sm btn-ghost danger" type="button" data-remove="${escapeHtml(teamMember.id)}" title="Remove from team">${icon('trash', { size: 14 })}</button>
              </span>
            </div>`).join('') : '<p class="text-sm text-subtle">This team has no members yet.</p>'}
        </div>
        <form id="roster-form" style="margin-top:16px;border-top:1px solid var(--border);padding-top:14px">
          <p class="form-section-title">Add a member</p>
          <div class="form-grid">
            <div class="field"><label class="field-label" for="roster-user">Person</label><select class="select" id="roster-user" name="user_id">${available.length ? available.map((member) => `<option value="${escapeHtml(member.user_id)}">${escapeHtml(member.full_name)} — ${escapeHtml(member.role_name || 'Member')}</option>`).join('') : '<option value="">Everyone is already in this team</option>'}</select></div>
            <div class="field"><label class="field-label" for="roster-skills">Skills</label><input class="input" id="roster-skills" name="skills" placeholder="hardware, network, macOS"></div>
            <div class="field"><label class="field-label" for="roster-capacity">Capacity</label><input class="input" id="roster-capacity" name="capacity" type="number" min="1" max="50" value="10"></div>
            <div class="field"><label class="field-label" for="roster-status">Availability</label><select class="select" id="roster-status" name="availability_status">${AVAILABILITY.map((status) => `<option value="${status}">${escapeHtml(humanize(status))}</option>`).join('')}</select></div>
          </div>
          <label class="check" style="margin-top:8px"><input type="checkbox" name="is_leader"> <span>Team leader</span></label>
          <button class="btn btn-primary btn-sm" type="submit" style="margin-top:12px">Add member</button>
          <div id="roster-error"></div>
        </form>`;
    }

    openModal({
      title: `${team.name} roster`,
      description: 'Skills and capacity feed the assignment recommendation score.',
      size: 'wide',
      body: body(),
      footer: '<button class="btn" data-close>Done</button>',
      onMount: async (node, close) => {
        node.querySelector('[data-close]').addEventListener('click', close);

        const refresh = async () => {
          const teams = await api.listTeams();
          const next = teams.find((row) => row.id === team.id);
          if (next) Object.assign(team, next);
          close();
          renderAdminTeams({ outlet });
          setTimeout(() => rosterModal(team), 120);
        };

        node.querySelectorAll('[data-availability]').forEach((select) => select.addEventListener('change', async () => {
          select.disabled = true;
          try { await api.updateTeamMember(select.dataset.availability, { availability_status: select.value }); toast('Availability updated.'); }
          catch (error) { toast(error.message || 'Could not update availability.', { type: 'error' }); select.disabled = false; }
        }));
        node.querySelectorAll('[data-leader]').forEach((button) => button.addEventListener('click', async () => {
          const member = team.members.find((row) => row.id === button.dataset.leader);
          button.disabled = true;
          try { await api.updateTeamMember(member.id, { is_leader: !member.is_leader }); await refresh(); }
          catch (error) { toast(error.message || 'Could not update the leader.', { type: 'error' }); button.disabled = false; }
        }));
        node.querySelectorAll('[data-remove]').forEach((button) => button.addEventListener('click', async () => {
          const confirmed = await confirmDialog({
            title: 'Remove from team?',
            message: 'Their open tickets stay in the team queue and can be reassigned.',
            confirmLabel: 'Remove member',
            onConfirm: async () => { await api.removeTeamMember(button.dataset.remove); }
          });
          if (confirmed) { toast('Member removed.'); await refresh(); }
        }));
        node.querySelector('#roster-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const form = event.target;
          const values = formValues(form);
          if (!values.user_id) { node.querySelector('#roster-error').innerHTML = formError({ message: 'There is nobody left to add.' }); return; }
          const button = node.querySelector('#roster-form button[type="submit"]');
          try {
            await api.addTeamMember(team.id, {
              user_id: values.user_id,
              skills: values.skills.split(',').map((skill) => skill.trim().toLowerCase()).filter(Boolean),
              capacity: Math.min(50, Math.max(1, Number(values.capacity) || 10)),
              availability_status: values.availability_status,
              is_leader: form.elements.is_leader.checked
            });
            toast('Member added to the team.');
            await refresh();
          } catch (error) { node.querySelector('#roster-error').innerHTML = formError(error); }
        });
      }
    });
  }
}
