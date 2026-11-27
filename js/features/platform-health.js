/**
 * Platform operations console: service health, background jobs, storage and
 * recent security signals.
 */

import { icon } from '../lib/icons.js';
import { api } from '../services/api.js';
import { escapeHtml, pageHeader, errorState, emptyState, toast } from '../components/ui.js';
import { formatDateTime, formatNumber, humanize, timeAgo } from '../lib/format.js';

const SERVICE_META = {
  api: { label: 'API gateway', icon: 'globe' },
  database: { label: 'PostgreSQL', icon: 'database' },
  storage: { label: 'Object storage', icon: 'server' },
  scheduler: { label: 'Scheduler', icon: 'clock' },
  security: { label: 'Security', icon: 'shield' },
  sla: { label: 'SLA engine', icon: 'activity' }
};

const STATUS_TONES = { operational: 'success', attention: 'warning', degraded: 'danger', down: 'danger', healthy: 'success' };

function serviceDetail(key, service) {
  if (!service) return 'No data';
  switch (key) {
    case 'api': return `${service.latency_ms || 0} ms latency · ${service.uptime || 0}% uptime`;
    case 'database': return `${formatNumber(service.connections || 0)} connections · ${formatNumber(service.storage_mb || 0)} MB`;
    case 'storage': return `${formatNumber(service.objects || 0)} objects · ${service.used_gb || 0} GB`;
    case 'scheduler': return `Last run ${service.last_run ? timeAgo(service.last_run) : 'never'}`;
    case 'security': return `${formatNumber(service.failed_logins_24h || 0)} failed sign-ins · ${formatNumber(service.pending_orgs || 0)} pending tenants`;
    case 'sla': return `${formatNumber(service.overdue || 0)} tickets past resolution target`;
    default: return 'Operational';
  }
}

export async function renderPlatformHealth({ outlet }) {
  outlet.innerHTML = `<div class="page"><div class="skeleton skeleton-text" style="width:260px;height:22px"></div><div class="stat-grid" style="margin-top:22px">${'<div class="skeleton skeleton-card" style="height:120px"></div>'.repeat(4)}</div></div>`;

  let data;
  try {
    data = await api.getPlatformHealth();
  } catch (error) {
    outlet.innerHTML = `<div class="page">${pageHeader({ eyebrow: 'Platform', title: 'Platform health' })}${errorState(error, { retry: 'retry-health' })}</div>`;
    outlet.querySelector('[data-action="retry-health"]')?.addEventListener('click', () => renderPlatformHealth({ outlet }));
    return;
  }

  const health = data.health || {};
  const services = Object.entries(health);
  const attention = services.filter(([, service]) => service?.status && service.status !== 'operational');
  const uptimeValues = (data.uptime || []).map((day) => Number(day.uptime) || 0);
  const averageUptime = uptimeValues.length ? uptimeValues.reduce((sum, value) => sum + value, 0) / uptimeValues.length : 0;
  const worstUptime = uptimeValues.length ? Math.min(...uptimeValues) : 0;
  const counts = data.counts || {};

  outlet.innerHTML = `
    <div class="page">
      ${pageHeader({
        eyebrow: 'Platform',
        title: 'Platform health',
        subtitle: 'Live service status, scheduled jobs and security signals across every tenant.',
        actions: `<button class="btn" type="button" data-action="refresh">${icon('refresh', { size: 15 })} Refresh</button>
          <button class="btn btn-primary" type="button" data-action="sweep">${icon('zap', { size: 15 })} Run SLA sweep</button>`
        })}

      <div class="alert alert-${attention.length ? 'warning' : 'success'}" style="margin-bottom:16px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;width:100%">
          <div>
            <p class="alert-title">${attention.length ? `${attention.length} service${attention.length === 1 ? '' : 's'} need attention` : 'All systems operational'}</p>
            <p class="alert-desc">${attention.length ? attention.map(([key]) => SERVICE_META[key]?.label || key).join(', ') : 'Every monitored service is within its operating threshold.'}</p>
          </div>
          <div style="text-align:right">
            <p class="text-xs text-subtle">30-day uptime</p>
            <p style="font-size:24px;font-weight:700">${averageUptime.toFixed(2)}%</p>
            <p class="text-xs text-subtle">Worst day ${worstUptime.toFixed(2)}%</p>
          </div>
        </div>
      </div>

      <div class="stat-grid" style="margin-bottom:16px">
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Tenants</span><span class="stat-icon brand">${icon('building', { size: 16 })}</span></div><div class="stat-value">${formatNumber(counts.organisations || 0)}</div><div class="stat-meta">${formatNumber(counts.profiles || 0)} profiles</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Tickets</span><span class="stat-icon info">${icon('ticket', { size: 16 })}</span></div><div class="stat-value">${formatNumber(counts.tickets || 0)}</div><div class="stat-meta">Across all tenants</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Audit events</span><span class="stat-icon violet">${icon('shield', { size: 16 })}</span></div><div class="stat-value">${formatNumber(counts.audit_events || 0)}</div><div class="stat-meta">Append-only history</div></article>
        <article class="stat-card"><div class="stat-card-top"><span class="stat-label">Notifications</span><span class="stat-icon warning">${icon('bell', { size: 16 })}</span></div><div class="stat-value">${formatNumber(counts.notifications || 0)}</div><div class="stat-meta">Queued or delivered</div></article>
      </div>

      <div class="grid grid-3" style="margin-bottom:16px">
        ${services.map(([key, service]) => {
          const meta = SERVICE_META[key] || { label: humanize(key), icon: 'activity' };
          const tone = STATUS_TONES[service?.status] || 'neutral';
          return `<article class="card">
            <div class="card-body">
              <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
                <div style="display:flex;gap:10px;align-items:center">
                  <span class="stat-icon ${tone}">${icon(meta.icon, { size: 16 })}</span>
                  <div><p class="cell-title">${escapeHtml(meta.label)}</p><p class="cell-sub">${escapeHtml(serviceDetail(key, service))}</p></div>
                </div>
                <span class="badge badge-${tone}"><span class="status-dot ${tone}"></span>${escapeHtml(humanize(service?.status || 'unknown'))}</span>
              </div>
            </div>
          </article>`;
        }).join('')}
      </div>

      <div class="dash-grid">
        <section class="card col-8">
          <div class="card-header"><div><h2 class="card-title">Uptime · last 30 days</h2><p class="card-subtitle">Daily availability across the platform</p></div><span class="badge badge-neutral">${averageUptime.toFixed(2)}%</span></div>
          <div class="card-body">
            <div class="uptime-strip">
              ${(data.uptime || []).map((day) => {
                const height = Math.max(10, Math.round(((Number(day.uptime) - 99.5) / 0.5) * 90) + 10);
                return `<div class="uptime-bar" style="height:${Math.min(100, height)}%" title="${escapeHtml(day.date)} · ${Number(day.uptime).toFixed(2)}%"></div>`;
              }).join('')}
            </div>
            <div class="uptime-axis"><span>${escapeHtml(data.uptime?.[0]?.date || '')}</span><span>${escapeHtml(data.uptime?.at(-1)?.date || '')}</span></div>
          </div>
        </section>

        <section class="card col-4">
          <div class="card-header"><div><h2 class="card-title">Scheduled jobs</h2><p class="card-subtitle">Background processing</p></div></div>
          <div class="card-body" style="padding-top:0">
            <div class="row-list">
              ${(data.jobs || []).map((job) => `
                <div class="row-list-item" style="cursor:default">
                  <span class="row-list-main">
                    <span class="row-list-title">${escapeHtml(job.name)}</span>
                    <span class="row-list-meta">${escapeHtml(job.schedule)} · ${job.duration_ms || 0} ms</span>
                    <span class="row-list-meta">Next ${escapeHtml(timeAgo(job.next_run))}</span>
                  </span>
                  <span class="row-list-end"><span class="badge badge-${STATUS_TONES[job.status] || 'neutral'}"><span class="status-dot ${STATUS_TONES[job.status] || 'neutral'}"></span>${escapeHtml(humanize(job.status))}</span></span>
                </div>`).join('') || '<p class="text-sm text-subtle">No jobs registered.</p>'}
            </div>
          </div>
        </section>

        <section class="card col-6">
          <div class="card-header"><div><h2 class="card-title">Storage buckets</h2><p class="card-subtitle">All buckets are private; access uses signed URLs</p></div></div>
          <div class="card-body" style="padding-top:0">
            <div class="table-wrap flush-top">
              <table class="table">
                <thead><tr><th>Bucket</th><th>Access</th><th class="num">Objects</th><th class="num">Size</th></tr></thead>
                <tbody>
                  ${(data.storage?.buckets || []).map((bucket) => `<tr>
                    <td class="mono text-sm">${escapeHtml(bucket.name)}</td>
                    <td><span class="badge badge-${bucket.private ? 'success' : 'danger'}">${bucket.private ? 'Private' : 'Public'}</span></td>
                    <td class="num">${formatNumber(bucket.objects || 0)}</td>
                    <td class="num">${formatNumber(bucket.size_mb || 0)} MB</td>
                  </tr>`).join('') || `<tr><td colspan="4">${emptyState({ iconName: 'database', title: 'No buckets', description: 'Storage buckets are created by the deployment migration.' })}</td></tr>`}
                </tbody>
              </table>
            </div>
            <p class="text-xs text-subtle" style="margin-top:10px">${formatNumber(data.storage?.objects || 0)} objects · ${formatNumber(data.storage?.used_mb || 0)} MB total</p>
          </div>
        </section>

        <section class="card col-6">
          <div class="card-header"><div><h2 class="card-title">Recent security signals</h2><p class="card-subtitle">Failed sign-ins, breaches and rejected registrations</p></div><a class="btn btn-sm" href="#/platform/audit">Audit log</a></div>
          <div class="card-body" style="padding-top:0">
            ${data.recent_errors?.length ? `<div class="timeline">${data.recent_errors.map((entry) => `
              <div class="timeline-item">
                <span class="timeline-marker ${entry.action === 'SLA_BREACHED' ? 'warning' : 'danger'}">${icon(entry.action === 'SLA_BREACHED' ? 'clock' : 'shield-alert', { size: 12 })}</span>
                <div class="timeline-content">
                  <p class="timeline-text"><strong>${escapeHtml(humanize(entry.action))}</strong>${entry.metadata?.email ? ` · ${escapeHtml(entry.metadata.email)}` : ''}</p>
                  <p class="timeline-meta">${escapeHtml(entry.actor?.full_name || 'System')} · ${escapeHtml(formatDateTime(entry.created_at))}</p>
                </div>
              </div>`).join('')}</div>` : emptyState({ iconName: 'shield', title: 'No recent signals', description: 'No failed sign-ins or SLA breaches in the recent window.' })}
          </div>
        </section>
      </div>
    </div>`;

  outlet.querySelector('[data-action="refresh"]').addEventListener('click', () => renderPlatformHealth({ outlet }));
  outlet.querySelector('[data-action="sweep"]').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Running…';
    try {
      const result = await api.runSlaSweep();
      toast(`SLA sweep complete: ${result.checked} checked, ${result.warnings} warnings, ${result.breached} newly breached.`);
      renderPlatformHealth({ outlet });
    } catch (error) {
      toast(error.message || 'The SLA sweep could not run.', { type: 'error' });
      button.disabled = false;
      button.innerHTML = `${icon('zap', { size: 15 })} Run SLA sweep`;
    }
  });
}
