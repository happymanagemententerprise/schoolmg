import { Data } from '../data/index.js';
import { $, esc } from '../utils.js';

let activitySessions = [];

function localIsoDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function periodBounds(period, value) {
  if (period === 'day') return [value, value];
  if (period === 'month') {
    const [year, month] = value.split('-').map(Number);
    const start = new Date(year, month - 1, 1);
    const end = new Date(year, month, 0);
    return [localIsoDate(start), localIsoDate(end)];
  }
  if (period === 'week') {
    const [year, week] = value.split('-W').map(Number);
    const jan4 = new Date(year, 0, 4);
    const start = new Date(jan4);
    start.setDate(jan4.getDate() - ((jan4.getDay() + 6) % 7) + (week - 1) * 7);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return [localIsoDate(start), localIsoDate(end)];
  }
  return ['', ''];
}

function activityRows(session) {
  return [
    ...session.attendance.map(row => ({ date: row.date, kind: 'Attendance', text: `Attendance recorded · ${row.status || 'unmarked'}` })),
    ...session.grades.map(row => ({ date: row.date, kind: 'Results', text: 'A student result was updated' })),
    ...session.events.map(row => ({ date: row.date, kind: 'School event', text: row.title || row.type || 'School calendar event' }))
  ].filter(row => row.date).sort((a, b) => b.date.localeCompare(a.date));
}

function isInPeriod(date, start, end) {
  return !!date && date >= start && date <= end;
}

function setDateForSession(session) {
  if (!session) return;
  const input = $('school-owner-activity-date');
  const now = localIsoDate();
  let date = now;
  if (session.start && date < session.start) date = session.start;
  if (session.end && date > session.end) date = session.end;
  if (input.type === 'month') input.value = date.slice(0, 7);
  else if (input.type === 'week') {
    const parsed = new Date(`${date}T12:00:00`);
    const thursday = new Date(parsed);
    thursday.setDate(parsed.getDate() + 3 - ((parsed.getDay() + 6) % 7));
    const firstThursday = new Date(thursday.getFullYear(), 0, 4);
    firstThursday.setDate(firstThursday.getDate() + 3 - ((firstThursday.getDay() + 6) % 7));
    const week = 1 + Math.round((thursday - firstThursday) / 604800000);
    input.value = `${thursday.getFullYear()}-W${String(week).padStart(2, '0')}`;
  } else input.value = date;
}

function renderSessionComparison() {
  $('school-owner-activity-date-group').hidden = true;
  $('school-owner-activity-session-group').hidden = true;
  $('school-owner-activity-summary').innerHTML = `<div class="school-owner-session-list">${activitySessions.map(session => {
    const attendance = session.attendance.length;
    const results = session.grades.length;
    const events = session.events.length;
    return `<article class="school-owner-session-card"><div><span class="eyebrow">${session.isCurrent ? 'Current session' : 'Academic session'}</span><h2>${esc(session.name)}</h2><p class="role-muted">${esc(session.start || 'Start date not set')} – ${esc(session.end || 'End date not set')}</p></div><div class="school-owner-session-counts"><span><strong>${attendance.toLocaleString()}</strong>attendance entries</span><span><strong>${results.toLocaleString()}</strong>result updates</span><span><strong>${events.toLocaleString()}</strong>events</span></div></article>`;
  }).join('') || '<p class="muted-cell">No school sessions found.</p>'}</div>`;
  $('school-owner-activity-timeline').innerHTML = '';
}

function renderPeriodActivity() {
  const period = $('school-owner-activity-period').value;
  if (period === 'session') { renderSessionComparison(); return; }
  $('school-owner-activity-date-group').hidden = false;
  $('school-owner-activity-session-group').hidden = false;
  const dateInput = $('school-owner-activity-date');
  const type = period === 'month' ? 'month' : period === 'week' ? 'week' : 'date';
  if (dateInput.type !== type) {
    dateInput.type = type;
    const now = new Date();
    if (type === 'month') dateInput.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    else if (type === 'week') {
      const jan4 = new Date(now.getFullYear(), 0, 4);
      const week1 = new Date(jan4);
      week1.setDate(jan4.getDate() - ((jan4.getDay() + 6) % 7));
      const week = Math.floor((now - week1) / 604800000) + 1;
      dateInput.value = `${now.getFullYear()}-W${String(Math.max(1, week)).padStart(2, '0')}`;
    } else dateInput.value = localIsoDate(now);
  }
  const [start, end] = periodBounds(period, dateInput.value);
  const sessionId = $('school-owner-activity-session').value;
  const session = activitySessions.find(item => item.id === sessionId) || activitySessions.find(item => item.isCurrent) || activitySessions[0];
  const rows = session ? activityRows(session).filter(row => isInPeriod(row.date, start, end)) : [];
  const attendance = rows.filter(row => row.kind === 'Attendance').length;
  const results = rows.filter(row => row.kind === 'Results').length;
  const events = rows.filter(row => row.kind === 'School event').length;
  $('school-owner-activity-summary').innerHTML = `<div class="school-owner-activity-stats"><article><span>Attendance entries</span><strong>${attendance.toLocaleString()}</strong></article><article><span>Result updates</span><strong>${results.toLocaleString()}</strong></article><article><span>School events</span><strong>${events.toLocaleString()}</strong></article></div><p class="role-muted school-owner-current-session">${session ? `Activity from ${esc(session.name)} · ${esc(start)}${start === end ? '' : ` to ${esc(end)}`}` : 'No academic session is available.'}</p>`;
  $('school-owner-activity-timeline').innerHTML = rows.length
    ? `<h2>Recorded activity</h2>${rows.slice(0, 120).map(row => `<article class="school-owner-activity-row"><time>${esc(row.date)}</time><span class="status review">${esc(row.kind)}</span><strong>${esc(row.text)}</strong></article>`).join('')}${rows.length > 120 ? `<p class="role-muted">Showing the latest 120 of ${rows.length.toLocaleString()} recorded activities.</p>` : ''}`
    : '<p class="muted-cell school-owner-activity-empty">No activity was recorded for this period.</p>';
}

export async function renderSchoolOwnerActivity() {
  const feedback = $('school-owner-activity-feedback');
  const reload = async () => {
    feedback.hidden = true;
    feedback.textContent = '';
    $('school-owner-activity-summary').innerHTML = '<p class="prev-session-loading">Loading school activity…</p>';
    try {
      activitySessions = await Data.schoolOwnerActivity();
      activitySessions.sort((a, b) => String(a.start).localeCompare(String(b.start)));
      const select = $('school-owner-activity-session');
      const previous = select.value;
      select.innerHTML = activitySessions.map(item => `<option value="${esc(item.id)}">${esc(item.name)}${item.isCurrent ? ' · Current' : ''}</option>`).join('');
      if (activitySessions.some(item => item.id === previous)) select.value = previous;
      else select.value = activitySessions.find(item => item.isCurrent)?.id || activitySessions.at(-1)?.id || '';
      setDateForSession(activitySessions.find(item => item.id === select.value));
      renderPeriodActivity();
    } catch (error) {
      $('school-owner-activity-summary').innerHTML = '';
      feedback.textContent = error?.message || 'Could not load school activity.';
      feedback.className = 'form-feedback error mt8';
      feedback.hidden = false;
    }
  };
  if (!$('school-owner-activity-period').dataset.bound) {
    $('school-owner-activity-period').dataset.bound = 'true';
    $('school-owner-activity-period').addEventListener('change', renderPeriodActivity);
    $('school-owner-activity-date').addEventListener('change', renderPeriodActivity);
    $('school-owner-activity-session').addEventListener('change', () => {
      setDateForSession(activitySessions.find(item => item.id === $('school-owner-activity-session').value));
      renderPeriodActivity();
    });
    $('school-owner-activity-refresh').addEventListener('click', reload);
  }
  await reload();
}
