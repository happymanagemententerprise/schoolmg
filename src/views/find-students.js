// ============================================================
//  Happy Man Academy — Find my students
//
//  Timetable-based lookup: where a student, class or subject is
//  meant to be on a given day and time. This is a scheduled
//  location from the school timetable, not live tracking.
// ============================================================

import { Data, Timetable } from '../data/index.js';
import { $, esc, toneClass, currentTerm } from '../utils.js';
import { getCurrentUser } from '../state.js';
import { isAdmin, isTeacher, myClassRecord, myDepartments } from '../auth.js';
import { campusApi } from '../campus-api.js';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const MAX_STUDENTS = 40;
let generatedCache = null;
let periodMarksCache = null;
let periodMarksKey = '';
let wired = false;

function dayNameOf(value) {
  const n = Number(value);
  if (Number.isInteger(n) && n >= 1 && n <= 5) return DAYS[n - 1];
  const text = String(value || '').trim().toLowerCase();
  return DAYS.find(d => d.toLowerCase() === text || d.slice(0, 3).toLowerCase() === text) || null;
}

function todayDayName() {
  const jsDay = new Date().getDay();
  return jsDay >= 1 && jsDay <= 5 ? DAYS[jsDay - 1] : 'Monday';
}

function nowHHMM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function hm(value) {
  const m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})/);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}

function mins(t) {
  const [h, m] = String(t || '0:0').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// The generated whole-school schedule is deterministic and assigns each
// class its own room. Use it as room/period fallback when saved timetable
// rows do not carry a room name (or in local demo mode).
function generatedSchedules() {
  if (!generatedCache) generatedCache = Timetable.generateAll().schedules;
  return generatedCache;
}

function generatedRoomFor(classId) {
  return generatedSchedules().find(s => String(s.classId) === String(classId))?.room || '';
}

function slotsFor(day) {
  const converted = Data.timeSlots().map(s => ({
    id: s.id ? String(s.id) : null,
    day: dayNameOf(s.day ?? s.dayOfWeek),
    start: hm(s.start ?? s.startTime),
    end: hm(s.end ?? s.endTime),
    isBreak: !!s.isBreak,
    label: s.label || '',
    period: s.period || null
  }));
  const matching = converted
    .filter(s => s.day === day && s.start && s.end)
    .sort((a, b) => mins(a.start) - mins(b.start));
  // A partially populated time_slots table (or the bundled demo) cannot
  // describe the full day; fall back to the school-day structure.
  if (matching.length < 5) {
    return Timetable.slotTimes(Timetable.dayStructure()).map((s, i) => ({
      id: `gen-${day}-${i}`, start: s.start, end: s.end,
      isBreak: !!s.isBreak, label: s.label || '', period: s.period || null
    }));
  }
  return matching;
}

function slotAt(slots, time) {
  const t = mins(time);
  return slots.find(s => mins(s.start) <= t && t < mins(s.end)) || null;
}

function activeTimetableRows() {
  const term = currentTerm();
  return Data.timetables().filter(r => !r.term || Number(r.term) === Number(term));
}

function classLessonFromSaved(classId, day, slot) {
  const timeSlots = Data.timeSlots();
  const rows = activeTimetableRows().filter(r => String(r.classId) === String(classId));
  const row = rows.find(r => {
    const ts = timeSlots.find(s => String(s.id) === String(r.timeSlotId));
    if (!ts) return false;
    return dayNameOf(ts.day ?? ts.dayOfWeek) === day
      && hm(ts.start ?? ts.startTime) === slot.start;
  });
  if (!row) return null;
  const subject = Data.subject(row.subjectId);
  return {
    timetableId: row.id,
    subjectId: String(row.subjectId),
    subject: subject?.name || '—',
    code: subject?.code || '',
    teacherId: row.teacherId,
    teacher: row.teacherId ? (Data.user(row.teacherId)?.name || 'Unassigned') : 'Unassigned',
    room: row.roomName || generatedRoomFor(classId) || '—'
  };
}

function classLessonFromGenerated(classId, day, slot) {
  const schedule = generatedSchedules().find(s => String(s.classId) === String(classId));
  const dayBlock = schedule?.days?.find(d => String(d.day).toLowerCase() === day.toLowerCase());
  const period = dayBlock?.periods?.find(p => hm(p.start) === slot.start);
  if (!period) return null;
  if (period.free) return { free: true, label: period.subject || 'Free period' };
  return {
    timetableId: null,
    subjectId: String(period.subjectId || ''),
    subject: period.subject || '—',
    code: period.code || '',
    teacherId: period.teacherId ? String(period.teacherId) : null,
    teacher: period.teacher || 'Unassigned',
    room: period.room || generatedRoomFor(classId) || '—'
  };
}

// Expected location for one class at one day/time slot.
function locationFor(classId, day, slot) {
  if (!slot) return { state: 'outside', label: 'Outside school hours' };
  if (slot.isBreak) return { state: 'break', label: slot.label || 'Break', slot };
  const lesson = activeTimetableRows().length
    ? classLessonFromSaved(classId, day, slot)
    : classLessonFromGenerated(classId, day, slot);
  if (!lesson) return { state: 'unscheduled', label: 'No lesson scheduled', slot };
  if (lesson.free) return { state: 'free', label: lesson.label || 'Free period', slot };
  return { ...lesson, state: 'lesson', slot };
}

function allSlotLessons(day, slot) {
  if (!slot) return [];
  const out = [];
  for (const cl of Data.classes()) {
    const loc = locationFor(cl.id, day, slot);
    if (loc.state === 'lesson') out.push({ classId: String(cl.id), className: cl.name, ...loc });
  }
  return out.sort((a, b) => String(a.className).localeCompare(String(b.className)));
}

// Latest marked daily-register status for this weekday, as supporting context.
function dayRegisterStatus(studentId, day) {
  const dayIdx = DAYS.indexOf(day);
  if (dayIdx < 0) return null;
  const weeks = Object.keys(Data.dailyAttendance(currentTerm())).sort().reverse();
  for (const week of weeks) {
    const status = Data.dayStatus(studentId, week.replace(/^W/, ''), dayIdx, currentTerm());
    if (status) return status;
  }
  return null;
}

function statusLabel(status) {
  const key = String(status || '').toLowerCase();
  if (['present', 'p'].includes(key)) return 'Present';
  if (['late', 'l'].includes(key)) return 'Late';
  if (['absent', 'a'].includes(key)) return 'Absent';
  return status ? String(status) : 'Not marked';
}

function statusClass(status) {
  const key = String(status || '').toLowerCase();
  if (['present', 'p'].includes(key)) return 'status promoted';
  if (['late', 'l'].includes(key)) return 'status review';
  if (['absent', 'a'].includes(key)) return 'status alert';
  return 'muted-cell';
}

// Match the server-side teacherPeriodScope: a class teacher sees their own
// class, a subject teacher sees the classes/subjects they teach, and an HOD
// also sees subjects in their department.
function staffScope(user) {
  if (isAdmin(user)) return null;
  const homeClassIds = new Set();
  const pairs = new Set();
  const deptSubjectIds = new Set();
  const ownClass = myClassRecord(user);
  if (ownClass) homeClassIds.add(String(ownClass.id));
  Data.teacherSubjects()
    .filter(ts => String(ts.teacherId) === String(user.id))
    .forEach(ts => {
      if (ts.classId && ts.subjectId) pairs.add(`${ts.classId}:${ts.subjectId}`);
    });
  myDepartments(user).forEach(d => (d.subjectIds || []).forEach(id => deptSubjectIds.add(String(id))));
  const classIds = new Set(homeClassIds);
  pairs.forEach(pair => classIds.add(String(pair).split(':')[0]));
  if (deptSubjectIds.size) {
    activeTimetableRows().forEach(r => {
      if (deptSubjectIds.has(String(r.subjectId))) classIds.add(String(r.classId));
    });
  }
  return { classIds, homeClassIds, pairs, deptSubjectIds };
}

function inScope(classId, subjectId, scope) {
  if (!scope) return true;
  const cid = String(classId);
  if (scope.homeClassIds.has(cid)) return true;
  if (subjectId) {
    if (scope.pairs.has(`${cid}:${subjectId}`)) return true;
    if (scope.deptSubjectIds.has(String(subjectId))) return true;
  }
  return false;
}

function classInScope(classId, scope) {
  return !scope || scope.classIds.has(String(classId));
}

function scopeClassIds(scope) {
  return scope ? scope.classIds : null;
}

function scopeSubjectIds(scope) {
  if (!scope) return null;
  const ids = new Set(scope.deptSubjectIds);
  scope.pairs.forEach(pair => ids.add(String(pair).split(':')[1]));
  return ids;
}

function activeStudents() {
  return Data.students().filter(s => s.status !== 'archived');
}

async function loadPeriodMarks(day, slot, scopedLessons) {
  const key = `${todayKey()}|${slot?.start || ''}|${scopedLessons.map(l => l.timetableId).join(',')}`;
  if (periodMarksKey === key) return periodMarksCache;
  periodMarksCache = null;
  if (day !== todayDayName() || !slot || Data.isDemoMode?.()) {
    periodMarksKey = key;
    return null;
  }
  try {
    const periods = await campusApi('/api/teacher/periods');
    const marks = new Map();
    for (const p of periods || []) {
      const start = hm(p.slot?.start_time || p.slot?.start);
      if (start !== slot.start) continue;
      const map = new Map((p.students || []).map(s => [String(s.id), s.status]));
      marks.set(String(p.id), map);
    }
    periodMarksCache = marks;
  } catch (err) {
    // Period marks are an optional extra; daily register still shows.
    console.info('[find-students] period attendance unavailable:', err?.message || err);
  }
  periodMarksKey = key;
  return periodMarksCache;
}

function avatar(student) {
  return `<span class="student-avatar ${toneClass(student?.tone)}" aria-hidden="true">${esc(student?.initials || '?')}</span>`;
}

function renderLocation(loc, className) {
  if (loc.state === 'lesson') {
    return `<div class="find-location">
      <div class="find-location-main"><span class="eyebrow">Expected to be in</span>
        <strong>${esc(loc.subject)}${loc.code ? ` <small>(${esc(loc.code)})</small>` : ''}</strong></div>
      <div class="find-location-meta">
        <span><b>Class</b> ${esc(className)}</span>
        <span><b>Teacher</b> ${esc(loc.teacher)}</span>
        <span><b>Room</b> ${esc(loc.room)}</span>
      </div>
    </div>`;
  }
  const labels = {
    break: 'On break',
    free: 'Free period',
    unscheduled: 'No lesson scheduled',
    outside: 'Outside school hours'
  };
  return `<div class="find-location find-location-quiet"><span class="eyebrow">Expected to be in</span>
    <strong>${esc(loc.label || labels[loc.state] || 'Not timetabled')}</strong></div>`;
}

function studentCard(student, loc, day, periodMark) {
  const register = dayRegisterStatus(student.id, day);
  const mark = periodMark || register;
  return `<article class="find-student-card">
    <div class="find-student-head">
      ${avatar(student)}
      <div><strong>${esc(student.name)}</strong>
        <div class="muted-cell">${esc(student.admissionNo || '—')} &middot; ${esc(student.className || Data.classNameOf(student.classId) || '—')}</div>
      </div>
      <span class="${statusClass(mark)} find-status">${esc(statusLabel(mark))}</span>
    </div>
    ${renderLocation(loc, student.className || Data.classNameOf(student.classId) || '—')}
  </article>`;
}

function lessonTable(lessons, day, slot, scope, periodMarks, mode) {
  if (!lessons.length) {
    return '<p class="muted-cell">No lessons match these filters at the selected time.</p>';
  }
  const rows = lessons.map(item => {
    const roster = activeStudents().filter(s => String(s.classId) === String(item.classId));
    const marks = periodMarks?.get(String(item.timetableId));
    const statusCell = roster.slice(0, 5).map(s => {
      const mark = marks?.get(String(s.id)) || dayRegisterStatus(s.id, day);
      return `<span class="find-chip ${statusClass(mark)}">${esc(s.name.split(' ')[0])}: ${esc(statusLabel(mark))}</span>`;
    }).join('') + (roster.length > 5 ? `<span class="find-chip muted-cell">+${roster.length - 5} more</span>` : '');
    const names = roster.slice(0, 5).map(s => esc(s.name)).join(', ') + (roster.length > 5 ? ` +${roster.length - 5} more` : '');
    return `<tr>
      <td data-label="Class"><strong>${esc(item.className)}</strong></td>
      <td data-label="Subject">${esc(item.subject)}${item.code ? ` <small class="muted-cell">${esc(item.code)}</small>` : ''}</td>
      <td data-label="Teacher">${esc(item.teacher)}</td>
      <td data-label="Room">${esc(item.room)}</td>
      ${mode === 'subject'
        ? `<td data-label="Attendance">${statusCell || '<span class="muted-cell">No students</span>'}</td>`
        : `<td data-label="Students">${roster.length}${names ? ` <small class="muted-cell">&mdash; ${names}</small>` : ''}</td>`}
    </tr>`;
  }).join('');
  return `<div class="table-wrap mt16"><table class="fit-table">
    <thead><tr><th>Class</th><th>Subject</th><th>Teacher</th><th>Room</th>
      <th>${mode === 'subject' ? 'Attendance' : 'Students'}</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function slotLabel(slot) {
  return slot ? `${slot.start}–${slot.end}` : 'Outside school hours';
}

export function renderFindStudents() {
  if (!$('find-form')) return;
  const user = getCurrentUser();
  if (!isAdmin(user) && !isTeacher(user)) return;
  const scope = staffScope(user);

  const modeSel = $('find-mode');
  const queryI = $('find-query');
  const classSel = $('find-class');
  const subjectSel = $('find-subject');
  const daySel = $('find-day');
  const timeI = $('find-time');
  const note = $('find-scope-note');
  const results = $('find-results');

  const allowedClasses = scopeClassIds(scope);
  const allowedSubjects = scopeSubjectIds(scope);
  const classes = Data.classes().filter(c => !allowedClasses || allowedClasses.has(String(c.id)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const subjects = Data.subjects().filter(s => !allowedSubjects || allowedSubjects.has(String(s.id)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));

  daySel.innerHTML = DAYS.map(d => `<option value="${d}">${d}</option>`).join('');
  classSel.innerHTML = `<option value="">All my classes</option>` +
    classes.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  subjectSel.innerHTML = `<option value="">Select a subject</option>` +
    subjects.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');

  daySel.value = todayDayName();
  timeI.value = nowHHMM();
  note.textContent = scope
    ? 'Showing your assigned classes and subjects. Expected locations come from the school timetable, not live tracking.'
    : 'Expected locations come from the school timetable, not live tracking.';

  const syncMode = () => {
    const mode = modeSel.value;
    $('find-query-wrap').hidden = mode !== 'student';
    $('find-class-wrap').hidden = mode !== 'class';
    $('find-subject-wrap').hidden = mode !== 'subject';
    queryI.placeholder = mode === 'student' ? 'Name or admission number' : '';
  };

  const run = async () => {
    const mode = modeSel.value;
    const day = dayNameOf(daySel.value) || todayDayName();
    const time = hm(timeI.value) || nowHHMM();
    const slots = slotsFor(day);
    const slot = slotAt(slots, time);
    const lessons = allSlotLessons(day, slot).filter(l => inScope(l.classId, l.subjectId, scope));
    const periodMarks = await loadPeriodMarks(day, slot, lessons);
    const heading = `<div class="find-summary-head">
        <div><p class="eyebrow">Timetable lookup</p>
          <h2>${esc(day)} &middot; ${esc(slotLabel(slot))}</h2></div>
        <span class="read-only-badge">${slot ? `Period ${slot.period || '—'}` : 'Outside hours'}</span>
      </div>`;

    if (mode === 'student') {
      const q = String(queryI.value || '').trim().toLowerCase();
      if (!q) {
        results.innerHTML = `<section class="panel mt16">${heading}
          <p class="role-muted mt8">Search a student by name or admission number to see where they are meant to be at ${esc(time)} on ${esc(day)}.</p>
          ${lessonTable(lessons, day, slot, scope, periodMarks, 'overview')}
        </section>`;
        return;
      }
      const matches = activeStudents().filter(s =>
        (String(s.name || '').toLowerCase().includes(q) || String(s.admissionNo || '').toLowerCase().includes(q)) &&
        classInScope(s.classId, scope)
      );
      const cards = matches.slice(0, MAX_STUDENTS).map(s => {
        const loc = locationFor(s.classId, day, slot);
        const mark = periodMarks?.get(String(loc.timetableId))?.get(String(s.id));
        return studentCard(s, loc, day, mark);
      }).join('');
      results.innerHTML = `<section class="panel mt16">${heading}
        <p class="role-muted mt8">${matches.length} student${matches.length === 1 ? '' : 's'} found${matches.length > MAX_STUDENTS ? ` (showing first ${MAX_STUDENTS})` : ''}.</p>
        ${cards || '<p class="muted-cell mt16">No students in your scope match that search.</p>'}
      </section>`;
      return;
    }

    if (mode === 'class') {
      const classId = classSel.value;
      if (!classId) {
        results.innerHTML = `<section class="panel mt16">${heading}
          <p class="role-muted mt8">Choose a class to see its expected lesson and students at this time.</p>
          ${lessonTable(lessons, day, slot, scope, periodMarks, 'overview')}
        </section>`;
        return;
      }
      const cl = Data.cls(classId);
      const loc = locationFor(classId, day, slot);
      const roster = activeStudents().filter(s => String(s.classId) === String(classId));
      const marks = periodMarks?.get(String(loc.timetableId));
      const rows = roster.map(s => {
        const mark = marks?.get(String(s.id)) || dayRegisterStatus(s.id, day);
        return `<tr>
          <td data-label="Student"><div class="student">${avatar(s)}<span>${esc(s.name)}</span></div></td>
          <td data-label="Admission no.">${esc(s.admissionNo || '—')}</td>
          <td data-label="Day / period mark"><span class="${statusClass(mark)}">${esc(statusLabel(mark))}</span></td>
        </tr>`;
      }).join('');
      results.innerHTML = `<section class="panel mt16">${heading}
        <div class="mt16">${renderLocation(loc, cl?.name || '—')}</div>
        <h3 class="mt24">Students in ${esc(cl?.name || 'this class')} (${roster.length})</h3>
        ${rows ? `<div class="table-wrap mt8"><table class="fit-table">
          <thead><tr><th>Student</th><th>Admission no.</th><th>Day / period mark</th></tr></thead>
          <tbody>${rows}</tbody></table></div>` : '<p class="muted-cell mt8">No active students in this class.</p>'}
      </section>`;
      return;
    }

    const subjectId = subjectSel.value;
    if (!subjectId) {
      results.innerHTML = `<section class="panel mt16">${heading}
        <p class="role-muted mt8">Choose a subject to see which classes are meant to be studying it at this time.</p>
        ${lessonTable(lessons, day, slot, scope, periodMarks, 'overview')}
      </section>`;
      return;
    }
    const subject = Data.subject(subjectId);
    const subjectLessons = lessons.filter(l => String(l.subjectId) === String(subjectId));
    results.innerHTML = `<section class="panel mt16">${heading}
      <h3 class="mt16">${esc(subject?.name || 'Subject')} &middot; ${esc(slotLabel(slot))}</h3>
      ${lessonTable(subjectLessons, day, slot, scope, periodMarks, 'subject')}
    </section>`;
  };

  if (!wired) {
    wired = true;
    modeSel.addEventListener('change', () => { syncMode(); run(); });
    queryI.addEventListener('input', run);
    [classSel, subjectSel, daySel, timeI].forEach(el => el.addEventListener('change', run));
    $('find-now').addEventListener('click', () => {
      daySel.value = todayDayName();
      timeI.value = nowHHMM();
      run();
    });
    $('find-form').addEventListener('submit', e => { e.preventDefault(); run(); });
  }

  syncMode();
  run();
}

export function resetFindStudentsCache() {
  generatedCache = null;
  periodMarksCache = null;
  periodMarksKey = '';
}
