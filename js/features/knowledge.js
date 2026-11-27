/**
 * Knowledge base: searchable guidance for employees and a publishing workflow
 * for staff who can manage articles.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { navigate } from '../lib/router.js';
import { currentOrg } from '../lib/store.js';
import {
  escapeHtml, pageHeader, emptyState, errorState, pagination, toast,
  openModal, avatar, confirmDialog, formError
} from '../components/ui.js';
import { formatDate, timeAgo, humanize } from '../lib/format.js';
import { formValues, setBusy } from '../lib/dom.js';

const STATUS_TONES = { PUBLISHED: 'success', DRAFT: 'warning', ARCHIVED: 'neutral' };

export async function renderKnowledge({ outlet, query = {} }) {
  const filters = {
    q: query.q || '',
    category: query.category || '',
    status: query.status || 'ALL',
    mine: query.mine === 'true',
    page: Number(query.page) || 1
  };

  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:260px;height:22px"></div><div class="grid grid-3" style="margin-top:22px">${'<div class="skeleton skeleton-card" style="height:190px"></div>'.repeat(6)}</div></div>`;

  let result;
  try {
    result = await api.listArticles({ ...filters, pageSize: 9 });
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Service management', title: 'Knowledge base' })}${errorState(error, { retry: 'retry-kb' })}</div>`;
    outlet.querySelector('[data-action="retry-kb"]')?.addEventListener('click', () => renderKnowledge({ outlet, query }));
    return;
  }

  function apply(patch = {}) {
    const next = { ...filters, ...patch };
    const params = {};
    if (next.q) params.q = next.q;
    if (next.category) params.category = next.category;
    if (next.status !== 'ALL') params.status = next.status;
    if (next.mine) params.mine = 'true';
    if (next.page > 1) params.page = next.page;
    navigate('/knowledge', { query: params });
  }

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Service management',
        title: 'Knowledge base',
        subtitle: 'Answers, runbooks and self-service guidance. Employees only see published, organisation-wide articles.',
        actions: result.can_manage ? `<button class="btn btn-primary" type="button" data-action="new-article">${icon('plus', { size: 15 })} New article</button>` : ''
      })}

      <form class="filter-bar" id="kb-filters">
        <div class="filter-search">
          ${icon('search', { size: 15 })}
          <input class="input" type="search" name="q" value="${escapeHtml(filters.q)}" placeholder="Search guidance, symptoms or fixes…" aria-label="Search the knowledge base" data-autofocus>
        </div>
        <select class="select filter-select" name="category" aria-label="Category">
          <option value="">All categories</option>
          ${(result.categories || []).map((category) => `<option value="${escapeHtml(category)}" ${filters.category === category ? 'selected' : ''}>${escapeHtml(category)}</option>`).join('')}
        </select>
        ${result.can_manage ? `<select class="select filter-select" name="status" aria-label="Publication status">
          ${['ALL', 'PUBLISHED', 'DRAFT', 'ARCHIVED'].map((status) => `<option value="${status}" ${filters.status === status ? 'selected' : ''}>${status === 'ALL' ? 'All statuses' : escapeHtml(humanize(status))}</option>`).join('')}
        </select>` : ''}
        <button class="btn" type="submit">Search</button>
        ${result.can_manage ? `<button class="btn btn-ghost" type="button" data-action="mine">${icon('user', { size: 14 })} ${filters.mine ? 'All authors' : 'My articles'}</button>` : ''}
      </form>

      ${result.items.length ? `
        <div class="grid grid-3" style="margin-top:16px">
          ${result.items.map((article) => `
            <a class="card kb-card" href="#/knowledge/${escapeHtml(article.id)}">
              <div class="card-body">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                  <span class="badge badge-info">${escapeHtml(article.category || 'General')}</span>
                  ${result.can_manage ? `<span class="badge badge-${STATUS_TONES[article.status] || 'neutral'}">${escapeHtml(humanize(article.status))}</span>` : ''}
                </div>
                <h2 class="kb-card-title">${escapeHtml(article.title)}</h2>
                <p class="kb-card-summary">${escapeHtml(article.summary || '')}</p>
                <div class="kb-card-footer">
                  <span class="user-cell">${avatar(article.author, 'xs')}<span class="user-cell-text"><span class="user-cell-name">${escapeHtml(article.author?.full_name || 'NexusOps')}</span><span class="user-cell-sub">${escapeHtml(timeAgo(article.updated_at))}</span></span></span>
                  <span class="text-xs text-subtle">${icon('thumbs-up', { size: 12 })} ${article.helpful_count || 0}</span>
                </div>
              </div>
            </a>`).join('')}
        </div>
        ${result.pages > 1 ? `<div class="card" style="margin-top:14px"><div class="card-body" style="padding:10px 14px">${pagination(result, 'kb-page')}</div></div>` : ''}
      ` : `<div class="card" style="margin-top:16px">${emptyState({
        iconName: 'book',
        title: filters.q ? 'No articles match your search' : 'No guidance published yet',
        description: filters.q ? 'Try fewer words or a different category.' : result.can_manage ? 'Publish an article so employees can solve common issues themselves.' : 'The support team has not published guidance yet.',
        action: result.can_manage ? '<button class="btn btn-primary" type="button" data-action="new-article">Write an article</button>' : '<a class="btn" href="#/tickets/new">Raise a ticket</a>'
      })}</div>`}
    </div>`;

  outlet.querySelector('#kb-filters').addEventListener('submit', (event) => {
    event.preventDefault();
    const values = formValues(event.target);
    apply({ q: values.q.trim(), category: values.category, status: values.status || 'ALL', page: 1 });
  });
  outlet.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => apply({ page: Number(button.dataset.page) })));
  outlet.querySelectorAll('[data-action="new-article"]').forEach((button) => button.addEventListener('click', () => openArticleModal({ onSaved: () => apply({}) })));
  outlet.querySelector('[data-action="mine"]')?.addEventListener('click', () => apply({ mine: !filters.mine, page: 1 }));
}

export function openArticleModal({ article = null, onSaved } = {}) {
  const isEdit = Boolean(article?.id);
  openModal({
    title: isEdit ? 'Edit article' : 'New knowledge article',
    description: isEdit ? 'Publishing an update notifies nobody; employees see it immediately.' : 'Write practical guidance. Drafts are only visible to staff who can manage the knowledge base.',
    size: 'wide',
    body: `
      <form id="article-form">
        <div class="form-grid">
          <div class="field span-2">
            <label class="field-label" for="article-title">Title <span class="required">*</span></label>
            <input class="input" id="article-title" name="title" value="${escapeHtml(article?.title || '')}" data-autofocus placeholder="How to reset your VPN profile">
          </div>
          <div class="field">
            <label class="field-label" for="article-category">Category</label>
            <input class="input" id="article-category" name="category" value="${escapeHtml(article?.category || 'General')}" list="article-categories" placeholder="Network">
            <datalist id="article-categories"><option value="Network"><option value="Hardware"><option value="Software"><option value="Accounts & access"><option value="Security"><option value="General"></datalist>
          </div>
          <div class="field">
            <label class="field-label" for="article-visibility">Visibility</label>
            <select class="select" id="article-visibility" name="visibility">
              <option value="ALL" ${article?.visibility !== 'STAFF' ? 'selected' : ''}>Everyone in the organisation</option>
              <option value="STAFF" ${article?.visibility === 'STAFF' ? 'selected' : ''}>Support staff only</option>
            </select>
          </div>
          <div class="field span-2">
            <label class="field-label" for="article-summary">Summary</label>
            <input class="input" id="article-summary" name="summary" value="${escapeHtml(article?.summary || '')}" placeholder="One or two sentences shown on the article card.">
          </div>
          <div class="field span-2">
            <label class="field-label" for="article-body">Article body <span class="required">*</span></label>
            <textarea class="textarea" id="article-body" name="body" rows="12" placeholder="Explain the symptoms, then the steps in order. Include what to do if the fix does not work.">${escapeHtml(article?.body || '')}</textarea>
            <p class="field-hint">Plain text. Separate paragraphs with a blank line. At least 40 characters.</p>
          </div>
          <div class="field">
            <label class="field-label" for="article-status">Publication status</label>
            <select class="select" id="article-status" name="status">
              <option value="DRAFT" ${(!article || article.status === 'DRAFT') ? 'selected' : ''}>Draft</option>
              <option value="PUBLISHED" ${article?.status === 'PUBLISHED' ? 'selected' : ''}>Published</option>
              <option value="ARCHIVED" ${article?.status === 'ARCHIVED' ? 'selected' : ''}>Archived</option>
            </select>
          </div>
        </div>
        <div id="article-error"></div>
      </form>`,
    footer: `<button class="btn" data-close>Cancel</button>${isEdit ? '<button class="btn btn-danger" type="button" data-delete>Delete</button>' : ''}<button class="btn btn-primary" data-submit form="article-form" type="submit">${isEdit ? 'Save changes' : 'Create article'}</button>`,
    onMount: (node, close) => {
      node.querySelector('[data-close]').addEventListener('click', close);
      node.querySelector('[data-delete]')?.addEventListener('click', async () => {
        const confirmed = await confirmDialog({
          title: 'Delete this article?',
          message: 'The article will be removed from the knowledge base. This cannot be undone.',
          confirmLabel: 'Delete article',
          onConfirm: async () => { await api.deleteArticle(article.id); }
        });
        if (confirmed) { close(); toast('Article deleted.'); onSaved?.('deleted'); }
      });
      node.querySelector('#article-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const values = formValues(event.target);
        if (values.title.trim().length < 6) {
          node.querySelector('#article-error').innerHTML = formError({ message: 'Give the article a descriptive title (at least 6 characters).' });
          return;
        }
        if (values.body.trim().length < 40) {
          node.querySelector('#article-error').innerHTML = formError({ message: 'Add at least 40 characters of guidance.' });
          return;
        }
        const button = node.querySelector('[data-submit]');
        setBusy(button, true, 'Saving…');
        try {
          const saved = await api.saveArticle({ ...values, id: article?.id });
          close();
          toast(isEdit ? 'Article updated.' : 'Article created.');
          onSaved?.(saved);
        } catch (error) {
          setBusy(button, false);
          node.querySelector('#article-error').innerHTML = formError(error);
        }
      });
    }
  });
}

export async function renderKnowledgeArticle({ outlet, params }) {
  const tz = currentOrg()?.timezone;
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:300px;height:24px"></div><div class="skeleton skeleton-card" style="height:420px;margin-top:22px"></div></div>`;
  let data;
  try {
    data = await api.getArticle(params.id);
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Knowledge base', title: 'Article unavailable' })}${errorState(error)}<a class="btn" href="#/knowledge">Back to knowledge base</a></div>`;
    return;
  }

  const article = data.article;
  function render() {
    outlet.innerHTML = `
      <div class="page">
        ${pageHeader({
          eyebrow: 'Knowledge base',
          title: article.title,
          subtitle: article.summary,
          actions: `<a class="btn" href="#/knowledge">${icon('arrow-left', { size: 15 })} All articles</a>${data.can_manage ? `<button class="btn" type="button" data-action="edit">${icon('edit', { size: 15 })} Edit</button>` : ''}`
        })}

        <div class="dash-grid">
          <article class="card col-8">
            <div class="card-body">
              <div class="article-meta">
                <span class="badge badge-info">${escapeHtml(article.category || 'General')}</span>
                <span class="text-xs text-subtle">By ${escapeHtml(article.author?.full_name || 'NexusOps')}</span>
                <span class="text-xs text-subtle">Updated ${escapeHtml(formatDate(article.updated_at, { timeZone: tz }))} · ${escapeHtml(timeAgo(article.updated_at))}</span>
                ${data.can_manage ? `<span class="badge badge-${STATUS_TONES[article.status] || 'neutral'}">${escapeHtml(humanize(article.status))}</span>` : ''}
              </div>
              <div class="article-body">
                ${String(article.body || '').split(/\n{2,}/).map((paragraph) => `<p>${escapeHtml(paragraph).replaceAll('\n', '<br>')}</p>`).join('')}
              </div>
              <div class="article-feedback">
                <div>
                  <p class="article-feedback-title">Was this article helpful?</p>
                  <p class="text-xs text-subtle">${article.helpful_count || 0} people found this useful.</p>
                </div>
                <div style="display:flex;gap:8px">
                  <button class="btn btn-sm" type="button" data-rate="1">${icon('thumbs-up', { size: 14 })} Yes</button>
                  <button class="btn btn-sm" type="button" data-rate="0">${icon('thumbs-down', { size: 14 })} No</button>
                </div>
              </div>
            </div>
          </article>

          <aside class="col-4">
            <div class="card">
              <div class="card-header"><h2 class="card-title">Article details</h2></div>
              <div class="card-body" style="padding-top:4px">
                <div class="info-row"><span class="info-label">Category</span><span class="info-value">${escapeHtml(article.category || 'General')}</span></div>
                <div class="info-row"><span class="info-label">Author</span><span class="info-value">${escapeHtml(article.author?.full_name || 'NexusOps')}</span></div>
                <div class="info-row"><span class="info-label">Published</span><span class="info-value">${escapeHtml(formatDate(article.published_at, { timeZone: tz }))}</span></div>
                <div class="info-row"><span class="info-label">Visibility</span><span class="info-value">${escapeHtml(article.visibility === 'STAFF' ? 'Support staff' : 'Everyone')}</span></div>
                <div class="info-row"><span class="info-label">Helpful votes</span><span class="info-value">${article.helpful_count || 0}</span></div>
              </div>
            </div>
            ${data.related?.length ? `
              <div class="card" style="margin-top:12px">
                <div class="card-header"><h2 class="card-title">Related articles</h2></div>
                <div class="card-body" style="padding-top:4px">
                  ${data.related.map((related) => `<a class="row-list-item" href="#/knowledge/${escapeHtml(related.id)}"><span class="row-list-main"><span class="row-list-title">${escapeHtml(related.title)}</span><span class="row-list-meta">${escapeHtml(related.summary || '')}</span></span>${icon('chevron-right', { size: 14 })}</a>`).join('')}
                </div>
              </div>` : ''}
            <div class="card" style="margin-top:12px">
              <div class="card-body">
                <p class="text-sm" style="font-weight:600;margin-bottom:6px">Still stuck?</p>
                <p class="text-xs text-subtle" style="margin-bottom:12px">Raise a ticket and the support team can pick it up with the context above.</p>
                <a class="btn btn-primary btn-sm" href="#/tickets/new">${icon('plus', { size: 14 })} Raise a ticket</a>
              </div>
            </div>
          </aside>
        </div>
      </div>`;

    outlet.querySelector('[data-action="edit"]')?.addEventListener('click', () => openArticleModal({
      article,
      onSaved: (saved) => { if (saved === 'deleted') navigate('/knowledge'); else renderKnowledgeArticle({ outlet, params }); }
    }));
    outlet.querySelectorAll('[data-rate]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          const response = await api.rateArticle(article.id, { helpful: button.dataset.rate === '1' });
          toast(response.already ? 'You have already rated this article.' : 'Thanks — your feedback was recorded.');
          renderKnowledgeArticle({ outlet, params });
        } catch (error) {
          toast(error.message || 'Feedback could not be recorded.', { type: 'error' });
        }
      });
    });
  }
  render();
}
