import { Data } from '../data/index.js';
import { $, esc, downloadCsv } from '../utils.js';

const PAGE_SIZE = 100;
const MAX_EXPORT = 500;
const dateLabel = value => value ? new Date(value).toLocaleString('en-NG') : '—';

function currentFilters(form) {
  return {
    actorUserId: form.elements.actor.value.trim() || null,
    action: form.elements.action.value.trim() || null,
    query: form.elements.query.value.trim() || null,
    schoolId: form.elements.school.value.trim() || null,
    from: form.elements.from.value || null,
    to: form.elements.to.value || null
  };
}

function detailSummary(detail) {
  const entries = Object.entries(detail || {}).filter(([key]) => !['school_id', 'patch'].includes(key));
  if (!entries.length) return '—';
  return entries.slice(0, 6).map(([key, value]) => {
    const text = value == null ? '' : (typeof value === 'object' ? JSON.stringify(value) : String(value));
    return `${key}: ${text.length > 90 ? text.slice(0, 89) + '…' : text}`;
  }).join(' · ') + (entries.length > 6 ? ` · +${entries.length - 6} more` : '');
}

export async function renderAuditLog() {
  const form = $('audit-log-filters');
  const rowsNode = $('audit-log-rows');
  const status = $('audit-log-status');
  if (!form || !rowsNode || !status) return;

  const submit = form.querySelector('[type="submit"]');
  const moreBtn = $('audit-log-more');
  const exportBtn = $('audit-log-export');
  let rows = [];
  let total = 0;

  async function loadOptions() {
    try {
      const options = await Data.auditLogFilterOptions();
      const actor = form.elements.actor;
      const action = form.elements.action;
      const actorValue = actor.value;
      const actionValue = action.value;
      actor.innerHTML = '<option value="">Any actor</option>' +
        (options.actors || []).map(item => `<option value="${esc(item.id)}">${esc(item.name)} (#${esc(item.id)})</option>`).join('');
      action.innerHTML = '<option value="">Any action</option>' +
        (options.actions || []).map(item => `<option value="${esc(item)}">${esc(item.replace(/_/g, ' '))}</option>`).join('');
      actor.value = actorValue;
      action.value = actionValue;
    } catch {
      // Filters still work with free-text search if option lookup is unavailable.
    }
  }

  function renderRows() {
    rowsNode.innerHTML = rows.length ? rows.map(row => {
      const schoolId = row.school_id || row.detail?.school_id || '';
      return `<tr>
        <td>${esc(dateLabel(row.created_at))}</td>
        <td>${esc(row.actor_name || (row.actor_user_id ? `User ${row.actor_user_id}` : 'System'))}</td>
        <td><code>${esc(row.action)}</code></td>
        <td>${esc(row.target_name || (row.target_user_id ? `User ${row.target_user_id}` : '—'))}</td>
        <td><code>${esc(schoolId || '—')}</code></td>
        <td class="audit-log-detail">${esc(detailSummary(row.detail))}</td>
      </tr>`;
    }).join('') : '<tr><td colspan="6" class="muted-cell">No audit events match these filters.</td></tr>';
    if (moreBtn) moreBtn.hidden = rows.length >= total || rows.length >= MAX_EXPORT;
  }

  async function load({ append = false } = {}) {
    if (!append) rows = [];
    if (submit) submit.disabled = true;
    if (moreBtn) moreBtn.disabled = true;
    status.hidden = false;
    status.textContent = append ? 'Loading more events…' : 'Loading audit events…';
    try {
      const result = await Data.auditLogFeed({ ...currentFilters(form), limit: PAGE_SIZE, offset: append ? rows.length : 0 });
      rows = [...rows, ...result];
      total = Number(result[0]?.total_count ?? rows.length);
      renderRows();
      status.textContent = `Showing ${rows.length} of ${total} event${total === 1 ? '' : 's'}.`;
    } catch (error) {
      status.textContent = `Could not load audit events. ${error.message || 'Apply the audit log migration and retry.'}`;
      if (!append) rowsNode.innerHTML = '<tr><td colspan="6" class="muted-cell">Audit data is unavailable.</td></tr>';
    } finally {
      if (submit) submit.disabled = false;
      if (moreBtn) moreBtn.disabled = false;
    }
  }

  async function exportCsv() {
    if (!exportBtn) return;
    exportBtn.disabled = true;
    status.hidden = false;
    status.textContent = 'Preparing audit CSV…';
    const filters = currentFilters(form);
    try {
      const result = await Data.auditLogFeed({ ...filters, limit: MAX_EXPORT, offset: 0 });
      const csvRows = [['Time', 'Actor', 'Actor ID', 'Target', 'Target ID', 'Action', 'School ID', 'Details']];
      result.forEach(row => csvRows.push([
        row.created_at || '', row.actor_name || '', row.actor_user_id || '',
        row.target_name || '', row.target_user_id || '', row.action || '',
        row.school_id || row.detail?.school_id || '', JSON.stringify(row.detail || {})
      ]));
      downloadCsv('audit-log.csv', csvRows);
      try {
        await Data.recordAuditLogExport(result.length, Object.fromEntries(Object.entries(filters).filter(([, value]) => value)));
        await loadOptions();
      } catch {
        // Download succeeded; auditing the export is best-effort.
      }
      status.textContent = `Exported ${result.length} audit event${result.length === 1 ? '' : 's'} to CSV.`;
    } catch (error) {
      status.textContent = `Could not export audit events. ${error.message || 'Try again.'}`;
    } finally {
      exportBtn.disabled = false;
    }
  }

  form.onsubmit = event => { event.preventDefault(); load(); };
  $('audit-log-refresh').onclick = () => load();
  $('audit-log-reset').onclick = () => { form.reset(); load(); };
  if (moreBtn) moreBtn.onclick = () => load({ append: true });
  if (exportBtn) exportBtn.onclick = exportCsv;
  form.elements.actor.onchange = () => load();
  form.elements.action.onchange = () => load();
  await loadOptions();
  await load();
}
