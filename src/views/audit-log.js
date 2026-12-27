import { Data } from '../data/index.js';
import { $, esc } from '../utils.js';

const dateLabel = value => value ? new Date(value).toLocaleString('en-NG') : '—';

export async function renderAuditLog() {
  const form = $('audit-log-filters');
  const rowsNode = $('audit-log-rows');
  const status = $('audit-log-status');
  if (!form || !rowsNode || !status) return;

  async function load(event) {
    event?.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    if (submit) submit.disabled = true;
    status.hidden = false;
    status.textContent = 'Loading audit events…';
    rowsNode.innerHTML = '';
    try {
      const result = await Data.auditLogFeed({
        actorUserId: form.elements.actor.value.trim() || null,
        action: form.elements.action.value.trim() || null,
        schoolId: form.elements.school.value.trim() || null,
        from: form.elements.from.value || null,
        to: form.elements.to.value || null
      });
      rowsNode.innerHTML = result.length ? result.map(row => {
        const schoolId = row.school_id || row.detail?.school_id || '';
        const detailKeys = Object.keys(row.detail || {}).filter(key => !['school_id', 'patch'].includes(key));
        return `<tr>
          <td>${esc(dateLabel(row.created_at))}</td>
          <td>${esc(row.actor_name || (row.actor_user_id ? `User ${row.actor_user_id}` : 'System'))}</td>
          <td><code>${esc(row.action)}</code></td>
          <td>${esc(row.target_name || (row.target_user_id ? `User ${row.target_user_id}` : '—'))}</td>
          <td><code>${esc(schoolId || '—')}</code></td>
          <td>${detailKeys.length ? esc(detailKeys.join(', ')) : '—'}</td>
        </tr>`;
      }).join('') : '<tr><td colspan="6" class="muted-cell">No audit events match these filters.</td></tr>';
      status.textContent = `Showing ${result.length} event${result.length === 1 ? '' : 's'} (latest 500 maximum).`;
    } catch (error) {
      status.textContent = `Could not load audit events. ${error.message || 'Apply the audit log migration and retry.'}`;
      rowsNode.innerHTML = '<tr><td colspan="6" class="muted-cell">Audit data is unavailable.</td></tr>';
    } finally {
      if (submit) submit.disabled = false;
    }
  }
  form.onsubmit = load;
  $('audit-log-refresh').onclick = () => load();
  await load();
}
