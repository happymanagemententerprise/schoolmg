// ============================================================
//  Happy Man Academy — Teacher views
// ============================================================

import { Data, Academic, Progression, Timetable } from '../data/index.js';
import { renderRaphaelChart } from '../charts/raphael.js';
import { assessmentPoints, teacherPerformance } from '../charts/academic.js';
import { getCurrentUser } from '../state.js';
import { campusApi } from '../campus-api.js';
import {
  $, $q, $all, esc, toast, formatDate,
  gradeLabel, toneClass, subjectChip, statusClass, currentTerm, passMark,
  downloadCsv, downloadXlsx, downloadXlsxMulti, showFormMessage,
  classRank, ordinal
} from '../utils.js';
import { openModal, closeModal } from '../modals.js';
import { openDrawer, closeMenus } from '../router.js';

// showView / renderView loaded lazily to avoid a circular import with router.js
function showView(page) { import('../router.js').then(m => m.showView(page)); }
function renderView(page) { import('../router.js').then(m => m.renderView(page)); }
import { isTeacher, isAdmin, isHOD, myClassRecord, hasClass, myDepartments, hasCustomFeature, documentBrand } from '../auth.js';
import { openStudentReport } from './reports.js';
import {
  askSensitiveConfirm, openClassReportModal, openResetPasswordModal, timetableTable
} from './shared.js';
// renderAdminTimetable is never called directly in teacher views; removed from import

// The dashboard and score-management pages both offer a "new CA goes to"
// selector; keep them in sync so the destination is obvious from either view.
function syncCaTargets() {
  const scoreTarget = $('st-ca-target');
  const dashboardTarget = $('st-dashboard-ca-target');
  if (!scoreTarget || !dashboardTarget) return;
  scoreTarget.onchange = () => { dashboardTarget.value = scoreTarget.value; };
  dashboardTarget.onchange = () => { scoreTarget.value = dashboardTarget.value; };
}
function selectedCaTarget() {
  return $('st-ca-target')?.value || $('st-dashboard-ca-target')?.value || 'test';
}

// ── Teacher subject helpers ───────────────────────────────────
export function myTeacherSubjects() {
  const currentUser = getCurrentUser();
  return Data.teacherSubjects().filter(ts => ts.teacherId === currentUser.id);
}
export function myTeachingPairs() {
  return myTeacherSubjects().map(ts => ({
    subjectId: ts.subjectId,
    classId: ts.classId,
    subject: Data.subject(ts.subjectId),
    cls: Data.cls(ts.classId)
  })).filter(p => p.subject && p.cls);
}

// ── Subject dashboard ─────────────────────────────────────────
export function renderSubjectDashboard() {
  const currentUser = getCurrentUser();
  const customAssignments = currentUser?.role === 'Custom staff' && hasCustomFeature(currentUser, 'assignments');
  const canManageAssignments = hasCustomFeature(currentUser, 'assignments', 'manage');
  const pairs      = myTeachingPairs();
  const mine       = myTeacherSubjects();
  const sess       = Data.session();
  const myAssigns  = customAssignments ? Data.assignments() : Data.assignments().filter(a => a.teacherId === currentUser.id);
  const cl         = myClassRecord(currentUser);
  const mySubjects = [...new Map(pairs.map(p => [p.subjectId, p.subject])).values()];
  const myClasses  = [...new Map(pairs.map(p => [p.classId, p.cls])).values()];
  renderTeacherPerformance(pairs, myClasses, sess.currentTerm, !customAssignments);

  const roleDesc = isHOD(currentUser)
    ? `HOD · ${myDepartments(currentUser).map(d => d.name).join(', ') || 'no department'} · ${pairs.length} subject/class`
    : hasClass(currentUser)
      ? `Class Teacher · ${cl.name} · ${pairs.length} subject/class`
      : `Subject Teacher · ${pairs.length} subject/class`;

  const eyebrowEl = $q('#view-subject-dashboard .eyebrow');
  if (eyebrowEl) eyebrowEl.textContent = roleDesc;
  const headingEl = $q('#view-subject-dashboard h1');
  if (headingEl) headingEl.textContent = `Good morning, ${currentUser.name.split(' ')[0]}.`;

  $('st-stat-subjects').textContent    = mySubjects.length;
  $('st-stat-assignments').textContent = myAssigns.length;
  $('st-stat-classes').textContent     = myClasses.length;
  $('st-stat-mentees').textContent     = Data.mentees(currentUser.id).length;

  if (customAssignments) {
    const page = $('view-subject-dashboard');
    const title = page?.querySelector('h1');
    if (title) title.textContent = 'Assignments';
    const subcopy = page?.querySelector('.subcopy');
    if (subcopy) subcopy.textContent = 'Review and manage assignments across the school.';
    page?.querySelector('.stat-grid')?.setAttribute('hidden', '');
    page?.querySelectorAll('.role-grid > .panel').forEach((panel, index) => { panel.hidden = index !== 2; });
    $('st-week-panel')?.setAttribute('hidden', '');
    $('st-weekly-topics-panel')?.setAttribute('hidden', '');
    const createButton = $('st-create-assign-btn');
    if (createButton) createButton.hidden = !canManageAssignments;
    const upload = $('st-upload-btn');
    if (upload) upload.hidden = true;
    const report = $('st-report-link');
    if (report) report.hidden = true;
  }

  const withScores = new Set();
  mine.forEach(ts => {
    Data.studentsByClass(ts.classId).forEach(s => {
      if (Data.studentScores(s.id)[ts.subjectId]?.[sess.currentTerm]) withScores.add(`${s.id}:${ts.subjectId}`);
    });
  });
  $('st-stat-uploaded').textContent = withScores.size;

  $('st-teaching-list').innerHTML = pairs.length
    ? pairs.map(p => `<div class="teacher-assignment">
        <div><strong>${esc(p.subject.name)}</strong><small>${esc(p.cls.name)} ${p.cls.stream ? '· ' + p.cls.stream : ''}</small></div>
        <span class="subject-chip chip-${p.subject.color}">${esc(p.subject.code)}</span>
      </div>`).join('')
    : '<p class="muted-cell">No subject assigned yet. Ask your HOD to assign you.</p>';

  $('st-assignments-list').innerHTML = myAssigns.length
    ? myAssigns.map(a => {
        const sub = Data.subject(a.subjectId), cl2 = Data.cls(a.classId);
        return `<div class="teacher-assignment">
          <div><strong>${esc(a.title)}</strong><small>${esc(sub?.name || '—')} · ${esc(cl2?.name || '—')}</small></div>
          <time>${formatDate(a.due)}</time>
        </div>`;
      }).join('')
    : '<p class="muted-cell">No assignments yet.</p>';

  renderMentees();

  $('st-choose-file').onclick = () => $('st-file-input').click();
  $('st-upload-btn').onclick  = () => $('st-file-input').click();
  $('st-file-input').onchange = e => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = '';
    processScoreUpload(file);
  };
  const dlBtn = $('st-download-sheet-btn');
  if (dlBtn) dlBtn.onclick = downloadScoreSheet;
  syncCaTargets();

  $('st-create-assign-btn').onclick = () => { populateAssignmentModal(); openModal('add-assignment-modal'); };
  $('save-assignment-btn').onclick  = saveAssignment;
  $('st-assign-mentor-btn').onclick = () => openMentorModal();
  $('st-report-link').onclick = hasClass(currentUser)
    ? () => { showView('view-class-report'); renderView('view-class-report'); }
    : () => { showView('view-subject-scores'); renderView('view-subject-scores'); };

  if (!customAssignments) {
    renderTeacherWeekSchedule();
    const weekButton = $('st-week-timetable-btn');
    if (weekButton) weekButton.onclick = () => {
      showView('view-teacher-timetable');
      renderView('view-teacher-timetable');
    };
  }

  initWeeklyTopicsComposer();
}

function renderTeacherPerformance(pairs, classes, term, enabled) {
  const panel = $('teacher-performance-panel');
  if (!panel) return;
  panel.hidden = !enabled;
  if (!enabled) return;
  const select = $('teacher-chart-class');
  const previous = select.value;
  select.innerHTML = '<option value="">All my classes</option>' + classes
    .map(cl => `<option value="${esc(cl.id)}">${esc(cl.name)}</option>`).join('');
  if (classes.some(cl => String(cl.id) === previous)) select.value = previous;
  const draw = () => {
    const { averages, passes, distribution } = teacherPerformance(pairs, select.value, term, passMark());
    renderRaphaelChart($('teacher-average-chart'), { title: 'Average by subject', points: averages });
    renderRaphaelChart($('teacher-pass-chart'), { title: 'Pass rate by subject', points: passes });
    renderRaphaelChart($('teacher-distribution-chart'), { title: 'Score distribution', points: distribution, type: 'distribution', suffix: ' entries' });
  };
  select.onchange = draw;
  draw();
}

function renderAssessmentComparison(rows, subjectId, term) {
  const select = $('assessment-chart-student');
  const root = $('assessment-chart');
  const total = $('assessment-chart-total');
  if (!select || !root || !total) return;
  const previous = select.value;
  select.innerHTML = rows.length ? rows.map(({ s, cid }) =>
    `<option value="${esc(s.id)}">${esc(s.name)} · ${esc(Data.cls(cid)?.name || '')}</option>`).join('')
    : '<option value="">No students</option>';
  if (rows.some(({ s }) => String(s.id) === previous)) select.value = previous;
  const draw = () => {
    const sid = select.value;
    const score = sid ? Academic.subjectScore(sid, subjectId, term) : null;
    total.textContent = score === null ? 'Total and grade appear when all configured marks are available.'
      : `Total ${score}% · Grade ${gradeLabel(score)}`;
    renderRaphaelChart(root, { title: 'Assessment comparison', points: sid ? assessmentPoints(sid, subjectId, term) : [] });
  };
  select.onchange = draw;
  draw();
}

// ── Weekly topics ─────────────────────────────────────────────
export function initWeeklyTopicsComposer() {
  const currentUser = getCurrentUser();
  const pairs = myTeachingPairs();
  const wrap  = $('wt-subject');
  if (!wrap) return;
  const noAllocation = () => {
    $('wt-subject').innerHTML = '<option value="">No allocation</option>';
    $('wt-class').innerHTML  = '<option value="">—</option>';
    $('wt-list-meta').textContent = 'You need a subject/class allocation before recording weekly topics.';
    $('wt-list').innerHTML = '';
    $('wt-add-btn').disabled = true;
  };
  if (!pairs.length) { noAllocation(); return; }

  const mySubjects = [...new Map(pairs.map(p => [p.subjectId, p.subject])).values()];
  $('wt-subject').innerHTML = mySubjects.length
    ? mySubjects.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')
    : '<option value="">No subjects</option>';
  $('wt-add-btn').disabled = false;

  function fillClasses() {
    const subjectId = $('wt-subject').value;
    const classes = pairs.filter(p => String(p.subjectId) === subjectId).map(p => p.cls);
    $('wt-class').innerHTML = classes.length
      ? classes.map(c => `<option value="${c.id}">${esc(c.name)}${c.stream ? ' · ' + c.stream : ''}</option>`).join('')
      : '<option value="">No classes</option>';
  }

  function drawList() {
    const subjectId = $('wt-subject').value;
    const classId   = $('wt-class').value;
    const list      = Progression.topicsFor(classId, subjectId).slice(0, 15);
    $('wt-list-meta').textContent = list.length
      ? `${Data.subject(subjectId)?.name || 'Subject'} · ${Data.cls(classId)?.name || 'Class'} — ${list.length} topic${list.length === 1 ? '' : 's'} logged, latest week ${list[0].week}.`
      : 'No topics recorded yet for this subject/class.';
    $('wt-list').innerHTML = list.map(t => `<div class="topic-row">
        <span class="subject-chip chip-${Data.subject(t.subjectId)?.color || 'blue'}">W${t.week}</span>
        <div><strong>${esc(t.topic)}</strong><small>${esc(t.summary || Data.subject(t.subjectId)?.name || '—')}</small></div>
      </div>`).join('') || '<p class="muted-cell">Nothing here yet &mdash; add the first topic for the week.</p>';
  }

  $('wt-subject').onchange = () => { fillClasses(); drawList(); };
  $('wt-class').onchange   = () => drawList();
  $('wt-add-btn').onclick  = async () => {
    const fb = $('wt-feedback');
    const subjectId = $('wt-subject').value, classId = $('wt-class').value;
    const week   = Number($('wt-week').value) || 1;
    const topic  = $('wt-topic').value.trim();
    const summary = $('wt-summary').value.trim();
    if (!subjectId || !classId) { fb.hidden = false; fb.textContent = 'Pick a subject and a class.'; fb.className = 'form-feedback mt8 text-danger'; return; }
    if (!topic)  { fb.hidden = false; fb.textContent = 'Give the topic a name.'; fb.className = 'form-feedback mt8 text-danger'; return; }
    await Progression.addWeeklyTopic({ classId, subjectId, week, topic, summary }, currentUser.id);
    $('wt-topic').value = ''; $('wt-summary').value = '';
    fb.hidden = false; fb.textContent = `Week ${week} topic saved for ${Data.cls(classId)?.name || 'the class'}. ✓`;
    fb.className = 'form-feedback mt8 green-text';
    drawList();
  };

  fillClasses();
  drawList();
}

// ── Mentorship ────────────────────────────────────────────────
export function renderMentees() {
  const currentUser = getCurrentUser();
  const wrap = $('st-mentees-list');
  if (!wrap) return;
  const mentees = Data.mentees(currentUser.id);
  wrap.innerHTML = mentees.length
    ? mentees.map(s => {
        const cl = Data.cls(s.classId);
        return `<div class="mentee-row">
          <button type="button" class="student-avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>
          <div><strong>${esc(s.name)}</strong><small>${esc(cl?.name || '—')}</small></div>
          <button class="btn-sm-save" data-mentee-report="${s.id}">Report</button>
        </div>`;
      }).join('')
    : `<p class="muted-cell">You are not mentoring any student yet.</p>`;
  $all('[data-mentee-report]').forEach(btn =>
    btn.addEventListener('click', () => openStudentReport(btn.dataset.menteeReport)));
}

export function openMentorModal(focusStudentId = null) {
  const currentUser = getCurrentUser();
  const myClassIds = [...new Set(myTeacherSubjects().map(ts => ts.classId))];
  const pool = currentUser.role === 'Administrator'
    ? Data.students()
    : Data.students().filter(s => myClassIds.includes(s.classId));
  const source = pool.length ? pool : Data.students();

  $('am-student').innerHTML = source.map(s =>
    `<option value="${s.id}" ${String(s.id) === String(focusStudentId) ? 'selected' : ''}>${esc(s.name)} — ${esc(Data.cls(s.classId)?.name || '')}</option>`).join('')
    || '<option value="">No students found</option>';

  $('am-teacher').innerHTML = '<option value="">— No mentor —</option>' +
    Data.mentors().map(m => `<option value="${m.id}">${esc(m.name)} (${esc(m.role)})${m.subject ? ' · ' + esc(m.subject) : ''}</option>`).join('');
  $('am-scope').textContent = currentUser.role === 'Administrator'
    ? 'Pick any student on roll and any teacher as their mentor.'
    : `Pick a student from the ${new Set(myTeacherSubjects().map(ts => Data.cls(ts.classId)?.name).filter(Boolean)).size || 'no'} class(es) you teach, then choose a mentor.`;
  $('am-feedback').textContent = '';
  $('am-feedback').className = 'form-feedback mt8';
  openModal('assign-mentor-modal');

  $('save-mentor-btn').onclick = async () => {
    const sid = $('am-student').value;
    if (!sid) { toast('No student selected.', 'error'); return; }
    const save = $('save-mentor-btn');
    save.disabled = true;
    try {
      const mentor = await Data.setMentor(sid, $('am-teacher').value || null);
      closeModal('assign-mentor-modal');
      toast(mentor ? `${Data.student(sid)?.name} is now mentored by ${mentor.name}.` : 'Mentor removed.');
      if (isTeacher(currentUser)) renderSubjectDashboard();
      if (isAdmin(currentUser)) {
        import('./admin.js').then(({ renderPeopleTab }) => {
          renderPeopleTab($q('#people-tabs .tab-btn.active')?.dataset.tab || 'students-all');
        });
      }
    } catch (err) {
      toast(err?.message || 'Could not assign this mentor.', 'error');
    } finally {
      save.disabled = false;
    }
  };
}

// ── Subject scores ────────────────────────────────────────────
export function renderSubjectScores() {
  const mine    = myTeacherSubjects();
  const subSel  = $('st-score-subject');
  const clsSel  = $('st-score-class');
  const termSel = $('st-score-term');
  const clearScoreFeedback = () => {
    const feedback = $('st-scores-feedback');
    if (feedback) { feedback.className = 'score-save-feedback'; feedback.textContent = ''; }
  };

  const subjects = [...new Map(mine.map(ts => [ts.subjectId, Data.subject(ts.subjectId)])).values()].filter(Boolean);

  subSel.innerHTML = subjects.length
    ? subjects.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')
    : '<option value="">No subjects assigned</option>';

  function fillClasses() {
    const subjectId = subSel.value;
    const classes   = [...new Map(mine.filter(ts => ts.subjectId === subjectId)
                    .map(ts => Data.cls(ts.classId)).filter(Boolean).map(c => [c.id, c])).values()];
    clsSel.innerHTML = '<option value="">All my classes</option>' +
      classes.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  }
  subSel.onchange = () => { clearScoreFeedback(); fillClasses(); draw(); };
  clsSel.onchange  = () => { clearScoreFeedback(); draw(); };
  termSel.onchange = () => { clearScoreFeedback(); draw(); };
  fillClasses();
  termSel.value = currentTerm();

  // Attach a single persistent delegated change listener for inline score inputs.
  // Guard with a dataset flag so the listener is only attached once — renderSubjectScores
  // can be called multiple times (router navigation + after every upload), and
  // addEventListener accumulates listeners on the same persistent element.
  const scoresTable = $('st-scores-table');
  if (!scoresTable.dataset.listenerBound) {
    scoresTable.dataset.listenerBound = '1';
    scoresTable.addEventListener('click', async e => {
      const btn = e.target.closest('[data-unlock-grade]');
      if (!btn || !isAdmin(getCurrentUser())) return;
      btn.disabled = true;
      const ok = await Data.unlockGradeAssessment(btn.dataset.sid, btn.dataset.sub, Number(btn.dataset.term), btn.dataset.unlockGrade);
      if (ok) { toast('Assessment unlocked for correction.'); draw(); }
      else { btn.disabled = false; toast('Could not unlock this assessment.', 'error'); }
    });
    scoresTable.addEventListener('change', async e => {
      const inp = e.target.closest('input.score-input');
      if (!inp) return;
      const { sid, sub, term: t, type, part } = inp.dataset;
      const entry = Data.studentScores(sid)[sub]?.[+t] || {};
      const studentLevel = Data.cls(Data.student(sid)?.classId)?.level;
      const scoreLimits = Data.scoreLimitsForLevel(studentLevel);
      const requestedScore = inp.value.trim() === '' ? 0 : Number(inp.value);
      const feedback = $('st-scores-feedback');
      const setFeedback = (state, message) => {
        if (!feedback) return;
        feedback.className = `score-save-feedback ${state}`;
        feedback.textContent = message;
      };
      const studentName = inp.closest('tr')?.querySelector('.student')?.textContent.trim() || 'student';

      let midterm = type === 'midterm' ? requestedScore : (entry.midterm ?? 0);
      let ca      = type === 'test' ? requestedScore : (entry.test ?? 0);
      let exam    = type === 'exam' ? requestedScore : (entry.exam ?? 0);
      let partsPayload;

      if (type === 'midterm-part') {
        const partsConfig = Data.midtermPartsForLevel(studentLevel);
        const config = partsConfig.find(item => item.key === part);
        if (!config) {
          setFeedback('error', 'This mid-term test is no longer configured. Reload the page and try again.');
          return;
        }
        if (!Number.isFinite(requestedScore) || requestedScore < 0 || requestedScore > config.max) {
          setFeedback('error', `Enter ${config.label} from 0 to ${config.max}. No change was saved.`);
          inp.setAttribute('aria-invalid', 'true');
          return;
        }
        inp.removeAttribute('aria-invalid');
        // Gather every test input in this row so blanks count as zero and the
        // saved midterm_score is always the sum of the visible tests.
        const row = inp.closest('tr');
        partsPayload = {};
        partsConfig.forEach(item => {
          const field = row?.querySelector(`input.score-input[data-type="midterm-part"][data-part="${item.key}"]`);
          const raw = field ? field.value.trim() : '';
          const value = raw === '' ? 0 : Number(raw);
          partsPayload[item.key] = Number.isFinite(value) ? value : 0;
        });
        partsPayload[config.key] = requestedScore;
        midterm = Object.values(partsPayload).reduce((sum, value) => sum + value, 0);
      } else if (!Number.isFinite(requestedScore) || requestedScore < 0 || requestedScore > scoreLimits[type]) {
        setFeedback('error', `Enter a score from 0 to ${scoreLimits[type]}. No change was saved.`);
        inp.setAttribute('aria-invalid', 'true');
        return;
      } else {
        inp.removeAttribute('aria-invalid');
      }

      setFeedback('pending', `Saving ${studentName}’s mark…`);
      inp.disabled = true;
      let ok = false;
      try {
        ok = partsPayload
          ? await Data.saveGrade(sid, sub, +t, midterm, ca, exam, partsPayload, ['midterm'])
          : await Data.saveGrade(sid, sub, +t, midterm, ca, exam, undefined, [type]);
      } catch { ok = false; }
      finally { inp.disabled = false; }
      if (ok) {
        setFeedback('success', `Saved to the school record · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`);
        draw();
      } else {
        setFeedback('error', 'Could not save this mark. The previous saved value has been restored; check your connection and try again.');
        toast('Score not saved — the previous value is unchanged.', 'error');
        draw();
      }
    });
  }

  draw();

  function draw() {
    const subjectId = subSel.value;
    if (!subjectId) {
      renderAssessmentComparison([], '', +termSel.value);
      $('st-scores-table').innerHTML = '<tr><td colspan="7" class="muted-cell">No subjects are assigned to you.</td></tr>';
      $('st-scores-meta').textContent = '';
      clearScoreFeedback();
      return;
    }
    const subject   = Data.subject(subjectId);
    const classId   = clsSel.value;
    const term      = +termSel.value;
    const classIds  = classId
      ? [classId]
      : [...new Set(mine.filter(ts => ts.subjectId === subjectId).map(ts => ts.classId))];

    const level   = Data.cls(classIds[0])?.level;
    const limits  = Data.scoreLimitsForLevel(level);
    const grading = Data.gradingBreakdownForLevel(level);
    const midtermParts = Data.midtermPartsForLevel(level);
    const headRow = $('st-scores-table')?.closest('table')?.querySelector('thead tr');
    if (headRow) {
      headRow.innerHTML = `<th>Student</th><th>Class</th>
        <th>${esc(grading.fields.midterm.label)} (max ${limits.midterm})${midtermParts.length
          ? `<br><small class="score-part-head">${midtermParts.map(p => esc(p.label)).join(' + ')}</small>`
          : ''}</th>
        <th>${esc(grading.fields.test.label)} (max ${limits.test})</th>
        <th>${esc(grading.fields.exam.label)} (max ${limits.exam})</th><th>${esc(grading.totalLabel)}</th><th>Grade</th>`;
    }

    const sess     = Data.session();
    const midtermOpen = sess?.uploadOpen?.midterm ?? false;
    const caOpen   = sess?.uploadOpen?.test  ?? false;
    const examOpen = sess?.uploadOpen?.exam  ?? false;

    const rows = classIds.flatMap(cid => Data.studentsByClass(cid).map(s => ({ s, cid })));
    renderAssessmentComparison(rows, subjectId, term);
    const scoreCell = (s, field, value, open, type) => {
      const locked = !!Data.studentScores(s.id)[subjectId]?.[term]?.locks?.[field];
      if (locked) return `<span>${value ?? '—'} <small class="read-only-badge">Saved</small>${isAdmin(getCurrentUser()) ? ` <button type="button" class="btn-sm-save" data-unlock-grade="${field}" data-sid="${s.id}" data-sub="${subjectId}" data-term="${term}">Unlock</button>` : ''}</span>`;
      if (!open) return value ?? '—';
      return `<input class="score-input" type="number" min="0" max="${limits[field]}" value="${value ?? ''}" placeholder="—" data-sid="${s.id}" data-sub="${subjectId}" data-term="${term}" data-type="${type}">`;
    };
    $('st-scores-meta').textContent =
      `${subject?.name} · ${classId ? Data.cls(classId)?.name : `${classIds.length} classes you teach`} · Term ${term}`;

    const closedNoticeRow = (!midtermOpen && !caOpen && !examOpen)
      ? `<tr><td colspan="7" class="muted-cell" style="font-style:italic">Score entry is currently closed. The admin can open CA or Exam upload windows from the dashboard.</td></tr>`
      : '';

    $('st-scores-table').innerHTML = rows.length
      ? rows.map(({ s, cid }) => {
          const entry = Data.studentScores(s.id)[subjectId]?.[term];
          const midterm = entry?.midterm ?? null;
          const ca    = entry?.test  ?? null;
          const exam  = entry?.exam  ?? null;
          const total = Academic.subjectScore(s.id, subjectId, term);
          const grade = total !== null ? gradeLabel(total) : '—';
          const pass  = total !== null && total >= passMark();
          const midtermCell = (midtermParts.length && midtermOpen && !entry?.locks?.midterm)
            ? (midtermParts.length
              ? `<div class="score-parts">${midtermParts.map(part => `<label class="score-part">
                  <span>${esc(part.label)} <small>/ ${part.max}</small></span>
                  <input class="score-input" type="number" min="0" max="${part.max}" value="${entry?.parts?.[part.key] ?? ''}" placeholder="0" data-sid="${s.id}" data-sub="${subjectId}" data-term="${term}" data-type="midterm-part" data-part="${esc(part.key)}">
                </label>`).join('')}<small class="score-parts-total">= ${midterm ?? 0} / ${limits.midterm}</small></div>`
              : `<input class="score-input" type="number" min="0" max="${limits.midterm}" value="${midterm ?? ''}" placeholder="—" data-sid="${s.id}" data-sub="${subjectId}" data-term="${term}" data-type="midterm">`)
            : scoreCell(s, 'midterm', midterm, midtermOpen, 'midterm');
          const caCell = scoreCell(s, 'test', ca, caOpen, 'test');
          const examCell = scoreCell(s, 'exam', exam, examOpen, 'exam');
          return `<tr>
            <td><div class="student"><button type="button" class="student-avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>${esc(s.name)}</div></td>
            <td>${esc(Data.cls(cid)?.name || '—')}</td>
            <td>${midtermCell}</td><td>${caCell}</td><td>${examCell}</td>
            <td><strong>${total ?? '—'}</strong></td>
            <td><span class="status ${total === null ? 'review' : pass ? 'promoted' : 'repeat'}">${grade}</span></td>
          </tr>`;
        }).join('') + closedNoticeRow
      : '<tr><td colspan="7" class="muted-cell">No students in this class.</td></tr>' + closedNoticeRow;
  }

  const dlBtn = $('st-download-xls-btn');
  if (dlBtn) dlBtn.onclick = () => downloadScoreSheet(true);

  syncCaTargets();
  const scoresUploadBtn   = $('st-scores-upload-btn');
  const scoresFileInput   = $('st-scores-file-input');
  if (scoresUploadBtn && scoresFileInput) {
    scoresUploadBtn.onclick  = () => scoresFileInput.click();
    scoresFileInput.onchange = e => {
      const file = e.target.files[0];
      if (!file) return;
      e.target.value = '';
      processScoreUpload(file);
    };
  }
}

export function downloadScoreSheet(asExcel) {
  const mine = myTeacherSubjects();
  if (!mine.length) { toast('No subjects are assigned to you.', 'error'); return; }

  const subSel    = $('st-score-subject');
  const subjectId = subSel?.value || mine[0].subjectId;
  const classId   = ($('st-score-class')?.value) || '';
  const term      = +($('st-score-term')?.value || currentTerm());
  const subject   = Data.subject(subjectId);
  const classIds  = classId
    ? [classId]
    : [...new Set(mine.filter(ts => ts.subjectId === subjectId).map(ts => ts.classId))];

  // Use the school's configured grading components. Falls back to the legacy
  // fixed model if grading_structures has not been configured yet.
  const firstClassId = classIds[0];
  const classLevel   = firstClassId ? Data.cls(firstClassId)?.level : null;
  const components   = Data.gradingComponentsForLevel(classLevel);
  const compHeaders  = components.map(c => `${c.label} (max ${c.max})`);
  const header = ['Class', 'Admission No', 'Student Name', ...compHeaders, 'Total', 'Feedback'];

  // Resolve each component's destination from the grading config ("Store score in").
  const getVal = (e, comp) => e ? (e[Data.scoreFieldForComponent(comp)] ?? '') : '';
  const getTotal = (e) => {
    if (!e) return '';
    const scores = components.map(c => Number(e[Data.scoreFieldForComponent(c)] ?? 0));
    const maxSum  = components.reduce((s, c) => s + c.max, 0);
    const sum     = scores.reduce((a, b) => a + b, 0);
    return maxSum === 100 ? sum
      : maxSum > 100 ? Math.round(sum / components.length * 10) / 10
      : Math.round(sum * 100 / maxSum * 10) / 10;
  };

  if (asExcel) {
    const sheets = classIds.map(cid => {
      const cl       = Data.cls(cid);
      const students = Data.studentsByClass(cid);
      const rows = [header];
      students.forEach(s => {
        const e  = Data.studentScores(s.id)[subjectId]?.[term];
        const fb = Data.feedback()[s.id];
        const remark = fb && fb.term === term ? (fb.text || '') : '';
        rows.push([cl?.name || '', s.admissionNo || '', s.name,
          ...components.map(c => getVal(e, c)), getTotal(e), remark]);
      });
      return { name: (cl?.name || cid).slice(0, 31), rows };
    });
    downloadXlsxMulti(`scores_${subject?.code || 'sub'}_term${term}.xlsx`, sheets);
  } else {
    const rows = [header];
    classIds.forEach(cid => {
      const cl = Data.cls(cid);
      Data.studentsByClass(cid).forEach(s => {
        const e  = Data.studentScores(s.id)[subjectId]?.[term];
        const fb = Data.feedback()[s.id];
        const remark = fb && fb.term === term ? (fb.text || '') : '';
        rows.push([cl?.name || '', s.admissionNo || '', s.name,
          ...components.map(c => getVal(e, c)), getTotal(e), remark]);
      });
    });
    downloadCsv(`scores_${subject?.code || 'sub'}_term${term}.csv`, rows);
  }
  toast('Score sheet downloaded.');
}

export async function processScoreUpload(file) {
  const currentUser = getCurrentUser();
  const buf = await file.arrayBuffer();
  let sheets = [];

  if (file.name.toLowerCase().endsWith('.csv')) {
    const text = new TextDecoder().decode(buf);
    const rows = text.split(/\r?\n/).map(line => {
      const out = []; let cur = '', inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') { inQ = !inQ; }
        else if (ch === ',' && !inQ) { out.push(cur.trim()); cur = ''; }
        else { cur += ch; }
      }
      out.push(cur.trim());
      return out;
    }).filter(r => r.some(c => c));
    sheets = [{ name: file.name, rows }];
  } else {
    try {
      sheets = await _parseXlsxSheets(buf);
    } catch (err) {
      const msg = err.message?.includes('DecompressionStream')
        ? 'Your browser does not support XLSX decompression. Please save as .csv and upload again.'
        : 'Could not read the spreadsheet. Save as .csv and try again.';
      toast(msg, 'error');
      return;
    }
  }

  sheets = sheets.filter(sheet => sheet.rows.some(row => row.some(value => String(value ?? '').trim())));
  if (!sheets.length) { toast('The file appears to be empty.', 'error'); return; }

  // Locate the score header even if a teacher adds a title row. Validate every
  // non-empty sheet before writing any scores, to avoid a partial workbook import.
  // Detect columns by the component labels from grading_structures (or fallback).
  const subjectId = $('st-score-subject')?.value;
  const term      = +($('st-score-term')?.value || currentTerm());
  const mine      = myTeacherSubjects();
  if (!subjectId) { toast('Select a subject first, then upload.', 'error'); return; }

  const allowedClassIds = [...new Set(
    mine.filter(ts => ts.subjectId === subjectId).map(ts => ts.classId)
  )];
  const firstClassLevel = allowedClassIds[0] ? Data.cls(allowedClassIds[0])?.level : null;
  const components = Data.gradingComponentsForLevel(firstClassLevel);
  const caTarget = selectedCaTarget();
  // Find a component's column and the field that column should write to. A
  // generic "CA Score" / "New CA" column follows the teacher's destination
  // selector; explicitly labelled component columns follow grading setup.
  function componentColumn(header, component) {
    const find = name => header.findIndex(value => value.includes(name));
    const first = (...names) => {
      for (const name of names) { const at = find(name); if (at >= 0) return at; }
      return -1;
    };
    const label = String(component.label || '').toLowerCase().trim();
    if (label && find(label) >= 0) {
      return { colIndex: find(label), field: Data.scoreFieldForComponent(component) };
    }
    const field = Data.scoreFieldForComponent(component);
    const genericCa = first('new ca', 'ca score');
    if ((field === 'test' || /ca/.test(label)) && genericCa >= 0) {
      return { colIndex: genericCa, field: caTarget };
    }
    if (field === 'midterm') return { colIndex: first('mid-term', 'midterm'), field };
    if (field === 'test') {
      return { colIndex: first('second-half ca', 'second half ca', 'ca', 'test'), field };
    }
    if (field === 'exam') return { colIndex: first('exam'), field };
    return { colIndex: component.key ? find(String(component.key).toLowerCase()) : -1, field };
  }

  const preparedSheets = sheets.map(sheet => {
    const headerRow = sheet.rows.findIndex(row => {
      const headers = row.map(value => String(value ?? '').toLowerCase().trim());
      const find = name => headers.findIndex(header => header.includes(name));
      const hasIdentity = find('admission') >= 0 || find('student name') >= 0 || find('name') >= 0;
      return hasIdentity && components.some(c => componentColumn(headers, c).colIndex >= 0);
    });
    if (headerRow < 0) return null;

    const header = sheet.rows[headerRow].map(value => String(value ?? '').toLowerCase().trim());
    const col = name => header.findIndex(value => value.includes(name));

    const compCols = components.map(c => ({ comp: c, ...componentColumn(header, c) }));

    return {
      ...sheet,
      headerRow,
      colAdm:  col('admission'),
      colName: col('student name') >= 0 ? col('student name') : col('name'),
      compCols
    };
  });

  if (preparedSheets.some(sheet => !sheet)) {
    const expected = components.map(c => `"${c.label}"`).join(', ');
    toast(`Missing score columns. Expected ${expected} plus a student identity column.`, 'error');
    return;
  }

  const allowedStudents = allowedClassIds.flatMap(cid => Data.studentsByClass(cid));

  const byAdm  = new Map(allowedStudents.map(s => [String(s.admissionNo || '').toLowerCase(), s]));
  const byName = new Map(allowedStudents.map(s => [s.name.toLowerCase(), s]));

  let saved = 0, skipped = 0, errors = [];
  for (const sheet of preparedSheets) {
    for (let i = sheet.headerRow + 1; i < sheet.rows.length; i++) {
      const row = sheet.rows[i];
      const admVal  = sheet.colAdm  >= 0 ? String(row[sheet.colAdm]  ?? '').toLowerCase().trim() : '';
      const nameVal = sheet.colName >= 0 ? String(row[sheet.colName] ?? '').toLowerCase().trim() : '';

      // Read each component's raw value
      const compValues = sheet.compCols.map(({ comp, colIndex }) => ({
        comp,
        raw: colIndex >= 0 ? row[colIndex] : null
      }));

      if (compValues.every(({ raw }) => raw == null || String(raw).trim() === '')) { skipped++; continue; }

      // Clamp each value to its configured max
      const clamped = compValues.map(({ comp, raw }) =>
        Math.min(comp.max, Math.max(0, Number(String(raw ?? '').replace(/[^0-9.]/g, '')) || 0))
      );

      const student = (admVal && byAdm.get(admVal)) || (nameVal && byName.get(nameVal));
      if (!student) {
        if (admVal || nameVal) errors.push(`${sheet.name}, row ${i + 1}: "${admVal || nameVal}" not found`);
        skipped++;
        continue;
      }

      // Start from the saved row so a partial upload only changes the column
      // it actually contains. Generic CA columns follow the destination selector.
      const existing = Data.studentScores(student.id)[subjectId]?.[term] || {};
      let midterm = existing.midterm ?? null;
      let ca      = existing.test ?? 0;
      let exam    = existing.exam ?? 0;
      let parts;
      const changedFields = new Set();
      sheet.compCols.forEach(({ comp, colIndex, field }, idx) => {
        if (colIndex < 0 || field !== 'midterm' && field !== 'test' && field !== 'exam') return;
        // A blank cell leaves the saved mark untouched. A supplied mid-term
        // total replaces the breakdown because the individual tests are no
        // longer guaranteed to add up to the new total.
        const raw = compValues[idx]?.raw;
        if (raw == null || String(raw).trim() === '') return;
        const value = clamped[idx];
        changedFields.add(field);
        if (field === 'midterm') { midterm = value; parts = null; }
        else if (field === 'test') ca = value;
        else exam = value;
      });

      if (!changedFields.size) { skipped++; continue; }
      const ok = await Data.saveGrade(student.id, subjectId, term, midterm, ca, exam, parts, [...changedFields]);
      if (ok) saved++; else skipped++;
    }
  }

  const uploadMarked = await Progression.markUploaded(
    { classId: allowedClassIds[0] || '', subjectId, kind: 'both', rowCount: saved },
    currentUser.id
  );

  const destination = caTarget === 'midterm' ? 'Mid-term' : 'Second-half CA';
  const msg = `Uploaded ${saved} score${saved !== 1 ? 's' : ''} · new CA → ${destination}` +
    (skipped ? ` · ${skipped} skipped` : '') +
    (errors.length ? ` · ${errors.length} unmatched` : '') +
    (uploadMarked === false ? ' · upload status not recorded' : '');
  toast(msg, saved > 0 ? 'success' : 'error');
  if (errors.length) console.warn('[HMA] unmatched upload rows:', errors.join('; '));

  renderSubjectScores();
  renderSubjectDashboard();
}

async function _parseXlsxSheets(buf) {
  const u8  = new Uint8Array(buf);
  const dec = new TextDecoder();

  async function zipEntry(name) {
    const enc = new TextEncoder().encode(name);
    for (let i = 0; i < u8.length - 30; i++) {
      if (u8[i] !== 0x50 || u8[i+1] !== 0x4B || u8[i+2] !== 0x03 || u8[i+3] !== 0x04) continue;
      const method = u8[i+8] | (u8[i+9] << 8);  // 0 = stored, 8 = deflate
      const fLen   = u8[i+26] | (u8[i+27] << 8);
      const xLen   = u8[i+28] | (u8[i+29] << 8);
      if (fLen !== enc.length) continue;
      const fname  = u8.slice(i+30, i+30+fLen);
      if (!enc.every((b, j) => b === fname[j])) continue;
      const dataStart = i + 30 + fLen + xLen;
      const cLen      = (u8[i+18] | (u8[i+19]<<8) | (u8[i+20]<<16) | (u8[i+21]<<24)) >>> 0;
      const uLen      = (u8[i+22] | (u8[i+23]<<8) | (u8[i+24]<<16) | (u8[i+25]<<24)) >>> 0;
      const raw       = u8.slice(dataStart, dataStart + cLen);

      if (method === 0) {
        // Stored — no compression
        return dec.decode(raw);
      } else if (method === 8) {
        // DEFLATE — decompress
        if (typeof DecompressionStream === 'undefined') {
          throw new Error('DecompressionStream not supported — use CSV upload instead.');
        }
        const ds     = new DecompressionStream('deflate-raw');
        const writer = ds.writable.getWriter();
        writer.write(raw);
        writer.close();
        const chunks = [];
        const reader = ds.readable.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
        }
        let offset = 0;
        const out  = new Uint8Array(uLen || chunks.reduce((a, c) => a + c.length, 0));
        for (const c of chunks) { out.set(c, offset); offset += c.length; }
        return dec.decode(out);
      }
      return null;  // unknown compression method
    }
    return null;
  }

  const ssXml = (await zipEntry('xl/sharedStrings.xml')) || '';
  const shared = [...ssXml.matchAll(/<si[^>]*>[\s\S]*?<\/si>/g)]
    .map(m => (m[0].match(/<t[^>]*>([\s\S]*?)<\/t>/g) || [])
      .map(t => t.replace(/<[^>]+>/g, '')).join(''));

  const wb   = (await zipEntry('xl/workbook.xml')) || '';
  const rel  = (await zipEntry('xl/_rels/workbook.xml.rels')) || '';
  const attrs = text => Object.fromEntries([...text.matchAll(/([\w:]+)="([^"]*)"/g)].map(match => [match[1], match[2]]));
  const targets = new Map([...rel.matchAll(/<Relationship\b([^>]*)\/?\s*>/g)].map(match => {
    const values = attrs(match[1]);
    return [values.Id, values.Target];
  }));
  const sheetRefs = [...wb.matchAll(/<sheet\b([^>]*)\/?\s*>/g)].map(match => attrs(match[1]));
  const sheets = [];

  for (const ref of sheetRefs) {
    const target = targets.get(ref['r:id']);
    if (!target) continue;
    const path = target.startsWith('/') ? target.slice(1) : (target.startsWith('xl/') ? target : `xl/${target}`);
    const sheetXml = await zipEntry(path);
    if (!sheetXml) continue;

    const result = [];
    for (const rowM of sheetXml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cellM of rowM[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*)>([\s\S]*?)<\/c>/g)) {
        const colStr = cellM[1];
        const colIdx = [...colStr].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;
        while (cells.length <= colIdx) cells.push('');
        const cellAttrs = cellM[2], inner = cellM[3];
        const vM = inner.match(/<v>([\s\S]*?)<\/v>/);
        const val = vM ? vM[1] : '';
        if (cellAttrs.includes('t="s"')) {
          cells[colIdx] = shared[Number(val)] ?? '';
        } else if (cellAttrs.includes('t="inlineStr"') || cellAttrs.includes('t="str"')) {
          cells[colIdx] = inner.replace(/<[^>]+>/g, '');
        } else {
          cells[colIdx] = val === '' ? '' : isNaN(Number(val)) ? val : Number(val);
        }
      }
      result.push(cells);
    }
    sheets.push({ name: ref.name || `Sheet ${sheets.length + 1}`, rows: result });
  }
  return sheets;
}

export async function _parseXlsxRows(buf) {
  return (await _parseXlsxSheets(buf))[0]?.rows || [];
}

// ── Assignment modal ──────────────────────────────────────────
export function populateAssignmentModal() {
  const currentUser = getCurrentUser();
  const mine = currentUser?.role === 'Custom staff' && hasCustomFeature(currentUser, 'assignments', 'manage')
    ? Data.classes().flatMap(classRecord => Data.subjects().map(subject => ({ classId: classRecord.id, subjectId: subject.id })))
    : myTeacherSubjects();
  const subjects = [...new Map(mine.map(ts => [ts.subjectId, Data.subject(ts.subjectId)])).values()].filter(Boolean);

  $('na-subject').innerHTML = subjects.length
    ? subjects.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')
    : '<option value="">No subjects assigned</option>';

  function updateClasses() {
    const subId    = $('na-subject').value;
    const myClasses = [...new Map(mine.filter(ts => ts.subjectId === subId)
                    .map(ts => Data.cls(ts.classId)).filter(Boolean).map(c => [c.id, c])).values()];
    $('na-class').innerHTML = myClasses.length
      ? myClasses.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')
      : '<option value="">No class for this subject</option>';
  }
  $('na-subject').onchange = updateClasses;
  updateClasses();
  $('na-title').value = '';
  $('na-due').value   = '';
  $('na-feedback').textContent = '';
}

export async function saveAssignment() {
  const currentUser = getCurrentUser();
  const title = $('na-title').value.trim(), due = $('na-due').value;
  if (!title || !due) {
    $('na-feedback').textContent = 'Title and due date are required.';
    $('na-feedback').className = 'form-feedback error mt8';
    return;
  }
  await Data.addAssignment({
    title, subjectId: $('na-subject').value, classId: $('na-class').value,
    due, teacherId: currentUser.id, term: currentTerm()
  });
  closeModal('add-assignment-modal');
  toast('Assignment created.');
  if (isTeacher(currentUser) || currentUser?.role === 'Custom staff') renderSubjectDashboard();
}

// ── Class overview (React) ────────────────────────────────────
import _ClassOverview from '../react/components/ClassOverview.jsx';

export function renderClassOverview() {
  _reactMount('react-class-overview', _ClassOverview, {});
}

// ── Class approvals (now internal to ClassOverview.jsx) ───────
// renderClassApprovals is kept as a stub so any existing call-sites don't break.
export function renderClassApprovals(cl) {
  // No-op: ClassOverview.jsx renders approvals inline.
}

// ── Class report ──────────────────────────────────────────────
export function renderClassReport() {
  const currentUser = getCurrentUser();
  const cl = myClassRecord(currentUser);
  if (!cl) { toast('You are not assigned a class yet.', 'error'); return; }
  const grading = Data.gradingBreakdownForLevel(cl.level);
  const scoreHeaders = ['midterm', 'test', 'exam']
    .map(field => `${grading.fields[field].label} (${grading.fields[field].max})`);
  const termSel = $('cr-term');
  termSel.innerHTML = Data.session().terms.map(t =>
    `<option value="${t.term}" ${t.term === currentTerm() ? 'selected' : ''}>${esc(t.name)}</option>`).join('');

  function draw() {
    const term   = +termSel.value;
    const report = Academic.classReport(cl.id, term);
    const subjects = report.subjects;

    $('cr-eyebrow').textContent = `Class report · ${cl.name} · Term ${term}`;
    $('cr-title').textContent   = `${cl.name} — all subjects`;
    $('cr-meta').textContent    = `${report.students.length} students · ${subjects.length} subjects`;
    $('cr-class-average').textContent = Academic.classAverage(cl.id, term) + '%';
    $('cr-promoted').textContent      = `${report.students.filter(s => s.status === 'Promoted').length}/${report.students.length}`;

    $('cr-report-table').innerHTML = subjects.length && report.students.length
      ? `<table><thead>
          <tr>
            <th rowspan="2">Student</th>
            ${subjects.map(s =>
              `<th colspan="4" class="cr-sub-head" title="${esc(s.name)}">${subjectChip(s)}${esc(s.code)}</th>`
            ).join('')}
            <th rowspan="2">Avg</th>
            <th rowspan="2">Status</th>
            <th rowspan="2"></th>
          </tr>
          <tr class="cr-sub-row">
            ${subjects.map(() => `<th>${esc(grading.fields.midterm.label)}</th><th>${esc(grading.fields.test.label)}</th><th>${esc(grading.fields.exam.label)}</th><th>Total</th>`).join('')}
          </tr>
        </thead><tbody>` +
        report.students.map(row => `<tr>
          <td><div class="student"><button type="button" class="student-avatar ${toneClass(row.student.tone)}" data-student-report="${row.student.id}" aria-label="Open report for ${esc(row.student.name)}" title="Open report for ${esc(row.student.name)}">${row.student.initials}</button>${esc(row.student.name)}</div></td>
          ${row.rows.map(r =>
            `<td class="cr-split">${r.midterm !== null ? r.midterm : '<small>—</small>'}</td>
             <td class="cr-split">${r.ca   !== null ? r.ca   : '<small>—</small>'}</td>
             <td class="cr-split">${r.exam !== null ? r.exam : '<small>—</small>'}</td>
             <td class="cr-split cr-cell ${r.score === null ? 'cr-empty' : ''}">
               ${r.score === null ? '—' : `<b class="${r.score >= passMark() ? 'cr-pass' : 'cr-fail'}">${r.score}</b>`}
             </td>`
          ).join('')}
          <td><strong>${row.average}%</strong></td>
          <td><span class="status ${statusClass(row.status)}">${row.status}</span></td>
          <td><button class="btn-sm-save" data-cr-student="${row.student.id}">Detail</button></td>
        </tr>`).join('') + '</tbody></table>'
      : '<p class="muted-cell" style="padding:16px">No students or subjects mapped to this class yet.</p>';

    $('cr-subject-summary').innerHTML = subjects.map(sub => {
      const a = Academic.subjectAnalytics(cl.id, sub.id, term);
      const pass = report.students.filter(r => (r.rows.find(x => x.subjectId === sub.id)?.score ?? 0) >= passMark()).length;
      const rate = a.count ? Math.round(pass / a.count * 100) : 0;
      return `<div class="role-table-row cr-sum-row">
        <span class="student">${subjectChip(sub)}${esc(sub.name)}</span>
        <strong>${a.avg}%</strong>
        <span class="muted-cell">max ${a.max} · min ${a.min}</span>
        <span class="status ${rate >= 70 ? 'promoted' : rate >= 50 ? 'review' : 'repeat'}">${rate}%</span>
      </div>`;
    }).join('');

    $all('[data-cr-student]').forEach(btn => btn.addEventListener('click', () => {
      openStudentReport(btn.dataset.crStudent, term);
    }));
  }

  termSel.onchange = draw;
  $('cr-download-btn').onclick = () => {
    const term   = +termSel.value;
    const report = Academic.classReport(cl.id, term);
    const summaryRows = [
      [`${cl.name} — full class report · Term ${term}`],
      ['Admission No', 'Student', ...report.subjects.map(s => s.name), 'Average', 'Status']
    ];
    report.students.forEach(r => {
      summaryRows.push([r.student.admissionNo || '', r.student.name, ...r.rows.map(x => x.score ?? ''), r.average, r.status]);
    });
    const sheets = [{ name: 'Summary', rows: summaryRows }];
    report.subjects.forEach(sub => {
      const subRows = [
        [`${cl.name} · ${sub.name} · Term ${term}`],
        ['Admission No', 'Student', ...scoreHeaders, 'Total', 'Grade', 'Status']
      ];
      report.students.forEach(r => {
        const sc = r.rows.find(x => x.subjectId === sub.id);
        const total = sc?.score ?? null;
        subRows.push([r.student.admissionNo || '', r.student.name,
          sc?.midterm ?? '', sc?.ca ?? '', sc?.exam ?? '', total ?? '',
          total !== null ? gradeLabel(total) : '',
          total === null ? '' : total >= passMark() ? 'Pass' : 'Fail']);
      });
      sheets.push({ name: sub.code.slice(0, 31), rows: subRows });
    });
    downloadXlsxMulti(`class_report_${cl.name.replace(/\s+/g, '_')}_term${term}.xlsx`, sheets, { protected: true, password: `${documentBrand().initials}-REPORTS` });
  };
  $('cr-register-btn').onclick = () => openClassReportModal(cl.id);
  $('cr-feedback-btn').onclick = () => { showView('view-class-feedback'); renderView('view-class-feedback'); };
  draw();
}

// ── Attendance (React) ────────────────────────────────────────
import { mount as _reactMount } from '../react/mount.js';
import _ClassAttendance from '../react/components/ClassAttendance.jsx';

export function renderClassAttendance(focusSid = null) {
  _reactMount('react-class-attendance', _ClassAttendance, { focusSid });
}

// Legacy attendance code kept below for reference but is no longer called.
function _legacyRenderClassAttendance(focusSid = null) {
  const currentUser = getCurrentUser();
  const cl = myClassRecord(currentUser);
  if (!cl) { toast('You are not assigned a class yet.', 'error'); return; }

  const students = Data.studentsByClass(cl.id).filter(s => s.status !== 'archived');
  const term     = currentTerm();
  const att      = Data.attendance(term);

  $('att-page-title').textContent  = `${cl.name} · Attendance`;
  $('att-class-name').textContent  = `${cl.name} · Term ${term}`;

  const normDay = arr => Array.from({ length: 5 }, (_, i) => (arr && arr[i]) || '');
  const draft   = {};
  const daily   = Data.dailyAttendance(term);
  students.forEach(s => {
    draft[s.id] = {};
    Array.from({ length: 16 }, (_, i) => i + 1).forEach(w => {
      draft[s.id][w] = normDay(daily[`W${w}`]?.[String(s.id)]);
    });
  });

  const isPresent = st => st === 'present' || st === 'late';

  function refreshStats() {
    const pcts  = students.map(s => parseInt(Academic.attendancePct(s.id, term), 10) || 0);
    const avg   = pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : 0;
    const risk  = pcts.filter(p => p < 75).length;

    const w = +$('ct-day-week').value, d = +$('ct-day-of-week').value;
    const presentToday = students.filter(s => isPresent(draft[s.id][w][d])).length;
    const lateThisWeek = students.reduce((n, s) =>
      n + draft[s.id][w].filter(st => st === 'late').length, 0);

    $('att-stat-pct').textContent     = avg + '%';
    $('att-stat-sub').textContent     = avg >= 90 ? 'Excellent' : avg >= 75 ? 'Good' : 'Needs attention';
    $('att-stat-present').textContent = `${presentToday}/${students.length}`;
    $('att-stat-date').textContent    = `${ATT_DAYS_FULL[d]}, Week ${w}`;
    $('att-stat-late').textContent    = lateThisWeek;
    $('att-stat-risk').textContent    = risk;
  }

  function refreshCount() {
    const w = +$('ct-day-week').value, d = +$('ct-day-of-week').value;
    const present = students.filter(s => isPresent(draft[s.id][w][d])).length;
    const late    = students.filter(s => draft[s.id][w][d] === 'late').length;
    const absent  = students.filter(s => draft[s.id][w][d] === 'absent').length;
    const unmarked = students.length - present - absent;
    $('ct-day-count').textContent =
      `${present} present${late ? ` (${late} late)` : ''} · ${absent} absent` +
      (unmarked ? ` · ${unmarked} not marked` : '');
  }

  function termHeatmap(sid) {
    return Array.from({ length: 16 }, (_, i) => i + 1).map(w => {
      const row = draft[sid][w].map((st, d) => {
        const cls = st === 'present' ? 'present' : st === 'late' ? 'late' : st === 'absent' ? 'absent' : 'off';
        return `<span class="att-day ${cls}" title="W${w} ${ATT_DAYS[d]}: ${st || 'not marked'}">${ATT_DAYS[d][0]}</span>`;
      }).join('');
      return `<span class="att-week-group" title="Week ${w}">${row}</span>`;
    }).join('');
  }

  function drawDay() {
    const w = +$('ct-day-week').value, d = +$('ct-day-of-week').value;
    $('ct-daily-title').textContent = `${ATT_DAYS_FULL[d]}, Week ${w}`;

    $('ct-daily-list').innerHTML = students.map(s => {
      const st  = draft[s.id][w][d] || '';
      const pct = Academic.attendancePct(s.id, term);
      return `<tr class="${s.id === focusSid ? 'att-focused' : ''}">
        <td>
          <div class="student">
            <button type="button" class="student-avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>
            <span>${esc(s.name)}</span>
          </div>
          <small class="muted-cell" style="padding-left:32px;display:block;margin-top:2px">
            <span class="status ${parseInt(pct,10) >= 90 ? 'promoted' : parseInt(pct,10) >= 75 ? 'review' : 'repeat'}" style="font-size:9px">${pct}</span>
          </small>
        </td>
        <td class="att-status-cell">
          <div class="att-3state">
            <button class="att-state-btn ${st === 'present' ? 'active-present' : ''}"
              data-sid="${s.id}" data-status="present">✓ Present</button>
            <button class="att-state-btn ${st === 'late'    ? 'active-late'    : ''}"
              data-sid="${s.id}" data-status="late">⏱ Late</button>
            <button class="att-state-btn ${st === 'absent'  ? 'active-absent'  : ''}"
              data-sid="${s.id}" data-status="absent">✗ Absent</button>
          </div>
        </td>
        <td class="att-term-col">
          <div class="att-heatmap">${termHeatmap(s.id)}</div>
        </td>
      </tr>`;
    }).join('');

    refreshCount();
    refreshStats();

    $all('#ct-daily-list .att-state-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.sid;
        const status = btn.dataset.status;
        const w = +$('ct-day-week').value, d = +$('ct-day-of-week').value;
        draft[sid][w][d] = draft[sid][w][d] === status ? '' : status;
        drawDay();
      });
    });
  }

  $('ct-day-week').onchange     = drawDay;
  $('ct-day-of-week').onchange  = drawDay;
  $('ct-day-week').value        = 1;
  $('ct-day-of-week').value     = 0;

  $('ct-all-present').onclick = () => {
    const w = +$('ct-day-week').value, d = +$('ct-day-of-week').value;
    students.forEach(s => { draft[s.id][w][d] = 'present'; });
    drawDay();
  };
  $('ct-all-absent').onclick = () => {
    const w = +$('ct-day-week').value, d = +$('ct-day-of-week').value;
    students.forEach(s => { draft[s.id][w][d] = 'absent'; });
    drawDay();
  };

  $('ct-save-day').onclick = async () => {
    const w = +$('ct-day-week').value, d = +$('ct-day-of-week').value;
    const marks = {};
    students.forEach(s => {
      const st = draft[s.id][w][d];
      marks[s.id] = st || 'absent';
    });
    const saved = await Data.saveDailyDay(w, d, marks, term);
    if (!saved) {
      const block = Data.lastAttendanceBlock?.();
      toast(block?.reason === 'gate_checkin'
        ? 'Gate check-in is required before Present/Late marks can be saved.'
        : 'Register not saved. Check your connection and try again.', 'error');
      return;
    }
    toast(`Register saved · ${ATT_DAYS_FULL[d]}, Week ${w}.`);
    drawWeekly();
    refreshStats();
  };

  function drawWeekly() {
    $('ct-attendance-table').innerHTML = students.map(s => {
      const saved  = Data.studentAttendance(s.id, term);
      const total  = Object.values(saved).reduce((a, b) => a + b, 0);
      const pct    = Academic.attendancePct(s.id, term);
      const pctNum = parseInt(pct, 10) || 0;
      const rowCls = s.id === focusSid ? 'att-focused' : '';

      const cells = Array.from({ length: 16 }, (_, i) => `W${i + 1}`).map(wk =>
        `<td class="muted-cell" style="text-align:center">${saved[wk] ?? '—'}</td>`
      ).join('');

      return `<tr class="${rowCls}">
        <td>
          <div class="student">
            <button type="button" class="student-avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>
            ${esc(s.name)}
          </div>
        </td>
        ${cells}
        <td style="text-align:center"><strong>${total}</strong></td>
        <td><span class="status ${pctNum >= 90 ? 'promoted' : pctNum >= 75 ? 'review' : 'repeat'}">${pct}</span></td>
      </tr>`;
    }).join('');
  }

  drawDay();
  drawWeekly();
}

// ── Feedback ──────────────────────────────────────────────────
export function renderClassFeedback() {
  const currentUser = getCurrentUser();
  const cl = myClassRecord(currentUser);
  if (!cl) { toast('You are not assigned a class yet.', 'error'); return; }
  const students = Data.studentsByClass(cl.id).filter(s => s.status !== 'archived');
  const fb       = Data.feedback();

  $('ct-feedback-list').innerHTML = students.map(s => {
    const entry     = fb[s.id] || {};
    const existing  = entry.text || '';
    const status    = entry.status || (entry.submitted ? 'pending' : 'draft');
    const chip      = { approved: 'promoted', pending: 'review', rejected: 'repeat' }[status] || '';
    const label     = { approved: 'Approved', pending: 'Awaiting approval', rejected: 'Returned' }[status] || 'Not written';
    const returned  = status === 'rejected' && entry.rejectReason
      ? `<p class="form-feedback mt8 text-danger">Returned by admin: ${esc(entry.rejectReason)}</p>` : '';
    return `<article class="panel feedback-card">
      <div class="feedback-student">
        <button type="button" class="student-avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>
        <div><strong>${esc(s.name)}</strong><small>${esc(Data.cls(s.classId)?.name || '')}</small></div>
        <span class="status ${chip} ml-auto">${label}</span>
      </div>
      <textarea class="feedback-textarea" data-student-fb="${s.id}" rows="3"
        placeholder="Write end-of-term remarks for ${esc(s.name.split(' ')[0])}…">${esc(existing)}</textarea>
      ${returned}
      <button class="btn-primary fb-save-btn" data-save-fb="${s.id}"
        style="width:auto;margin-top:10px;padding:9px 16px">${existing ? 'Update &amp; resubmit' : 'Submit'} feedback</button>
    </article>`;
  }).join('');

  $all('[data-save-fb]').forEach(btn => btn.addEventListener('click', async () => {
    const sid  = btn.dataset.saveFb;
    const text = $(`[data-student-fb="${sid}"]`).value.trim();
    if (!text) { toast('Write the feedback first.', 'error'); return; }
    fb[sid] = { term: currentTerm(), text, submitted: true, status: 'pending' };
    await Data.saveFeedback(fb, currentUser.id);
    toast(`Feedback for ${Data.student(sid)?.name} submitted for approval.`);
    renderClassFeedback();
  }));
}

// ── Teaching timetable + period attendance ───────────────────
const WEEK_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

const shortTime = value => {
  const text = String(value || '');
  return /^\d{1,2}:\d{2}/.test(text) ? text.slice(0, 5) : text;
};

const weekDayLabel = value => {
  const dayNumber = Number(value);
  return Number.isInteger(dayNumber) && dayNumber >= 1 && dayNumber <= 5
    ? WEEK_DAYS[dayNumber - 1]
    : String(value || '—');
};

export function teacherWeeklyPeriods(user = getCurrentUser(), { mineOnly = false } = {}) {
  const term = currentTerm();
  const assignments = Data.teacherSubjects().filter(ts => String(ts.teacherId) === String(user.id));
  const taughtPairs = new Set(assignments.map(ts => `${ts.classId}:${ts.subjectId}`));
  const taughtClasses = new Set(assignments.map(ts => String(ts.classId)));
  const myClass = myClassRecord(user);
  if (myClass) taughtClasses.add(String(myClass.id));
  const departmentSubjects = new Set(myDepartments(user).flatMap(dept => dept.subjectIds.map(String)));

  const isRelevant = (classId, subjectId, teacherId) => {
    if (String(teacherId) === String(user.id)) return true;
    if (mineOnly) return false;
    return taughtPairs.has(`${classId}:${subjectId}`)
      || departmentSubjects.has(String(subjectId))
      || taughtClasses.has(String(classId));
  };

  const slotById = new Map(Data.timeSlots().map(slot => [String(slot.id), slot]));
  const periods = Data.timetables().filter(period =>
    Number(period.term) === Number(term)
    && isRelevant(period.classId, period.subjectId, period.teacherId)
  ).map(period => ({
    ...period,
    slot: slotById.get(String(period.timeSlotId)),
    cls: Data.cls(period.classId),
    subject: Data.subject(period.subjectId),
    teacher: Data.user(period.teacherId)
  }));

  // Saved rows are authoritative, but a generated draft is still useful
  // for planning before the administrator publishes the timetable.
  let usingDraft = false;
  if (!periods.length) {
    usingDraft = true;
    Timetable.generateAll().schedules.forEach(schedule => {
      schedule.days.forEach(day => {
        day.periods.forEach(period => {
          if (period.free || !period.subjectId) return;
          if (!isRelevant(schedule.classId, period.subjectId, period.teacherId)) return;
          periods.push({
            id: `${schedule.classId}:${day.day}:${period.start}`,
            cls: Data.cls(schedule.classId),
            subject: Data.subject(period.subjectId),
            teacher: Data.user(period.teacherId),
            slot: { day: day.day, start: period.start, end: period.end }
          });
        });
      });
    });
  }

  periods.sort((a, b) => {
    const dayDiff = WEEK_DAYS.indexOf(weekDayLabel(a.slot?.day)) - WEEK_DAYS.indexOf(weekDayLabel(b.slot?.day));
    return dayDiff || shortTime(a.slot?.start).localeCompare(shortTime(b.slot?.start));
  });

  return { periods, usingDraft, term };
}

// ── Dashboard weekly period grid ─────────────────────────────
export function renderTeacherWeekSchedule() {
  const root = $('st-week-schedule');
  if (!root) return;

  const { periods, usingDraft, term } = teacherWeeklyPeriods(getCurrentUser(), { mineOnly: true });
  const eyebrow = $('st-week-eyebrow');
  if (eyebrow) eyebrow.textContent = `Term ${term} · Weekly rotation`;

  if (!periods.length) {
    root.innerHTML = '<p class="muted-cell">No periods are assigned to you this term. Ask your administrator to update the timetable or your subject allocations.</p>';
    return;
  }

  const times = new Map();
  const cells = new Map();
  periods.forEach(period => {
    const start = shortTime(period.slot?.start);
    const end   = shortTime(period.slot?.end);
    if (!start) return;
    const timeKey = `${start}|${end}`;
    if (!times.has(timeKey)) times.set(timeKey, { start, end });
    const dayIndex = WEEK_DAYS.indexOf(weekDayLabel(period.slot?.day));
    if (dayIndex < 0) return;
    const cellKey = `${timeKey}|${dayIndex}`;
    if (!cells.has(cellKey)) cells.set(cellKey, []);
    cells.get(cellKey).push(period);
  });

  const sortedTimes = [...times.entries()].sort((a, b) =>
    a[1].start.localeCompare(b[1].start) || a[1].end.localeCompare(b[1].end)
  );
  if (!sortedTimes.length) {
    root.innerHTML = '<p class="muted-cell">Your periods are assigned, but their time slots are not available yet.</p>';
    return;
  }

  const jsDay  = new Date().getDay();
  const today  = jsDay >= 1 && jsDay <= 5 ? jsDay - 1 : -1;
  const cellHTML = (timeKey, dayIndex) => {
    const list = cells.get(`${timeKey}|${dayIndex}`) || [];
    const todayClass = dayIndex === today ? ' is-today' : '';
    if (!list.length) {
      return `<td><div class="teacher-week-cell${todayClass}"><span class="teacher-week-empty">&mdash;</span></div></td>`;
    }
    return `<td><div class="teacher-week-cell has-period${todayClass}">${list.map(p => `
      <div class="teacher-week-period" title="${esc(`${p.subject?.name || 'Subject'} · ${p.cls?.name || 'Class'}`)}">
        ${subjectChip(p.subject)}
        <div class="teacher-week-detail">
          <strong>${esc(p.subject?.name || 'Subject')}</strong>
          <small>${esc(p.cls?.name || 'Class')}</small>
        </div>
      </div>`).join('')}</div></td>`;
  };

  root.innerHTML = `<div class="teacher-week-scroll"><table class="teacher-week-table">
    <thead><tr><th scope="col">Time</th>${WEEK_DAYS.map((day, i) => `<th scope="col" class="${i === today ? 'is-today' : ''}">${day.slice(0, 3)}</th>`).join('')}</tr></thead>
    <tbody>${sortedTimes.map(([timeKey, time]) => `
      <tr>
        <th scope="row">${esc(time.start)}${time.end ? `<small>${esc(time.end)}</small>` : ''}</th>
        ${WEEK_DAYS.map((_, dayIndex) => cellHTML(timeKey, dayIndex)).join('')}
      </tr>`).join('')}</tbody>
  </table></div>${usingDraft ? '<p class="teacher-week-note">Planning preview — your administrator has not published this term’s timetable yet.</p>' : ''}`;
}

export function renderTeacherTimetable() {
  const currentUser = getCurrentUser();
  const feedback = $('teacher-tt-feedback');
  if (feedback) feedback.hidden = true;

  const { periods, usingDraft } = teacherWeeklyPeriods(currentUser);
  const grid = $('teacher-tt-grid');
  if (grid) {
    grid.innerHTML = periods.length ? `${usingDraft ? '<p class="muted-cell mt8">Showing a generated planning timetable. Published periods are used for attendance marking.</p>' : ''}<div class="table-wrap"><table><thead><tr><th>Day</th><th>Time</th><th>Class</th><th>Subject</th><th>Teacher</th></tr></thead><tbody>${periods.map(p => `<tr>
      <td>${esc(weekDayLabel(p.slot?.day))}</td>
      <td class="muted-cell">${esc(shortTime(p.slot?.start))}${p.slot?.end ? `–${esc(shortTime(p.slot.end))}` : ''}</td>
      <td>${esc(p.cls?.name || 'Class')}</td>
      <td>${esc(p.subject?.name || 'Subject')}</td>
      <td class="muted-cell">${esc(p.teacher?.name || 'Unassigned')}</td>
    </tr>`).join('')}</tbody></table></div>` : '<p class="muted-cell">No periods are assigned to you this term. Ask your administrator to update the timetable or your subject allocations.</p>';
  }

  const root = $('teacher-tt-attendance');
  if (!root) return;
  if (Data.isDemoMode()) {
    root.innerHTML = '<p class="muted-cell">Period attendance marking is available when you sign in to your school account. The weekly timetable above is available in demo mode.</p>';
    return;
  }
  root.innerHTML = '<p class="muted-cell">Loading today’s periods…</p>';
  campusApi('/api/teacher/periods').then(today => {
    root.innerHTML = today.length ? today.map(p => `<div class="mt16"><div class="panel-heading"><h3>${esc(p.subjects?.name || 'Subject')} · ${esc(p.classes?.class_name || 'Class')}</h3><span class="read-only-badge">${esc(p.slot?.start_time || '')}–${esc(p.slot?.end_time || '')}</span></div><div class="table-wrap mt8"><table><thead><tr><th>Student</th><th>Status</th><th>Mark</th></tr></thead><tbody>${p.students.map(s => `<tr><td>${esc(s.name || 'Student')} · ${esc(s.admission_no)}</td><td>${esc(s.status || 'Unmarked')}</td><td>${['present','absent','late','excused','exempted'].map(status => `<button type="button" class="btn-sm-save" data-period-mark="${status}" data-period="${esc(p.id)}" data-student="${esc(s.id)}">${status[0].toUpperCase()}${status.slice(1)}</button>`).join(' ')}</td></tr>`).join('')}</tbody></table></div></div>`).join('') : '<p class="muted-cell">No periods are assigned to you today.</p>';
    root.querySelectorAll('[data-period-mark]').forEach(button => button.addEventListener('click', async () => {
      try {
        await campusApi('/api/period-attendance', { method: 'POST', body: JSON.stringify({ timetableId: button.dataset.period, studentId: button.dataset.student, status: button.dataset.periodMark }) });
        toast('Period attendance saved.');
        renderTeacherTimetable();
      } catch (err) {
        if (feedback) showFormMessage(feedback, err.message || 'Could not save attendance.', 'error');
      }
    }));
  }).catch(err => {
    root.innerHTML = `<p class="form-feedback error">${esc(err.message || 'Could not load today’s periods.')}</p>`;
  });
}

// ── HOD dashboard ─────────────────────────────────────────────
export function renderHODDashboard() {
  const currentUser = getCurrentUser();
  const depts    = myDepartments(currentUser);
  const subjects = depts.length
    ? [...new Set(depts.flatMap(d => d.subjectIds))].map(id => Data.subject(id)).filter(Boolean)
    : Data.subjects();
  const users    = Data.users();
  const teachers = Data.teachers();
  const term     = currentTerm();
  const schoolAvgs = Data.students().map(s => Academic.termAverage(s.id, term)).filter(a => a > 0);
  const schoolAvg  = schoolAvgs.length ? Math.round(schoolAvgs.reduce((a, b) => a + b, 0) / schoolAvgs.length) : 0;

  $('hod-eyebrow').textContent = `Head of Department · ${depts.map(d => d.name).join(', ') || 'no department assigned'}`;
  $('hod-welcome').textContent = `Good morning, ${currentUser.name.split(' ')[0]}.`;

  $('hod-stat-depts').textContent    = depts.length;
  $('hod-stat-subjects').textContent = subjects.length;
  $('hod-stat-teachers').textContent = [...new Set(Data.teacherSubjects().filter(t => subjects.some(s => s.id === t.subjectId)).map(t => t.teacherId))].length;
  $('hod-stat-avg').textContent      = schoolAvg + '%';

  $('hod-dept-list').innerHTML = depts.length ? depts.map(dept => {
    const deptSubs = dept.subjectIds.map(id => Data.subject(id)).filter(Boolean);
    return `<div class="dept-card">
      <div class="dept-card-header">
        <strong>${esc(dept.name)}</strong>
        <span class="read-only-badge">${deptSubs.length} subject${deptSubs.length !== 1 ? 's' : ''}</span>
      </div>
      <div class="dept-subjects">
        ${deptSubs.map(sub => {
          const assignments = Data.teacherSubjects().filter(t => t.subjectId === sub.id);
          const lines = assignments.length
            ? assignments.slice(0, 4).map(a => {
                const teacher = users.find(u => u.id === a.teacherId);
                return `<small class="dept-assign-line">
                    ${subjectChip(sub)}
                    ${esc(Data.cls(a.classId)?.name || '?')} — ${esc(teacher?.name || 'Unassigned')}
                  </small>`;
              }).join('') + (assignments.length > 4 ? `<small class="muted-cell">+${assignments.length - 4} more classes</small>` : '')
            : '<small class="muted-cell">No teacher assigned</small>';
          return `<div class="dept-subject-row">
            ${subjectChip(sub)}
            <div class="dept-sub-info"><strong>${esc(sub.name)}</strong>${lines}</div>
          </div>`;
        }).join('')}
      </div>
    </div>`;
  }).join('') : '<p class="muted-cell">You are not recorded as the head of any department.</p>';

  $('hod-dept-subjects').innerHTML = Data.subjects().map(s => `
    <label class="dept-check">
      <input type="checkbox" value="${s.id}" ${subjects.some(d => d.id === s.id) ? 'checked' : ''}>
      <span>${esc(s.code)} · ${esc(s.name)}</span>
    </label>`).join('');
  $('hod-save-dept-btn').onclick = async () => {
    const chosen = [...$all('#hod-dept-subjects input:checked')].map(i => i.value);
    const target = depts[0];
    if (!target) { toast('You are not the head of any department.', 'error'); return; }
    target.subjectIds = chosen;
    await Data.saveDepartments(Data.departments());
    toast(`${target.name} now covers ${chosen.length} subjects.`);
    renderHODDashboard();
  };

  $('hod-assign-teacher').innerHTML = teachers.map(t => `<option value="${t.id}">${esc(t.name)} — ${esc(t.role)}</option>`).join('');
  $('hod-assign-subject').innerHTML = subjects.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  $('hod-assign-class').innerHTML = Data.classes().map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');

  $('hod-assign-btn').onclick = async () => {
    const teacherId = $('hod-assign-teacher').value;
    const subjectId = $('hod-assign-subject').value;
    const classId   = $('hod-assign-class').value;
    const existing  = Data.teacherSubjects();
    const dup       = existing.find(t => t.subjectId === subjectId && t.classId === classId);
    if (dup) dup.teacherId = teacherId;
    else existing.push({ teacherId, subjectId, classId });
    await Data.saveTeacherSubjects(existing);
    $('hod-assign-feedback').textContent = `✓ ${Data.user(teacherId)?.name} assigned to ${Data.subject(subjectId)?.name} (${Data.cls(classId)?.name})`;
    $('hod-assign-feedback').className   = 'form-feedback success mt8';
    toast(`${Data.user(teacherId)?.name} → ${Data.subject(subjectId)?.name} · ${Data.cls(classId)?.name}`);
    renderHODDashboard();
  };

  $('hod-analytics-table').innerHTML = subjects.map(sub => {
    const classes = [...new Set(Data.teacherSubjects().filter(t => t.subjectId === sub.id).map(t => t.classId))];
    let scores = [];
    classes.forEach(cid => Data.studentsByClass(cid).forEach(s => {
      const v = Academic.subjectScore(s.id, sub.id, term);
      if (v !== null) scores.push(v);
    }));
    if (!scores.length) {
      return `<tr><td><div class="student">${subjectChip(sub)}${esc(sub.name)}</div></td>
        <td class="muted-cell">—</td><td>0</td><td>—</td><td>—</td><td>—</td></tr>`;
    }
    const avg  = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
    const pass = scores.filter(v => v >= passMark()).length;
    const rate = Math.round(pass / scores.length * 100);
    return `<tr>
      <td><div class="student">${subjectChip(sub)}${esc(sub.name)}</div></td>
      <td>${classes.length} class${classes.length !== 1 ? 'es' : ''}</td>
      <td><strong>${avg}%</strong></td>
      <td>${Math.max(...scores)}%</td>
      <td>${Math.min(...scores)}%</td>
      <td><span class="status ${rate >= 70 ? 'promoted' : rate >= 50 ? 'review' : 'repeat'}">${rate}%</span></td>
    </tr>`;
  }).join('') || '<tr><td colspan="6" class="muted-cell">No subjects in your department.</td></tr>';

  renderHODReport();
}

export function renderHODReport() {
  const currentUser = getCurrentUser();
  const depts    = myDepartments(currentUser);
  const deptSubs = depts.flatMap(d => d.subjectIds).map(id => Data.subject(id)).filter(Boolean);
  const subjects = deptSubs.length ? deptSubs : Data.subjects();
  const classSel = $('hod-report-class');
  classSel.innerHTML = '<option value="">All classes</option>' +
    Data.classes().map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');

  function draw() {
    const term    = currentTerm();
    const classId = classSel.value;
    const classes = classId ? [Data.cls(classId)] : Data.classes();
    const rows    = [];

    classes.forEach(cl => {
      if (!cl) return;
      const offered = subjects.filter(s => {
        const inLevel = !cl.level || s.level === 'BOTH' || s.level === cl.level;
        const inGroup = !cl.stream || s.group === 'General' || s.group === cl.stream;
        return inLevel && inGroup;
      });
      Data.studentsByClass(cl.id).forEach(s => {
        const scores = Academic.termScores(s.id, term).filter(r => offered.some(o => o.id === r.subjectId));
        const withScore = scores.filter(r => r.score !== null);
        rows.push({
          student: s, cls: cl, scores,
          average: withScore.length ? Math.round(withScore.reduce((a, r) => a + r.score, 0) / withScore.length) : 0
        });
      });
    });

    $('hod-report-meta').textContent =
      `${depts.map(d => d.name).join(', ') || 'All subjects'} · ${classes.length} class${classes.length !== 1 ? 'es' : ''} · Term ${term}`;
    $('hod-report-table').innerHTML = rows.length
      ? `<table><thead><tr><th>Student</th><th>Class</th>${subjects.slice(0, 12).map(s =>
          `<th title="${esc(s.name)}">${esc(s.code)}</th>`).join('')}<th>Avg</th></tr></thead><tbody>` +
        rows.map(r => `<tr>
          <td><div class="student"><button type="button" class="student-avatar ${toneClass(r.student.tone)}" data-student-report="${r.student.id}" aria-label="Open report for ${esc(r.student.name)}" title="Open report for ${esc(r.student.name)}">${r.student.initials}</button>${esc(r.student.name)}</div></td>
          <td class="muted-cell">${esc(r.cls.name)}</td>
          ${subjects.slice(0, 12).map(s => {
            const cell = r.scores.find(x => x.subjectId === s.id);
            return `<td class="cr-cell ${cell?.score === null || !cell ? 'cr-empty' : ''}">${
              !cell || cell.score === null ? '—'
              : `<span class="${cell.score >= passMark() ? 'cr-pass' : 'cr-fail'}">${cell.score}</span>`}</td>`;
          }).join('')}
          <td><strong>${r.average}%</strong></td>
        </tr>`).join('') + '</tbody></table>'
      : '<p class="muted-cell" style="padding:16px">No students in the selected classes.</p>';
  }
  classSel.onchange = draw;
  draw();
}

// ── LMS: teacher combos ───────────────────────────────────────
export function teacherCombos(user) {
  if (user?.role === 'Custom staff' && hasCustomFeature(user, 'lms', 'manage')) {
    return Data.classes().flatMap(classRecord => Data.subjects().map(subject => ({ subject, class: classRecord })));
  }
  const allocs = (Data.teacherSubjects() || []).filter(ts => String(ts.teacherId) === String(user?.id));
  return allocs
    .map(ts => ({ subject: Data.subject(ts.subjectId), class: Data.cls(ts.classId) }))
    .filter(c => c.subject && c.class);
}

export function fillComboSelect(sel, combos) {
  if (!sel) return;
  sel.innerHTML = combos.length
    ? combos.map(co => `<option value="${co.subject.id}|${co.class.id}">${esc(co.subject.name)} · ${esc(co.class.name)}</option>`).join('')
    : '<option value="">No subject / class allocated</option>';
}

export function comboSplit(value) {
  const [subjectId, classId] = String(value || '').split('|');
  return { subjectId, classId };
}

function duplicateQuizQuestion(questions) {
  const seen = new Set();
  return questions.find(q => {
    const key = String(q.questionText || '').trim().toLowerCase();
    if (!key) return false;
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}

// ── LMS: Lessons ──────────────────────────────────────────────
export function renderTeacherLessons() {
  const currentUser = getCurrentUser();
  const user  = currentUser;
  const customStaff = user?.role === 'Custom staff';
  const canManage = !customStaff || hasCustomFeature(user, 'lms', 'manage');
  const createPanel = $('ls-submit')?.closest('.panel');
  if (createPanel) createPanel.hidden = !canManage;
  const pageTitle = $('view-teacher-lessons h1');
  if (customStaff && pageTitle) pageTitle.textContent = canManage ? 'Learning management' : 'Published lessons';
  const combos = teacherCombos(user);
  fillComboSelect($('ls-pick'), combos);
  const msg = $('ls-msg'); if (msg) msg.hidden = true;
  $('ls-count').textContent = combos.filter(co => Data.lessonsFor(co.class.id, co.subject.id).length).length;

  $('ls-submit').onclick = async () => {
    const title   = $('ls-title').value.trim();
    const content = $('ls-content').value.trim();
    if (!title || !content) {
      showFormMessage(msg, 'Title and lesson content are required.', 'error'); return;
    }
    const { subjectId, classId } = comboSplit($('ls-pick')?.value);
    if (!subjectId || !classId) {
      showFormMessage(msg, 'Pick the subject and class first.', 'error'); return;
    }
    try {
      await Data.addLesson({ subjectId, classId, title, content }, user.id);
      $('ls-title').value = ''; $('ls-content').value = '';
      showFormMessage(msg, 'Lesson published.', 'success');
      renderTeacherLessons();
    } catch (err) {
      showFormMessage(msg, err?.message || 'Could not publish this lesson.', 'error');
    }
  };
  renderLessonsTable();
}

export function renderLessonsTable() {
  const currentUser = getCurrentUser();
  const customStaff = currentUser?.role === 'Custom staff';
  const canManage = !customStaff || hasCustomFeature(currentUser, 'lms', 'manage');
  const schoolDates = Data.attendanceDates(currentTerm());
  const weekOf = lesson => {
    const date = String(lesson.createdAt || '').slice(0, 10);
    if (!date || !schoolDates.length) return 0;
    const elapsedSchoolDays = schoolDates.reduce((count, schoolDate) => count + (schoolDate <= date ? 1 : 0), 0);
    return Math.max(1, Math.min(16, Math.ceil(elapsedSchoolDays / 5)));
  };
  const mine = (Data.lmsLessons() || []).filter(l => customStaff || l.teacherId === currentUser.id)
    .map(lesson => ({ ...lesson, schoolWeek: weekOf(lesson) }))
    .sort((a, b) => (a.schoolWeek || Number.MAX_SAFE_INTEGER) - (b.schoolWeek || Number.MAX_SAFE_INTEGER) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  $('ls-count').textContent = mine.length;
  const list = $('ls-list');
  list.innerHTML = mine.length
    ? `<div class="table-wrap"><table><thead><tr><th>Week</th><th>Subject</th><th>Class</th><th>Title</th><th class="muted-cell">Posted</th><th></th></tr></thead>` +
      `<tbody>${mine.map((l, index) => `${index === 0 || l.schoolWeek !== mine[index - 1].schoolWeek ? `<tr class="lesson-week-heading"><th colspan="6">${l.schoolWeek ? `Week ${l.schoolWeek}` : 'Unscheduled lessons'}</th></tr>` : ''}
        <tr>
          <td>${l.schoolWeek ? `Week ${l.schoolWeek}` : '—'}</td>
          <td>${esc(Data.subject(l.subjectId)?.name || '—')}</td>
          <td>${esc(Data.classNameOf(l.classId))}</td>
          <td>${esc(l.title)}</td>
          <td class="muted-cell">${formatDate(l.createdAt)}</td>
          <td><div class="table-actions">
            <button class="text-button" data-ls-view="${l.id}">View</button>
            ${canManage ? `<button class="text-button" data-ls-del="${l.id}">Delete</button>` : ''}
          </div></td>
        </tr>`).join('')}</tbody></table></div>`
    : '<p class="muted-cell">No lessons published yet.</p>';

  $all('[data-ls-view]').forEach(b => b.onclick = () => {
    const lesson = (Data.lmsLessons() || []).find(x => String(x.id) === String(b.dataset.lsView));
    const box = $('ls-detail'); if (!lesson || !box) return;
    box.innerHTML = `<div class="panel">
      <div class="panel-heading"><div>
        <p class="eyebrow">${esc(Data.subject(lesson.subjectId)?.name || '')} · ${esc(Data.classNameOf(lesson.classId))} · ${esc(Data.user(lesson.teacherId)?.name || '')} · ${formatDate(lesson.createdAt)}</p>
        <h2>${esc(lesson.title)}</h2>
      </div></div>
      <div class="ls-body">${esc(lesson.content)}</div>
    </div>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $all('[data-ls-del]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try {
      await Data.deleteLesson(b.dataset.lsDel, currentUser.id);
      toast('Lesson deleted.', 'success');
      renderTeacherLessons();
    } catch (err) {
      toast(err?.message || 'Could not delete this lesson.', 'error');
      b.disabled = false;
    }
  });
}

// ── LMS: Quizzes (React) ──────────────────────────────────────
import _QuizManager from '../react/components/QuizManager.jsx';

export function renderTeacherQuizzes() {
  _reactMount('react-teacher-quizzes', _QuizManager, {});
}

// The functions below (renderQuizList, quizQuestionEditorHTML, bindQuizEditorEvents,
// openQuizEditor, openQuizResults) are now owned by QuizManager.jsx.
// Kept as stubs to avoid breaking any direct call-sites.

function _legacyRenderTeacherQuizzes() {
  const currentUser = getCurrentUser();
  const user = currentUser;
  fillComboSelect($('qz-pick'), teacherCombos(user));
  const msg = $('qz-msg'); if (msg) msg.hidden = true;

  $('qz-create').onclick = async () => {
    const title = $('qz-title').value.trim();
    if (!title) { showFormMessage(msg, 'A title is required.', 'error'); return; }
    const { subjectId, classId } = comboSplit($('qz-pick')?.value);
    if (!subjectId || !classId) {
      showFormMessage(msg, 'Pick the subject and class first.', 'error'); return;
    }
    try {
      await Data.createQuiz({ subjectId, classId, title, description: $('qz-desc').value.trim() }, user.id);
      $('qz-title').value = ''; $('qz-desc').value = '';
      showFormMessage(msg, 'Quiz created. Add questions below.', 'success');
      renderTeacherQuizzes();
    } catch (err) {
      showFormMessage(msg, err?.message || 'Could not create this quiz.', 'error');
    }
  };
  renderQuizList();
}

export function renderQuizList() {
  const currentUser = getCurrentUser();
  const mine = (Data.lmsQuizzes() || []).filter(q => q.teacherId === currentUser.id);
  if ($('qz-count')) $('qz-count').textContent = mine.length;
  const list = $('qz-list');
  list.innerHTML = mine.length
    ? `<div class="table-wrap"><table><thead><tr><th>Subject</th><th>Class</th><th>Title</th><th class="muted-cell">Qns</th><th>Status</th><th></th></tr></thead>` +
      `<tbody>${mine.map(q => `
        <tr>
          <td>${esc(Data.subject(q.subjectId)?.name || '—')}</td>
          <td>${esc(Data.classNameOf(q.classId))}</td>
          <td>${esc(q.title)}${q.description ? `<div class="muted-cell" style="font-size:10px;margin-top:2px">${esc(q.description)}</div>` : ''}</td>
          <td class="muted-cell">${Data.questionsForQuiz(q.id).length}</td>
          <td><span class="status ${q.isPublished ? 'promoted' : 'review'}">${q.isPublished ? 'Published' : 'Draft'}</span></td>
          <td><div class="table-actions">
            <button class="text-button" data-q-ed="${q.id}">Questions</button>
            <button class="text-button" data-q-pub="${q.id}">${q.isPublished ? 'Unpublish' : 'Publish'}</button>
            <button class="text-button" data-q-res="${q.id}">Results</button>
            <button class="text-button" data-q-del="${q.id}">Delete</button>
          </div></td>
        </tr>`).join('')}</tbody></table></div>`
    : '<p class="muted-cell">No quizzes yet — create one above.</p>';

  $all('[data-q-pub]').forEach(b => b.onclick = async () => {
    const quiz = (Data.lmsQuizzes() || []).find(x => String(x.id) === String(b.dataset.qPub)); if (!quiz) return;
    const next = !quiz.isPublished;
    const status = b.closest('tr')?.querySelector('.status');
    if (status) {
      status.textContent = next ? 'Published' : 'Draft';
      status.className = `status ${next ? 'promoted' : 'review'}`;
    }
    b.textContent = next ? 'Unpublish' : 'Publish';
    b.disabled = true;
    try {
      await Data.setQuizPublished(quiz.id, next);
      renderQuizList();
    } catch (err) {
      toast(err?.message || 'Could not update this quiz.', 'error');
      if (status) {
        status.textContent = quiz.isPublished ? 'Published' : 'Draft';
        status.className = `status ${quiz.isPublished ? 'promoted' : 'review'}`;
      }
      b.textContent = quiz.isPublished ? 'Unpublish' : 'Publish';
      b.disabled = false;
    }
  });
  $all('[data-q-del]').forEach(b => b.onclick = async () => {
    const quiz = (Data.lmsQuizzes() || []).find(x => String(x.id) === String(b.dataset.qDel)); if (!quiz) return;
    b.disabled = true;
    try {
      await Data.deleteQuiz(quiz.id, currentUser.id);
      toast('Quiz deleted.', 'success');
      renderTeacherQuizzes();
    } catch (err) {
      toast(err?.message || 'Could not delete this quiz.', 'error');
      b.disabled = false;
    }
  });
  $all('[data-q-ed]').forEach(b => b.onclick = () => {
    const quiz = (Data.lmsQuizzes() || []).find(x => String(x.id) === String(b.dataset.qEd)); if (quiz) openQuizEditor(quiz);
  });
  $all('[data-q-res]').forEach(b => b.onclick = () => {
    const quiz = (Data.lmsQuizzes() || []).find(x => String(x.id) === String(b.dataset.qRes)); if (quiz) openQuizResults(quiz);
  });
}

export function quizQuestionEditorHTML(q = {}) {
  const type = q.questionType === 'tf' ? 'tf' : 'mc';
  const opt  = q.options || {};
  return `<div class="quiz-question" data-qeditor${q.id ? ` data-qid="${esc(q.id)}"` : ''}>
    <div class="form-row tight">
      <div class="form-group" style="flex:2"><label>Question</label>
        <input class="q-text" value="${esc(q.questionText || '')}"></div>
      <div class="form-group"><label>Type</label>
        <select class="q-type">
          <option value="mc" ${type === 'mc' ? 'selected' : ''}>Multiple choice</option>
          <option value="tf" ${type === 'tf' ? 'selected' : ''}>True / False</option>
        </select></div>
      <div class="form-group"><label>Points</label>
        <input class="q-points" type="number" min="1" value="${Number(q.points) || 1}"></div>
      <div class="form-group"><button class="text-button" data-remove-q style="margin-top:22px">Remove</button></div>
    </div>
    <div class="form-row tight">
      <div class="form-group"><label>A</label><input class="q-opt" data-opt="A" value="${esc(type === 'tf' ? (opt.A || 'True') : (opt.A || ''))}"></div>
      <div class="form-group"><label>B</label><input class="q-opt" data-opt="B" value="${esc(type === 'tf' ? (opt.B || 'False') : (opt.B || ''))}"></div>
      <div class="form-group"><label>C</label><input class="q-opt" data-opt="C" value="${esc(type === 'tf' ? (opt.C || '') : (opt.C || ''))}"></div>
      <div class="form-group"><label>D</label><input class="q-opt" data-opt="D" value="${esc(type === 'tf' ? (opt.D || '') : (opt.D || ''))}"></div>
    </div>
    <div class="form-group"><label>Correct answer</label>
      <input class="q-correct" value="${esc(q.correctAnswer || '')}" placeholder="e.g. B  —  or  True / False" style="max-width:300px">
    </div>
  </div>`;
}

export function bindQuizEditorEvents() {
  $all('[data-remove-q]').forEach(b => b.onclick = () => {
    const ed = b.closest('[data-qeditor]'); if (ed) ed.remove();
  });
  $all('.q-type').forEach(sel => sel.onchange = () => {
    const ed = sel.closest('[data-qeditor]'); if (!ed) return;
    const tf = sel.value === 'tf';
    ed.querySelector('[data-opt="A"]').value = tf ? 'True' : '';
    ed.querySelector('[data-opt="B"]').value = tf ? 'False' : '';
    ed.querySelector('[data-opt="C"]').value = '';
    ed.querySelector('[data-opt="D"]').value = '';
  });
}

export function openQuizEditor(quiz) {
  const box = $('qz-detail'); if (!box) return;
  const existing = Data.questionsForQuiz(quiz.id);
  box.innerHTML = `<div class="panel">
    <div class="panel-heading"><div>
      <p class="eyebrow">${esc(Data.subject(quiz.subjectId)?.name || '')} · ${esc(Data.classNameOf(quiz.classId))}</p>
      <h2>Questions — ${esc(quiz.title)}</h2>
    </div><span class="read-only-badge">${existing.length} saved</span></div>
    <div id="q-editors" class="mt8">
      ${existing.length ? existing.map(quizQuestionEditorHTML).join('') : quizQuestionEditorHTML()}
    </div>
    <div class="form-row tight mt16">
      <button class="outline-button" id="q-add-more" style="width:auto;margin:0">+ Add another question</button>
      <button class="btn-primary" id="q-save" style="width:auto;margin:0">Save questions</button>
    </div>
    <div id="q-msg" class="form-feedback mt8" hidden></div>
  </div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  bindQuizEditorEvents();
  $('q-add-more').onclick = () => {
    $('q-editors').insertAdjacentHTML('beforeend', quizQuestionEditorHTML());
    bindQuizEditorEvents();
  };
  $('q-save').onclick = async () => {
    const questions = [...$all('[data-qeditor]')].map(ed => ({
      id:            ed.dataset.qid || undefined,
      questionText:  ed.querySelector('.q-text').value.trim(),
      questionType:  ed.querySelector('.q-type').value,
      options: {
        A: ed.querySelector('[data-opt="A"]').value.trim(),
        B: ed.querySelector('[data-opt="B"]').value.trim(),
        C: ed.querySelector('[data-opt="C"]').value.trim(),
        D: ed.querySelector('[data-opt="D"]').value.trim()
      },
      correctAnswer: ed.querySelector('.q-correct').value.trim(),
      points:        Number(ed.querySelector('.q-points').value) || 1
    })).filter(qd => qd.questionText);
    const msg = $('q-msg');
    if (!questions.length) { showFormMessage(msg, 'Add at least one question with text.', 'error'); return; }
    if (duplicateQuizQuestion(questions)) {
      showFormMessage(msg, 'Duplicate question text. Remove or reword the repeated question.', 'error');
      return;
    }
    const saveButton = $('q-save');
    saveButton.disabled = true;
    try {
      await Data.saveQuizQuestions(quiz.id, questions);
      showFormMessage(msg, 'Questions saved.', 'success');
      renderQuizList();
      openQuizEditor(quiz);
    } catch (err) {
      showFormMessage(msg, err?.message || 'Could not save these questions.', 'error');
      saveButton.disabled = false;
    }
  };
}

export function openQuizResults(quiz) {
  const box = $('qz-detail'); if (!box) return;
  const students = (Data.studentsByClass(quiz.classId) || []).filter(s => s.status === 'active');
  const rows = students.map(s => {
    const attempt = Data.attemptFor(quiz.id, s.id);
    return `<tr>
      <td><div class="student"><button type="button" class="student-avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>${esc(s.name)}</div></td>
      <td class="muted-cell">${esc(s.admissionNo || s.id)}</td>
      <td>${attempt ? `<strong>${attempt.score} / ${attempt.total}</strong>` : '<span class="muted-cell">Not attempted</span>'}</td>
      <td class="muted-cell">${attempt?.submittedAt ? formatDate(attempt.submittedAt) : '—'}</td>
    </tr>`;
  }).join('');
  box.innerHTML = `<div class="panel">
    <div class="panel-heading"><div>
      <p class="eyebrow">${esc(Data.subject(quiz.subjectId)?.name || '')} · ${esc(Data.classNameOf(quiz.classId))}</p>
      <h2>Results — ${esc(quiz.title)}</h2>
    </div></div>
    <div class="table-wrap mt16"><table><thead><tr><th>Student</th><th>Admission No.</th><th>Score</th><th>Submitted</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="4" class="muted-cell">No active students in this class.</td></tr>'}</tbody></table></div>
  </div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ── LMS: Discussions ──────────────────────────────────────────
export function renderTeacherDiscussions() {
  const currentUser = getCurrentUser();
  const user = currentUser;
  fillComboSelect($('td-pick'), teacherCombos(user));
  const msg = $('td-msg'); if (msg) msg.hidden = true;

  $('td-open').onclick = async () => {
    const title = $('td-title').value.trim();
    if (!title) { showFormMessage(msg, 'A topic is required.', 'error'); return; }
    const { subjectId, classId } = comboSplit($('td-pick')?.value);
    if (!subjectId || !classId) {
      showFormMessage(msg, 'Pick the subject and class first.', 'error'); return;
    }
    try {
      await Data.openDiscussion({ subjectId, classId, title, body: $('td-body').value.trim() }, user.id);
      $('td-title').value = ''; $('td-body').value = '';
      showFormMessage(msg, 'Discussion opened.', 'success');
      renderTeacherDiscussions();
    } catch (err) {
      showFormMessage(msg, err?.message || 'Could not open this discussion.', 'error');
    }
  };
  renderDiscussionsTable();
}

export function renderDiscussionsTable() {
  const currentUser = getCurrentUser();
  const mine = (Data.lmsDiscussions() || []).filter(d => String(d.teacherId) === String(currentUser.id));
  const list = $('td-list');
  list.innerHTML = mine.length
    ? `<div class="table-wrap"><table><thead><tr><th>Subject</th><th>Class</th><th>Topic</th><th class="muted-cell">Replies</th><th></th></tr></thead>` +
      `<tbody>${mine.map(d => `
        <tr>
          <td>${esc(Data.subject(d.subjectId)?.name || '—')}</td>
          <td>${esc(Data.classNameOf(d.classId))}</td>
          <td>${esc(d.title)}</td>
          <td class="muted-cell">${Data.postsFor(d.id).length}</td>
          <td><div class="table-actions">
            <button class="text-button" data-tt-open="${d.id}">View</button>
            <button class="text-button" data-tt-del="${d.id}">Delete</button>
          </div></td>
        </tr>`).join('')}</tbody></table></div>`
    : '<p class="muted-cell">No discussions opened yet.</p>';

  $all('[data-tt-open]').forEach(b => b.onclick = () => renderThread(b.dataset.ttOpen, 'td-thread'));
  $all('[data-tt-del]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try {
      await Data.deleteDiscussion(b.dataset.ttDel, currentUser.id);
      toast('Discussion deleted.', 'success');
      renderTeacherDiscussions();
    } catch (err) {
      toast(err?.message || 'Could not delete this discussion.', 'error');
      b.disabled = false;
    }
  });
}

export function renderThread(discussionId, containerId) {
  const currentUser = getCurrentUser();
  const box = $(containerId); if (!box) return;
  const discussion = (Data.lmsDiscussions() || []).find(x => String(x.id) === String(discussionId));
  if (!discussion) { box.innerHTML = ''; return; }
  const opening = `<div class="thread-card">
    <p class="muted-cell">${esc(Data.subject(discussion.subjectId)?.name || '')} · ${esc(Data.classNameOf(discussion.classId))} · opened by ${esc(Data.user(discussion.teacherId)?.name || '—')} · ${formatDate(discussion.createdAt)}</p>
    <strong>${esc(discussion.title)}</strong>
    ${discussion.body ? `<p style="white-space:pre-wrap;margin:8px 0 0">${esc(discussion.body)}</p>` : ''}
  </div>`;

  const postCard = (post, depth) => {
    const author = Data.user(post.userId);
    const role = author && isTeacher(author) ? 'Teacher' : isAdmin(author) ? 'Administrator' : 'Student';
    return `<div class="thread-post" style="margin-left:${Math.min(depth, 5) * 22}px">
      <div class="thread-card">
        <p class="muted-cell" style="margin:0 0 4px"><strong>${esc(author?.name || '—')}</strong> · ${role} · ${formatDate(post.createdAt)}</p>
        <p style="white-space:pre-wrap;margin:0">${esc(post.body)}</p>
        <button class="text-button mt8" data-reply-to="${post.id}">Reply</button>
        <div class="thread-reply-box" data-reply-box="${post.id}" hidden>
          <textarea rows="2" placeholder="Reply to ${esc(author?.name || 'this post')}…" data-reply-text="${post.id}"></textarea>
          <button class="btn-primary" style="width:auto;margin-top:6px" data-reply-send="${post.id}">Post reply</button>
        </div>
      </div>
      ${post.replies.map(r => postCard(r, depth + 1)).join('')}
    </div>`;
  };
  const tree = Data.threadFor(discussion.id);
  const replies = tree.length ? tree.map(p => postCard(p, 0)).join('') : '';

  box.innerHTML = `<div class="panel">
    <div class="panel-heading"><div><p class="eyebrow">Discussion</p><h2>${esc(discussion.title)}</h2></div></div>
    ${opening}
    ${replies || '<p class="muted-cell">No replies yet — start the conversation.</p>'}
    <div class="form-group mt16"><label for="reply-text">Your reply</label>
      <textarea id="reply-text" rows="2" placeholder="Share your thoughts…"></textarea></div>
    <button class="btn-primary" id="reply-post" style="width:auto;margin:0">Reply</button>
    <div id="reply-msg" class="form-feedback mt8" hidden></div>
  </div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  $('reply-post').onclick = async () => {
    const body = $('reply-text').value.trim();
    if (!body) return;
    const replyMsg = $('reply-msg');
    $('reply-post').disabled = true;
    try {
      await Data.addDiscussionPost(discussion.id, currentUser.id, body);
      renderThread(discussionId, containerId);
    } catch (err) {
      showFormMessage(replyMsg, err?.message || 'Could not post this reply.', 'error');
      $('reply-post').disabled = false;
    }
  };
  box.querySelectorAll('[data-reply-to]').forEach(b => b.onclick = () => {
    const el = box.querySelector(`[data-reply-box="${b.dataset.replyTo}"]`);
    if (el) el.hidden = !el.hidden;
  });
  box.querySelectorAll('[data-reply-send]').forEach(b => b.onclick = async () => {
    const pid  = b.dataset.replySend;
    const body = (box.querySelector(`[data-reply-text="${pid}"]`)?.value || '').trim();
    if (!body) return;
    b.disabled = true;
    try {
      await Data.addDiscussionPost(discussion.id, currentUser.id, body, pid);
      renderThread(discussionId, containerId);
    } catch (err) {
      showFormMessage($('reply-msg'), err?.message || 'Could not post this reply.', 'error');
      b.disabled = false;
    }
  });
}
