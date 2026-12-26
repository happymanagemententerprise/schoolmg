import { Academic, Data } from '../data/index.js';
import { $, esc } from '../utils.js';
import { getCurrentUser } from '../state.js';

let activitySessions = [];
let selectedScope = 'active';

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
    ...session.grades.map(row => ({ date: row.date, kind: 'Results', text: `Results uploaded · ${row.kind === 'exam' ? 'Exam' : 'CA'}` })),
    ...session.events.map(row => ({ date: row.date, kind: 'School event', text: row.title || row.type || 'School calendar event' }))
  ].filter(row => row.date).sort((a, b) => b.date.localeCompare(a.date));
}

function isInPeriod(date, start, end) {
  return !!date && date >= start && date <= end;
}

function isUploaded(upload) {
  return upload.status === 'submitted' || upload.status === 'locked';
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function mean(values) {
  return values.length ? round1(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
}

function attendanceStats(rows) {
  const present = rows.filter(row => row.status === 'present').length;
  const late = rows.filter(row => row.status === 'late').length;
  const absent = rows.filter(row => row.status === 'absent').length;
  const attended = present + late;
  const rate = rows.length ? Math.round(attended / rows.length * 100) : null;
  return { total: rows.length, present, late, absent, other: rows.length - present - late - absent, attended, rate };
}

function termOf(session, termId) {
  return session?.terms.find(term => term.id === String(termId)) || null;
}

function uploadPublished(session, upload) {
  const term = termOf(session, upload.termId);
  return upload.kind === 'ca' ? !!term?.caPublished : !!term?.resultsPublished;
}

function termName(session, termId) {
  return termOf(session, termId)?.name || 'Term';
}

function uploadScoreIndex(scoreRows) {
  const index = new Map();
  for (const row of scoreRows) {
    const classId = Data.student(row.studentId)?.classId;
    if (!classId) continue;
    const key = `${row.termId}|${row.subjectId}|${classId}`;
    if (!index.has(key)) index.set(key, { ca: [], exam: [], midterm: [], total: [] });
    const bucket = index.get(key);
    if (row.ca != null) bucket.ca.push(row.ca);
    if (row.exam != null) bucket.exam.push(row.exam);
    if (row.midterm != null) bucket.midterm.push(row.midterm);
    if (row.ca != null || row.exam != null || row.midterm != null) {
      bucket.total.push((row.midterm || 0) + (row.ca || 0) + (row.exam || 0));
    }
  }
  return index;
}

function scoreLimits() {
  const level = Data.school?.()?.level;
  const limit = (field, fallback) => {
    const value = Data.scoreLimitForField?.(level, field);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const midterm = limit('midterm', 20);
  const ca = limit('test', 20);
  const exam = limit('exam', 60);
  return { midterm, ca, exam, total: midterm + ca + exam };
}

function scoreStats(scoreRows) {
  const limits = scoreLimits();
  const passMark = Number(Academic?.PASS_MARK) || 50;
  const total = [], midterm = [], ca = [], exam = [];
  for (const row of scoreRows) {
    if (row.ca == null && row.exam == null && row.midterm == null) continue;
    total.push((row.midterm || 0) + (row.ca || 0) + (row.exam || 0));
    if (row.midterm != null) midterm.push(row.midterm);
    if (row.ca != null) ca.push(row.ca);
    if (row.exam != null) exam.push(row.exam);
  }
  return {
    count: total.length,
    max: limits.total,
    average: total.length ? Math.round(total.reduce((a, b) => a + b, 0) / total.length) : null,
    passRate: total.length ? Math.round(total.filter(n => n >= passMark).length / total.length * 100) : null,
    midterm: mean(midterm), ca: mean(ca), exam: mean(exam), limits
  };
}

function scopeData(session, period) {
  if (!session) return { attendance: [], uploads: [], events: [], rows: [] };
  if (period === 'session') {
    return {
      attendance: session.attendance,
      uploads: session.uploads.filter(isUploaded),
      events: session.events,
      rows: activityRows(session)
    };
  }
  const [start, end] = periodBounds(period, $('school-owner-activity-date').value);
  return {
    attendance: session.attendance.filter(row => isInPeriod(row.date, start, end)),
    uploads: session.uploads.filter(upload => isUploaded(upload) && isInPeriod(upload.date, start, end)),
    events: session.events.filter(event => isInPeriod(event.date, start, end)),
    rows: activityRows(session).filter(row => isInPeriod(row.date, start, end))
  };
}

function sessionKey(session) {
  return `${session?.schoolId || ''}:${session?.id || ''}`;
}

function currentSession() {
  const value = $('school-owner-activity-session').value;
  return activitySessions.find(item => sessionKey(item) === value)
    || activitySessions.find(item => item.isCurrent)
    || activitySessions[0]
    || null;
}

function currentSchools() {
  return (Data.schools?.() || []).map(school => ({ id: String(school.id), name: school.name || 'School' }));
}

function schoolScopeIds() {
  const schools = currentSchools();
  if (!schools.length) return { ids: [], all: false, schools };
  if (selectedScope === 'all') return { ids: schools.map(school => school.id), all: true, schools };
  const picked = schools.find(school => school.id === String(selectedScope));
  const fallback = picked || schools.find(school => school.id === String(Data.activeSchool?.()?.id || '')) || schools[0];
  selectedScope = fallback.id;
  return { ids: [fallback.id], all: false, schools };
}

function renderResultsPanel(session) {
  const el = $('school-owner-results-content');
  if (!session) {
    el.innerHTML = '<p class="muted-cell">No academic session is available.</p>';
    return;
  }
  const termFilter = $('school-owner-results-term');
  const previousTerm = termFilter.value;
  termFilter.innerHTML = `<option value="">All terms</option>` +
    session.terms.map(term => `<option value="${esc(term.id)}">${esc(term.name)}${term.isCurrent ? ' · Current' : ''}</option>`).join('');
  termFilter.value = session.terms.some(term => term.id === previousTerm) ? previousTerm : '';
  const termId = termFilter.value;
  const terms = termId ? session.terms.filter(term => term.id === termId) : session.terms;
  const uploads = session.uploads.filter(upload => isUploaded(upload) && (!termId || upload.termId === termId))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const scoreIndex = uploadScoreIndex(session.scoreRows);
  const uploadLimits = scoreLimits();
  const awaiting = uploads.filter(upload => !uploadPublished(session, upload)).length;
  $('school-owner-results-count').innerHTML = `<strong>${uploads.length.toLocaleString()}</strong> uploaded sheets${awaiting ? ` · <strong>${awaiting.toLocaleString()}</strong> awaiting publish` : ''}`;

  el.innerHTML = `
    <div class="school-owner-term-grid">${terms.map(term => {
      const termUploads = session.uploads.filter(upload => upload.termId === term.id);
      const done = termUploads.filter(isUploaded);
      const pct = termUploads.length ? Math.round(done.length / termUploads.length * 100) : 0;
      const rows = done.reduce((sum, upload) => sum + upload.rowCount, 0);
      const flag = (label, published) => `<span class="status ${published ? 'promoted' : 'review'}">${label} · ${published ? 'Published' : 'Awaiting publish'}</span>`;
      return `<article class="school-owner-term-card">
        <div class="school-owner-term-head"><strong>${esc(term.name)}</strong>${term.isCurrent ? '<span class="status promoted">Current</span>' : ''}</div>
        <p class="role-muted">${done.length.toLocaleString()} of ${termUploads.length.toLocaleString()} sheets uploaded · ${rows.toLocaleString()} score rows</p>
        <div class="school-owner-progress"><span style="width:${pct}%"></span></div>
        <div class="school-owner-term-flags">${flag('CA', term.caPublished)}${flag('Mid-term', term.midtermPublished)}${flag('Exam', term.resultsPublished)}</div>
      </article>`;
    }).join('') || '<p class="muted-cell">No terms found for this session.</p>'}</div>
    <h3 class="school-owner-subhead">Uploaded score sheets</h3>
    ${uploads.length ? `<div class="table-wrap"><table class="school-owner-uploads-table">
      <thead><tr><th>Date</th><th>Term</th><th>Class</th><th>Subject</th><th>Assessment</th><th>Scores</th><th>Uploaded by</th><th>Visibility</th></tr></thead>
      <tbody>${uploads.slice(0, 60).map(upload => {
        const bucket = scoreIndex.get(`${upload.termId}|${upload.subjectId}|${upload.classId}`);
        const field = upload.kind === 'ca' ? 'ca' : 'exam';
        const avg = bucket ? mean(bucket[field]) : null;
        const avgMax = field === 'exam' ? uploadLimits.exam : uploadLimits.ca;
        const submittedBy = Data.user(upload.submittedBy || upload.teacherId);
        const published = uploadPublished(session, upload);
        return `<tr>
          <td class="muted-cell">${esc(upload.date || '—')}</td>
          <td>${esc(termName(session, upload.termId))}</td>
          <td>${esc(Data.cls(upload.classId)?.name || '—')}</td>
          <td>${esc(Data.subject(upload.subjectId)?.name || '—')}</td>
          <td><span class="status review">${upload.kind === 'exam' ? 'Exam' : 'CA'}</span></td>
          <td>${upload.rowCount.toLocaleString()} rows${avg != null ? ` · <strong>${avg}/${avgMax}</strong> avg` : ''}</td>
          <td class="muted-cell">${esc(submittedBy?.name || '—')}</td>
          <td><span class="status ${published ? 'promoted' : 'review'}">${published ? 'Published' : 'Awaiting publish'}</span></td>
        </tr>`;
      }).join('')}</tbody></table></div>${uploads.length > 60 ? `<p class="role-muted mt8">Showing the latest 60 of ${uploads.length.toLocaleString()} uploaded score sheets.</p>` : ''}`
      : '<p class="muted-cell school-owner-activity-empty">No score sheets have been uploaded for this session yet.</p>'}
  `;
}

function renderAnalyticsPanel(session, period, scope) {
  const el = $('school-owner-analytics-content');
  if (period === 'session') {
    if (!activitySessions.length) {
      el.innerHTML = '<p class="muted-cell">No school sessions found.</p>';
      return;
    }
    el.innerHTML = `<div class="table-wrap"><table class="school-owner-uploads-table">
      <thead><tr><th>Session</th><th>Attendance rate</th><th>Uploaded sheets</th><th>Upload coverage</th><th>Average score</th><th>Events</th></tr></thead>
      <tbody>${activitySessions.map(item => {
        const att = attendanceStats(item.attendance);
        const done = item.uploads.filter(isUploaded);
        const coverage = item.uploads.length ? Math.round(done.length / item.uploads.length * 100) : null;
        const scores = scoreStats(item.scoreRows);
        return `<tr>
          <td><strong>${esc(item.name)}</strong>${item.isCurrent ? ' <span class="status promoted">Current</span>' : ''}</td>
          <td>${att.rate != null ? `${att.rate}%` : '—'} <span class="muted-cell">(${att.total.toLocaleString()} entries)</span></td>
          <td>${done.length.toLocaleString()}</td>
          <td>${coverage != null ? `${coverage}%` : '—'}</td>
          <td>${scores.average != null ? `${scores.average}/${scores.max}` : '—'}</td>
          <td>${item.events.length.toLocaleString()}</td>
        </tr>`;
      }).join('')}</tbody></table></div>`;
    return;
  }

  const att = attendanceStats(scope.attendance);
  const termId = $('school-owner-results-term').value;
  const sessionUploads = session ? session.uploads.filter(upload => !termId || upload.termId === termId) : [];
  const done = sessionUploads.filter(isUploaded);
  const coverage = sessionUploads.length ? Math.round(done.length / sessionUploads.length * 100) : 0;
  const awaiting = done.filter(upload => !uploadPublished(session, upload)).length;
  const scores = scoreStats(session ? session.scoreRows.filter(row => !termId || row.termId === termId) : []);

  const byDate = new Map();
  for (const row of scope.attendance) {
    if (!row.date) continue;
    if (!byDate.has(row.date)) byDate.set(row.date, { total: 0, attended: 0 });
    const bucket = byDate.get(row.date);
    bucket.total += 1;
    if (row.status === 'present' || row.status === 'late') bucket.attended += 1;
  }
  const days = [...byDate.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 10);

  const activityByDate = new Map();
  for (const row of scope.rows) {
    activityByDate.set(row.date, (activityByDate.get(row.date) || 0) + 1);
  }
  const busiest = [...activityByDate.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);

  el.innerHTML = `<div class="school-owner-analytics-grid">
    <article class="school-owner-metric-card">
      <p class="eyebrow">Attendance in period</p>
      <strong class="school-owner-metric-value">${att.rate != null ? `${att.rate}%` : '—'}</strong>
      <p class="role-muted">${att.attended.toLocaleString()} of ${att.total.toLocaleString()} entries marked present or late</p>
      <div class="school-owner-progress"><span style="width:${att.rate || 0}%"></span></div>
      <div class="school-owner-metric-list"><span>Present <strong>${att.present.toLocaleString()}</strong></span><span>Late <strong>${att.late.toLocaleString()}</strong></span><span>Absent <strong>${att.absent.toLocaleString()}</strong></span></div>
      ${days.length ? `<div class="school-owner-day-list">${days.map(([date, bucket]) => {
        const pct = Math.round(bucket.attended / bucket.total * 100);
        return `<div class="school-owner-day-row"><span>${esc(date)}</span><div class="school-owner-progress"><span style="width:${pct}%"></span></div><strong>${pct}%</strong></div>`;
      }).join('')}</div>` : '<p class="role-muted mt8">No daily attendance was marked in this period.</p>'}
    </article>
    <article class="school-owner-metric-card">
      <p class="eyebrow">Results &amp; coverage</p>
      <strong class="school-owner-metric-value">${coverage}%</strong>
      <p class="role-muted">${done.length.toLocaleString()} of ${sessionUploads.length.toLocaleString()} score sheets uploaded${awaiting ? ` · ${awaiting.toLocaleString()} awaiting publish` : ''}</p>
      <div class="school-owner-progress"><span style="width:${coverage}%"></span></div>
      <div class="school-owner-metric-list"><span>Scored rows <strong>${scores.count.toLocaleString()}</strong></span><span>Average <strong>${scores.average != null ? `${scores.average}/${scores.max}` : '—'}</strong></span><span>Pass rate <strong>${scores.passRate != null ? `${scores.passRate}%` : '—'}</strong></span></div>
      <div class="school-owner-component-list">
        <span>Mid-term <strong>${scores.midterm != null ? `${scores.midterm}/${scores.limits.midterm}` : '—'}</strong></span>
        <span>CA <strong>${scores.ca != null ? `${scores.ca}/${scores.limits.ca}` : '—'}</strong></span>
        <span>Exam <strong>${scores.exam != null ? `${scores.exam}/${scores.limits.exam}` : '—'}</strong></span>
      </div>
    </article>
    <article class="school-owner-metric-card">
      <p class="eyebrow">Activity highlights</p>
      <strong class="school-owner-metric-value">${scope.events.length.toLocaleString()}</strong>
      <p class="role-muted">School events in this period · ${scope.rows.length.toLocaleString()} recorded activities</p>
      ${busiest.length ? `<h3 class="school-owner-subhead">Busiest days</h3><div class="school-owner-metric-list">${busiest.map(([date, count]) => `<span>${esc(date)} <strong>${count.toLocaleString()}</strong></span>`).join('')}</div>` : ''}
      ${scope.events.length ? `<h3 class="school-owner-subhead">Latest events</h3><div class="school-owner-metric-list">${scope.events.slice(0, 6).map(event => `<span>${esc(event.date || '')} · ${esc(event.title || event.type || 'School event')}</span>`).join('')}</div>` : ''}
      ${!busiest.length && !scope.events.length ? '<p class="role-muted mt8">No activity was recorded for this period.</p>' : ''}
    </article>
  </div>`;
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

function renderView() {
  const period = $('school-owner-activity-period').value;
  const session = currentSession();
  const scopeInfo = schoolScopeIds();
  const schoolNote = scopeInfo.ids.length === 1 ? (scopeInfo.schools.find(s => s.id === scopeInfo.ids[0])?.name || 'Selected school') : `All ${scopeInfo.ids.length} schools`;
  if (period === 'session') {
    $('school-owner-activity-date-group').hidden = true;
    $('school-owner-activity-session-group').hidden = true;
    $('school-owner-activity-summary').innerHTML = `<div class="school-owner-session-list">${activitySessions.map(item => {
      const att = attendanceStats(item.attendance);
      const done = item.uploads.filter(isUploaded);
      return `<article class="school-owner-session-card"><div><span class="eyebrow">${esc(item.schoolName || 'School')} - ${item.isCurrent ? 'Current session' : 'Academic session'}</span><h2>${esc(item.name)}</h2><p class="role-muted">${esc(item.start || 'Start date not set')} - ${esc(item.end || 'End date not set')}</p></div><div class="school-owner-session-counts"><span><strong>${att.total.toLocaleString()}</strong>attendance entries${att.rate != null ? ` - ${att.rate}%` : ''}</span><span><strong>${done.length.toLocaleString()}</strong>uploaded sheets</span><span><strong>${item.events.length.toLocaleString()}</strong>events</span></div></article>`;
    }).join('') || '<p class="muted-cell">No school sessions found.</p>'}</div>`;
    $('school-owner-activity-timeline').innerHTML = '';
    renderResultsPanel(session);
    renderAnalyticsPanel(session, period, scopeData(session, period));
    return;
  }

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
  const scope = scopeData(session, period);
  const att = attendanceStats(scope.attendance);
  const scoreRows = scope.uploads.reduce((sum, upload) => sum + upload.rowCount, 0);
  const awaiting = scope.uploads.filter(upload => !uploadPublished(session, upload)).length;
  $('school-owner-activity-summary').innerHTML = '<div class="school-owner-activity-stats">' +
    '<article><span>Attendance entries</span><strong>' + att.total.toLocaleString() + '</strong><small>' + (att.rate != null ? att.rate + '% present or late' : 'No entries marked') + '</small></article>' +
    '<article><span>Result uploads</span><strong>' + scope.uploads.length.toLocaleString() + '</strong><small>' + scoreRows.toLocaleString() + ' score rows</small></article>' +
    '<article><span>Awaiting publish</span><strong>' + awaiting.toLocaleString() + '</strong><small>Visible to owner now</small></article>' +
    '<article><span>School events</span><strong>' + scope.events.length.toLocaleString() + '</strong><small>' + (session ? esc(session.schoolName || schoolNote) : 'No session') + '</small></article>' +
  '</div><p class="role-muted school-owner-current-session">' + (session ? 'Activity from ' + esc(session.schoolName || schoolNote) + ' - ' + esc(session.name) + ' - ' + esc(start) + (start === end ? '' : ' to ' + esc(end)) : 'No academic session is available.') + '</p>';
  $('school-owner-activity-timeline').innerHTML = scope.rows.length
    ? '<h2>Recorded activity</h2>' + scope.rows.slice(0, 120).map(row => '<article class="school-owner-activity-row"><time>' + esc(row.date) + '</time><span class="status review">' + esc(row.kind) + '</span><strong>' + esc(row.text) + '</strong></article>').join('') + (scope.rows.length > 120 ? '<p class="role-muted">Showing the latest 120 of ' + scope.rows.length.toLocaleString() + ' recorded activities.</p>' : '')
    : '<p class="muted-cell school-owner-activity-empty">No activity was recorded for this period.</p>';
  renderResultsPanel(session);
  renderAnalyticsPanel(session, period, scope);
}

export async function renderSchoolOwnerActivity() {
  const feedback = $('school-owner-activity-feedback');
  const isGroupOwner = getCurrentUser()?.adminTier === 'school_group_owner';
  const heading = document.querySelector('#view-school-owner-activity .welcome-row .eyebrow');
  const title = document.querySelector('#view-school-owner-activity .welcome-row h1');
  if (heading) heading.textContent = isGroupOwner ? 'School Group Owner · Read only' : 'School Owner · Read only';
  if (title) title.textContent = isGroupOwner ? 'Group activity' : 'School activity';
  if (isGroupOwner && selectedScope === 'active') selectedScope = 'all';
  const reload = async () => {
    feedback.hidden = true;
    feedback.textContent = '';
    $('school-owner-activity-summary').innerHTML = '<p class="prev-session-loading">Loading school activity…</p>';
    try {
      const scope = schoolScopeIds();
      const schoolSelect = $('school-owner-activity-school');
      if (schoolSelect) {
        const activeId = String(Data.activeSchool?.()?.id || '');
        const options = scope.schools.map(s => '<option value="' + esc(s.id) + '">' + esc(s.name) + (s.id === activeId ? ' - Current school' : '') + '</option>').join('');
        schoolSelect.innerHTML = scope.schools.length > 1
          ? '<option value="all">All schools (' + scope.schools.length + ')</option>' + options
          : options;
        schoolSelect.value = selectedScope === 'all' && scope.schools.length > 1 ? 'all' : scope.ids[0] || '';
        schoolSelect.closest('.form-group')?.toggleAttribute('hidden', scope.schools.length <= 1);
      }
      const ids = selectedScope === 'all' && scope.schools.length > 1 ? scope.schools.map(s => s.id) : scope.ids;
      activitySessions = await Data.schoolOwnerActivity({ schoolIds: ids });
      activitySessions.sort((a, b) => String(a.schoolName || '').localeCompare(String(b.schoolName || '')) || String(b.start || '').localeCompare(String(a.start || '')));
      const select = $('school-owner-activity-session');
      const previous = select.value;
      const multi = new Set(activitySessions.map(item => item.schoolId)).size > 1;
      select.innerHTML = activitySessions.map(item => '<option value="' + esc(sessionKey(item)) + '">' + (multi ? esc(item.schoolName || 'School') + ' - ' : '') + esc(item.name) + (item.isCurrent ? ' - Current' : '') + '</option>').join('');
      if (activitySessions.some(item => sessionKey(item) === previous)) select.value = previous;
      else select.value = sessionKey(activitySessions.find(item => item.isCurrent) || activitySessions[0] || {});
      setDateForSession(currentSession());
      renderView();
    } catch (error) {
      $('school-owner-activity-summary').innerHTML = '';
      feedback.textContent = error?.message || 'Could not load school activity.';
      feedback.className = 'form-feedback error mt8';
      feedback.hidden = false;
    }
  };
  if (!$('school-owner-activity-period').dataset.bound) {
    $('school-owner-activity-period').dataset.bound = 'true';
    $('school-owner-activity-period').addEventListener('change', renderView);
    $('school-owner-activity-date').addEventListener('change', renderView);
    $('school-owner-activity-session').addEventListener('change', () => {
      setDateForSession(currentSession());
      renderView();
    });
    $('school-owner-results-term').addEventListener('change', renderView);
    $('school-owner-activity-refresh').addEventListener('click', reload);
    $('school-owner-activity-school')?.addEventListener('change', async (e) => {
      selectedScope = e.target.value || 'active';
      await reload();
    });
  }
  await reload();
}
