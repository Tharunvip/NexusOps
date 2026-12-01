import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Route, useNavigate, useParams } from 'react-router-dom';
import { rpc } from './api.js';
import { useAuth } from './auth-context.jsx';
import { Alert, Loading } from './components.jsx';

const EMPTY_LIST = Object.freeze([]);

function Page({ eyebrow, title, subtitle, actions, children }) {
  return (
    <section className="react-page">
      <header className="react-page-header">
        <div>
          {eyebrow && <p className="page-eyebrow">{eyebrow}</p>}
          <h1>{title}</h1>
          {subtitle && <p className="react-muted">{subtitle}</p>}
        </div>
        {actions && <div className="react-page-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

function useRemote(action, payload = {}) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const body = useMemo(() => payload, [JSON.stringify(payload)]);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await rpc(action, body);
      setData(result);
      return result;
    } catch (requestError) {
      setError(requestError.message || 'The request could not be completed.');
      return null;
    } finally {
      setLoading(false);
    }
  }, [action, body]);
  useEffect(() => { refresh(); }, [refresh]);
  return { data, error, loading, refresh, setData };
}

function RemoteState({ loading, error, onRetry }) {
  if (loading) return <Loading message="Loading…" />;
  if (error) return <Alert>{error} <button className="btn btn-sm" onClick={onRetry}>Retry</button></Alert>;
  return null;
}

function valueText(value) {
  if (value == null || value === '') return '—';
  if (typeof value === 'object') return Array.isArray(value) ? `${value.length} items` : JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

function downloadCsv(filename, contents) {
  const blob = new Blob([contents], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function rowsFrom(data, keys = []) {
  if (Array.isArray(data)) return data;
  for (const key of [...keys, 'items', 'tickets', 'approvals', 'assets', 'articles', 'members', 'departments', 'teams', 'categories', 'policies', 'rules', 'organisations', 'subscriptions', 'notifications', 'logs', 'grants', 'users']) {
    if (Array.isArray(data?.[key])) return data[key];
  }
  return [];
}

function DataTable({ rows, onEdit, onDelete, actions = [], empty = 'No records found.' }) {
  const columns = useMemo(() => {
    const all = [...new Set(rows.flatMap((row) => Object.keys(row || {})))];
    return all.filter((key) => !['id', 'organisation_id', 'user_id', 'metadata', 'custom_fields', 'raw'].includes(key))
      .slice(0, 6);
  }, [rows]);
  if (!rows.length) return <div className="react-empty">{empty}</div>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr>{columns.map((key) => <th key={key}>{key.replaceAll('_', ' ')}</th>)}{(onEdit || onDelete || actions.length > 0) && <th>Actions</th>}</tr></thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={row.id || row.membership_id || row.ticket_id || index}>
              {columns.map((key) => <td key={key}>{valueText(row[key])}</td>)}
              {(onEdit || onDelete || actions.length > 0) && (
                <td className="react-row-actions">
                  {onEdit && <button className="btn btn-sm" onClick={() => onEdit(row)}>Edit</button>}
                  {onDelete && <button className="btn btn-sm btn-danger" onClick={() => onDelete(row)}>Delete</button>}
                  {actions.map((action) => {
                    const label = typeof action.label === 'function' ? action.label(row) : action.label;
                    return <button className="btn btn-sm" key={label} onClick={() => action.run(row)}>{label}</button>;
                  })}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function JsonEditor({ title, initialValue, onClose, onSave, busy, error }) {
  const [value, setValue] = useState(() => JSON.stringify(initialValue || {}, null, 2));
  const [parseError, setParseError] = useState('');
  function submit(event) {
    event.preventDefault();
    try {
      const parsed = JSON.parse(value);
      if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('Enter a JSON object.');
      setParseError('');
      onSave(parsed);
    } catch (editorError) {
      setParseError(editorError.message);
    }
  }
  return (
    <div className="react-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="react-modal" onSubmit={submit} aria-labelledby="json-editor-title">
        <h2 id="json-editor-title">{title}</h2>
        <p className="react-muted">Enter the record fields as JSON. Database permissions and validation remain enforced by Supabase.</p>
        <textarea className="textarea react-json-editor" value={value} onChange={(event) => setValue(event.target.value)} spellCheck="false" required />
        {(parseError || error) && <Alert>{parseError || error}</Alert>}
        <div className="react-modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
}

function DataPage({
  title, subtitle, action, listKeys, saveAction, deleteAction, initial,
  savePayload = (record) => record, deletePayload = (row) => ({ id: row.id }),
  customActions = [], readOnly = false, transformRows = (rows) => rows, extraAction
}) {
  const { data, error, loading, refresh } = useRemote(action);
  const [editor, setEditor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [mutationError, setMutationError] = useState('');
  const rows = transformRows(rowsFrom(data, listKeys));
  async function save(record) {
    setBusy(true);
    setMutationError('');
    try {
      await rpc(saveAction, savePayload(record));
      setEditor(null);
      await refresh();
    } catch (saveError) {
      setMutationError(saveError.message || 'Save failed.');
    } finally {
      setBusy(false);
    }
  }
  async function remove(row) {
    if (!deleteAction || !window.confirm('Delete this record? This action may not be reversible.')) return;
    try {
      await rpc(deleteAction, deletePayload(row));
      await refresh();
    } catch (deleteError) {
      setMutationError(deleteError.message || 'Delete failed.');
    }
  }
  return (
    <Page title={title} subtitle={subtitle} actions={<>{extraAction}{!readOnly && saveAction && <button className="btn btn-primary" onClick={() => { setMutationError(''); setEditor({ title: `New ${title.toLowerCase().replace(/s$/, '')}`, record: initial || {} }); }}>Add record</button>}</>}>
      <RemoteState loading={loading} error={error} onRetry={refresh} />
      <Alert>{mutationError}</Alert>
      {!loading && !error && <DataTable
        rows={rows}
        onEdit={!readOnly && saveAction ? (row) => { setMutationError(''); setEditor({ title: 'Edit record', record: row }); } : null}
        onDelete={!readOnly && deleteAction ? remove : null}
        actions={customActions.map((actionItem) => ({
          label: actionItem.label,
          run: async (row) => {
            try {
              await actionItem.run(row);
              await refresh();
            } catch (actionError) {
              setMutationError(actionError.message || 'Action failed.');
            }
          }
        }))}
        empty={`No ${title.toLowerCase()} to display.`}
      />}
      {editor && <JsonEditor
        title={editor.title}
        initialValue={editor.record}
        onClose={() => setEditor(null)}
        onSave={save}
        busy={busy}
        error={mutationError}
      />}
    </Page>
  );
}

function DashboardPage() {
  const { data, error, loading, refresh } = useRemote('get_dashboard');
  const { bootstrap } = useAuth();
  const stats = data?.stats || [];
  const queue = data?.queue || [];
  return (
    <Page
      eyebrow="Operations intelligence"
      title={`${data?.greeting || 'Hello'}, ${(bootstrap?.profile?.full_name || 'there').split(' ')[0]}`}
      subtitle="A live overview of the work in your current workspace."
      actions={<Link className="btn btn-primary" to="/tickets/new">Create ticket</Link>}
    >
      <RemoteState loading={loading} error={error} onRetry={refresh} />
      {data && <>
        <div className="react-stat-grid">
          {stats.map((stat) => <article className="react-stat-card" key={stat.label}><span>{stat.label}</span><strong>{valueText(stat.value)}</strong><small>{stat.meta || ''}</small></article>)}
        </div>
        <div className="react-dashboard-grid">
          <section className="card">
            <div className="card-header"><div><h2 className="card-title">Priority queue</h2><p className="card-subtitle">Tickets in your permitted scope</p></div><Link to="/tickets">View tickets</Link></div>
            <DataTable rows={queue} empty="Your queue is clear." actions={[]} />
          </section>
          <section className="card">
            <div className="card-header"><div><h2 className="card-title">Workspace</h2><p className="card-subtitle">Current service health</p></div></div>
            <div className="card-body">
              <p><strong>{data.common?.open ?? 0}</strong> open tickets</p>
              <p><strong>{data.common?.atRisk ?? 0}</strong> SLA at risk</p>
              <p><strong>{data.common?.breached ?? 0}</strong> breached</p>
              <p><strong>{data.sla?.compliance ?? '—'}{data.sla?.compliance == null ? '' : '%'}</strong> SLA compliance</p>
            </div>
          </section>
        </div>
      </>}
    </Page>
  );
}

function TicketsPage() {
  const [filters, setFilters] = useState({ q: '', status: '', priority: '' });
  const [applied, setApplied] = useState(filters);
  const { data, error, loading, refresh } = useRemote('list_tickets', { ...applied, page: 1, pageSize: 50 });
  const rows = rowsFrom(data, ['items']);
  const [exportError, setExportError] = useState('');
  async function exportTickets() {
    setExportError('');
    try {
      const result = await rpc('export_tickets', { format: 'csv' });
      if (!result?.csv) throw new Error('No CSV data was returned.');
      downloadCsv('nexusops-tickets.csv', result.csv);
    } catch (requestError) {
      setExportError(requestError.message || 'Ticket export failed.');
    }
  }
  function submit(event) {
    event.preventDefault();
    setApplied(filters);
  }
  return (
    <Page title="Tickets" subtitle={`${data?.total ?? rows.length} tickets in your permitted scope.`} actions={<><button className="btn" onClick={exportTickets}>Export CSV</button><Link className="btn btn-primary" to="/tickets/new">New ticket</Link></>}>
      <Alert>{exportError}</Alert>
      <form className="react-filter-bar" onSubmit={submit}>
        <input className="input" placeholder="Search tickets" value={filters.q} onChange={(event) => setFilters({ ...filters, q: event.target.value })} />
        <select className="select" value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
          <option value="">All statuses</option>
          {['NEW', 'OPEN', 'IN_PROGRESS', 'WAITING_FOR_EMPLOYEE', 'WAITING_FOR_THIRD_PARTY', 'ESCALATED', 'RESOLVED', 'CLOSED'].map((status) => <option key={status}>{status}</option>)}
        </select>
        <select className="select" value={filters.priority} onChange={(event) => setFilters({ ...filters, priority: event.target.value })}>
          <option value="">All priorities</option>
          {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((priority) => <option key={priority}>{priority}</option>)}
        </select>
        <button className="btn">Filter</button>
      </form>
      <RemoteState loading={loading} error={error} onRetry={refresh} />
      {!loading && !error && <DataTable rows={rows.map((row) => ({ ...row, ticket: `${row.ticket_number || row.id} · ${row.title || ''}` }))} actions={[{ label: 'Open', run: (row) => { window.location.hash = `#/tickets/${row.id}`; } }]} empty="No tickets match your filters." />}
    </Page>
  );
}

function NewTicketPage() {
  const navigate = useNavigate();
  const { data: catalog, error: catalogError, loading: catalogLoading, refresh: refreshCatalog } = useRemote('get_request_catalog');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      const ticket = await rpc('create_ticket', {
        ...values,
        category_id: values.category_id || null,
        catalog_id: values.catalog_id || null
      });
      const ticketId = ticket?.id || ticket?.ticket?.id;
      if (!ticketId) throw new Error('The ticket was created but the server did not return its identifier.');
      navigate(`/tickets/${ticketId}`);
    } catch (submitError) {
      setError(submitError.message || 'Ticket creation failed.');
    } finally {
      setBusy(false);
    }
  }
  const categories = catalog?.categories || [];
  const requests = catalog?.catalog || [];
  return (
    <Page title="Raise a ticket" subtitle="Describe an incident or service request.">
      <form className="card react-form-card" onSubmit={submit}>
        <div className="card-body react-form">
          <Alert>{error || catalogError}</Alert>
          {catalogError && <button className="btn btn-sm" type="button" onClick={refreshCatalog}>Retry loading request categories</button>}
          <label>Type<select className="select" name="type"><option value="INCIDENT">Incident</option><option value="SERVICE_REQUEST">Service request</option></select></label>
          <label>Category<select className="select" name="category_id"><option value="">Choose category</option>{categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label>Request catalogue item<select className="select" name="catalog_id"><option value="">None</option>{requests.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label>Priority<select className="select" name="priority"><option>MEDIUM</option><option>LOW</option><option>HIGH</option><option>CRITICAL</option></select></label>
          <label>Subject<input className="input" name="title" maxLength="160" required /></label>
          <label>Description<textarea className="textarea" name="description" rows="6" minLength="15" maxLength="8000" required /></label>
          <label>Impact<select className="select" name="impact"><option>MEDIUM</option><option>LOW</option><option>HIGH</option><option>CRITICAL</option></select></label>
          <label>Urgency<select className="select" name="urgency"><option>MEDIUM</option><option>LOW</option><option>HIGH</option><option>CRITICAL</option></select></label>
          <div className="react-form-actions"><Link className="btn" to="/tickets">Cancel</Link>          <button className="btn btn-primary" disabled={busy || catalogLoading || Boolean(catalogError)}>{busy ? 'Submitting…' : 'Submit ticket'}</button></div>
        </div>
      </form>
    </Page>
  );
}

function TicketDetailPage() {
  const { id } = useParams();
  const { data, error, loading, refresh } = useRemote('get_ticket', { id });
  const { supabase, session } = useAuth();
  const [message, setMessage] = useState('');
  const [visibility, setVisibility] = useState('PUBLIC');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [mutationError, setMutationError] = useState('');
  const [attachmentLinks, setAttachmentLinks] = useState({});
  const ticket = data?.ticket || data;
  const comments = data?.comments || [];
  const attachments = data?.attachments || EMPTY_LIST;
  const permissions = data?.permissions || {};

  useEffect(() => {
    if (!permissions.add_public_comment && permissions.add_internal_note) setVisibility('INTERNAL');
    else if (!permissions.add_internal_note) setVisibility('PUBLIC');
  }, [permissions.add_internal_note, permissions.add_public_comment]);

  useEffect(() => {
    let active = true;
    async function loadAttachmentLinks() {
      const links = await Promise.all(attachments.map(async (attachment) => {
        if (!attachment.object_key) return [attachment.id, { error: 'Storage path is unavailable.' }];
        const { data: signed, error: signedError } = await supabase.storage
          .from('ticket-attachments')
          .createSignedUrl(attachment.object_key, 300);
        return [attachment.id, signedError
          ? { error: signedError.message }
          : { url: signed?.signedUrl }];
      }));
      if (active) setAttachmentLinks(Object.fromEntries(links));
    }
    loadAttachmentLinks().catch((linkError) => {
      if (active) setMutationError(linkError.message || 'Attachment links could not be loaded.');
    });
    return () => { active = false; };
  }, [attachments, supabase]);

  async function addComment(event) {
    event.preventDefault();
    setBusy(true);
    setMutationError('');
    try {
      await rpc('add_comment', { id, body: message, visibility, version: ticket?.version });
      setMessage('');
      setVisibility('PUBLIC');
      await refresh();
    } catch (commentError) {
      setMutationError(commentError.message || 'Unable to add comment.');
    } finally {
      setBusy(false);
    }
  }

  async function uploadAttachment(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setMutationError('');
    if (file.size > 5 * 1024 * 1024) {
      setMutationError('Attachments must be 5 MB or smaller.');
      input.value = '';
      return;
    }
    if (attachments.length >= 8) {
      setMutationError('A ticket can have at most 8 attachments.');
      input.value = '';
      return;
    }
    setUploading(true);
    try {
      if (!ticket?.organisation_id) throw new Error('The ticket storage scope is unavailable.');
      const fileName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-120) || 'attachment';
      const objectKey = `${ticket.organisation_id}/tickets/${ticket.id}/${Date.now()}-${fileName}`;
      const { error: storageError } = await supabase.storage.from('ticket-attachments').upload(objectKey, file, {
        contentType: file.type || 'application/octet-stream',
        upsert: false
      });
      if (storageError) throw storageError;
      try {
        await rpc('register_attachment', {
          ticket_id: ticket.id,
          object_key: objectKey,
          file_name: fileName,
          mime_type: file.type || 'application/octet-stream',
          size_bytes: file.size
        });
      } catch (registrationError) {
        const { error: cleanupError } = await supabase.storage.from('ticket-attachments').remove([objectKey]);
        if (cleanupError) {
          throw new Error(`${registrationError.message} The unregistered upload could not be cleaned up: ${cleanupError.message}`);
        }
        throw registrationError;
      }
      input.value = '';
      await refresh();
    } catch (uploadError) {
      setMutationError(uploadError.message || 'Attachment upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function deleteAttachment(attachment) {
    if (!window.confirm(`Delete "${attachment.file_name}" from this ticket?`)) return;
    setMutationError('');
    try {
      await rpc('delete_attachment', { id: attachment.id });
      await refresh();
    } catch (deleteError) {
      setMutationError(deleteError.message || 'Attachment could not be deleted.');
    }
  }

  async function transition(target) {
    setBusy(true);
    setMutationError('');
    try {
      await rpc('transition_ticket', { id, target, version: ticket?.version });
      await refresh();
    } catch (transitionError) {
      setMutationError(transitionError.message || 'Unable to update ticket.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page title={ticket?.ticket_number || 'Ticket details'} subtitle={ticket?.title} actions={<Link className="btn" to="/tickets">Back to tickets</Link>}>
      <RemoteState loading={loading} error={error} onRetry={refresh} />
      <Alert>{mutationError}</Alert>
      {ticket && <div className="react-detail-grid">
        <section className="card">
          <div className="card-header"><h2 className="card-title">Ticket information</h2></div>
          <div className="card-body">
            <DataTable rows={[ticket]} />
            <h3 className="react-section-title">Attachments ({attachments.length}/8)</h3>
            {attachments.length > 0 && <ul className="react-attachment-list">
              {attachments.map((attachment) => {
                const link = attachmentLinks[attachment.id];
                return <li key={attachment.id}>
                  <span>{attachment.file_name} <small>{Math.ceil((attachment.size_bytes || 0) / 1024)} KB</small></span>
                  {link?.url
                    ? <a className="btn btn-sm" href={link.url} download={attachment.file_name} target="_blank" rel="noopener noreferrer">Download</a>
                    : <span className="react-muted">{link?.error || 'Preparing secure link…'}</span>}
                  {!permissions.read_only && attachment.uploaded_by === session?.user?.id && <button className="btn btn-sm btn-danger" onClick={() => deleteAttachment(attachment)}>Delete</button>}
                </li>;
              })}
            </ul>}
            {!permissions.read_only && attachments.length < 8 && <label className="react-upload-control">
              <span>{uploading ? 'Uploading…' : 'Attach evidence (max 5 MB)'}</span>
              <input type="file" accept="image/*,.pdf,.txt,.log,.csv,.doc,.docx" disabled={uploading} onChange={uploadAttachment} />
            </label>}
          </div>
        </section>
        <section className="card"><div className="card-header"><h2 className="card-title">Update status</h2></div><div className="card-body react-action-list">{['IN_PROGRESS', 'WAITING_FOR_EMPLOYEE', 'RESOLVED', 'CLOSED'].map((status) => <button className="btn" disabled={busy || ticket.status === status} key={status} onClick={() => transition(status)}>{status.replaceAll('_', ' ')}</button>)}</div></section>
        <section className="card react-span-two"><div className="card-header"><h2 className="card-title">Conversation</h2></div><div className="card-body">
          {comments.length === 0 && <div className="react-empty">No conversation entries yet.</div>}
          <div className="react-comment-list">{comments.map((comment) => <article className="react-comment" key={comment.id}>
            <div className="react-comment-meta"><strong>{comment.author?.full_name || 'Workspace member'}</strong><span>{comment.visibility === 'INTERNAL' ? 'Internal note' : 'Public reply'}</span><time>{comment.created_at ? new Date(comment.created_at).toLocaleString() : ''}</time></div>
            <p>{comment.body}</p>
          </article>)}</div>
          {(permissions.add_public_comment || permissions.add_internal_note) && <form className="react-form react-comment-form" onSubmit={addComment}>
            <label>Visibility<select className="select" value={visibility} onChange={(event) => setVisibility(event.target.value)}>
              {permissions.add_public_comment && <option value="PUBLIC">Public reply</option>}
              {permissions.add_internal_note && <option value="INTERNAL">Internal note</option>}
            </select></label>
            <label>{visibility === 'INTERNAL' ? 'Internal note' : 'Reply'}<textarea className="textarea" value={message} onChange={(event) => setMessage(event.target.value)} minLength="2" maxLength="6000" required /></label>
            <button className="btn btn-primary" disabled={busy}>{busy ? 'Sending…' : visibility === 'INTERNAL' ? 'Add internal note' : 'Add reply'}</button>
          </form>}
        </div></section>
      </div>}
    </Page>
  );
}

function ApprovalsPage() {
  const { data, error, loading, refresh } = useRemote('list_approvals', { page: 1, pageSize: 50 });
  const [mutationError, setMutationError] = useState('');
  async function decide(row, decision) {
    const comment = decision === 'REJECTED' ? window.prompt('Reason for rejection') : '';
    if (decision === 'REJECTED' && !comment) return;
    try {
      await rpc('decide_approval', { step_id: row.id, decision, comment: comment || '' });
      await refresh();
    } catch (requestError) {
      setMutationError(requestError.message || 'Decision could not be saved.');
    }
  }
  const actions = [
    { label: 'Approve', run: (row) => decide(row, 'APPROVED') },
    { label: 'Reject', run: (row) => decide(row, 'REJECTED') }
  ];
  return <Page title="Approvals" subtitle="Review and decide service request approvals."><Alert>{mutationError}</Alert><RemoteState loading={loading} error={error} onRetry={refresh} />{!loading && !error && <DataTable rows={rowsFrom(data, ['items'])} actions={actions} empty="No approvals are waiting." />}</Page>;
}

function KnowledgeArticlePage() {
  const { id } = useParams();
  const { data, error, loading, refresh } = useRemote('get_article', { id });
  const [feedback, setFeedback] = useState('');
  const article = data?.article || data;
  async function rate(helpful) {
    try {
      await rpc('rate_article', { id, helpful });
      setFeedback('Thank you for your feedback.');
    } catch (requestError) {
      setFeedback(requestError.message || 'Feedback could not be saved.');
    }
  }
  return <Page title={article?.title || 'Knowledge article'} subtitle={article?.summary} actions={<Link className="btn" to="/knowledge">Back to knowledge base</Link>}><RemoteState loading={loading} error={error} onRetry={refresh} />{article && <><article className="card"><div className="card-body"><div className="react-article-body">{article.body || article.content || ''}</div></div></article><section className="card"><div className="card-body react-action-list"><strong>Was this helpful?</strong><button className="btn" onClick={() => rate(true)}>Yes</button><button className="btn" onClick={() => rate(false)}>No</button>{feedback && <span role="status">{feedback}</span>}</div></section></>}</Page>;
}

function AnalyticsPage() {
  const [days, setDays] = useState(30);
  const { data, error, loading, refresh } = useRemote('get_analytics', { days });
  return (
    <Page title="Analytics" subtitle="Operational trends for your permitted scope." actions={<select className="select" value={days} onChange={(event) => setDays(Number(event.target.value))}><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option></select>}>
      <RemoteState loading={loading} error={error} onRetry={refresh} />
      {data && <pre className="react-json-view">{JSON.stringify(data, null, 2)}</pre>}
    </Page>
  );
}

function NotificationsPage() {
  const { data, error, loading, refresh } = useRemote('list_notifications', { pageSize: 50 });
  const [mutationError, setMutationError] = useState('');
  const rows = rowsFrom(data);
  async function mark(row) {
    try {
      await rpc('mark_notification_read', { id: row.id });
      await refresh();
    } catch (requestError) {
      setMutationError(requestError.message || 'Notification update failed.');
    }
  }
  async function markAll() {
    try {
      await rpc('mark_all_notifications_read');
      await refresh();
    } catch (requestError) {
      setMutationError(requestError.message || 'Notification update failed.');
    }
  }
  async function dismiss(row) {
    try {
      await rpc('dismiss_notification', { id: row.id });
      await refresh();
    } catch (requestError) {
      setMutationError(requestError.message || 'Notification update failed.');
    }
  }
  return <Page title="Notifications" subtitle="Updates from tickets, approvals and workspace activity." actions={<button className="btn" onClick={markAll}>Mark all read</button>}><RemoteState loading={loading} error={error} onRetry={refresh} /><Alert>{mutationError}</Alert>{!loading && !error && <DataTable rows={rows} actions={[{ label: 'Mark read', run: mark }, { label: 'Dismiss', run: dismiss }]} empty="You are all caught up." />}</Page>;
}

function AuditPage({ platform = false }) {
  const action = 'list_audit';
  const { data, error, loading, refresh } = useRemote(action, { pageSize: 50, platform });
  const [exportError, setExportError] = useState('');
  async function exportAudit() {
    setExportError('');
    try {
      const result = await rpc('export_audit', { platform });
      if (!result?.csv) throw new Error('No CSV data was returned.');
      downloadCsv('nexusops-audit.csv', result.csv);
    } catch (requestError) {
      setExportError(requestError.message || 'Audit export failed.');
    }
  }
  return <Page title={platform ? 'Platform audit' : 'Audit log'} subtitle="Immutable activity records available to your role." actions={<button className="btn" onClick={exportAudit}>Export CSV</button>}><Alert>{exportError}</Alert><RemoteState loading={loading} error={error} onRetry={refresh} />{!loading && !error && <DataTable rows={rowsFrom(data)} empty="No audit records found." />}</Page>;
}

function SettingsPage() {
  const { bootstrap, refreshBootstrap } = useAuth();
  const { data: preferences, error: preferencesError, loading: preferencesLoading, refresh: refreshPreferences } = useRemote('get_notification_preferences');
  const [error, setError] = useState('');
  const [preferenceError, setPreferenceError] = useState('');
  const [preferencesSaved, setPreferencesSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preferencesBusy, setPreferencesBusy] = useState(false);
  const profile = bootstrap?.profile || {};
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      await rpc('update_profile', form);
      await refreshBootstrap();
    } catch (saveError) {
      setError(saveError.message || 'Profile update failed.');
    } finally {
      setBusy(false);
    }
  }
  async function savePreferences(event) {
    event.preventDefault();
    const form = event.currentTarget;
    setPreferencesBusy(true);
    setPreferenceError('');
    setPreferencesSaved(false);
    try {
      await rpc('update_notification_preferences', {
        in_app_enabled: form.elements.in_app_enabled.checked,
        email_enabled: form.elements.email_enabled.checked,
        sla_alerts: form.elements.sla_alerts.checked,
        assignment_alerts: form.elements.assignment_alerts.checked,
        approval_alerts: form.elements.approval_alerts.checked,
        digest_frequency: form.elements.digest_frequency.value
      });
      await refreshPreferences();
      setPreferencesSaved(true);
    } catch (saveError) {
      setPreferenceError(saveError.message || 'Notification preferences could not be saved.');
    } finally {
      setPreferencesBusy(false);
    }
  }
  return <Page title="Settings" subtitle="Manage your profile and notification preferences.">
    <Alert>{error}</Alert>
    <form className="card react-form-card" onSubmit={submit}><div className="card-body react-form">
      <h2 className="card-title">Profile</h2>
      <label>Full name<input className="input" name="full_name" defaultValue={profile.full_name || ''} required /></label>
      <label>Job title<input className="input" name="title" defaultValue={profile.title || ''} /></label>
      <label>Phone<input className="input" name="phone" defaultValue={profile.phone || ''} /></label>
      <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</button>
    </div></form>
    <section className="card" style={{ marginTop: 16 }}>
      <div className="card-header"><h2 className="card-title">Notification preferences</h2></div>
      <div className="card-body">
        <RemoteState loading={preferencesLoading} error={preferencesError} onRetry={refreshPreferences} />
        <Alert>{preferenceError}</Alert>
        {preferencesSaved && <Alert tone="success">Notification preferences saved.</Alert>}
        {preferences && <form className="react-form" onSubmit={savePreferences}>
          <div className="react-toggle-list">
            {[
              ['in_app_enabled', 'In-app notifications'],
              ['email_enabled', 'Email notifications'],
              ['sla_alerts', 'SLA alerts'],
              ['assignment_alerts', 'Assignment alerts'],
              ['approval_alerts', 'Approval alerts']
            ].map(([name, label]) => <label className="react-toggle-row" key={name}>
              <span>{label}</span><input type="checkbox" name={name} defaultChecked={Boolean(preferences[name])} />
            </label>)}
          </div>
          <label>Digest frequency<select className="select" name="digest_frequency" defaultValue={preferences.digest_frequency || 'INSTANT'}>
            {['INSTANT', 'DAILY', 'WEEKLY', 'NEVER'].map((frequency) => <option value={frequency} key={frequency}>{frequency.toLowerCase()}</option>)}
          </select></label>
          <p className="react-muted">Security notices cannot be disabled.</p>
          <button className="btn btn-primary" disabled={preferencesBusy}>{preferencesBusy ? 'Saving…' : 'Save preferences'}</button>
        </form>}
      </div>
    </section>
  </Page>;
}

function HealthPage() {
  const { data, error, loading, refresh } = useRemote('get_platform_health');
  const { supabase } = useAuth();
  const [message, setMessage] = useState('');
  async function runSweep() {
    setMessage('');
    try {
      const { data: result, error: sweepError } = await supabase.functions.invoke('sla-sweep', { body: {} });
      if (sweepError) throw sweepError;
      setMessage(`SLA sweep complete: ${JSON.stringify(result)}`);
      await refresh();
    } catch (runError) {
      setMessage(runError.message || 'SLA sweep failed.');
    }
  }
  return <Page title="Platform health" subtitle="Platform job, storage and security signals." actions={<button className="btn btn-primary" onClick={runSweep}>Run SLA sweep</button>}><RemoteState loading={loading} error={error} onRetry={refresh} />{message && <Alert tone="success">{message}</Alert>}{data && <pre className="react-json-view">{JSON.stringify(data, null, 2)}</pre>}</Page>;
}

function OrganisationDetailPage() {
  const { id } = useParams();
  const { supabase } = useAuth();
  const { data, error, loading, refresh } = useRemote('get_organisation_detail', { id });
  const [message, setMessage] = useState('');
  async function decision(decision) {
    const reason = window.prompt(`Reason for ${decision.toLowerCase()}:`);
    if (!reason) return;
    try {
      const { error: decisionError } = await supabase.functions.invoke('admin-organisation', {
        body: { action: 'decide', id, decision, reason }
      });
      if (decisionError) throw decisionError;
      await refresh();
      setMessage('Organisation decision saved.');
    } catch (requestError) {
      setMessage(requestError.message || 'Decision failed.');
    }
  }
  async function supportAccess() {
    const reason = window.prompt('Reason for read-only support access:');
    if (!reason || reason.trim().length < 5) return;
    try {
      await rpc('request_support_access', { organisation_id: id, reason: reason.trim(), minutes: 60 });
      setMessage('Support access requested and audited.');
      await refresh();
    } catch (requestError) {
      setMessage(requestError.message || 'Support access request failed.');
    }
  }
  async function changeLifecycle(action) {
    const reason = action === 'suspend' ? window.prompt('Reason for suspension (at least 5 characters):') : '';
    if (action === 'suspend' && (!reason || reason.trim().length < 5)) return;
    try {
      const { error: actionError } = await supabase.functions.invoke('admin-organisation', {
        body: action === 'suspend' ? { action, id, reason: reason.trim() } : { action, id }
      });
      if (actionError) throw actionError;
      setMessage(action === 'suspend' ? 'Organisation suspended.' : 'Organisation reactivated.');
      await refresh();
    } catch (requestError) {
      setMessage(requestError.message || 'Organisation update failed.');
    }
  }
  const orgStatus = data?.organisation?.status;
  return <Page title={data?.organisation?.name || 'Organisation details'} subtitle="Tenant status, usage and audited support access." actions={<><Link className="btn" to="/platform/organisations">All organisations</Link>{orgStatus === 'PENDING' && <><button className="btn btn-primary" onClick={() => decision('APPROVED')}>Approve</button><button className="btn btn-danger" onClick={() => decision('REJECTED')}>Reject</button></>}{orgStatus === 'SUSPENDED' ? <button className="btn btn-primary" onClick={() => changeLifecycle('reactivate')}>Reactivate</button> : <button className="btn btn-danger" onClick={() => changeLifecycle('suspend')}>Suspend</button>}<button className="btn" onClick={supportAccess}>Request support access</button></>}><RemoteState loading={loading} error={error} onRetry={refresh} />{message && <Alert tone={message.includes('failed') ? 'danger' : 'success'}>{message}</Alert>}{data && <pre className="react-json-view">{JSON.stringify(data, null, 2)}</pre>}</Page>;
}

function InviteUserButton() {
  const { supabase } = useAuth();
  const [error, setError] = useState('');
  async function invite() {
    const raw = window.prompt('Enter invite details as JSON (email, full_name, role_code):');
    if (!raw) return;
    try {
      const body = JSON.parse(raw);
      const { error: inviteError } = await supabase.functions.invoke('invite-user', { body: { ...body, send_invite: true } });
      if (inviteError) throw inviteError;
      window.location.reload();
    } catch (inviteError) {
      setError(inviteError.message || 'Invitation failed.');
    }
  }
  return <><button className="btn btn-primary" onClick={invite}>Invite user</button>{error && <Alert>{error}</Alert>}</>;
}

function ManagementPage(props) {
  const extra = props.invite && <InviteUserButton />;
  return <DataPage {...props} extraAction={extra} />;
}

function TeamManagementPage() {
  const teamsRemote = useRemote('list_teams');
  const membersRemote = useRemote('list_members');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const teams = rowsFrom(teamsRemote.data, ['teams']);
  const members = rowsFrom(membersRemote.data, ['members', 'items']);

  async function saveTeam() {
    const raw = window.prompt('Enter team details as JSON:', JSON.stringify({
      name: '',
      description: '',
      department_id: '',
      active: true
    }, null, 2));
    if (!raw) return;
    setBusy(true);
    setError('');
    setSaved('');
    try {
      await rpc('save_team', JSON.parse(raw));
      setSaved('Support team saved.');
      await teamsRemote.refresh();
    } catch (requestError) {
      setError(requestError.message || 'The support team could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteTeam(team) {
    if (!window.confirm(`Delete ${team.name}? Open tickets must be reassigned first.`)) return;
    setBusy(true);
    setError('');
    setSaved('');
    try {
      await rpc('delete_team', { id: team.id });
      setSaved('Support team deleted.');
      await teamsRemote.refresh();
    } catch (requestError) {
      setError(requestError.message || 'The support team could not be deleted.');
    } finally {
      setBusy(false);
    }
  }

  async function addMember(team) {
    if (!members.length) return;
    const options = members.map((member) => {
      const profile = member.profile || member.user || {};
      return `${profile.full_name || profile.email || member.email || member.user_id || member.id} (${member.user_id || member.id})`;
    }).join('\n');
    const raw = window.prompt(`Add a member to ${team.name}.\nEnter JSON using a user_id from this workspace:\n${options}\n\nExample: {"user_id":"...","is_leader":false,"capacity":10,"availability_status":"AVAILABLE","skills":[]}`);
    if (!raw) return;
    setBusy(true);
    setError('');
    setSaved('');
    try {
      await rpc('add_team_member', { team_id: team.id, ...JSON.parse(raw) });
      setSaved(`${team.name} roster updated.`);
      await teamsRemote.refresh();
    } catch (requestError) {
      setError(requestError.message || 'The team member could not be added.');
    } finally {
      setBusy(false);
    }
  }

  async function updateMember(team, member) {
    const raw = window.prompt('Update team member JSON:', JSON.stringify({
      is_leader: Boolean(member.is_leader),
      capacity: member.capacity || 10,
      availability_status: member.availability_status || 'AVAILABLE',
      skills: member.skills || []
    }, null, 2));
    if (!raw) return;
    setBusy(true);
    setError('');
    setSaved('');
    try {
      await rpc('update_team_member', { team_member_id: member.id, ...JSON.parse(raw) });
      setSaved(`${team.name} roster updated.`);
      await teamsRemote.refresh();
    } catch (requestError) {
      setError(requestError.message || 'The team member could not be updated.');
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(team, member) {
    if (!window.confirm(`Remove ${member.user?.full_name || member.user?.email || 'this member'} from ${team.name}?`)) return;
    setBusy(true);
    setError('');
    setSaved('');
    try {
      await rpc('remove_team_member', { team_member_id: member.id });
      setSaved(`${team.name} roster updated.`);
      await teamsRemote.refresh();
    } catch (requestError) {
      setError(requestError.message || 'The team member could not be removed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page
      title="Support teams"
      subtitle="Manage team assignments and roster capacity."
      actions={<button className="btn btn-primary" disabled={busy} onClick={saveTeam}>Add team</button>}
    >
      <RemoteState loading={teamsRemote.loading || membersRemote.loading} error={teamsRemote.error || membersRemote.error} onRetry={() => { teamsRemote.refresh(); membersRemote.refresh(); }} />
      <Alert>{error}</Alert>
      {saved && <Alert tone="success">{saved}</Alert>}
      {!teamsRemote.loading && !teamsRemote.error && teams.map((team) => (
        <section className="card" key={team.id} style={{ marginBottom: '16px' }}>
          <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
            <div>
              <h2 className="card-title">{team.name}</h2>
              <p className="card-subtitle">{team.description || 'Support team'} · {team.member_count || team.members?.length || 0} members</p>
            </div>
            <div className="react-row-actions">
              <button className="btn" disabled={busy} onClick={() => addMember(team)}>Add member</button>
              <button className="btn btn-danger" disabled={busy} onClick={() => deleteTeam(team)}>Delete team</button>
            </div>
          </div>
          <div className="card-body">
            {team.members?.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Member</th><th>Role</th><th>Capacity</th><th>Availability</th><th>Skills</th><th>Actions</th></tr></thead>
                  <tbody>{team.members.map((member) => (
                    <tr key={member.id}>
                      <td>{member.user?.full_name || member.user?.email || member.user_id}</td>
                      <td>{member.is_leader ? 'Team leader' : 'Member'}</td>
                      <td>{member.capacity}</td>
                      <td>{member.availability_status}</td>
                      <td>{Array.isArray(member.skills) ? member.skills.join(', ') : '—'}</td>
                      <td className="react-row-actions">
                        <button className="btn btn-sm" disabled={busy} onClick={() => updateMember(team, member)}>Edit</button>
                        <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => removeMember(team, member)}>Remove</button>
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <div className="react-empty">No members assigned.</div>}
          </div>
        </section>
      ))}
      {!teamsRemote.loading && !teamsRemote.error && !teams.length && <div className="react-empty">Create a support team first.</div>}
    </Page>
  );
}

function SlaAndCalendarPage() {
  const { data, error, loading, refresh } = useRemote('list_sla_policies');
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState(false);
  const policies = data?.policies || [];
  const calendars = data?.calendars || [];
  const calendar = data?.calendar || calendars[0] || null;

  async function saveCalendar(event) {
    event.preventDefault();
    setBusy(true);
    setSaveError('');
    setSaved(false);
    try {
      const form = new FormData(event.currentTarget);
      await rpc('save_business_calendar', {
        id: calendar?.id,
        name: String(form.get('name') || '').trim(),
        timezone: String(form.get('timezone') || '').trim(),
        working_hours: JSON.parse(String(form.get('working_hours') || '{}')),
        holidays: JSON.parse(String(form.get('holidays') || '[]'))
      });
      setSaved(true);
      await refresh();
    } catch (requestError) {
      setSaveError(requestError.message || 'The business calendar could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title="SLA policies" subtitle="Configure response targets and business calendars.">
      <RemoteState loading={loading} error={error} onRetry={refresh} />
      <Alert>{saveError}</Alert>
      {saved && <Alert tone="success">Business calendar saved.</Alert>}
      {!loading && !error && <>
        {calendar && (
          <form className="card react-form-card" onSubmit={saveCalendar} style={{ marginBottom: '16px' }}>
            <div className="card-body react-form">
              <h2 className="card-title">Business calendar</h2>
              <label>Name<input className="input" name="name" defaultValue={calendar.name || ''} required /></label>
              <label>Timezone<input className="input" name="timezone" defaultValue={calendar.timezone || 'UTC'} required /></label>
              <label>Working hours (JSON)<textarea className="textarea react-json-editor" name="working_hours" defaultValue={JSON.stringify(calendar.working_hours || {}, null, 2)} required /></label>
              <label>Holidays (JSON date strings)<textarea className="textarea react-json-editor" name="holidays" defaultValue={JSON.stringify(calendar.holidays || [], null, 2)} required /></label>
              <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save calendar'}</button>
            </div>
          </form>
        )}
        <DataPage title="SLA policies" subtitle="Response and resolution targets by ticket priority." action="list_sla_policies" listKeys={['policies']} saveAction="save_sla_policy" initial={{ name: '', priority: 'MEDIUM', response_minutes: 60, resolution_minutes: 480, warning_percent: 75, calendar_id: calendar?.id || '', active: true }} />
        {!policies.length && <div className="react-empty">No SLA policies have been configured.</div>}
      </>}
    </Page>
  );
}

function OrganisationAdminPage() {
  const { data, error, loading, refresh } = useRemote('get_organisation');
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState(false);
  const organisation = data?.organisation || data;
  async function submit(event) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const payload = Object.fromEntries(formData.entries());
    payload.auto_close_days = Number(payload.auto_close_days);
    payload.reopen_window_days = Number(payload.reopen_window_days);
    payload.allow_employee_priority = formData.has('allow_employee_priority');
    setBusy(true);
    setSaveError('');
    setSaved(false);
    try {
      await rpc('update_organisation', payload);
      setSaved(true);
      await refresh();
    } catch (requestError) {
      setSaveError(requestError.message || 'Organisation settings could not be saved.');
    } finally {
      setBusy(false);
    }
  }
  const settings = organisation?.settings || {};
  return (
    <Page title="Organisation" subtitle="Workspace profile and workflow automation settings.">
      <RemoteState loading={loading} error={error} onRetry={refresh} />
      {organisation && <form className="card react-form-card" onSubmit={submit}><div className="card-body react-form">
        <h2 className="card-title">Organisation profile</h2>
        <Alert>{saveError}</Alert>
        {saved && <Alert tone="success">Organisation settings saved.</Alert>}
        <label>Name<input className="input" name="name" defaultValue={organisation.name || ''} required /></label>
        <label>Industry<input className="input" name="industry" defaultValue={organisation.industry || ''} /></label>
        <label>Website<input className="input" name="website" defaultValue={organisation.website || ''} /></label>
        <label>Support email<input className="input" type="email" name="support_email" defaultValue={organisation.support_email || ''} /></label>
        <label>Phone<input className="input" name="phone" defaultValue={organisation.phone || ''} /></label>
        <label>Address<input className="input" name="address" defaultValue={organisation.address || ''} /></label>
        <label>Timezone<input className="input" name="timezone" defaultValue={organisation.timezone || 'UTC'} /></label>
        <label>Ticket prefix<input className="input" name="ticket_prefix" defaultValue={settings.ticket_prefix || 'NX'} maxLength="4" /></label>
        <label>Auto-close after (days)<input className="input" type="number" name="auto_close_days" defaultValue={settings.auto_close_days ?? 7} min="1" max="60" /></label>
        <label>Reopen window (days)<input className="input" type="number" name="reopen_window_days" defaultValue={settings.reopen_window_days ?? 7} min="1" max="60" /></label>
        <label className="react-check-label"><input type="checkbox" name="allow_employee_priority" defaultChecked={Boolean(settings.allow_employee_priority)} /> Allow employees to set incident priority</label>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save organisation'}</button>
      </div></form>}
      <DataPage title="Workflow rules" subtitle="Configure conditions and actions for service events." action="list_workflow_rules" listKeys={['rules']} saveAction="save_workflow_rule" deleteAction="delete_workflow_rule" initial={{ name: '', trigger_type: 'TICKET_CREATED', conditions: {}, actions: {}, active: true }} customActions={[{ label: (row) => row.active ? 'Disable' : 'Enable', run: (row) => rpc('toggle_workflow_rule', { id: row.id }) }]} />
    </Page>
  );
}

const pages = [
  <Route key="dashboard" path="/dashboard" element={<DashboardPage />} />,
  <Route key="tickets" path="/tickets" element={<TicketsPage />} />,
  <Route key="ticket-new" path="/tickets/new" element={<NewTicketPage />} />,
  <Route key="ticket-detail" path="/tickets/:id" element={<TicketDetailPage />} />,
  <Route key="approvals" path="/approvals" element={<ApprovalsPage />} />,
  <Route key="assets" path="/assets" element={<ManagementPage title="Assets" action="list_assets" listKeys={['assets']} saveAction="save_asset" deleteAction="retire_asset" initial={{ name: '', asset_tag: '', category: '', status: 'IN_USE', description: '' }} deletePayload={(row) => ({ id: row.id })} />} />,
  <Route key="knowledge" path="/knowledge" element={<ManagementPage title="Knowledge articles" action="list_articles" listKeys={['articles']} saveAction="save_article" deleteAction="delete_article" initial={{ title: '', slug: '', summary: '', body: '', status: 'DRAFT', visibility: 'ALL' }} customActions={[{ label: 'Open', run: (row) => { window.location.hash = `#/knowledge/${row.id}`; } }]} />} />,
  <Route key="knowledge-detail" path="/knowledge/:id" element={<KnowledgeArticlePage />} />,
  <Route key="analytics" path="/analytics" element={<AnalyticsPage />} />,
  <Route key="notifications" path="/notifications" element={<NotificationsPage />} />,
  <Route key="audit" path="/audit" element={<AuditPage />} />,
  <Route key="settings" path="/settings" element={<SettingsPage />} />,
  <Route key="admin-users" path="/admin/users" element={<ManagementPage title="People" subtitle="Members, roles and invitations." action="list_members" listKeys={['items', 'members']} customActions={[{ label: 'Update membership', run: async (row) => {
    const original = {
      role_code: row.role_code,
      status: row.status,
      department_id: row.department_id,
      job_title: row.job_title || ''
    };
    const raw = window.prompt('Edit membership fields as JSON:', JSON.stringify(original, null, 2));
    if (!raw) return;
    const patch = JSON.parse(raw);
    await rpc('update_member', { membership_id: row.membership_id, ...patch });
  } }]} invite />} />,
  <Route key="admin-departments" path="/admin/departments" element={<ManagementPage title="Departments" action="list_departments" listKeys={['departments']} saveAction="save_department" deleteAction="delete_department" initial={{ name: '', code: '', description: '', active: true }} />} />,
  <Route key="admin-team-management" path="/admin/teams" element={<TeamManagementPage />} />,
  <Route key="admin-categories" path="/admin/categories" element={<ManagementPage title="Categories" action="list_categories" listKeys={['categories']} saveAction="save_category" deleteAction="delete_category" initial={{ name: '', code: '', kind: 'INCIDENT', priority: 'MEDIUM', active: true }} />} />,
  <Route key="admin-sla" path="/admin/sla" element={<SlaAndCalendarPage />} />,
  <Route key="admin-organisation" path="/admin/organisation" element={<OrganisationAdminPage />} />,
  <Route key="platform-organisations" path="/platform/organisations" element={<ManagementPage title="Organisations" action="list_organisations" listKeys={['organisations']} readOnly customActions={[{ label: 'Review', run: (row) => { window.location.hash = `#/platform/organisations/${row.id}`; } }]} />} />,
  <Route key="platform-organisation-detail" path="/platform/organisations/:id" element={<OrganisationDetailPage />} />,
  <Route key="platform-subscriptions" path="/platform/subscriptions" element={<ManagementPage title="Subscriptions" action="list_subscriptions" listKeys={['subscriptions']} saveAction="update_subscription" savePayload={(record) => ({ subscription_id: record.subscription_id || record.id, ...record })} initial={{ status: 'ACTIVE', seat_limit: 10 }} />} />,
  <Route key="platform-audit" path="/platform/audit" element={<AuditPage platform />} />,
  <Route key="platform-health" path="/platform/health" element={<HealthPage />} />
];

export const AppPages = pages;
