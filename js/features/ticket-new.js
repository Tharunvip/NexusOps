/**
 * Ticket creation form. Supports incidents and catalogue-driven service
 * requests, with optional evidence attachments read as data URLs in demo mode.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { navigate } from '../lib/router.js';
import { formValues, setBusy, showErrors } from '../lib/dom.js';
import { escapeHtml, pageHeader, toast, infoRow } from '../components/ui.js';
import { formatBytes, formatDateTime } from '../lib/format.js';
import { currentOrg, currentUser, getActiveRole } from '../lib/store.js';

export async function renderNewTicket({ outlet, query = {} }) {
  const user = currentUser();
  const org = currentOrg();
  const role = getActiveRole();
  let catalogData;
  try {
    catalogData = await api.getRequestCatalog();
  } catch (error) {
    catalogData = { categories: [], catalog: [], teams: [] };
  }
  const categories = catalogData.categories || [];
  const catalog = catalogData.catalog || [];
  const initialType = query.type === 'SERVICE_REQUEST' ? 'SERVICE_REQUEST' : 'INCIDENT';
  const initialCategory = query.category || '';
  const initialCatalog = query.catalog || '';
  const isStaff = ['IT_MANAGER', 'ORGANISATION_ADMIN', 'TEAM_LEADER'].includes(role);

  outlet.innerHTML = `
    <div class="page" style="max-width:1040px">
      ${pageHeader({
        eyebrow: 'Service desk',
        title: 'Raise a ticket',
        subtitle: 'Describe what you need. Clear details help the team resolve it faster.',
        actions: '<a class="btn" href="#/tickets">Cancel</a>'
      })}
      <div class="dash-grid">
        <form class="card col-8" id="new-ticket-form" novalidate>
          <div class="card-body">
            <div id="form-alert"></div>

            <div class="field" style="margin-bottom:20px">
              <span class="field-label">What do you need?</span>
              <div class="radio-cards" role="radiogroup" aria-label="Ticket type">
                <label class="radio-card ${initialType === 'INCIDENT' ? 'active' : ''}">
                  <input type="radio" name="type" value="INCIDENT" ${initialType === 'INCIDENT' ? 'checked' : ''}>
                  <span class="radio-card-icon" style="color:var(--danger-600);background:var(--danger-50)">${icon('alert-triangle', { size: 18 })}</span>
                  <span><strong>Something is broken</strong><span>Incident — report an outage or fault</span></span>
                </label>
                <label class="radio-card ${initialType === 'SERVICE_REQUEST' ? 'active' : ''}">
                  <input type="radio" name="type" value="SERVICE_REQUEST" ${initialType === 'SERVICE_REQUEST' ? 'checked' : ''}>
                  <span class="radio-card-icon" style="color:var(--brand-600);background:var(--brand-50)">${icon('clipboard', { size: 18 })}</span>
                  <span><strong>I need something</strong><span>Service request — hardware, access or software</span></span>
                </label>
              </div>
            </div>

            <div class="form-grid">
              <div class="field span-2" id="catalog-field" style="display:${initialType === 'SERVICE_REQUEST' ? '' : 'none'}">
                <label class="field-label" for="catalog_id">Request type</label>
                <select class="select" id="catalog_id" name="catalog_id">
                  <option value="">Choose a catalogue item (optional)</option>
                  ${catalog.map((item) => `<option value="${escapeHtml(item.id)}" ${initialCatalog === item.id ? 'selected' : ''}>${escapeHtml(item.name)} — ${escapeHtml(item.description || '')}</option>`).join('')}
                </select>
                <p class="field-hint">Catalogue requests may require approval before fulfilment.</p>
              </div>

              <div class="field">
                <label class="field-label" for="category_id">Category <span class="required">*</span></label>
                <select class="select" id="category_id" name="category_id" required>
                  <option value="">Choose a category</option>
                  ${categories.map((cat) => `<option value="${escapeHtml(cat.id)}" data-kind="${escapeHtml(cat.kind)}" ${initialCategory === cat.id ? 'selected' : ''}>${escapeHtml(cat.name)}</option>`).join('')}
                </select>
                <p class="field-error"></p>
              </div>

              <div class="field">
                <label class="field-label" for="priority">Priority ${isStaff ? '' : '<span class="text-subtle">(set by category)</span>'}</label>
                <select class="select" id="priority" name="priority" ${isStaff ? '' : 'disabled'}>
                  ${['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((p) => `<option value="${p}" ${p === 'MEDIUM' ? 'selected' : ''}>${p[0]}${p.slice(1).toLowerCase()}</option>`).join('')}
                </select>
                <p class="field-hint">${isStaff ? 'Priority drives the SLA target.' : 'Your organisation lets the category decide priority.'}</p>
              </div>

              <div class="field span-2">
                <label class="field-label" for="title">Subject <span class="required">*</span></label>
                <input class="input" id="title" name="title" maxlength="160" placeholder="A short, specific summary" value="${escapeHtml(query.title || '')}" required>
                <p class="field-hint"><span data-count="title">0</span>/160 characters</p>
                <p class="field-error"></p>
              </div>

              <div class="field span-2">
                <label class="field-label" for="description">Description <span class="required">*</span></label>
                <textarea class="textarea" id="description" name="description" rows="6" maxlength="8000" placeholder="What happened? Include error messages, when it started and what you already tried." required></textarea>
                <p class="field-hint">At least 15 characters. Do not include passwords or personal data.</p>
                <p class="field-error"></p>
              </div>

              <div class="field span-2" id="if-catalog-fields" style="display:none">
                <div class="form-section" style="margin:0;padding:16px;border:1px solid var(--border);border-radius:var(--radius-lg);background:var(--surface-muted)">
                  <p class="form-section-title">Request details</p>
                  <div class="form-grid" id="catalog-field-list"></div>
                </div>
              </div>

              <div class="field">
                <label class="field-label" for="impact">Impact</label>
                <select class="select" id="impact" name="impact">
                  <option value="LOW">Just me</option>
                  <option value="MEDIUM" selected>My team</option>
                  <option value="HIGH">Multiple teams</option>
                  <option value="CRITICAL">Organisation-wide</option>
                </select>
              </div>
              <div class="field">
                <label class="field-label" for="urgency">Urgency</label>
                <select class="select" id="urgency" name="urgency">
                  <option value="LOW">Can wait</option>
                  <option value="MEDIUM" selected>Normal</option>
                  <option value="HIGH">Time-sensitive</option>
                  <option value="CRITICAL">Business stopped</option>
                </select>
              </div>

              <div class="field span-2">
                <span class="field-label">Attachments <span class="text-subtle">(optional, max 3 files, 5 MB each)</span></span>
                <label class="file-drop" id="file-drop" for="attachments">
                  ${icon('paperclip', { size: 20 })}
                  <span><strong>Drop files here or click to browse</strong><span>Screenshots, logs or photos</span></span>
                  <input type="file" id="attachments" name="attachments" multiple hidden accept="image/*,.pdf,.txt,.log,.csv,.doc,.docx">
                </label>
                <div class="file-list" id="file-list"></div>
              </div>
            </div>
          </div>
          <div class="card-footer" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
            <span class="text-xs text-subtle">${icon('lock', { size: 12 })} Submitted as ${escapeHtml(user?.full_name || '')}</span>
            <div style="display:flex;gap:8px">
              <a class="btn" href="#/tickets">Cancel</a>
              <button class="btn btn-primary" type="submit" id="submit-ticket">Submit ticket</button>
            </div>
          </div>
        </form>

        <aside class="sticky-side col-4">
          <div class="card">
            <div class="card-header"><h2 class="card-title">Good tickets get solved faster</h2></div>
            <div class="card-body" style="padding-top:6px">
              <div class="timeline">
                <div class="timeline-item"><span class="timeline-marker">1</span><div class="timeline-content"><p class="timeline-text">Use a specific subject — “VPN disconnects every 10 minutes”, not “Help”.</p></div></div>
                <div class="timeline-item"><span class="timeline-marker">2</span><div class="timeline-content"><p class="timeline-text">Include the exact error, when it started and who is affected.</p></div></div>
                <div class="timeline-item"><span class="timeline-marker">3</span><div class="timeline-content"><p class="timeline-text">Attach a screenshot or log if you have one. Never attach passwords.</p></div></div>
              </div>
            </div>
          </div>
          <div class="card" style="margin-top:12px">
            <div class="card-header"><h2 class="card-title">What happens next?</h2></div>
            <div class="card-body" style="padding-top:6px">
              ${infoRow('Queue routing', 'Category chooses the support team')}
              ${infoRow('SLA target', 'Starts when you submit')}
              ${infoRow('Approvals', 'Catalogue requests may need approval')}
              ${infoRow('Contact', 'Updates arrive in-app and by notification')}
            </div>
          </div>
          <div class="card" style="margin-top:12px">
            <div class="card-body">
              <div style="display:flex;gap:10px;align-items:flex-start">
                <span class="stat-icon brand" style="flex-shrink:0">${icon('book', { size: 16 })}</span>
                <div><p style="font-weight:600;font-size:12px">Check the knowledge base first</p><p class="text-xs text-secondary" style="margin-top:3px">Many common issues have a self-service fix.</p><a class="btn btn-sm" style="margin-top:10px" href="#/knowledge">Browse articles</a></div>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>`;

  const form = outlet.querySelector('#new-ticket-form');
  const typeRadios = [...form.querySelectorAll('input[name="type"]')];
  const catalogField = outlet.querySelector('#catalog-field');
  const catalogFieldsWrap = outlet.querySelector('#if-catalog-fields');
  const catalogFieldList = outlet.querySelector('#catalog-field-list');
  const files = [];
  const fileList = outlet.querySelector('#file-list');
  const fileDrop = outlet.querySelector('#file-drop');
  const titleInput = outlet.querySelector('#title');
  const description = outlet.querySelector('#description');

  const updateCount = () => {
    outlet.querySelector('[data-count="title"]').textContent = titleInput.value.length;
  };
  titleInput.addEventListener('input', updateCount);
  updateCount();

  const syncType = () => {
    const type = typeRadios.find((r) => r.checked)?.value || 'INCIDENT';
    catalogField.style.display = type === 'SERVICE_REQUEST' ? '' : 'none';
    for (const card of form.querySelectorAll('.radio-card')) {
      card.classList.toggle('active', card.querySelector('input').checked);
    }
    syncCatalog();
  };
  typeRadios.forEach((radio) => radio.addEventListener('change', syncType));

  const selectedCatalog = () => catalog.find((item) => item.id === form.querySelector('#catalog_id').value);

  function syncCatalog() {
    const item = selectedCatalog();
    if (!item) { catalogFieldsWrap.style.display = 'none'; return; }
    const categorySelect = form.querySelector('#category_id');
    if (item.category_id) categorySelect.value = item.category_id;
    catalogFieldsWrap.style.display = '';
    catalogFieldList.innerHTML = (item.form_fields || []).map((field) => {
      const id = `cf_${field.key}`;
      let control;
      if (field.type === 'textarea') control = `<textarea class="textarea" id="${id}" name="cf_${escapeHtml(field.key)}" rows="3" ${field.required ? 'required' : ''}></textarea>`;
      else if (field.type === 'select') control = `<select class="select" id="${id}" name="cf_${escapeHtml(field.key)}" ${field.required ? 'required' : ''}><option value="">Choose…</option>${(field.options || []).map((opt) => `<option value="${escapeHtml(opt)}">${escapeHtml(opt)}</option>`).join('')}</select>`;
      else control = `<input class="input" id="${id}" name="cf_${escapeHtml(field.key)}" type="${field.type === 'date' ? 'date' : 'text'}" ${field.required ? 'required' : ''}>`;
      return `<div class="field ${field.type === 'textarea' ? 'span-2' : ''}"><label class="field-label" for="${id}">${escapeHtml(field.label)}${field.required ? ' <span class="required">*</span>' : ''}</label>${control}</div>`;
    }).join('');
  }
  form.querySelector('#catalog_id').addEventListener('change', syncCatalog);
  syncType();

  function renderFiles() {
    fileList.innerHTML = files.map((file, index) => `
      <div class="file-item"><span class="attachment-icon">${icon('file-text', { size: 15 })}</span><span style="flex:1;min-width:0"><span class="name">${escapeHtml(file.name)}</span><span class="size">${formatBytes(file.size)}</span></span><button class="btn btn-ghost btn-sm" type="button" data-remove-file="${index}" aria-label="Remove ${escapeHtml(file.name)}">${icon('x', { size: 14 })}</button></div>`).join('');
  }
  function addFiles(list) {
    for (const file of [...list]) {
      if (files.length >= 3) { toast('You can attach up to 3 files.', { type: 'warning' }); break; }
      if (file.size > 5 * 1024 * 1024) { toast(`${file.name} is larger than 5 MB.`, { type: 'warning' }); continue; }
      files.push(file);
    }
    renderFiles();
  }
  fileDrop.addEventListener('dragover', (e) => { e.preventDefault(); fileDrop.classList.add('dragover'); });
  fileDrop.addEventListener('dragleave', () => fileDrop.classList.remove('dragover'));
  fileDrop.addEventListener('drop', (e) => { e.preventDefault(); fileDrop.classList.remove('dragover'); addFiles(e.dataTransfer.files); });
  outlet.querySelector('#attachments').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  fileList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-file]');
    if (btn) { files.splice(Number(btn.dataset.removeFile), 1); renderFiles(); }
  });

  const toDataUrl = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = formValues(form);
    const errors = {};
    if (!values.category_id) errors.category_id = 'Choose a category.';
    if (String(values.title || '').trim().length < 6) errors.title = 'Write a subject of at least 6 characters.';
    if (String(values.description || '').trim().length < 15) errors.description = 'Describe the issue in at least 15 characters.';
    showErrors(form, errors);
    if (Object.keys(errors).length) return;

    const item = selectedCatalog();
    const formData = {};
    if (item) {
      for (const field of item.form_fields || []) {
        const value = values[`cf_${field.key}`];
        if (field.required && !String(value || '').trim()) {
          toast(`Complete “${field.label}”.`, { type: 'warning' });
          return;
        }
        if (value) formData[field.key] = value;
      }
    }

    const button = outlet.querySelector('#submit-ticket');
    setBusy(button, true, 'Submitting…');
    try {
      const attachments = [];
      for (const file of files) {
        attachments.push({ file_name: file.name, mime_type: file.type || 'application/octet-stream', size_bytes: file.size, data_url: await toDataUrl(file) });
      }
      const result = await api.createTicket({
        type: item ? 'SERVICE_REQUEST' : (values.type || 'INCIDENT'),
        catalog_id: item?.id || null,
        form_data: formData,
        category_id: values.category_id,
        title: String(values.title).trim(),
        description: String(values.description).trim(),
        priority: values.priority || undefined,
        impact: values.impact,
        urgency: values.urgency,
        attachments
      });
      toast(`${result.ticket_number || result.ticket?.ticket_number || 'Ticket'} submitted.`);
      navigate(`/tickets/${result.id || result.ticket?.id}`);
    } catch (error) {
      setBusy(button, false);
      outlet.querySelector('#form-alert').innerHTML = `<div class="alert alert-danger"><div><p class="alert-title">${escapeHtml(error.message || 'The ticket could not be submitted.')}</p>${error.code ? `<p class="alert-desc">Reference: ${escapeHtml(error.code)}</p>` : ''}</div></div>`;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
}
