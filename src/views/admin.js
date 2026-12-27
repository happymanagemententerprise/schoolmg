// ============================================================
//  Happy Man Academy — Administrator views
// ============================================================

import { Data, Academic, Progression, Timetable, Growth } from '../data/index.js';
import { renderRaphaelChart } from '../charts/raphael.js';
import { campusApi } from '../campus-api.js';
import { getCurrentUser } from '../state.js';
import {
  _prRows, set_prRows, getSensitiveRun, set_sensitiveRun,
  _placementId, set_placementId, _editingUserId, set_editingUserId,
  _resetUserId, set_resetUserId
} from '../state.js';
import {
  $, $q, $all, esc, toast, formatDate, ordinal,
  gradeLabel, toneClass, avatarInitials, levelTag, streamTag,
  subjectChip, statusClass, currentTerm, passMark,
  downloadXlsx, downloadXlsxMulti,
  classRank, yearRank
} from '../utils.js';
import { openModal, closeModal } from '../modals.js';
import { openDrawer, closeMenus } from '../router.js';
import { compressImage, compressToDataUrl } from '../image.js';
import { isTeacher, isAdmin, isVicePrincipal, isPrincipal, canManageUsers, isStudent, isParent, isHOD, myClassRecord, applyTenantBranding, documentBrand, schoolBrandName, displayRoleName } from '../auth.js';
import { openStudentReport } from './reports.js';
import { bindSchoolCsvImport } from './csv-import.js';
import { bindOperationalReports, renderHealthChecks } from './admin-tools.js';
import { downloadTimetablePdf } from '../pdf/timetablePdf.js';
import { timetableTable, askSensitiveConfirm, openResetPasswordModal, openClassReportModal,
         renderEventsList, termNameOf, resultsLockedNote, xpBar,
         renderStudentGrowth, renderPassport } from './shared.js';
// openMentorModal is loaded dynamically to break the admin ↔ teacher circular import

// Signed private media URLs expire. If an image tag outlives its URL, refresh
// that one path through the school-scoped API instead of showing a broken image.
document.addEventListener('error', async event => {
  const img = event.target;
  if (!img || img.tagName !== 'IMG' || !img.dataset.photoPath) return;
  try {
    const resolved = await Data.resolvePrivateMedia([img.dataset.photoPath]);
    const fresh = resolved[img.dataset.photoPath]?.url;
    if (fresh) img.src = fresh;
  } catch { /* Leave the broken image in place rather than disrupting the page. */ }
}, true);

const CUSTOM_ACCESS_MODULES = [
  { key: 'people', title: 'People', description: 'View school user records.', manageable: false },
  { key: 'classes', title: 'Classes', description: 'View or manage classes and class setup.' },
  { key: 'subjects', title: 'Subjects', description: 'View or manage school subjects.' },
  { key: 'timetable', title: 'Timetable', description: 'View or manage timetable setup.' },
  { key: 'attendance', title: 'Attendance', description: 'View attendance information.' },
  { key: 'grades', title: 'Grades', description: 'View or manage grading setup and scores.' },
  { key: 'report_cards', title: 'Report cards', description: 'View school report information.', manageable: false },
  { key: 'promotion', title: 'Progression', description: 'View or manage student progression.' },
  { key: 'fees', title: 'Fees & billing', description: 'View fee information or manage fee items and class billing.' },
  { key: 'assignments', title: 'Assignments', description: 'Access assignment tools.' },
  { key: 'lms', title: 'Learning', description: 'Access lessons, quizzes, and discussions.' },
  { key: 'analytics', title: 'Analytics', description: 'View school performance analytics.', manageable: false },
  { key: 'leaderboards', title: 'Leaderboards', description: 'View school leaderboards.', manageable: false },
  { key: 'parent_attendance', title: 'Parent attendance', description: 'View attendance analytics.', manageable: false },
  { key: 'push', title: 'Push devices', description: 'Manage push devices for this account.' },
  { key: 'campus_gate', title: 'Campus safety', description: 'Access campus safety tools.' },
  { key: 'security_guard', title: 'Gate register', description: 'View gate operations.', manageable: false },
  { key: 'pickup_alerts', title: 'Pickup alerts', description: 'View pickup alert tools.', manageable: false },
  { key: 'hostel', title: 'Hostel', description: 'Access hostel tools.' }
];

// VP high-impact actions (open exam portal, change term, publish results) are
// routed to the Principal for approval instead of executing directly.
// Returns true when the action was intercepted (VP) so the caller can return.
async function vpGate(actionType, payload = {}) {
  const user = getCurrentUser();
  if (!isVicePrincipal(user)) return false;
  try {
    await Data.requestPrincipalApproval(actionType, payload, user.id);
    toast('Sent to the Principal for approval.');
  } catch (e) {
    toast(e.message || 'Could not request approval.', 'error');
  }
  return true;
}

// ── Admin overview ────────────────────────────────────────────
export function renderAdminOverview() {
  const currentUser = getCurrentUser();
  const sess = Data.session();
  const term = sess.currentTerm;
  const students = Data.students();

  $('admin-stat-students').textContent = students.length.toLocaleString('en-NG');
  $('admin-stat-classes').textContent  = Data.classes().length;
  $('admin-stat-staff').textContent    = Data.users().filter(u => isTeacher(u)).length;
  $('admin-stat-subjects').textContent = Data.subjects().length;
  const attendanceBlocks = students.flatMap(student => Academic.monthlyAttendance(student.id, term));
  const attendancePossible = attendanceBlocks.reduce((sum, block) => sum + (Number(block.possible) || 0), 0);
  const attendancePresent = attendanceBlocks.reduce((sum, block) => sum + (Number(block.present) || 0), 0);
  $('admin-stat-attendance').textContent = attendancePossible
    ? `${Math.round(attendancePresent / attendancePossible * 100)}%`
    : '—';

  const now = new Date();
  $('admin-date-label').textContent =
    now.toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'}) +
    ` · Term ${term}`;
  $('admin-welcome-title').textContent = `Good morning, ${currentUser.name.split(' ')[0]}.`;

  const termBadge = $('admin-term-badge');
  if (termBadge) termBadge.innerHTML = `<span class="live-dot"></span>Term ${term} · Active`;

  const classes = Data.classes();
  $('admin-class-perf-table').innerHTML = classes.length
    ? classes.map(cl => {
        const avg = Academic.classAverage(cl.id, term);
        const badge = avg >= 60 ? 'promoted' : avg >= 45 ? 'review' : 'repeat';
        const label = avg >= 60 ? 'On track' : avg >= 45 ? 'Monitor' : 'At risk';
        return `<div class="admin-class-row">
          <div class="admin-class-row-top"><strong>${esc(cl.name)}</strong><span class="admin-class-average">${avg}%</span></div>
          <div class="admin-class-track" role="progressbar" aria-label="${esc(cl.name)} average score" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.max(0, Math.min(100, avg))}"><span style="width:${Math.max(0, Math.min(100, avg))}%"></span></div>
          <div class="admin-class-row-meta"><span>${Data.studentsByClass(cl.id).length} students</span><span class="status ${badge}">${label}</span></div>
        </div>`;
      }).join('')
    : '<p class="admin-chart-empty">Add class groups to see performance here.</p>';

  renderAdminAttendanceChart(students, term);
  renderAdminAbsentees();
  $('admin-absent-load').onclick = () => renderAdminAbsentees();
  $('admin-absent-date').onchange = () => renderAdminAbsentees();

  renderEventsList('admin-events-list', 4);
  renderAdminStudentTable();
  renderUploadToggles();
  renderHealthChecks();
  bindOperationalReports();
  // renderAdminStudentTable is called via Alpine @input on #admin-student-search
  // Expose it on window so the Alpine expression can reference it
  window.renderAdminStudentTable = renderAdminStudentTable;
}

function renderAdminAttendanceChart(students, term) {
  const root = $('admin-attendance-chart');
  if (!root) return;

  const periods = new Map();
  students.forEach(student => {
    Academic.monthlyAttendance(student.id, term).forEach(block => {
      const key = Math.floor((Number(block.first) - 1) / 4);
      const current = periods.get(key) || { first: block.first, last: block.last, present: 0, possible: 0 };
      current.first = Math.min(current.first, block.first);
      current.last = Math.max(current.last, block.last);
      current.present += Number(block.present) || 0;
      current.possible += Number(block.possible) || 0;
      periods.set(key, current);
    });
  });

  const points = [...periods.entries()].filter(([, period]) => period.possible > 0).sort((a, b) => a[0] - b[0]).map(([, period]) => ({
    label: `Weeks ${period.first}–${period.last}`,
    value: period.possible ? Math.round(period.present / period.possible * 100) : 0
  }));

  if (!points.length) {
    root.innerHTML = '<div class="admin-chart-empty-state"><span class="admin-chart-empty-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M4 18V6m0 12h16M7 14l4-4 3 2 5-6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></span><div><strong>Attendance data will appear here</strong><p>Record attendance to build this term’s trend.</p></div></div>';
    return;
  }

  const change = points.at(-1).value - points[0].value;
  root.innerHTML = `<div class="admin-chart-legend"><span><i></i>Present or late</span><strong>${points.at(-1).value}% <small>latest period</small></strong></div>
    <p class="chart-trend">${points.length > 1 ? `${change > 0 ? '+' : ''}${change} percentage points since the first period` : 'One period recorded'}</p><div id="admin-attendance-raphael"></div>`;
  renderRaphaelChart(root.querySelector('#admin-attendance-raphael'), { title: 'Attendance trend', points, type: 'line' });
}

const ADMIN_STUDENT_PAGE_SIZE = 25;
let adminStudentPage = 0;
let adminStudentQuery = '';

export function renderAdminStudentTable(query = $('admin-student-search')?.value || '') {
  const term = currentTerm();
  const q = String(query).trim().toLowerCase();
  if (q !== adminStudentQuery) {
    adminStudentQuery = q;
    adminStudentPage = 0;
  }
  const matches = Data.students().filter(s =>
    s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q))
    .map(student => ({ student, average: Academic.termAverage(student.id, term) }))
    .sort((a, b) => {
      const averageGap = a.average - b.average;
      if (averageGap) return averageGap;
      return (parseInt(Academic.attendancePct(a.student.id, term), 10) || 0) -
        (parseInt(Academic.attendancePct(b.student.id, term), 10) || 0) ||
        a.student.name.localeCompare(b.student.name);
    });
  const pages = Math.max(1, Math.ceil(matches.length / ADMIN_STUDENT_PAGE_SIZE));
  adminStudentPage = Math.min(adminStudentPage, pages - 1);
  const first = adminStudentPage * ADMIN_STUDENT_PAGE_SIZE;
  const list = matches.slice(first, first + ADMIN_STUDENT_PAGE_SIZE);
  const pager = $('admin-student-pagination');
  if (pager) {
    pager.hidden = pages <= 1;
    $('admin-student-page-label').textContent = `Showing ${first + 1}–${first + list.length} of ${matches.length}`;
    $('admin-student-prev').disabled = adminStudentPage === 0;
    $('admin-student-next').disabled = adminStudentPage >= pages - 1;
    $('admin-student-prev').onclick = () => { adminStudentPage--; renderAdminStudentTable(q); };
    $('admin-student-next').onclick = () => { adminStudentPage++; renderAdminStudentTable(q); };
  }

  $('admin-student-table').innerHTML = list.length
    ? list.map(({ student: s, average: avg }) => {
        const cl     = Data.cls(s.classId);
        const status = Academic.promotionStatus(s.id, term);
        const cPos   = classRank(s.id, term);
        const yPos   = yearRank(s.id, term);
        const posStr = cPos !== null ? `${ordinal(cPos)}<span class="muted-cell"> (${ordinal(yPos)})</span>` : '—';
        return `<tr>
          <td data-label="Student"><div class="student admin-student-cell">${studentAvatar(s)}<span>${esc(s.name)}</span>${studentRowMenu(s.id)}</div></td>
          <td data-label="Class">${esc(cl?.name || '—')}</td>
          <td data-label="Term avg"><span class="score">${avg}%</span></td>
          <td data-label="Attendance" class="muted-cell">${Academic.attendancePct(s.id, term)}</td>
          <td data-label="Position">${posStr}</td>
          <td data-label="Standing"><span class="status ${statusClass(status)}">${status}</span></td>
        </tr>`;
      }).join('')
    : '<tr><td colspan="6" class="muted-cell">No students match.</td></tr>';

  bindStudentRowMenus();
}

export function studentAvatar(s, className = 'student-avatar') {
  const label = s?.name ? `Open report for ${s.name}` : 'Open student report';
  const attrs = s?.id
    ? ` type="button" data-student-report="${esc(s.id)}" aria-label="${esc(label)}" title="${esc(label)}"`
    : '';
  const tag = s?.id ? 'button' : 'span';
  if (s?.photoUrl) {
    const pathAttr = s.photoPath ? ` data-photo-path="${esc(s.photoPath)}"` : '';
    return `<${tag}${attrs} class="${className} has-photo"><img src="${esc(s.photoUrl)}"${pathAttr} loading="lazy" decoding="async" alt=""></${tag}>`;
  }
  return `<${tag}${attrs} class="${className} ${toneClass(s?.tone || 'blue')}">${s?.initials || ''}</${tag}>`;
}

export function studentRowMenu(sid) {
  // Principal and VP can view but not edit/archive students.
  if (!canManageUsers(getCurrentUser())) return '';
  const s        = Data.student(sid);
  const cl       = s ? Data.cls(s.classId) : null;
  const archived = !!(s && s.status === 'archived');
  const isSS     = cl?.level === 'SS';
  return `<div class="row-menu-wrap">
    <button class="row-menu" data-menu-toggle aria-label="Student actions">•••</button>
    <div class="row-menu-list" hidden>
      <button data-student="${sid}">Open full report</button>
      <button data-student-mentor="${sid}">Assign mentor</button>
      ${s && !s._profileMissing ? `<button data-student-photo="${sid}">${s.photoUrl || s.photoPath ? 'Change photo' : 'Add photo'}</button>` : ''}
      ${isSS ? `<button data-student-stream="${sid}">Change stream</button>` : ''}
      <button data-student-reset="${sid}">Reset password</button>
      <button data-student-archive="${sid}">${archived ? 'Restore student' : 'Archive student'}</button>
    </div>
  </div>`;
}

// Several render paths call bindStudentRowMenus(), and some of them bind every
// row menu in the document. Track elements so a button is never wired twice —
// duplicate listeners made the row menu open and immediately close again.
const boundStudentMenuButtons = new WeakSet();
function bindStudentMenuOnce(selector, handler) {
  $all(selector).forEach(btn => {
    if (boundStudentMenuButtons.has(btn)) return;
    boundStudentMenuButtons.add(btn);
    btn.addEventListener('click', handler);
  });
}

export function bindStudentRowMenus() {
  const currentUser = getCurrentUser();
  bindStudentMenuOnce('[data-menu-toggle]', e => {
    e.stopPropagation();
    const list = e.currentTarget.nextElementSibling;
    const open = list.hidden;
    closeMenus();
    if (open) {
      list.hidden = false;
      list.classList.add('row-menu-floating');
      const anchor = e.currentTarget.getBoundingClientRect();
      const menu = list.getBoundingClientRect();
      const left = Math.max(8, Math.min(anchor.right - menu.width, window.innerWidth - menu.width - 8));
      const below = anchor.bottom + menu.height + 8 <= window.innerHeight;
      const top = below
        ? anchor.bottom + 4
        : Math.max(8, anchor.top - menu.height - 4);
      list.style.left = `${left}px`;
      list.style.top = `${top}px`;
    }
  });
  bindStudentMenuOnce('[data-student]', e => {
    closeMenus(); openStudentReport(e.currentTarget.dataset.student);
  });
  bindStudentMenuOnce('[data-student-mentor]', e => {
    closeMenus();
    import('./teacher.js').then(({ openMentorModal }) => openMentorModal(e.currentTarget.dataset.studentMentor));
  });
  bindStudentMenuOnce('[data-student-photo]', e => {
    closeMenus();
    openStudentPhotoPicker(e.currentTarget.dataset.studentPhoto);
  });
  bindStudentMenuOnce('[data-student-reset]', e => {
    closeMenus(); openResetPasswordModal(e.currentTarget.dataset.studentReset);
  });
  bindStudentMenuOnce('[data-student-stream]', e => {
    closeMenus();
    openChangeStreamModal(e.currentTarget.dataset.studentStream);
  });
  bindStudentMenuOnce('[data-student-archive]', e => {
    closeMenus();
    const sid = e.currentTarget.dataset.studentArchive;
    const s = Data.student(sid);
    const archived = !!(s && s.status === 'archived');
    askSensitiveConfirm(
      archived ? 'Restore student' : 'Archive student',
      archived
        ? `${s.name} will be able to sign in again. Their records stay in the database.`
        : `${s.name} will no longer be able to sign in, but their academic records are kept — you can still open every past report.`,
      async () => {
        try {
          await Data.setStudentStatus(sid, archived ? 'active' : 'archived', archived ? null : 'archived', { userId: currentUser.id });
          renderPeopleTab($q('#people-tabs .tab-btn.active')?.dataset.tab || 'staff');
          toast(archived ? `${s.name} restored.` : `${s.name} archived.`);
        } catch (err) {
          toast(err?.message || 'Could not update this student.', 'error');
        }
      });
  });
}

function openStudentPhotoPicker(sid) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/jpeg,image/png,image/webp';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const student = Data.student(sid);
      if (Data.isDemoMode()) {
        // Demo edits stay in this browser only — no campus API call.
        const photoUrl = await compressToDataUrl(file, { maxSize: 900, quality: 0.86 });
        if (student) student.photoUrl = photoUrl;
        toast('Demo photo updated in this browser only.');
      } else {
        const blob = await compressImage(file, { maxSize: 900, quality: 0.86 });
        const form = new FormData();
        form.append('photo', blob, `student-${sid}.jpg`);
        const result = await campusApi(`/api/students/${encodeURIComponent(sid)}/photo`, { method: 'POST', body: form });
        if (student) {
          student.photoPath = result.photo_path || null;
          student.photoUrl = result.photo_url || null;
          student.photoExpiresAt = result.expires_at || null;
        }
        toast('Student photo updated.');
      }
      renderPeopleTab($q('#people-tabs .tab-btn.active')?.dataset.tab || 'staff');
    } catch (err) {
      toast(err.message || 'Could not upload the student photo.', 'error');
    }
  };
  input.click();
}

export function openChangeStreamModal(sid) {
  const currentUser = getCurrentUser();
  const s  = Data.student(sid);
  const cl = s ? Data.cls(s.classId) : null;
  if (!s || !cl) return;

  // Offer every SS class except the one the student is already in
  const targets = Data.classes().filter(c =>
    c.level === 'SS' && String(c.id) !== String(s.classId)
  );

  $('cs-modal-title').textContent   = `Change stream — ${s.name}`;
  $('cs-modal-student').textContent = `Currently in ${cl.name}${cl.stream ? ' · ' + cl.stream : ''}`;
  $('cs-modal-class').innerHTML = targets.length
    ? targets.map(c =>
        `<option value="${c.id}">${esc(c.name)}${c.stream ? ' · ' + c.stream : ''}</option>`
      ).join('')
    : '<option value="">— No other SS classes —</option>';
  $('cs-modal-note').value = '';
  const fb = $('cs-modal-feedback'); fb.textContent = ''; fb.hidden = true;

  $('cs-modal-save-btn').onclick = async () => {
    const toClassId = $('cs-modal-class').value;
    if (!toClassId) {
      fb.textContent = 'Select a class first.'; fb.hidden = false; return;
    }
    closeModal('change-stream-modal');
    await Progression.assignClass(sid, toClassId, {
      reason: 'stream_change',
      note: $('cs-modal-note').value.trim(),
      userId: currentUser.id
    });
    const newCl = Data.cls(toClassId);
    toast(`${s.name} moved to ${newCl?.name || 'new class'}.`);
    // Refresh the students table in whichever tab is active
    renderPeopleTab($q('#people-tabs .tab-btn.active')?.dataset.tab || 'students-all');
  };

  openModal('change-stream-modal');
}

export function renderUploadToggles() {
  const sess = Data.session();
  const labels = { midterm: 'Mid-term', test: 'Second-half CA', exam: 'Exam' };
  $('admin-upload-toggles').innerHTML = ['midterm','test','exam'].map(type => `
    <div class="upload-toggle-row">
      <div>
        <strong>${labels[type]} score upload</strong>
        <small>Allows teachers to submit ${labels[type]} marks</small>
      </div>
      <button class="toggle-pill ${sess.uploadOpen[type] ? 'on' : ''}" data-upload="${type}">
        ${sess.uploadOpen[type] ? 'Open' : 'Closed'}
      </button>
    </div>`).join('');

  $all('[data-upload]').forEach(btn => btn.addEventListener('click', () => {
    const s = Data.session();
    s.uploadOpen[btn.dataset.upload] = !s.uploadOpen[btn.dataset.upload];
    Data.saveSession(s);
    renderUploadToggles();
    toast(`${labels[btn.dataset.upload]} upload ${s.uploadOpen[btn.dataset.upload] ? 'opened' : 'closed'}.`);
  }));
  renderLockedGradeUnlocks();
}

function renderLockedGradeUnlocks() {
  const body = $('admin-locked-grades');
  if (!body) return;
  const fields = { midterm: 'Mid-term', test: 'Second-half CA', exam: 'Exam' };
  const terms = Data.session()?.terms || [];
  const rows = [];
  for (const student of Data.students()) {
    const scores = Data.studentScores(student.id);
    for (const [subjectId, byTerm] of Object.entries(scores)) {
      for (const [termNo, mark] of Object.entries(byTerm || {})) {
        const term = terms.find(t => Number(t.term) === Number(termNo));
        if (!term) continue;
        for (const [field, label] of Object.entries(fields)) {
          if (!mark?.locks?.[field]) continue;
          const score = field === 'midterm' ? mark.midterm : field === 'test' ? mark.test : mark.exam;
          rows.push(`<tr><td>${esc(student.name)}</td><td>${esc(Data.cls(student.classId)?.name || '—')}</td>
            <td>${esc(Data.subject(subjectId)?.name || '—')}</td><td>${esc(term.name || `Term ${termNo}`)}</td>
            <td>${label}</td><td>${score ?? '—'}</td><td><button type="button" class="btn-sm-save" data-admin-unlock-grade="${field}" data-student="${student.id}" data-subject="${subjectId}" data-term="${termNo}">Unlock</button></td></tr>`);
        }
      }
    }
  }
  body.innerHTML = rows.length ? rows.join('') : '<tr><td colspan="7" class="muted-cell">No locked marks to review.</td></tr>';
  $all('[data-admin-unlock-grade]').forEach(button => button.addEventListener('click', async () => {
    button.disabled = true;
    const ok = await Data.unlockGradeAssessment(button.dataset.student, button.dataset.subject,
      Number(button.dataset.term), button.dataset.adminUnlockGrade);
    if (ok) { toast('Assessment unlocked. The teacher can correct it while the upload window is open.'); renderLockedGradeUnlocks(); }
    else { button.disabled = false; toast('Could not unlock this assessment.', 'error'); }
  }));
}

// ── Admin · People ────────────────────────────────────────────
function refreshStudentClassSelect() {
  const select = $('nu-class');
  if (!select) return;
  const classes = Data.classes();
  const previous = select.value;
  select.innerHTML = '<option value="">— Select class —</option>' +
    (classes.length
      ? classes.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')
      : '<option value="" disabled>No classes yet — add a class first</option>');
  select.disabled = classes.length === 0;
  if (classes.some(c => String(c.id) === String(previous))) select.value = previous;

  let hint = $('nu-class-empty-hint');
  if (!hint) {
    hint = document.createElement('p');
    hint.id = 'nu-class-empty-hint';
    hint.className = 'form-feedback mt8';
    select.parentElement?.appendChild(hint);
  }
  if (hint) {
    hint.hidden = classes.length > 0;
    hint.textContent = 'No classes are available for this school yet. Add a class first, then reopen this form.';
  }
}

export function renderAdminPeople() {
  // window.renderPeopleTab is assigned at module load so the Alpine @click guard
  // works even before this function has been called the first time.
  // This re-assignment is a harmless no-op on subsequent calls.
  window.renderPeopleTab = renderPeopleTab;
  const importPanel = $('school-csv-import');
  const canImport = canManageUsers(getCurrentUser());
  if (importPanel) importPanel.hidden = !canImport;
  if (canImport) bindSchoolCsvImport();
  bindPeopleTabs();
  renderPeopleTab('staff');

  // Only full admins (no admin_tier) can add or edit users.
  // Principal and VP see the directory as read-only.
  const addBtn = $('add-user-btn');
  if (addBtn) addBtn.hidden = !canManageUsers(getCurrentUser());

  $('add-user-btn').onclick = async () => {
    set_editingUserId(null);
    $('nu-modal-title').textContent = 'Add person';
    $('nu-feedback').textContent = '';
    $('nu-first-name').value = ''; $('nu-middle-name').value = ''; $('nu-last-name').value = '';
    $('nu-email').value = ''; $('nu-phone').value = '';
    $('nu-password').value = ''; $('nu-admission').value = '';
    $('nu-custom-title').value = '';
    $q('#nu-role option[value="Custom staff"]')?.replaceChildren(document.createTextNode('Custom staff'));
    $all('#nu-children option').forEach(option => { option.selected = false; });
    $('nu-role').value = 'Subject Teacher';
    $('nu-gender').value = 'M';
    $('nu-mentor-flag').checked = false;
    $('nu-class-lead').value = '';
    $('nu-dept').value = '';
    $('save-user-btn').textContent = 'Add person';

    // The class list is loaded asynchronously with the rest of the school data.
    // Retry once on open so a slow/failed first load cannot leave the Student
    // class picker empty.
    if (!Data.classes().length && window.loadFromSupabase) {
      try { await window.loadFromSupabase(); } catch { /* keep the empty-state hint */ }
    }
    refreshStudentClassSelect();
    syncPersonForm();
    openModal('add-user-modal');
  };

  $('nu-first-name').oninput = updateGeneratedPersonEmail;
  $('nu-last-name').oninput = updateGeneratedPersonEmail;
  $('nu-children-search')?.addEventListener('input', filterParentChildren);
  $('nu-role').onchange = syncPersonForm;
  $('nu-custom-title').addEventListener('input', () => {
    if ($('nu-role').value === 'Custom staff') {
      const option = $q('#nu-role option[value="Custom staff"]');
      if (option) option.textContent = $('nu-custom-title').value.trim() || 'Custom staff';
    }
  });
  $('save-user-btn').onclick = saveUserFromForm;
}

function emailNamePart(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function basePersonEmail(firstName, lastName) {
  const first = emailNamePart(firstName);
  const last = emailNamePart(lastName);
  const schoolName = Data.activeSchool?.()?.name || 'Happy Man Academy';
  const domain = emailNamePart(schoolName) || 'school';
  return first && last ? `${first}.${last}@${domain}.edu` : '';
}

function nextCachedEmail(firstName, lastName) {
  const base = basePersonEmail(firstName, lastName);
  if (!base) return '';
  const local = base.slice(0, base.lastIndexOf('@'));
  const domain = base.slice(base.lastIndexOf('@'));
  const used = new Set(Data.users().map(u => String(u.email || '').toLowerCase()));
  let suffix = 0;
  let candidate = base;
  while (used.has(candidate)) candidate = `${local}${++suffix}${domain}`;
  return candidate;
}

let _personEmailUpdate = 0;
async function updateGeneratedPersonEmail() {
  if (_editingUserId) return;
  const firstName = $('nu-first-name').value;
  const lastName = $('nu-last-name').value;
  const updateId = ++_personEmailUpdate;
  $('nu-email').value = nextCachedEmail(firstName, lastName);
  if (!$('nu-email').value) return;
  try {
    const email = await nextAvailablePersonEmail(firstName, lastName);
    if (updateId === _personEmailUpdate && !_editingUserId &&
        firstName === $('nu-first-name').value && lastName === $('nu-last-name').value) {
      $('nu-email').value = email;
    }
  } catch {
    // The save action reports generation errors; keep the cached suggestion visible while typing.
  }
}

function splitPersonName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  return {
    first: parts[0] || '',
    middle: parts.length > 2 ? parts.slice(1, -1).join(' ') : '',
    last: parts.length > 1 ? parts[parts.length - 1] : ''
  };
}

async function nextAvailablePersonEmail(firstName, lastName) {
  const base = basePersonEmail(firstName, lastName);
  if (!base) return '';
  const local = base.slice(0, base.lastIndexOf('@'));
  const domain = base.slice(base.lastIndexOf('@'));
  const used = new Set(Data.users().map(u => String(u.email || '').toLowerCase()));
  let suffix = 0;
  while (suffix < 10000) {
    const candidate = `${local}${suffix || ''}${domain}`;
    if (!used.has(candidate) && !(await Data.emailExists(candidate))) return candidate;
    suffix++;
  }
  throw new Error('Could not find an unused email address for this name.');
}

function directoryStudents() {
  const students = Data.students();
  const linkedUserIds = new Set(students.map(s => String(s._userId || '')).filter(Boolean));
  students.forEach(s => {
    const account = Data.users().find(u => String(u.studentId || '') === String(s.id));
    if (account) linkedUserIds.add(String(account.id));
  });
  const unlinkedAccounts = Data.users().filter(u => isStudent(u) && !linkedUserIds.has(String(u.id)));
  return [
    ...students,
    ...unlinkedAccounts.map(u => ({
      id: `account-${u.id}`, _userId: u.id, name: u.name, initials: u.initials,
      tone: u.tone, classId: null, admissionNo: '', mentorId: null,
      status: 'profile-missing', _profileMissing: true
    }))
  ];
}

function refreshParentChildrenSelect(selectedIds = null) {
  const sel = $('nu-children');
  if (!sel) return;
  const chosen = new Set((selectedIds || [...sel.selectedOptions].map(option => option.value)).map(String));
  const students = Data.students().filter(s => s.status !== 'archived');
  sel.innerHTML = students.length
    ? students.map(s => `<option value="${esc(s.id)}">${esc(s.name)} — ${esc(Data.cls(s.classId)?.name || 'No class')}</option>`).join('')
    : '<option value="">No students on roll</option>';
  [...sel.options].forEach(option => { option.selected = chosen.has(option.value); });
}

function filterParentChildren() {
  const query = String($('nu-children-search')?.value || '').trim().toLowerCase();
  [...($('nu-children')?.options || [])].forEach(option => {
    option.hidden = !!query && !option.textContent.toLowerCase().includes(query);
  });
}

export function syncPersonForm() {
  const role = $('nu-role').value;
  const isParentRole  = role === 'Parent';
  const isStudentRole = role === 'Student';
  const isCustomStaff = role === 'Custom staff';
  const isStaff   = ['Class Teacher', 'Subject Teacher', 'HOD', 'Security Guard', 'Hostel Supervisor', 'Custom staff'].includes(role);
  const isTeacherRole = ['Class Teacher', 'Subject Teacher', 'HOD'].includes(role);

  $('nu-phone-group').hidden   = !isParentRole && !isStaff;
  $('nu-phone-required').hidden = !isParentRole;
  $('nu-phone').placeholder    = isParentRole ? 'e.g. 08031234567 (required)' : 'Optional';
  $('nu-children-group').hidden = !isParentRole;
  if (isParentRole) refreshParentChildrenSelect();
  $all('#nu-role option').forEach(option => {
    const required = option.value === 'Security Guard' ? 'campus_gate'
      : option.value === 'Hostel Supervisor' ? 'hostel' : null;
    // Full Administrator accounts are granted only by the SaaS owner.
    option.disabled = option.value === 'Administrator'
      || (!!required && !Data.hasFeature(required) && option.value !== role);
  });
  $('nu-class-group').hidden    = !isStudentRole;
  $('nu-gender-group').hidden   = !isStudentRole;
  $('nu-admission-group').hidden = !isStudentRole;
  $('nu-mentor-group').hidden   = !isStudentRole;
  if (isStudentRole) refreshStudentClassSelect();
  $('nu-mentor-flag-row').hidden = !isTeacherRole;
  $('nu-class-lead-group').hidden = role !== 'Class Teacher';
  $('nu-dept-group').hidden = role !== 'HOD';
  if (role === 'Class Teacher') refreshClassLeadSelect();
  if (role === 'HOD') refreshDepartmentSelect();
  $('nu-custom-access-group').hidden = !isCustomStaff;
  if (isCustomStaff) {
    const titleInput = $('nu-custom-title');
    if (!_editingUserId && !titleInput.value.trim()) titleInput.value = 'Fees manager';
    const customOption = $q('#nu-role option[value="Custom staff"]');
    if (customOption) customOption.textContent = titleInput.value.trim() || 'Custom staff';
    renderCustomAccessOptions();
  }
  $('nu-mentor').innerHTML = '<option value="">— No mentor —</option>' +
    Data.mentors().map(m => `<option value="${m.id}">${esc(m.name)} (${esc(m.role)})</option>`).join('');
}

function renderCustomAccessOptions() {
  const wrap = $('nu-custom-features');
  const empty = $('nu-custom-features-empty');
  if (!wrap || !empty) return;
  const current = Object.fromEntries([...wrap.querySelectorAll('.nu-custom-feature:checked')].map(input => [
    input.value, input.closest('.custom-feature-option')?.querySelector('.nu-custom-feature-level')?.value || 'view'
  ]));
  const options = CUSTOM_ACCESS_MODULES.filter(module => Data.hasFeature(module.key));
  wrap.innerHTML = options.map(module => {
    const checked = Object.keys(current).length ? Object.hasOwn(current, module.key) : module.key === 'fees';
    const level = current[module.key] === true ? 'manage' : (current[module.key] || (module.key === 'fees' ? 'manage' : 'view'));
    return `<label class="custom-feature-option">
      <input class="nu-custom-feature" type="checkbox" value="${esc(module.key)}" ${checked ? 'checked' : ''}>
      <span class="custom-feature-copy"><strong>${esc(module.title)}</strong><small>${esc(module.description)}</small></span>
      <select class="nu-custom-feature-level" aria-label="${esc(module.title)} permission" ${checked ? '' : 'disabled'}>
        <option value="view" ${level === 'view' ? 'selected' : ''}>View</option>
        ${module.manageable === false ? '' : `<option value="manage" ${level === 'manage' ? 'selected' : ''}>Manage</option>`}
      </select>
    </label>`;
  }).join('');
  wrap.querySelectorAll('.nu-custom-feature').forEach(input => input.addEventListener('change', () => {
    input.closest('.custom-feature-option').querySelector('.nu-custom-feature-level').disabled = !input.checked;
  }));
  empty.hidden = options.length > 0;
}

export async function saveUserFromForm() {
  const currentUser = getCurrentUser();
  const editingUserId = _editingUserId;
  const feedback = $('nu-feedback');
  feedback.textContent = '';
  const firstName = $('nu-first-name').value.trim();
  const middleName = $('nu-middle-name').value.trim();
  const lastName = $('nu-last-name').value.trim();
  const name = [firstName, middleName, lastName].filter(Boolean).join(' ');
  let email = $('nu-email').value.trim().toLowerCase();
  const role  = $('nu-role').value;
  const adminTier = role === 'Principal' ? 'principal' : role === 'Vice Principal' ? 'vice_principal' : null;
  const storedRole = adminTier ? 'Administrator' : role;
  const pw    = $('nu-password').value.trim();
  const phone = $('nu-phone').value.trim();
  const childIds = role === 'Parent'
    ? [...new Set([...$all('#nu-children option:checked')].map(option => option.value).filter(Boolean))]
    : undefined;
  const customTitle = $('nu-custom-title')?.value.trim() || '';
  const customFeatures = Object.fromEntries(
    [...$all('.nu-custom-feature:checked')].map(input => [
      input.value, input.closest('.custom-feature-option')?.querySelector('.nu-custom-feature-level')?.value || 'view'
    ])
  );

  if (!firstName || !lastName) {
    feedback.textContent = 'First name and last name are required.';
    feedback.className = 'form-feedback error mt8';
    return;
  }
  if (!editingUserId) {
    const saveButton = $('save-user-btn');
    saveButton.disabled = true;
    try {
      email = await nextAvailablePersonEmail(firstName, lastName);
      $('nu-email').value = email;
    } catch (err) {
      feedback.textContent = err?.message || 'Could not generate a unique email address.';
      feedback.className = 'form-feedback error mt8';
      return;
    } finally {
      saveButton.disabled = false;
    }
  }
  if (!editingUserId && !pw) {
    feedback.textContent = 'A password is required for a new account.';
    feedback.className = 'form-feedback error mt8';
    return;
  }
  if (pw && pw.length < 8) {
    feedback.textContent = 'Use at least 8 characters for the password.';
    feedback.className = 'form-feedback error mt8';
    return;
  }
  if (role === 'Parent' && !phone) {
    feedback.textContent = 'A phone number is required when adding a parent.';
    feedback.className = 'form-feedback error mt8';
    return;
  }
  if (role === 'Student' && !$('nu-class').value) {
    feedback.textContent = 'Select the class for the student.';
    feedback.className = 'form-feedback error mt8';
    return;
  }
  if (role === 'Custom staff') {
    if (!customTitle) {
      feedback.textContent = 'Give this custom role a clear name, such as Fees manager.';
      feedback.className = 'form-feedback error mt8';
      return;
    }
    const selected = Object.keys(customFeatures);
    if (!selected.length) {
      feedback.textContent = 'Select at least one module for this custom account.';
      feedback.className = 'form-feedback error mt8';
      return;
    }
    const manageableFeatures = new Set(CUSTOM_ACCESS_MODULES.filter(module => module.manageable !== false).map(module => module.key));
    if (selected.some(feature => !Data.hasFeature(feature)) || Object.entries(customFeatures).some(([feature, level]) => !['view', 'manage'].includes(level) || (level === 'manage' && !manageableFeatures.has(feature)))) {
      feedback.textContent = 'One of the selected modules is not included in this school’s plan.';
      feedback.className = 'form-feedback error mt8';
      return;
    }
  }
  if (editingUserId) {
    const isTeacherRole = ['Class Teacher', 'Subject Teacher', 'HOD'].includes(role);
    const isMentor = isTeacherRole && !!$('nu-mentor-flag')?.checked;
    const classLead = role === 'Class Teacher' ? ($('nu-class-lead')?.value || '') : '';
    const department = role === 'HOD' ? ($('nu-dept')?.value || '') : '';
    const saveButton = $('save-user-btn');
    saveButton.disabled = true;
    try {
      // Only include admin_tier when assigning or clearing a tier; sending
      // null for an ordinary staff edit is rejected by admin_update_user
      // because clearing a null tier is reserved for the SaaS owner.
      // Privilege fields are also omitted when editing your own account.
      const hadAdminTier = !!Data.user(editingUserId)?.adminTier;
      const isSelf = String(editingUserId) === String(currentUser?.id);
      await Data.updateUser(editingUserId, {
        name, phone, isMentor,
        ...(isSelf ? {} : {
          role: storedRole,
          ...(adminTier || hadAdminTier ? { adminTier } : {})
        }),
        ...(childIds !== undefined ? { childIds } : {}),
        ...(role === 'Custom staff' ? { customTitle, customFeatures } : {}),
        ...(pw ? { password: pw } : {})
      });

      // Keep the role and its assignments in step in every direction.
      // Moving away from a teacher role clears assignments that role owns,
      // while moving between teacher roles keeps subject assignments intact.
      if (role === 'Class Teacher') {
        if (classLead) await Data.assignClassTeacher(classLead, editingUserId);
      } else {
        const led = Data.classes().filter(c => String(c.classTeacherId) === String(editingUserId));
        for (const klass of led) await Data.assignClassTeacher(klass.id, null);
      }

      if (role === 'HOD') {
        if (department) await Data.assignDepartmentHod(department, editingUserId);
      } else if (Data.departmentOf(editingUserId)) {
        const depts = Data.departments().map(d => String(d.hodId) === String(editingUserId) ? { ...d, hodId: null } : d);
        await Data.saveDepartments(depts);
      }

      if (!isTeacherRole) {
        await Data.releaseTeacherAssignments(editingUserId);
      }

      closeModal('add-user-modal');
      toast(`${name} updated.`);
      renderPeopleTab($q('#people-tabs .tab-btn.active')?.dataset.tab || 'staff');
    } catch (err) {
      feedback.textContent = err.message || 'Could not update this person.';
      feedback.className = 'form-feedback error mt8';
    } finally {
      saveButton.disabled = false;
    }
    return;
  }
  if (!email) {
    feedback.textContent = 'Enter a valid first and last name to generate an email.';
    feedback.className = 'form-feedback error mt8';
    return;
  }

  if (['Security Guard', 'Hostel Supervisor'].includes(role)) {
    const saveButton = $('save-user-btn');
    saveButton.disabled = true;
    try {
      await campusApi('/api/users/campus-staff', { method: 'POST', body: JSON.stringify({
        name, email, password: pw, phone, role: role === 'Security Guard' ? 'security_guard' : 'hostel_staff', initials: avatarInitials(name)
      }) });
      await window.loadFromSupabase?.();
      closeModal('add-user-modal');
      toast(`${name} added as ${role}.`);
      renderPeopleTab($q('#people-tabs .tab-btn.active')?.dataset.tab || 'staff');
    } catch (err) {
      feedback.textContent = err.message || 'Could not create the campus staff account.';
      feedback.className = 'form-feedback error mt8';
    } finally { saveButton.disabled = false; }
    return;
  }

  const pending = role === 'Student'
    ? Data.addStudent({
        name, email, password: pw, phone: phone || null,
        classId: $('nu-class').value, gender: $('nu-gender').value,
        admissionNo: $('nu-admission').value.trim(), mentorId: $('nu-class').value && $('nu-mentor').value
      })
    : Data.addUser({
        name, email, password: pw, phone: phone || null, role: storedRole, adminTier, childIds,
        initials: avatarInitials(name), tone: 'blue',
        ...(role === 'Custom staff' ? { customTitle, customFeatures } : {}),
        isMentor: ['Class Teacher', 'Subject Teacher', 'HOD'].includes(role) && !!$('nu-mentor-flag')?.checked
      });
  const saveButton = $('save-user-btn');
  saveButton.disabled = true;
  try {
    await pending;
    await window.loadFromSupabase?.();
    closeModal('add-user-modal');
    toast(`${name} added as ${role}.`);
    renderPeopleTab($q('#people-tabs .tab-btn.active')?.dataset.tab || 'staff');
  } catch (err) {
    feedback.textContent = err.message || 'Could not create this account.';
    feedback.className = 'form-feedback error mt8';
  } finally {
    saveButton.disabled = false;
  }
}

export function bindPeopleTabs() {
  const tabs = $('people-tabs');
  if (!tabs || tabs.dataset.peopleTabsBound) return;
  tabs.dataset.peopleTabsBound = 'true';
  tabs.addEventListener('click', e => {
    const button = e.target.closest('[data-tab]');
    if (!button || !tabs.contains(button)) return;
    tabs.querySelectorAll('[data-tab]').forEach(tab => {
      tab.classList.toggle('active', tab === button);
    });
    renderPeopleTab(button.dataset.tab);
  });
}

function myTeacherSubjectsOf(teacherId) {
  return Data.teacherSubjects().filter(ts => ts.teacherId === String(teacherId));
}

// Populate the role-specific assignment pickers. Existing choices are kept
// so reopening the editor never silently moves a teacher to another class.
function refreshClassLeadSelect() {
  const select = $('nu-class-lead');
  if (!select) return;
  const current = select.value;
  select.innerHTML = '<option value="">&mdash; Not assigned &mdash;</option>' +
    Data.classes().map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  select.value = current;
}

function refreshDepartmentSelect() {
  const select = $('nu-dept');
  if (!select) return;
  const current = select.value;
  select.innerHTML = '<option value="">&mdash; Not assigned &mdash;</option>' +
    Data.departments().map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('');
  select.value = current;
}

// One editor for every person type, so a staff member can move between
// Subject Teacher, Class Teacher and HOD in any order (and back to a
// non-teaching role) from Administrator → People → Staff.
function openEditPersonModal(userId) {
  const p = Data.user(userId);
  if (!p) return;
  if (['school_owner', 'school_group_owner'].includes(p.adminTier)) {
    toast(`${displayRoleName(p)} accounts are created during SaaS onboarding and cannot be changed here.`, 'error');
    return;
  }
  set_editingUserId(p.id);
  $('nu-modal-title').textContent = 'Edit person';
  $('nu-feedback').textContent = '';
  const parts = splitPersonName(p.name);
  $('nu-first-name').value = parts.first;
  $('nu-middle-name').value = parts.middle;
  $('nu-last-name').value = parts.last;
  $('nu-email').value = p.email;
  $('nu-phone').value = p.phone || '';
  $('nu-password').value = '';
  $('nu-role').value = p.adminTier === 'principal' ? 'Principal'
    : p.adminTier === 'vice_principal' ? 'Vice Principal' : p.role;
  $('nu-custom-title').value = p.customTitle || '';
  $('nu-mentor-flag').checked = !!p.isMentor;
  $('nu-class-lead').value = '';
  $('nu-dept').value = '';
  if (p.role === 'Parent') refreshParentChildrenSelect(p.childIds || []);
  syncPersonForm();
  $('nu-custom-features').querySelectorAll('.nu-custom-feature').forEach(input => {
    const level = p.customFeatures?.[input.value];
    input.checked = level === true || level === 'view' || level === 'manage';
    const access = input.closest('.custom-feature-option')?.querySelector('.nu-custom-feature-level');
    if (access) {
      access.disabled = !input.checked;
      access.value = level === true ? 'manage' : (level || 'view');
    }
  });

  // Preselect the class this teacher leads or the department they head.
  const ledClass = Data.classes().find(c => String(c.classTeacherId) === String(p.id));
  $('nu-class-lead').value = ledClass ? ledClass.id : '';
  const dept = Data.departmentOf(p.id);
  $('nu-dept').value = dept ? dept.id : '';

  $('save-user-btn').textContent = 'Save changes';
  openModal('add-user-modal');
}

function bindPersonEditButtons() {
  $all('[data-edit-person]').forEach(btn => {
    if (btn.dataset.editBound) return;
    btn.dataset.editBound = '1';
    btn.addEventListener('click', () => openEditPersonModal(btn.dataset.editPerson));
  });
}

export async function renderPeopleTab(tab) {
  const wrap = $('people-table-wrap');
  wrap.classList.add('fit-table-wrap');
  const term = currentTerm();

  if (tab === 'staff') {
    const staff = Data.users().filter(u => isTeacher(u) || ['Security Guard', 'Hostel Supervisor', 'Custom staff'].includes(u.role)
      || ['principal', 'vice_principal'].includes(u.adminTier));
    wrap.innerHTML = `<table class="fit-table people-staff-table"><thead><tr><th>Name</th><th>Role</th><th>Phone</th><th>Email</th><th>Subjects / access</th><th>ID</th><th>Actions</th></tr></thead><tbody>` +
      staff.map(u => {
        const subs = [...new Set(myTeacherSubjectsOf(u.id).map(ts => Data.subject(ts.subjectId)?.code).filter(Boolean))];
        const customAccess = Object.entries(u.customFeatures || {}).filter(([, level]) => ['view','manage',true].includes(level))
          .map(([key, level]) => `${CUSTOM_ACCESS_MODULES.find(module => module.key === key)?.title || key} · ${level === 'manage' || level === true ? 'Manage' : 'View'}`);
        const roleLabel = displayRoleName(u);
        const detail = u.role === 'Custom staff' ? `Access: ${customAccess.join(', ') || 'No modules selected'}`
          : subs.slice(0, 3).join(', ') || (['Security Guard','Hostel Supervisor'].includes(u.role) ? 'Campus operations'
            : ['principal', 'vice_principal'].includes(u.adminTier) ? 'School leadership' : '—');
        return `<tr>
          <td data-label="Name"><div class="student"><span class="student-avatar ${toneClass(u.tone)}">${u.initials}</span><span class="people-staff-name">${esc(u.name)}${u.isMentor ? ' <span class="level-tag level-both">Mentor</span>' : ''}</span></div></td>
          <td data-label="Role"><span class="status review">${esc(roleLabel)}</span></td>
          <td data-label="Phone" class="muted-cell">${esc(u.phone || '—')}</td>
          <td data-label="Email" class="muted-cell">${esc(u.email)}</td>
          <td data-label="Subjects / access" class="muted-cell">${esc(detail)}${u.role !== 'Custom staff' && subs.length > 3 ? ` +${subs.length - 3}` : ''}</td>
          <td data-label="ID" class="muted-cell people-staff-id">${u.id}</td>
          <td data-label="Actions">${canManageUsers(getCurrentUser()) ? `<div class="form-row tight people-staff-actions"><button class="btn-sm-save" data-edit-person="${u.id}">Edit</button><button class="btn-sm-save" data-reset-pw="${u.id}">Reset password</button></div>` : '<span class="muted-cell">—</span>'}</td>
        </tr>`;
      }).join('') + '</tbody></table>';
    bindResetPasswordButtons();
    bindPersonEditButtons();

  } else if (tab === 'students-all') {
    const students = directoryStudents();
    const hostelEnabled = Data.hasFeature('hostel');
    let hostels = [];
    if (hostelEnabled) {
      try { hostels = await Data.fetchHostels(); } catch (err) { console.warn('[HMA] hostel list unavailable:', err.message); }
    }
    const residenceHeader = hostelEnabled ? '<th>Residence</th>' : '';
    wrap.innerHTML = `<table class="fit-table people-students-table"><thead><tr><th>Name</th><th>Email</th><th>Class</th><th>Admission no</th><th>Mentor</th><th>Avg</th><th>Position</th><th>Academic status</th>${residenceHeader}<th>Actions</th></tr></thead><tbody>` +
      (students.length ? students.map(s => {
        const profile = !s._profileMissing;
        const account = Data.users().find(u => String(u.id) === String(s._userId));
        const avg    = profile ? Academic.termAverage(s.id, term) : null;
        const status = profile ? Academic.promotionStatus(s.id, term) : null;
        const mentor = profile ? Data.mentor(s.mentorId) : null;
        const rank   = profile ? classRank(s.id, term) : null;
        return `<tr>
          <td data-label="Name"><div class="student">${studentAvatar(s)}${esc(s.name)}${s.status === 'archived' ? ' <span class="status repeat">Archived</span>' : ''}</div></td>
          <td data-label="Email" class="muted-cell">${esc(account?.email || '—')}</td>
          <td data-label="Class">${esc((profile && Data.cls(s.classId)?.name) || '—')}</td>
          <td data-label="Admission no" class="muted-cell">${esc(s.admissionNo || '—')}</td>
          <td data-label="Mentor" class="muted-cell">${esc(mentor?.name || 'No mentor')}</td>
          <td data-label="Avg"><span class="score">${profile ? `${avg}%` : '—'}</span></td>
          <td data-label="Position" class="muted-cell">${rank !== null ? ordinal(rank) : '—'}</td>
          <td data-label="Academic status">${profile ? `<span class="status ${statusClass(status)}">${status}</span>` : '<span class="status review">Student profile missing</span>'}</td>
          ${hostelEnabled ? `<td data-label="Residence">${profile ? `<div class="form-row tight"><select data-residence-status="${esc(s.id)}" aria-label="Residence status for ${esc(s.name)}"><option value="DAY_STUDENT" ${s.residenceStatus !== 'BOARDER' ? 'selected' : ''}>Day student</option><option value="BOARDER" ${s.residenceStatus === 'BOARDER' ? 'selected' : ''}>Boarder</option></select><select data-residence-hostel="${esc(s.id)}" aria-label="Hostel for ${esc(s.name)}"><option value="">Choose hostel</option>${hostels.map(h => `<option value="${h.id}" ${String(h.id) === String(s.hostelId) ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select><button type="button" class="btn-sm-save" data-save-residence="${esc(s.id)}">Save</button></div>` : '—'}</td>` : ''}
          <td data-label="Actions">${profile ? studentRowMenu(s.id) : ''}</td>
        </tr>`;
      }).join('') : `<tr><td colspan="${hostelEnabled ? 10 : 9}" class="muted-cell">No student accounts found.</td></tr>`) + '</tbody></table>';
    if (students.length) bindStudentRowMenus();
    if (hostelEnabled) {
      $all('[data-save-residence]').forEach(button => button.addEventListener('click', async () => {
        const id = button.dataset.saveResidence;
        const residence = $q(`[data-residence-status="${id}"]`)?.value;
        const hostelId = $q(`[data-residence-hostel="${id}"]`)?.value || null;
        button.disabled = true;
        try {
          await Data.updateResidenceStatus(id, residence, hostelId);
          toast('Student residence status updated.');
        } catch (err) { toast(err.message || 'Could not update residence status.', 'error'); }
        finally { button.disabled = false; }
      }));
    }

  } else {
    wrap.innerHTML = `<table class="fit-table people-parents-table"><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>Children</th><th>Actions</th></tr></thead><tbody>` +
      Data.users().filter(isParent).map(p => `<tr>
        <td data-label="Name"><div class="student"><span class="student-avatar ${toneClass(p.tone)}">${p.initials}</span>${esc(p.name)}</div></td>
        <td data-label="Phone" class="muted-cell">${p.phone ? esc(p.phone) : '<span class="text-danger">No phone</span>'}</td>
        <td data-label="Email" class="muted-cell">${esc(p.email)}</td>
        <td data-label="Children" class="muted-cell">${esc((p.childIds || []).map(id => Data.student(id)?.name || id).join(', ') || '—')}</td>
        <td data-label="Actions">${canManageUsers(getCurrentUser()) ? `<button class="btn-sm-save" data-edit-person="${p.id}">Edit</button>` : ''}</td>
      </tr>`).join('') + '</tbody></table>';

    bindPersonEditButtons();
  }
}

// ── Password reset ────────────────────────────────────────────
// Assign renderPeopleTab to window at module load so the Alpine @click optional-chain guard
// (`window.renderPeopleTab?.()`) can resolve it unconditionally, regardless of whether
// renderAdminPeople has been called yet.
window.renderPeopleTab = renderPeopleTab;

function bindResetPasswordButtons() {
  $all('[data-reset-pw]').forEach(btn => btn.addEventListener('click', () => {
    openResetPasswordModal(btn.dataset.resetPw);
  }));
}

// openResetPasswordModal is imported from ./shared.js (above)

export function bindResetPasswordModal() {
  $('rp-generate-btn').addEventListener('click', () => {
    const pw = Data.generateTempPassword();
    $('rp-password').value = pw;
    $('rp-confirm').value  = pw;
    $('rp-feedback').textContent = '';
  });
  $('save-reset-btn').addEventListener('click', async () => {
    const currentUser = getCurrentUser();
    const pw1  = $('rp-password').value.trim();
    const pw2  = $('rp-confirm').value.trim();
    const fb   = $('rp-feedback');
    const save = $('save-reset-btn');
    fb.textContent = '';
    if (!pw1) { fb.textContent = 'Enter a new password.';                 fb.className = 'form-feedback error mt8'; return; }
    if (pw1.length < 8) { fb.textContent = 'Use at least 8 characters.'; fb.className = 'form-feedback error mt8'; return; }
    if (pw1 !== pw2) { fb.textContent = 'The passwords do not match.';    fb.className = 'form-feedback error mt8'; return; }
    const target = Data.user(_resetUserId);
    if (!target) {
      fb.textContent = 'This account is no longer available. Reopen the student row and try again.';
      fb.className = 'form-feedback error mt8';
      return;
    }
    save.disabled = true;
    save.textContent = 'Saving…';
    try {
      const result = await Data.resetPassword(_resetUserId, pw1, currentUser);
      if (!result) throw new Error('You do not have permission to reset this account.');
      set_resetUserId(null);
      closeModal('reset-password-modal');
      toast(`Password reset for ${target.name}.`);
    } catch (err) {
      fb.textContent = err?.message || 'Could not reset this password. Check your connection and try again.';
      fb.className = 'form-feedback error mt8';
    } finally {
      save.disabled = false;
      save.textContent = 'Reset password';
    }
  });
}

// ── Admin · Classes ───────────────────────────────────────────
export function renderAdminClasses() {
  function draw() {
    $('admin-classes-table').innerHTML = Data.classes().map(cl => {
      const teacher  = Data.user(cl.classTeacherId);
      const count    = Data.studentsByClass(cl.id).length;
      const subjects = Academic.classSubjects(cl.id).length;
      const isPool = cl.selectionMode === 'pool';
      return `<tr>
        <td><strong>${esc(cl.name)}</strong>${isPool ? ' <span class="status review">Placement pool</span>' : ''}</td>
        <td class="muted-cell">${cl.year ? `Year ${cl.year}` : '—'} ${levelTag(cl.level)}</td>
        <td>${isPool ? '<span class="muted-cell">Container (no stream)</span>' : (streamTag(cl.stream) || '<span class="muted-cell">—</span>')}</td>
        <td>${isPool ? '<span class="muted-cell">Not a teaching class</span>' : (teacher ? esc(teacher.name) : '<span class="muted-cell">Unassigned</span>')}</td>
        <td class="muted-cell">${isPool ? '—' : `${subjects} subjects`}</td>
        <td>${count} student${count !== 1 ? 's' : ''}${isPool ? ' <span class="muted-cell">(awaiting placement)</span>' : ''}</td>
        <td>
          <div class="row-menu-wrap">
            <button class="row-menu" data-menu-toggle aria-label="Class actions">•••</button>
            <div class="row-menu-list" hidden>
              <button data-class-students="${cl.id}">View students</button>
              ${isPool ? '' : `<button data-class-report="${cl.id}">Full class report</button>
              <button data-class-timetable="${cl.id}">Class timetable</button>
              <button data-class-teacher="${cl.id}">Assign class teacher</button>`}
            </div>
          </div>
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="7" class="muted-cell">No classes yet.</td></tr>';

    $all('[data-menu-toggle]').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const list = btn.nextElementSibling;
      const open = list.hidden;
      closeMenus();
      if (open) {
        list.hidden = false;
        list.classList.add('row-menu-floating');
        const anchor = btn.getBoundingClientRect();
        const menu = list.getBoundingClientRect();
        const left = Math.max(8, Math.min(anchor.right - menu.width, window.innerWidth - menu.width - 8));
        const below = anchor.bottom + menu.height + 8 <= window.innerHeight;
        const top = below ? anchor.bottom + 4 : Math.max(8, anchor.top - menu.height - 4);
        list.style.left = left + 'px';
        list.style.top = top + 'px';
      }
    }));
    $all('[data-class-students]').forEach(btn => btn.addEventListener('click', () => {
      closeMenus(); openClassStudentsModal(btn.dataset.classStudents);
    }));
    $all('[data-class-report]').forEach(btn => btn.addEventListener('click', () => {
      closeMenus(); openClassReportModal(btn.dataset.classReport);
    }));
    $all('[data-class-timetable]').forEach(btn => btn.addEventListener('click', () => {
      closeMenus();
      import('../router.js').then(async ({ showView }) => {
        try { await Data.ensureViewData('view-admin-timetable'); }
        catch (error) { toast(error.message || 'Could not load the timetable.', 'error'); return; }
        showView('view-admin-timetable');
        renderAdminTimetable(btn.dataset.classTimetable);
      });
    }));
    $all('[data-class-teacher]').forEach(btn => btn.addEventListener('click', () => {
      closeMenus(); openClassTeacherModal(btn.dataset.classTeacher);
    }));
  }

  draw();
  $('add-class-btn').onclick = () => {
    $('nc-feedback').textContent = '';
    $('nc-name').value = '';
    $('nc-teacher').innerHTML = '<option value="">— None —</option>' +
      Data.teachers().map(t => `<option value="${t.id}">${esc(t.name)} (${t.role})</option>`).join('');
    syncClassForm();
    openModal('add-class-modal');
  };
  $('nc-level').onchange = syncClassForm;
  $('save-class-btn').onclick = () => {
    const name = $('nc-name').value.trim();
    const level = $('nc-level').value;
    const stream = level === 'SS' ? $('nc-stream').value : '';
    const year = Number($('nc-year').value);
    if (!name) {
      $('nc-feedback').textContent = 'Class name is required.';
      $('nc-feedback').className = 'form-feedback error mt8';
      return;
    }
    closeModal('add-class-modal');
    toast(`Class ${name} created.`);
    draw();
    refreshTTClassSelect();
    const classSel = $('analytics-class');
    if (classSel) classSel.innerHTML = Data.classes().map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    Data.addClass({
      name, level, stream: stream || null, year: year || null,
      classTeacherId: $('nc-teacher').value || null
    }).then(() => {
      draw();
      refreshTTClassSelect();
    });
  };
}

export function syncClassForm() {
  const level = $('nc-level').value;
  $('nc-stream-group').hidden = level !== 'SS';
  $('nc-year-group').hidden   = false;
  const allowed = level === 'SS' ? ['10', '11', '12'] : ['7', '8', '9'];
  const sel = $('nc-year');
  [...sel.options].forEach(o => { o.hidden = !allowed.includes(o.value); });
  if (!allowed.includes(sel.value)) sel.value = allowed[0];
  $('nc-year-hint').textContent = level === 'SS'
    ? 'Pick the year and the track; the year also sets the class level.'
    : 'Junior secondary classes take the common JSS subject list.';
}

export function openClassStudentsModal(classId) {
  const cl       = Data.cls(classId);
  const students = Data.studentsByClass(classId).filter(s => s.status !== 'archived');
  const term     = currentTerm();
  $('class-students-title').textContent = `${cl?.name} — Students`;
  $('class-students-table-wrap').innerHTML = students.length
    ? `<table class="fit-table class-students-table"><thead><tr><th>Student</th><th>Gender</th><th>Mentor</th><th>Avg</th><th>Position</th><th>Status</th><th>Actions</th></tr></thead><tbody>` +
      students.map(s => {
        const avg    = Academic.termAverage(s.id, term);
        const status = Academic.promotionStatus(s.id, term);
        const mentor = Data.mentor(s.mentorId);
        const rank   = classRank(s.id, term);
        return `<tr>
          <td data-label="Student"><div class="student"><button type="button" class="student-avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>${esc(s.name)}</div></td>
          <td data-label="Gender" class="muted-cell">${s.gender === 'F' ? 'Female' : 'Male'}</td>
          <td data-label="Mentor" class="muted-cell">${esc(mentor?.name || '—')}</td>
          <td data-label="Avg"><span class="score">${avg}%</span></td>
          <td data-label="Position" class="muted-cell">${rank !== null ? ordinal(rank) : '—'}</td>
          <td data-label="Status"><span class="status ${statusClass(status)}">${status}</span></td>
          <td data-label="Actions"><button class="btn-sm-save" data-student="${s.id}">View report</button></td>
        </tr>`;
      }).join('') + '</tbody></table>'
    : '<p class="muted-cell" style="padding:16px">No students in this class.</p>';
  openModal('class-students-modal');
  $all('#class-students-table-wrap [data-student]').forEach(b =>
    b.addEventListener('click', () => { closeModal('class-students-modal'); openStudentReport(b.dataset.student); }));
}

export function openClassTeacherModal(classId) {
  const cl = Data.cls(classId);
  const isPool = cl?.selectionMode === 'pool';
  $('ct-modal-title').textContent = isPool ? `${cl?.name} is a placement pool` : `${cl?.name} - class teacher`;
  $('ct-modal-class').innerHTML = cl
    ? `<option value="${cl.id}">${esc(cl.name)}</option>` : '<option value="">- None -</option>';
  $('ct-modal-class').value = String(classId ?? '');
  $('ct-modal-teacher').innerHTML = isPool
    ? '<option value="">Not applicable</option>'
    : '<option value="">- None -</option>' +
      Data.teachers().map(t => `<option value="${t.id}" ${t.id === cl?.classTeacherId ? 'selected' : ''}>${esc(t.name)} (${t.role})</option>`).join('');
  $('ct-modal-feedback').textContent = isPool ? 'This is a holding container for newly promoted Grade 10 students awaiting Science, Arts or Commercial placement. It is not a teaching class.' : '';
  $('ct-modal-feedback').className = isPool ? 'form-feedback warn mt8' : 'form-feedback mt8';
  const saveBtn = $('save-class-teacher-btn');
  if (saveBtn) saveBtn.disabled = !!isPool;
  openModal('class-teacher-modal');
  $('save-class-teacher-btn').onclick = () => {
    const teacherId = $('ct-modal-teacher').value;
    const klass     = Data.cls($('ct-modal-class').value);
    if (!klass) {
      $('ct-modal-feedback').textContent = 'That class no longer exists.';
      $('ct-modal-feedback').className = 'form-feedback error mt8';
      return;
    }
    closeModal('class-teacher-modal');
    const freed = teacherId
      ? Data.classes().find(c => c.id !== klass.id && String(c.classTeacherId) === String(teacherId))
      : null;
    toast(teacherId
      ? (freed
          ? `${Data.user(teacherId)?.name} now leads ${klass.name} (was the teacher of ${freed.name}).`
          : `${Data.user(teacherId)?.name} is now the class teacher of ${klass.name}.`)
      : 'Class teacher removed.');
    renderAdminClasses();
    Data.assignClassTeacher(klass.id, teacherId || null).then(renderAdminClasses);
  };
}

export function refreshTTClassSelect(preselect, lockToClassId = null) {
  const sel = $('tt-class'); if (!sel) return;
  const list = lockToClassId
    ? Data.classes().filter(c => String(c.id) === String(lockToClassId))
    : Data.classes();
  sel.innerHTML = list.map(cl =>
    `<option value="${cl.id}" ${String(cl.id) === String(preselect) ? 'selected' : ''}>${esc(cl.name)}</option>`).join('');
  sel.disabled = !!lockToClassId;
}

// ── Admin · Subjects ──────────────────────────────────────────
export function renderAdminSubjects() {
  // Expose on window so Alpine @change="renderAdminSubjects()" can call it
  window.renderAdminSubjects = renderAdminSubjects;

  function draw() {
    const level = $('as-filter-level').value;
    const group = $('as-filter-group').value;
    const list  = Data.subjects().filter(s =>
      (level === 'ALL' || s.level === 'BOTH' || s.level === level) &&
      (group === 'ALL' || s.group === group || s.level === 'JSS')
    );

    $('admin-subjects-table').innerHTML = list.map(sub => {
      const assigned = Data.teacherSubjects().filter(t => t.subjectId === sub.id);
      const names = [...new Set(assigned.map(a => Data.user(a.teacherId)?.name).filter(Boolean))];
      const classes = [...new Set(assigned.map(a => Data.cls(a.classId)?.name).filter(Boolean))];
      return `<tr>
        <td><div class="student">${subjectChip(sub)}${esc(sub.name)}</div></td>
        <td class="muted-cell">${levelTag(sub.level)}</td>
        <td>${sub.level === 'JSS'
              ? '<span class="stream-tag">Junior</span>'
              : (streamTag(sub.group) || '<span class="muted-cell">—</span>')}</td>
        <td><span class="status ${sub.type === 'core' ? 'promoted' : 'review'}">${sub.type === 'core' ? 'Core' : 'Elective'}</span></td>
        <td>${names.length ? esc(names.slice(0, 2).join(', ')) + (names.length > 2 ? ` +${names.length - 2}` : '') : '<span class="muted-cell">Unassigned</span>'}</td>
        <td class="muted-cell">${classes.length ? `${classes.length} class${classes.length !== 1 ? 'es' : ''}` : '—'}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="6" class="muted-cell">No subjects match this filter.</td></tr>';

    $('as-count').textContent = `${list.length} of ${Data.subjects().length} subjects`;
  }

  // onchange handlers removed — Alpine @change on the selects calls renderAdminSubjects() directly.
  draw();

  $('add-subject-btn').onclick = () => {
    $('ns-feedback').textContent = '';
    $('ns-name').value = ''; $('ns-code').value = '';
    $('ns-level').value = 'JSS';
    $('ns-group').value = 'General';
    syncSubjectForm();
    openModal('add-subject-modal');
  };
  $('ns-level').onchange = syncSubjectForm;
  $('save-subject-btn').onclick = async () => {
    const name = $('ns-name').value.trim();
    const code = $('ns-code').value.trim().toUpperCase();
    if (!name || !code) {
      $('ns-feedback').textContent = 'Name and code are required.';
      $('ns-feedback').className = 'form-feedback error mt8';
      return;
    }
    await Data.addSubject({
      name, code,
      type:  $('ns-type').value,
      color: ['blue', 'coral', 'green', 'yellow'][Data.subjects().length % 4],
      level: $('ns-level').value,
      group: $('ns-level').value === 'JSS' ? 'General' : $('ns-group').value
    });
    closeModal('add-subject-modal');
    toast(`Subject ${name} added.`);
    draw();
  };

  // ── Elective choice groups ────────────────────────────────
  async function drawGroups() {
    const body = $('elective-groups-body');
    if (!body) return;
    const groups = await Progression.subjectChoiceGroups();
    body.innerHTML = groups.map(g => {
      const names = g.subjectIds.map(id => Data.subject(id)?.name).filter(Boolean);
      const rule = g.minPicks === g.maxPicks ? `Pick ${g.maxPicks}` : `Pick ${g.minPicks}–${g.maxPicks}`;
      return `<tr>
        <td><strong>${esc(g.name)}</strong></td>
        <td><span class="status review">${esc(rule)}</span></td>
        <td class="muted-cell">${names.length ? esc(names.join(', ')) : '—'}</td>
        <td class="role-row-actions">
          <button type="button" class="text-button" data-edit-eg="${esc(g.id)}">Edit</button>
          <button type="button" class="text-button" data-delete-eg="${esc(g.id)}">Delete</button>
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="4" class="muted-cell">No choice groups yet. Add one to let Year 10–12 students pick from sets of subjects.</td></tr>';

    body.querySelectorAll('[data-edit-eg]').forEach(btn => {
      btn.onclick = () => {
        const g = groups.find(x => x.id === btn.dataset.editEg);
        if (!g) return;
        $('eg-id').value = g.id;
        $('eg-name').value = g.name;
        $('eg-min').value = g.minPicks;
        $('eg-max').value = g.maxPicks;
        renderGroupSubjects(g.subjectIds);
        $('eg-feedback').textContent = '';
        openModal('elective-group-modal');
      };
    });
    body.querySelectorAll('[data-delete-eg]').forEach(btn => {
      btn.onclick = async () => {
        const g = groups.find(x => x.id === btn.dataset.deleteEg);
        if (!g || !window.confirm(`Delete the choice group “${g.name}”?`)) return;
        await Progression.deleteSubjectChoiceGroup(g.id);
        toast('Choice group deleted.');
        await drawGroups();
      };
    });
  }

  function renderGroupSubjects(selected = []) {
    const box = $('eg-subjects');
    if (!box) return;
    const senior = Data.subjects().filter(s => s.level !== 'JSS' && s.type !== 'core');
    box.innerHTML = senior.map(s => `<label class="dept-check">
      <input type="checkbox" value="${esc(s.id)}" ${selected.map(String).includes(String(s.id)) ? 'checked' : ''}>
      <span>${subjectChip(s)}${esc(s.name)}</span>
      <small class="muted-cell" style="margin-left:auto">${esc(s.group)}</small>
    </label>`).join('') || '<p class="role-muted">Add some senior elective subjects first.</p>';
  }

  $('add-elective-group-btn')?.addEventListener('click', () => {
    $('eg-id').value = '';
    $('eg-name').value = '';
    $('eg-min').value = '1';
    $('eg-max').value = '1';
    $('eg-feedback').textContent = '';
    renderGroupSubjects();
    openModal('elective-group-modal');
  });
  $('save-elective-group-btn')?.addEventListener('click', async () => {
    const fb = $('eg-feedback');
    const name = $('eg-name').value.trim();
    const minPicks = Number($('eg-min').value);
    const maxPicks = Number($('eg-max').value);
    const subjectIds = [...$all('#eg-subjects input:checked')].map(i => i.value);
    if (!name) { fb.textContent = 'Enter a group name.'; return; }
    if (!Number.isFinite(minPicks) || minPicks < 1) { fb.textContent = 'Minimum picks must be at least 1.'; return; }
    if (!Number.isFinite(maxPicks) || maxPicks < minPicks) { fb.textContent = 'Maximum picks must be at least the minimum.'; return; }
    if (subjectIds.length < maxPicks) { fb.textContent = `Add at least ${maxPicks} subjects to this group.`; return; }
    try {
      await Progression.saveSubjectChoiceGroup({
        id: $('eg-id').value || null, name, minPicks, maxPicks, subjectIds
      });
      closeModal('elective-group-modal');
      toast('Choice group saved.');
      await drawGroups();
    } catch (err) { fb.textContent = err.message || 'Could not save this group.'; }
  });

  drawGroups();
}

export function syncSubjectForm() {
  const level = $('ns-level').value;
  $('ns-group-group').hidden = level === 'JSS';
}

// ── Admin · Timetable ─────────────────────────────────────────
function saveTimetablePdf(schedules) {
  downloadTimetablePdf({
    brand: documentBrand(),
    sessionName: Data.session().name,
    termName: termNameOf(currentTerm()),
    schedules
  }).catch(err => {
    console.error(err);
    toast('Could not create the timetable PDF. Please try again.', 'error');
  });
}

export function renderAdminTimetable(preselectClassId = null) {
  const currentUser = getCurrentUser();
  const mine = myClassRecord(currentUser);
  const genPanel = $q('.timetable-gen-panel');
  if (genPanel) genPanel.hidden = !isAdmin(currentUser);

  if (!isAdmin(currentUser)) {
    const classId = mine?.id ?? preselectClassId;
    if (!classId) {
      $('timetable-output').innerHTML = '<div class="panel"><p class="muted-cell">No class assigned to you — ask an administrator to assign you to a class.</p></div>';
      return;
    }
    const saved = Data.timetables().filter(r => String(r.classId) === String(classId));
    if (saved.length) {
      const schedule = _buildScheduleFromSaved(classId, saved);
      const cl = Data.cls(classId);
      $('timetable-output').innerHTML =
        `<div class="panel"><div class="panel-heading">
           <div><p class="eyebrow">Your class timetable · Term ${currentTerm()}</p><h2>${esc(cl?.name)} · Weekly schedule</h2></div>
           <button class="outline-button" id="tt-download" style="width:auto;margin:0">Download PDF ↓</button>
         </div>${timetableTable(schedule)}</div>`;
      const dl = $('tt-download');
      if (dl) dl.onclick = () => saveTimetablePdf([schedule]);
    } else {
      $('timetable-output').innerHTML = '<div class="panel"><p class="muted-cell">No timetable has been generated for your class yet. Ask the administrator to generate one.</p></div>';
    }
    return;
  }

  if (!isAdmin(currentUser)) preselectClassId = mine?.id ?? null;
  refreshTTClassSelect(preselectClassId, isAdmin(currentUser) ? null : mine?.id);
  $('generate-tt-all-btn').hidden = false;

  // Optional per-subject weekly frequency controls. The default count matches
  // the old generator's weighting (core twice as often as electives).
  const freqToggle = $('tt-use-frequencies');
  const freqGrid   = $('tt-frequencies');
  const freqNote   = $('tt-frequency-note');
  const renderFrequencies = () => {
    if (!freqToggle || !freqGrid) return;
    if (!freqGrid.innerHTML.trim()) {
      const offered = new Set();
      Data.classes().forEach(cl => Academic.classSubjects(cl.id)
        .forEach(sub => offered.add(String(sub.id))));
      const subjects = Data.subjects().filter(sub => offered.has(String(sub.id)));
      freqGrid.innerHTML = subjects.length
        ? subjects.map(sub => `<label class="tt-frequency-item">
             <span>${esc(sub.name)}</span>
             <input type="number" min="0" max="30" step="1"
                    data-tt-subject="${esc(sub.id)}"
                    value="${sub.type === 'core' ? 4 : 2}"
                    aria-label="${esc(sub.name)} lessons per week">
             <small>/ week</small>
           </label>`).join('')
        : '<p class="muted-cell">No subjects are mapped to classes yet.</p>';
    }
    freqGrid.hidden = !freqToggle.checked;
    if (freqNote) freqNote.hidden = !freqToggle.checked;
  };
  if (freqToggle) {
    freqToggle.onchange = renderFrequencies;
    renderFrequencies();
  }

  const opts = () => {
    const base = {
      periodsPerDay: +$('tt-periods').value,
      startHour:     +$('tt-start').value,
      periodMinutes: +$('tt-duration').value
    };
    if (freqToggle?.checked) {
      const frequencies = {};
      $all('[data-tt-subject]').forEach(input => {
        frequencies[input.dataset.ttSubject] = Math.max(0, Math.round(Number(input.value) || 0));
      });
      base.frequencies = frequencies;
    }
    return base;
  };

  $('generate-tt-btn').onclick = async () => {
    const classId = $('tt-class').value;
    if (!classId) { toast('Add a class first.', 'error'); return; }
    const all  = Timetable.generateAll(opts());
    const one  = all.schedules.find(s => s.classId === String(classId));
    if (!one) { toast('No subjects are mapped to this class yet.', 'error'); return; }
    $('timetable-output').innerHTML =
      `<div class="panel"><div class="panel-heading">
         <div><p class="eyebrow">Generated timetable · Term ${currentTerm()}</p><h2>${esc(one.name)} · Weekly schedule</h2></div>
         <button class="outline-button" id="tt-download" style="width:auto;margin:0">Download PDF ↓</button>
       </div>${timetableTable(one)}</div>`;
    $('tt-download').onclick = () => saveTimetablePdf([one]);
    toast(`Timetable generated for ${one.name}.`);
  };

  $('generate-tt-all-btn').onclick = async () => {
    const result = Timetable.generateAll(opts());
    if (!result.schedules.length) { toast('No classes to generate for.', 'error'); return; }
    $('timetable-output').innerHTML =
      `<div class="panel"><div class="panel-heading">
         <div><p class="eyebrow">Whole school · Term ${currentTerm()}</p>
         <h2>Timetable for all ${result.schedules.length} classes</h2></div>
         <button class="outline-button" id="tt-download-all" style="width:auto;margin:0">Download PDF ↓</button>
       </div>
       <p class="role-muted" style="margin-top:10px">Generated without booking any teacher into two classes at the same period.</p>
       ${result.schedules.map(s => `<div class="tt-class-block">
            <div class="tt-class-head"><strong>${esc(s.name)}</strong> ${levelTag(s.level)} ${streamTag(s.stream)}<span class="muted-cell" style="margin-left:8px;font-size:12px">📍 ${esc(s.room || '—')}</span></div>
            ${timetableTable(s)}
          </div>`).join('')}
        ${result.absent.length ? `<p class="form-feedback error mt8">No teacher is allocated to any subject for: ${esc(result.absent.join(', '))}</p>` : ''}
        ${Object.keys(result.unstaffed || {}).length ? `<div class="form-feedback error mt8">
             These subjects are in the curriculum but have no teacher allocated, so they were left out of the timetable:
             ${Object.entries(result.unstaffed).map(([c, subs]) => `<br>${esc(c)} — ${esc(subs.join(', '))}`).join('')}
           </div>` : ''}
       </div>`;
    $('tt-download-all').onclick = () => saveTimetablePdf(result.schedules);
    let saved = 0;
    let saveError = null;
    try { saved = await Data.saveTimetable(result.schedules, currentTerm()); }
    catch (err) { console.warn(err); saveError = err; }
    if (saveError) {
      toast(saveError.message || 'The timetable was generated but could not be saved.', 'error');
    } else {
      toast(saved
        ? `Timetable generated for all ${result.schedules.length} classes and saved.`
        : `Timetable generated for all ${result.schedules.length} classes.`);
    }
  };
}

export function _buildScheduleFromSaved(classId, rows) {
  const cl   = Data.cls(classId);
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  const byDay = {};
  rows.forEach(r => {
    const slot = Data.timeSlots().find(s => String(s.id) === String(r.timeSlotId));
    const day  = slot?.dayOfWeek ?? r.day ?? 1;
    const dayName = DAYS[(day - 1)] || `Day ${day}`;
    if (!byDay[dayName]) byDay[dayName] = [];
    byDay[dayName].push({
      period:  slot ? slot.period || byDay[dayName].length + 1 : byDay[dayName].length + 1,
      time:    slot ? `${slot.startTime}–${slot.endTime}` : '',
      subject: Data.subject(r.subjectId)?.name || '—',
      teacher: Data.user(r.teacherId)?.name  || '—',
      free:    false,
      color:   Data.subject(r.subjectId)?.color || 'blue'
    });
  });
  Object.values(byDay).forEach(d => d.sort((a, b) => a.period - b.period));
  const days = DAYS
    .filter(d => byDay[d])
    .map(d => ({ day: d, periods: byDay[d] }));
  return {
    classId, name: cl?.name || '—',
    level: cl?.level, stream: cl?.stream, room: '',
    days: days.length ? days : DAYS.map(d => ({ day: d, periods: [] }))
  };
}

// timetableTable is imported from ./shared.js (above)

export function timetableCsv(schedule) {
  const rows = [['Day', 'Period', 'Time', 'Subject', 'Code', 'Teacher']];
  schedule.days.forEach(d => d.periods.forEach(p => {
    rows.push([d.day, p.period, p.time, p.subject, p.code, p.teacher]);
  }));
  return rows;
}

// ── Admin · Analytics ─────────────────────────────────────────
export async function renderAdminAbsentees() {
  const input = $('admin-absent-date'), body = $('admin-absent-body');
  if (!input || !body) return;
  if (!input.value) input.value = Data.todayDate();
  const date = input.value;
  body.innerHTML = '<tr><td colspan="4" class="muted-cell">Checking attendance…</td></tr>';
  const rows = await Data.absenteesOnDate(date);
  const note = $('admin-absent-note');
  if (Data.isHoliday(date)) {
    note.textContent = 'This date is marked as a public holiday — no attendance is expected.';
  } else {
    note.textContent = `${rows.length} student${rows.length === 1 ? '' : 's'} recorded absent on ${formatDate(date)}.`;
  }
  body.innerHTML = rows.length
    ? rows.map(st => `<tr>
        <td><div class="student"><button type="button" class="student-avatar ${toneClass(st.tone)}" data-student-report="${esc(st.id)}" aria-label="Open report for ${esc(st.name)}" title="Open report for ${esc(st.name)}">${esc(st.initials)}</button>${esc(st.name)}</div></td>
        <td>${esc(st.className)}</td><td>${esc(st.admissionNo)}</td>
        <td><span class="status repeat">Absent</span></td>
      </tr>`).join('')
    : '<tr><td colspan="4" class="muted-cell">No absent students recorded for this day.</td></tr>';
}

export function renderAdminAnalytics() {
  const classSel = $('analytics-class');
  classSel.innerHTML = Data.classes().map(cl => `<option value="${cl.id}">${esc(cl.name)}</option>`).join('');
  const termSel = $('analytics-term');
  const visibleTerms = Data.terms().filter(t => Number(t.term) <= currentTerm()).sort((a, b) => a.term - b.term);
  termSel.innerHTML = visibleTerms.map(t => `<option value="${t.term}">${esc(t.name)}</option>`).join('');
  $('analytics-term').value = currentTerm();

  function draw() {
    const classId = classSel.value, term = +$('analytics-term').value;
    const cl = Data.cls(classId), students = Data.studentsByClass(classId);
    const classAvg = Academic.classAverage(classId, term);
    const allAvgs  = students.map(s => Academic.termAverage(s.id, term));
    const promoted = students.filter(s => Academic.canPromote(s.id, term)).length;

    $('analytics-summary-cards').innerHTML = `
      <article class="stat-card accent-coral"><div class="stat-top"><span class="stat-label">Class</span><span class="stat-icon">C</span></div><strong>${esc(cl?.name || '—')}</strong><div class="stat-trend neutral">${esc(termNameOf(term))}</div></article>
      <article class="stat-card accent-blue"><div class="stat-top"><span class="stat-label">Class average</span><span class="stat-icon">A</span></div><strong>${classAvg}%</strong><div class="stat-trend neutral">${students.length} students</div></article>
      <article class="stat-card accent-green"><div class="stat-top"><span class="stat-label">Promotion rate</span><span class="stat-icon">✓</span></div><strong>${students.length ? Math.round(promoted / students.length * 100) : 0}%</strong><div class="stat-trend up">${promoted}/${students.length}</div></article>
      <article class="stat-card accent-yellow"><div class="stat-top"><span class="stat-label">Top score</span><span class="stat-icon">↑</span></div><strong>${allAvgs.length ? Math.max(...allAvgs) : 0}%</strong><div class="stat-trend neutral">Highest avg</div></article>`;

    $('analytics-table').innerHTML = Academic.classSubjects(classId).map(sub => {
      const a    = Academic.subjectAnalytics(classId, sub.id, term);
      const pass = students.filter(s => (Academic.subjectScore(s.id, sub.id, term) || 0) >= passMark()).length;
      const rate = a.count ? Math.round(pass / a.count * 100) : 0;
      const rc   = rate >= 70 ? 'promoted' : rate >= 50 ? 'review' : 'repeat';
      return `<tr>
        <td><div class="student">${subjectChip(sub)}${esc(sub.name)}</div></td>
        <td>${a.count}</td><td><strong>${a.avg}%</strong></td><td>${a.max}%</td>
        <td>${a.min}%</td><td>${a.stddev}</td>
        <td><span class="status ${rc}">${rate}%</span></td>
      </tr>`;
    }).join('');

    $('analytics-attendance-head').innerHTML = `<tr><th>Student</th>${Array.from({ length: 16 }, (_, i) => `<th>W${i + 1}</th>`).join('')}<th>%</th><th>Rating</th></tr>`;
    $('analytics-attendance').innerHTML = students.map(s => {
      const wks   = Data.studentAttendance(s.id, term);
      const cells = Array.from({ length: 16 }, (_, i) => `<td>${Number(wks[`W${i + 1}`]) || 0}/5</td>`).join('');
      const pct   = parseInt(Academic.attendancePct(s.id, term), 10) || 0;
      const rating = pct >= 90 ? 'Excellent' : pct >= 75 ? 'Good' : pct >= 60 ? 'Fair' : 'At risk';
      const rc     = pct >= 90 ? 'promoted' : pct >= 75 ? 'review' : 'repeat';
      return `<tr>
        <td><div class="student"><button type="button" class="student-avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>${esc(s.name)}</div></td>
        ${cells}<td><strong>${pct}%</strong></td>
        <td><span class="status ${rc}">${rating}</span></td>
      </tr>`;
    }).join('');

    // Monthly attendance — the class's weeks grouped into month blocks.
    const monthRows = students.map(s => Academic.monthlyAttendance(s.id, term));
    const blockCount = monthRows.reduce((max, m) => Math.max(max, m.length), 0);
    const labels = blockCount ? (monthRows.find(m => m.length === blockCount) || []).map(b => b.label) : [];
    $('analytics-attendance-month-head').innerHTML =
      `<tr><th>Student</th>${labels.map(l => `<th>${esc(l)}</th>`).join('')}<th>${esc(termNameOf(term))} %</th></tr>`;
    $('analytics-attendance-month').innerHTML = blockCount
      ? students.map((s, si) => {
          const pct = parseInt(Academic.attendancePct(s.id, term), 10) || 0;
          const cells = labels.map((_, i) => {
            const b = monthRows[si][i];
            if (!b) return '<td class="muted-cell">—</td>';
            const rc = b.pct >= 90 ? 'promoted' : b.pct >= 75 ? 'review' : 'repeat';
            return `<td><span class="status ${rc}">${b.pct}%</span></td>`;
          }).join('');
          return `<tr>
            <td><div class="student"><button type="button" class="student-avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>${esc(s.name)}</div></td>
            ${cells}<td><strong>${pct}%</strong></td>
          </tr>`;
        }).join('')
      : '<tr><td colspan="2" class="muted-cell">No attendance recorded for this term.</td></tr>';

    const mb = Data.session().midtermBreak || {};
    const midtermMax = Data.scoreLimitForField(cl?.level, 'midterm');
    $('midterm-break-label').textContent = (mb.start || mb.end)
      ? `${mb.start ? formatDate(mb.start) : '—'} → ${mb.end ? formatDate(mb.end) : '—'}`
      : 'not set';
    const subs  = Academic.classSubjects(classId);
    const midtermParts = Data.midtermPartsForLevel(cl?.level);
    const mrows = students.map(s => {
      const sc   = Data.studentScores(s.id);
      const cas  = subs.map(sub => { const e = sc[sub.id]?.[term]; return (e && Number.isFinite(e.midterm)) ? e.midterm : ''; });
      const parts = subs.map(sub => {
        const e = sc[sub.id]?.[term];
        return midtermParts.length && e?.parts
          ? midtermParts.map(part => `${part.label} ${e.parts[part.key] ?? 0}`).join(' · ')
          : '';
      });
      const nums = cas.filter(v => v !== '');
      const avg  = nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) / nums.length) : '';
      return { s, cas, parts, avg };
    });
    $('midterm-report-head').innerHTML =
      `<tr><th>Student</th>${subs.map(sub => `<th>${esc(sub.name)}</th>`).join('')}<th>Avg (${midtermMax})</th></tr>`;
    $('midterm-report-body').innerHTML = mrows.map(r => `<tr>
      <td><div class="student"><button type="button" class="student-avatar ${toneClass(r.s.tone)}" data-student-report="${r.s.id}" aria-label="Open report for ${esc(r.s.name)}" title="Open report for ${esc(r.s.name)}">${r.s.initials}</button>${esc(r.s.name)}</div></td>
      ${r.cas.map((c, i) => `<td>${c === '' ? '<span class="muted-cell">—</span>' : c}${r.parts[i] ? `<small class="midterm-parts">${r.parts[i]}</small>` : ''}</td>`).join('')}
      <td><strong>${r.avg === '' ? '—' : `${r.avg} / ${midtermMax}`}</strong></td>
    </tr>`).join('');
    $('midterm-download-btn').onclick = () => {
      const rows = [[`${schoolBrandName()} — ${cl?.name || ''} mid-term report · ${termNameOf(term)}`],
                    ['Student ID', 'Student', ...subs.map(x => x.name), 'Avg (mid-term only)']];
      mrows.forEach(r => rows.push([r.s.id, r.s.name, ...r.cas, r.avg]));
      downloadXlsx(`midterm_${cl?.name.replace(/\s+/g, '_') || 'class'}_term${term}.xlsx`, rows, `Mid-term · ${termNameOf(term)}`, { protected: true, password: `${documentBrand().initials}-REPORTS` });
      toast('Mid-term report downloaded.');
    };
  }
  draw();
  classSel.onchange = draw;
  $('analytics-term').onchange = draw;
}

// ── Admin · Leaderboard ───────────────────────────────────────
// Remember whether the Top 3 cards are grouped by class or by subject
// across re-renders (term changes, leaving and returning to the page).
let top3GroupBySubject = false;

export function renderAdminLeaderboard() {
  const term = currentTerm();
  const topN = 10;
  const allStudents = Data.students()
    .filter(s => s.status !== 'archived')
    .map(s => ({
      ...s,
      avg: Progression.sessionAverage(s.id),
      termAvg: Academic.termAverage(s.id, term),
      className: Data.cls(s.classId)?.name || '—',
      rank: classRank(s.id, term)
    }))
    .filter(s => s.avg !== null);
  allStudents.sort((a, b) => (b.avg || 0) - (a.avg || 0));
  const topOverall = allStudents.slice(0, topN);
  const classes = Data.classes().slice().sort((a, b) => a.name.localeCompare(b.name));

  $('leaderboard-overall').innerHTML = topOverall.length
    ? `<table>
        <thead><tr><th>#</th><th>Student</th><th>Class</th><th>Session Avg</th><th>${esc(termNameOf(term))} Avg</th><th>Class Pos.</th></tr></thead>
        <tbody>` +
        topOverall.map((s, i) => `<tr>
          <td><strong class="leaderboard-rank ${i < 3 ? 'top-' + (i + 1) : ''}">${i + 1}</strong></td>
          <td><div class="student"><button type="button" class="student-avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>${esc(s.name)}</div></td>
          <td>${esc(s.className)}</td>
          <td><span class="score">${Math.round(s.avg)}%</span></td>
          <td><span class="score">${s.termAvg}%</span></td>
          <td class="muted-cell">${s.rank !== null ? ordinal(s.rank) : '—'}</td>
        </tr>`).join('') + `</tbody></table>`
    : '<p class="muted-cell" style="padding:16px">No students with scores yet.</p>';

  const gradeOf = cl => cl.name.match(/^(Grade\s+\d+)/i)?.[1] || cl.level || 'Other classes';
  const grades = [...new Set(classes.map(gradeOf))];
  const gradeToggles = $('leaderboard-grade-toggles');
  const gradeOverallToggles = $('leaderboard-grade-overall-toggles');
  const classToggles = $('leaderboard-class-toggles');
  let selectedGrade = grades[0] || '';
  let selectedOverallGrade = grades[0] || '';
  let selectedClassId = classes.find(cl => gradeOf(cl) === selectedGrade)?.id || '';
  const classLabel = cl => cl.name.replace(new RegExp(`^${gradeOf(cl).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`, 'i'), '').trim() || cl.name;

  const renderClassOptions = () => {
    const gradeClasses = classes.filter(cl => gradeOf(cl) === selectedGrade);
    if (!gradeClasses.some(cl => String(cl.id) === String(selectedClassId))) selectedClassId = gradeClasses[0]?.id || '';
    classToggles.innerHTML = gradeClasses.map(cl => `<button type="button" class="leaderboard-toggle${String(cl.id) === String(selectedClassId) ? ' active' : ''}" aria-pressed="${String(cl.id) === String(selectedClassId)}" data-leaderboard-class="${esc(cl.id)}">${esc(classLabel(cl))}</button>`).join('');
    classToggles.querySelectorAll('[data-leaderboard-class]').forEach(button => button.onclick = () => {
      selectedClassId = button.dataset.leaderboardClass;
      renderClassOptions();
      renderSelectedClass();
    });
  };
  const renderSelectedClass = () => {
    const cl = Data.cls(selectedClassId);
    const ranked = allStudents.filter(student => String(student.classId) === String(cl?.id)).slice(0, topN);
    $('leaderboard-classes').innerHTML = ranked.length
      ? `<table><thead><tr><th>#</th><th>Student</th><th>Session Avg</th><th>${esc(termNameOf(term))} Avg</th></tr></thead><tbody>${ranked.map((s, i) => `
          <tr><td><strong class="leaderboard-rank ${i < 3 ? `top-${i + 1}` : ''}">${i + 1}</strong></td>
          <td><div class="student"><button type="button" class="student-avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>${esc(s.name)}</div></td>
          <td><span class="score">${Math.round(s.avg)}%</span></td><td><span class="score">${s.termAvg}%</span></td></tr>`).join('')}</tbody></table>`
      : '<p class="muted-cell p16">No students with scores in this class yet.</p>';
  };
  const renderSelectedGrade = () => {
    const ranked = allStudents.filter(student => {
      const cl = Data.cls(student.classId);
      return cl && gradeOf(cl) === selectedOverallGrade;
    }).slice(0, topN);
    $('leaderboard-grade-title').textContent = 'Top 10 · ' + selectedOverallGrade;
    $('leaderboard-by-grade').innerHTML = ranked.length
      ? '<table><thead><tr><th>#</th><th>Student</th><th>Class</th><th>Session Avg</th><th>' + esc(termNameOf(term)) + ' Avg</th></tr></thead><tbody>' + ranked.map((s, i) =>
          '<tr><td><strong class="leaderboard-rank ' + (i < 3 ? 'top-' + (i + 1) : '') + '">' + (i + 1) + '</strong></td>' +
          '<td><div class="student"><button type="button" class="student-avatar ' + toneClass(s.tone) + '" data-student-report="' + s.id + '" aria-label="Open report for ' + esc(s.name) + '" title="Open report for ' + esc(s.name) + '">' + s.initials + '</button>' + esc(s.name) + '</div></td>' +
          '<td>' + esc(s.className) + '</td><td><span class="score">' + Math.round(s.avg) + '%</span></td>' +
          '<td><span class="score">' + s.termAvg + '%</span></td></tr>'
        ).join('') + '</tbody></table>'
      : '<p class="muted-cell p16">No students with scores in this grade yet.</p>';
  };
  gradeToggles.innerHTML = grades.map(grade => `<button type="button" class="leaderboard-toggle${grade === selectedGrade ? ' active' : ''}" aria-pressed="${grade === selectedGrade}" data-leaderboard-grade="${esc(grade)}">${esc(grade)}</button>`).join('');
  gradeToggles.querySelectorAll('[data-leaderboard-grade]').forEach(button => button.onclick = () => {
    selectedGrade = button.dataset.leaderboardGrade;
    gradeToggles.querySelectorAll('[data-leaderboard-grade]').forEach(item => {
      const active = item === button;
      item.classList.toggle('active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    renderClassOptions();
    renderSelectedClass();
  });
  gradeOverallToggles.innerHTML = grades.map(grade => '<button type="button" class="leaderboard-toggle' + (grade === selectedOverallGrade ? ' active' : '') + '" aria-pressed="' + (grade === selectedOverallGrade) + '" data-leaderboard-overall-grade="' + esc(grade) + '">' + esc(grade) + '</button>').join('');
  gradeOverallToggles.querySelectorAll('[data-leaderboard-overall-grade]').forEach(button => button.onclick = () => {
    selectedOverallGrade = button.dataset.leaderboardOverallGrade;
    gradeOverallToggles.querySelectorAll('[data-leaderboard-overall-grade]').forEach(item => {
      const active = item === button;
      item.classList.toggle('active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    renderSelectedGrade();
  });
  renderClassOptions();
  renderSelectedClass();
  renderSelectedGrade();
  $all('#leaderboard-mode button').forEach(button => {
    button.onclick = () => {
      const mode = button.dataset.mode;
      $('leaderboard-overall-panel').hidden = mode !== 'school';
      $('leaderboard-grade-panel').hidden = mode !== 'grade';
      $('leaderboard-class-panel').hidden = mode !== 'class';
      $all('#leaderboard-mode button').forEach(item => item.classList.toggle('active', item === button));
    };
  });

  const rankFor = (students, subject) => students.map(student => ({
    student,
    score: Academic.subjectScore(student.id, subject.id, term)
  })).filter(row => row.score !== null && row.score !== undefined)
    .sort((a, b) => b.score - a.score || a.student.name.localeCompare(b.student.name))
    .slice(0, 3);

  const top3Card = (label, ranked) => !ranked.length ? '' : `<article class="panel">
    <div class="panel-heading"><h3>${esc(label)}</h3><span class="read-only-badge">Top ${ranked.length}</span></div>
    <div class="table-wrap mt16"><table>
      <thead><tr><th>#</th><th>Student</th><th>${esc(termNameOf(term))}</th></tr></thead>
      <tbody>${ranked.map((row, i) => `<tr>
        <td><strong class="leaderboard-rank ${i < 3 ? 'top-' + (i + 1) : ''}">${i + 1}</strong></td>
        <td><div class="student"><button type="button" class="student-avatar ${toneClass(row.student.tone)}" data-student-report="${row.student.id}" aria-label="Open report for ${esc(row.student.name)}" title="Open report for ${esc(row.student.name)}">${row.student.initials}</button>${esc(row.student.name)}</div></td>
        <td><span class="score">${row.score}%</span></td>
      </tr>`).join('')}</tbody>
    </table></div>
  </article>`;

  const top3Group = (title, cards) => cards
    ? `<section><h3 class="mb8">${esc(title)}</h3><div style="display:grid;gap:12px">${cards}</div></section>`
    : '';

  const renderTop3 = () => {
    const groups = top3GroupBySubject
      ? (() => {
          const bySubject = new Map();
          classes.forEach(cl => {
            const classStudents = Data.studentsByClass(cl.id).filter(s => s.status !== 'archived');
            Data.subjectsForClass(cl.id).forEach(subject => {
              const ranked = rankFor(classStudents, subject);
              if (!ranked.length) return;
              if (!bySubject.has(subject.id)) bySubject.set(subject.id, { name: subject.name, cards: [] });
              bySubject.get(subject.id).cards.push(top3Card(cl.name, ranked));
            });
          });
          return [...bySubject.values()]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map(group => top3Group(group.name, group.cards.join('')));
        })()
      : classes.map(cl => {
          const classStudents = Data.studentsByClass(cl.id).filter(s => s.status !== 'archived');
          const cards = Data.subjectsForClass(cl.id)
            .map(subject => top3Card(subject.name, rankFor(classStudents, subject)))
            .join('');
          return top3Group(cl.name, cards);
        });

    $('leaderboard-subjects').innerHTML = groups.filter(Boolean).join('')
      || '<p class="muted-cell">No subject scores recorded for this term.</p>';

    const label = $('leaderboard-top3-label');
    if (label) label.textContent = top3GroupBySubject
      ? 'Top 3 by Class and Subject'
      : 'Top 3 by Subject and Class';
    const toggle = $('leaderboard-top3-toggle');
    if (toggle) toggle.setAttribute('aria-pressed', String(top3GroupBySubject));
    const subcopy = $('leaderboard-top3-subcopy');
    if (subcopy) subcopy.textContent = top3GroupBySubject
      ? 'Highest current-term scores in each subject and class'
      : 'Highest current-term scores in each class and subject';
  };

  const top3Toggle = $('leaderboard-top3-toggle');
  if (top3Toggle) top3Toggle.onclick = () => { top3GroupBySubject = !top3GroupBySubject; renderTop3(); };
  renderTop3();
}

// ── Admin · Setup ─────────────────────────────────────────────
export function renderAdminSetup() {
  const currentUser = getCurrentUser();
  const sess = Data.session();
  $('setup-session-name').value = sess.name;
  $('setup-term').value = sess.currentTerm;
  $('setup-break-start').value = sess.midtermBreak?.start || '';
  $('setup-break-end').value   = sess.midtermBreak?.end   || '';
  updateUploadLabels(sess);
  renderSetupEventsList();

  $('toggle-test-upload').onclick = () => {
    const s = Data.session();
    s.uploadOpen.test = !s.uploadOpen.test;
    Data.saveSession(s);
    updateUploadLabels(s);
  };
  $('toggle-midterm-upload').onclick = () => {
    const s = Data.session();
    s.uploadOpen.midterm = !s.uploadOpen.midterm;
    Data.saveSession(s);
    updateUploadLabels(s);
  };
  $('toggle-exam-upload').onclick = async () => {
    const s = Data.session();
    if (!s.uploadOpen.exam && await vpGate('open_exam_portal', { session_id: s._id })) return;
    s.uploadOpen.exam = !s.uploadOpen.exam;
    Data.saveSession(s);
    updateUploadLabels(s);
  };

  // ── Score publish toggles (midterm and CA) ───────────────
  updatePublishLabels();

  $('toggle-midterm-publish').onclick = async () => {
    const term = Data.currentTerm();
    const current = Progression.midtermPublished(term);
    await Progression.setMidtermPublished(term, !current, currentUser.id);
    updatePublishLabels();
    toast(!current ? `Mid-term scores published for Term ${term}.` : `Mid-term scores unpublished for Term ${term}.`);
  };

  $('toggle-ca-publish').onclick = async () => {
    const term = Data.currentTerm();
    const current = Progression.caPublished(term);
    await Progression.setCaPublished(term, !current, currentUser.id);
    updatePublishLabels();
    toast(!current ? `CA scores published for Term ${term}.` : `CA scores unpublished for Term ${term}.`);
  };
  $('save-session-btn').onclick = async () => {
    const s = Data.session();
    const newTerm = +$('setup-term').value;
    if (newTerm !== s.currentTerm && await vpGate('change_term', { term_id: s.terms[newTerm - 1]?._id ?? null, term: newTerm })) return;
    s.name = $('setup-session-name').value.trim() || s.name;
    s.currentTerm = newTerm;
    s.midtermBreak = {
      start: $('setup-break-start').value || s.midtermBreak?.start || null,
      end:   $('setup-break-end').value   || s.midtermBreak?.end   || null
    };
    Data.saveSession(s);
    $('sidebar-session').textContent = `${s.name} · Term ${s.currentTerm}`;
    const termBadge = $('admin-term-badge');
    if (termBadge) termBadge.innerHTML = `<span class="live-dot"></span>Term ${s.currentTerm} · Active`;
    toast('Session settings saved.');
  };

  $('add-event-btn').onclick = async () => {
    const title = $('ev-title').value.trim(), date = $('ev-date').value;
    if (!title || !date) { toast('Title and date are required.', 'error'); return; }
    await Data.addEvent({ title, date, type: $('ev-type').value, note: $('ev-note').value.trim() });
    $('ev-title').value = ''; $('ev-date').value = ''; $('ev-note').value = '';
    renderSetupEventsList();
    toast('Event added.');
  };

  const gate = Data.promotionsGate();
  const ssBtn = $('start-session-btn'), ssNote = $('start-session-note');
  if (gate.open) {
    ssNote.textContent = `Close ${sess.name} and open ${Data.nextSessionLabel()}. Final promotion records are written for all active students, then a fresh session with three empty terms starts. This cannot be undone.`;
    ssBtn.disabled = false;
    ssBtn.onclick = () => askSensitiveConfirm('Start the next academic session',
      `Close ${sess.name} (Term ${gate.term} results are published) and open ${Data.nextSessionLabel()}. Promotion records for every active student are written, the session is marked closed, and a new session with three empty terms begins. This cannot be undone.`,
      runStartNewSession);
  } else {
    ssNote.textContent = gate.reason;
  }

  $('term-dates-list').innerHTML = sess.terms.map(t =>
    `<div class="term-date-row" data-term="${t.term}">
      <div class="term-date-head">
        <strong>${esc(t.name)}${t.term === sess.currentTerm ? ' · current' : ''}</strong>
        ${t.term === sess.currentTerm ? '' : `<button class="text-button" data-term-activate="${t.term}">Set current</button>`}
      </div>
      <div class="form-row tight mt8">
        <input type="date" data-term-start value="${t.start || ''}" aria-label="${esc(t.name)} start">
        <input type="date" data-term-end value="${t.end || ''}" aria-label="${esc(t.name)} end">
        <button class="outline-button" data-term-save="${t.term}" style="width:auto;margin:0">Save dates</button>
      </div>
    </div>`).join('');

  $all('[data-term-save]').forEach(btn => btn.onclick = async () => {
    const row = btn.closest('.term-date-row');
    const termNum = +btn.dataset.termSave;
    const saved = await Data.saveTermDates(termNum, row.querySelector('[data-term-start]').value, row.querySelector('[data-term-end]').value);
    toast(saved === false ? 'Set a Monday start date to build the 16-week attendance calendar.' : `${termNameOf(termNum)} dates saved.`, saved === false ? 'error' : 'success');
  });
  $all('[data-term-activate]').forEach(btn => btn.onclick = async () => {
    const termNum = +btn.dataset.termActivate;
    await Data.setCurrentTerm(termNum);
    $('sidebar-session').textContent = `${Data.session().name} · Term ${termNum}`;
    const termBadge = $('admin-term-badge');
    if (termBadge) termBadge.innerHTML = `<span class="live-dot"></span>Term ${termNum} · Active`;
    toast(`Active term set to ${termNameOf(termNum)}.`);
    renderAdminSetup();
  });

  renderSessionsList();
  renderFeeSetup();
  bindLogoUpload();
}

function bindLogoUpload() {
  const school = Data.activeSchool();
  if (!school) return;

  const frame = $('logo-frame');
  const uploadBox = $('logo-upload-box');
  const fileInput = $('logo-file-input');
  const preview = $('logo-preview');
  const previewImg = $('logo-img');
  const feedback = $('logo-feedback');
  const changeBtn = $('logo-change-btn');
  const removeBtn = $('logo-remove-btn');
  let demoLogoUrl = null;

  const showState = state => {
    uploadBox.hidden = state !== 'upload';
    preview.hidden = state !== 'preview';
    if (frame) frame.dataset.state = state;
  };
  const setFeedback = (message, tone = '') => {
    feedback.textContent = message || '';
    feedback.className = tone ? `form-feedback ${tone}` : 'form-feedback';
  };

  // Show preview if logo already exists. Both states are absolutely positioned
  // inside .logo-frame, so swapping them never changes the panel height.
  if (school.logoUrl) {
    previewImg.src = school.logoUrl;
    showState('preview');
  } else {
    showState('upload');
  }

  uploadBox?.addEventListener('click', () => fileInput.click());

  const handleFile = async file => {
    if (!file) return;
    setFeedback('');
    if (file.type !== 'image/png') {
      setFeedback('PNG format only.', 'error');
      fileInput.value = '';
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setFeedback('Max 15MB.', 'error');
      fileInput.value = '';
      return;
    }

    frame?.classList.add('is-uploading');
    setFeedback('Uploading…');
    try {
      if (Data.isDemoMode()) {
        // Local demo: preview in this browser only, never call the API.
        if (demoLogoUrl) URL.revokeObjectURL(demoLogoUrl);
        demoLogoUrl = URL.createObjectURL(file);
        previewImg.src = demoLogoUrl;
        school.logoUrl = demoLogoUrl;
        applyTenantBranding();
        setFeedback('Demo logo preview only — not saved to the school database.', 'success');
      } else {
        const formData = new FormData();
        formData.append('logo', file);
        const token = await Data.getAccessToken();
        const base = String(import.meta.env.VITE_CAMPUS_API_URL || 'https://erlhyrswcqpqpqzbgmgb.supabase.co/functions/v1/campus-api').replace(/\/$/, '');
        const res = await fetch(`${base}/api/school/upload-logo`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-School-ID': String(Data.activeSchool()?.id || '')
          },
          body: formData
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || 'Upload failed.');
        previewImg.src = json.logo_url;
        const active = Data.activeSchool();
        if (active) active.logoUrl = json.logo_url;
        applyTenantBranding();
        setFeedback('Logo uploaded.', 'success');
      }
      showState('preview');
    } catch (err) {
      setFeedback(err.message || 'Upload failed.', 'error');
    } finally {
      frame?.classList.remove('is-uploading');
      fileInput.value = '';
    }
  };

  fileInput?.addEventListener('change', e => handleFile(e.target.files?.[0]));

  // Drag and drop uses the same validation and upload path.
  frame?.addEventListener('dragover', event => {
    event.preventDefault();
    frame.classList.add('is-dragging');
  });
  frame?.addEventListener('dragleave', () => frame.classList.remove('is-dragging'));
  frame?.addEventListener('drop', event => {
    event.preventDefault();
    frame.classList.remove('is-dragging');
    if (preview.hidden) handleFile(event.dataTransfer?.files?.[0]);
  });

  changeBtn?.addEventListener('click', () => {
    showState('upload');
    fileInput.value = '';
    setFeedback('');
  });

  removeBtn?.addEventListener('click', () => {
    if (Data.isDemoMode()) {
      if (demoLogoUrl) URL.revokeObjectURL(demoLogoUrl);
      demoLogoUrl = null;
      school.logoUrl = null;
      previewImg.removeAttribute('src');
      applyTenantBranding();
      showState('upload');
      setFeedback('Demo logo removed in this browser only.', 'success');
      return;
    }
    setFeedback('Ask your school owner to remove the logo.', 'warn');
  });
}

function renderFeeSetup() {
  const list = $('fee-items-list');
  if (!list) return;
  const classes = Data.classes();
  const currency = value => `₦${Number(value || 0).toLocaleString('en-NG')}`;
  const saveFeeItems = async items => {
    const ok = await Data.saveConfiguration({ ...Data.configuration(), feeItems: items });
    const feedback = $('fee-setup-feedback');
    feedback.className = `score-save-feedback ${ok ? 'success' : 'error'}`;
    feedback.textContent = ok ? 'Fee setup saved.' : 'Could not save fee setup. Your previous settings are unchanged.';
    return ok;
  };
  const draw = () => {
    const items = Data.feeItems();
    list.innerHTML = items.length ? items.map(item => `
      <article class="fee-item-row" data-fee-id="${esc(item.id)}">
        <div class="fee-edit-fields"><label>Fee name<input data-fee-name maxlength="80" value="${esc(item.name)}" aria-label="Fee name"></label><label>Term<select data-fee-term aria-label="Fee term">${[1, 2, 3].map(term => `<option value="${term}" ${Number(item.term) === term ? 'selected' : ''}>Term ${term}</option>`).join('')}</select></label><label>Standard amount<input data-fee-amount type="number" min="0" step="100" value="${Number(item.amount || 0)}" aria-label="Standard fee amount in naira"></label></div>
        <details class="fee-class-rates"><summary>Class amounts <span>${classes.length} classes</span></summary>
          <div class="fee-class-grid">${classes.map(cl => `<label><span>${esc(cl.name)}</span><span class="fee-class-input"><small>₦</small><input type="number" min="0" step="100" data-class-rate="${esc(cl.id)}" value="${item.classAmounts?.[cl.id] ?? ''}" placeholder="${Number(item.amount || 0)}" aria-label="${esc(item.name)} amount for ${esc(cl.name)}"></span></label>`).join('') || '<p class="muted-cell">Add classes to set class-specific amounts.</p>'}</div>
          <div class="fee-item-actions"><button type="button" class="outline-button" data-save-fee style="width:auto;margin:0">Save fee</button><button type="button" class="text-button" data-delete-fee>Remove fee</button></div>
        </details>
      </article>`).join('') : '<p class="muted-cell">No fees set up yet. Add the first term fee above.</p>';
    list.querySelectorAll('[data-save-fee]').forEach(button => button.onclick = async () => {
      const row = button.closest('[data-fee-id]');
      const amounts = Object.fromEntries([...row.querySelectorAll('[data-class-rate]')].filter(input => input.value !== '').map(input => [input.dataset.classRate, Number(input.value)]));
      const name = row.querySelector('[data-fee-name]').value.trim();
      const amount = Number(row.querySelector('[data-fee-amount]').value);
      if (!name || !Number.isFinite(amount) || amount < 0 || Object.values(amounts).some(value => !Number.isFinite(value) || value < 0)) { toast('Enter a fee name and amounts of zero or more.', 'error'); return; }
      const current = Data.feeItems();
      const updated = current.map(item => item.id === row.dataset.feeId ? { ...item, name, amount, term: Number(row.querySelector('[data-fee-term]').value), classAmounts: amounts } : item);
      if (await saveFeeItems(updated)) draw();
    });
    list.querySelectorAll('[data-delete-fee]').forEach(button => button.onclick = async () => {
      const id = button.closest('[data-fee-id]').dataset.feeId;
      if (await saveFeeItems(Data.feeItems().filter(item => item.id !== id))) draw();
    });
  };
  draw();
  const form = $('fee-item-form');
  if (form && !form.dataset.bound) {
    form.dataset.bound = '1';
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const name = $('fee-name').value.trim(), amount = Number($('fee-amount').value), term = Number($('fee-term').value);
      if (!name || !Number.isFinite(amount) || amount < 0) { toast('Enter a fee name and a valid amount.', 'error'); return; }
      const items = [...Data.feeItems(), { id: `fee-${Date.now()}`, name, amount, term, classAmounts: {} }];
      if (await saveFeeItems(items)) { form.reset(); draw(); }
    });
  }

  const bandsRoot = $('grading-bands-list');
  if (!bandsRoot) return;
  const bands = Data.gradingScale();
  bandsRoot.innerHTML = bands.map((band, index) => `<div class="grading-band-row"><label><span>Grade label</span><input type="text" maxlength="8" data-grade-name="${index}" value="${esc(band.label)}" aria-label="Grade label"></label><label><span>Minimum score</span><div class="fee-class-input"><input type="number" min="0" max="100" step="1" data-grade-min="${index}" value="${Number(band.min)}" aria-label="Minimum score for grade ${esc(band.label)}"><small>/ 100</small></div></label></div>`).join('');
  const saveButton = $('save-grading-scale-btn');
  saveButton.onclick = async () => {
    const labels = [...bandsRoot.querySelectorAll('[data-grade-name]')];
    const thresholdsInput = [...bandsRoot.querySelectorAll('[data-grade-min]')];
    const updated = labels.map((input, index) => ({ label: input.value.trim(), min: Number(thresholdsInput[index].value) }));
    const thresholds = updated.map(band => band.min);
    const gradeLabels = updated.map(band => band.label.toLocaleLowerCase());
    const valid = updated.every(band => band.label && Number.isInteger(band.min) && band.min >= 0 && band.min <= 100) &&
      new Set(gradeLabels).size === gradeLabels.length && new Set(thresholds).size === thresholds.length && updated.some(band => band.min === 0);
    const feedback = $('grading-setup-feedback');
    if (!valid) { feedback.className = 'score-save-feedback error'; feedback.textContent = 'Use unique grade labels and whole-number thresholds from 0 to 100, including a grade that starts at 0.'; return; }
    saveButton.disabled = true;
    const ok = await Data.saveConfiguration({ ...Data.configuration(), gradingScale: updated });
    saveButton.disabled = false;
    feedback.className = `score-save-feedback ${ok ? 'success' : 'error'}`;
    feedback.textContent = ok ? 'Grade bands saved. Score entry and reports now use these thresholds.' : 'Could not save grade bands. Your previous settings are unchanged.';
  };
}

function renderSessionsList() {
  const el = $('sessions-list'); if (!el) return;
  const sessions = Data.sessions();
  el.innerHTML = sessions.length ? sessions.map(s => `
    <div class="session-row">
      <div>
        <strong>${esc(s.name)}</strong>
        <small>${s.isCurrent ? 'Active session' : s.isClosed ? 'Closed' : 'Not active'}</small>
      </div>
      <div class="table-actions">
        ${s.isCurrent ? '<span class="read-only-badge">Current</span>'
          : `<button class="text-button" data-session-activate="${s.id}">Activate</button>`}
        ${s.isClosed
          ? `<button class="text-button" data-session-reopen="${s.id}">Reopen</button>`
          : (!s.isCurrent ? `<button class="text-button" data-session-close="${s.id}">Close</button>` : '')}
      </div>
    </div>`).join('') : '<p class="muted-cell">No sessions recorded yet.</p>';

  const cu = getCurrentUser();
  $all('[data-session-activate]').forEach(b => b.onclick = async () => {
    await Data.activateSession(b.dataset.sessionActivate);
    toast('Session activated.');
    renderAdminSetup();
    if (window.renderSessionScopedViews) window.renderSessionScopedViews();
  });
  $all('[data-session-close]').forEach(b => b.onclick = async () => {
    await Data.closeSession(b.dataset.sessionClose, cu?.id);
    toast('Session closed.');
    renderSessionsList();
  });
  $all('[data-session-reopen]').forEach(b => b.onclick = async () => {
    await Data.reopenSession(b.dataset.sessionReopen);
    toast('Session reopened.');
    renderSessionsList();
  });

  const createBtn = $('create-session-btn');
  if (createBtn) createBtn.onclick = async () => {
    const name = $('new-session-name').value.trim();
    if (!name) { toast('Enter a session name first.', 'error'); return; }
    await Data.createSession(name, cu?.id);
    $('new-session-name').value = '';
    toast(`Session ${name} created.`);
    renderSessionsList();
  };
}

export function updateUploadLabels(sess) {
  // DOM writes removed — Alpine x-text and :class own the label elements.
  // Sync Alpine component state only.
  const setupForm = $('session-setup-form');
  if (setupForm && window.Alpine) {
    const data = Alpine.$data(setupForm);
    if (data) {
      data.midtermOpen = !!sess.uploadOpen.midterm;
      data.testOpen = !!sess.uploadOpen.test;
      data.examOpen = !!sess.uploadOpen.exam;
    }
  }
}

export function updatePublishLabels() {
  const term = Data.currentTerm();
  const midEl = $('publish-midterm-label');
  const caEl  = $('publish-ca-label');
  if (!midEl || !caEl) return;
  const midPub = Progression.midtermPublished(term);
  const caPub  = Progression.caPublished(term);
  midEl.textContent = midPub ? 'Published' : 'Unpublished';
  midEl.className   = midPub ? 'open-label' : 'closed-label';
  caEl.textContent  = caPub  ? 'Published' : 'Unpublished';
  caEl.className    = caPub  ? 'open-label' : 'closed-label';
}

export function renderSetupEventsList() {
  const el = $('events-list-mini'); if (!el) return;
  el.innerHTML = Data.events().map(ev => `
    <div class="event-mini-row">
      <span class="event-dot event-${esc(ev.type)}"></span>
      <div>
        <strong>${esc(ev.title)}</strong>
        <small>${formatDate(ev.date)} · ${esc(ev.type === 'holiday' ? 'Public holiday' : ev.type)}${ev.note ? ` · ${esc(ev.note)}` : ''}</small>
      </div>
      <button type="button" class="event-delete" data-event-delete="${esc(ev.id)}" aria-label="Delete ${esc(ev.title)}">✕</button>
    </div>`).join('') || '<p class="muted-cell">No events yet.</p>';
  el.querySelectorAll('[data-event-delete]').forEach(btn => btn.addEventListener('click', async () => {
    const ok = await Data.deleteEvent(btn.dataset.eventDelete);
    renderSetupEventsList();
    toast(ok ? 'Event removed.' : 'The event could not be removed from the server.', ok ? 'success' : 'error');
  }));
}

export function renderDayStructureBreaks(breaks) {
  $('dstr-breaks-editor').innerHTML = (breaks || []).length ? breaks.map((b, i) => `
    <div class="form-row tight mt8">
      <span class="role-muted" style="align-self:center">Break ${i + 1}</span>
      <input type="number" min="1" max="9" style="width:70px" data-break="after" value="${Number(b.after) || 3}" aria-label="After period">
      <input type="number" style="width:80px" data-break="minutes" value="${Number(b.minutes) || 15}" aria-label="Minutes">
      <input data-break="label" value="${esc(b.label || 'Break')}" style="flex:1" aria-label="Label">
      <button class="outline-button" data-break-remove style="width:auto;margin:0">✕</button>
    </div>`).join('') : '<p class="muted-cell">No breaks — add some by hand or restore the defaults.</p>';
  $all('[data-break-remove]').forEach(btn => btn.addEventListener('click', () => {
    const row = btn.closest('.form-row'); if (row) row.remove();
  }));
}

function readDayStructureBreaks() {
  return [...$all('#dstr-breaks-editor .form-row')].map(row => ({
    after:   Number(row.querySelector('[data-break="after"]')?.value)  || 3,
    minutes: Number(row.querySelector('[data-break="minutes"]')?.value) || 15,
    label:   row.querySelector('[data-break="label"]')?.value.trim() || 'Break'
  }));
}

export function initDayStructureForm() {
  const s = Data.ttSettings() || Timetable.DAY_DEFAULTS;
  $('dstr-periods').value = s.periods;
  $('dstr-start').value   = s.start;
  $('dstr-minutes').value = s.periodMinutes || s.minutes;
  $('dstr-reset-breaks').checked = false;
  renderDayStructureBreaks(s.breaks);
}

export function bindDayStructureForm() {
  $('dstr-reset-breaks').addEventListener('change', () => {
    renderDayStructureBreaks($('dstr-reset-breaks').checked ? Timetable.DAY_DEFAULTS.breaks : (Data.ttSettings()?.breaks || []));
  });
  $('save-day-structure-btn').addEventListener('click', async () => {
    const currentUser = getCurrentUser();
    const f = $('dstr-feedback');
    const periods = +$('dstr-periods').value, minutes = +$('dstr-minutes').value;
    const start = ($('dstr-start').value || '08:00').trim();
    if (!periods || periods < 4 || periods > 9) { f.textContent = 'Periods per day must be between 4 and 9.'; f.hidden = false; return; }
    if (!minutes || minutes < 20 || minutes > 90) { f.textContent = 'Period length must be between 20 and 90 minutes.'; f.hidden = false; return; }
    const breaks = $('dstr-reset-breaks').checked
      ? Timetable.DAY_DEFAULTS.breaks
      : readDayStructureBreaks();
    await Data.saveTimetableSettings({ periods, start, minutes, breaks }, currentUser.id);
    f.hidden = true;
    initDayStructureForm();
    toast('Day structure saved. Regenerate the timetable on the Timetable page.');
  });
}

// askSensitiveConfirm is imported from ./shared.js (above)

export function prDecisionRows() {
  const sessionId = Data.session()._id;
  const promotions = Data.promotions();
  return Data.students()
    .filter(s => s.status === 'active')
    .map(s => {
      const prior = promotions.find(p =>
        String(p.sessionId) === String(sessionId) && String(p.studentId) === String(s.id));
      const d = prior
        ? { outcome: prior.outcome, reason: 'committed', check: { avg: prior.avg, english: prior.en, maths: prior.ma }, override: false }
        : Progression.decision(s.id);
      const fromClassId = prior?.fromClassId || s.classId;
      const cls = Data.cls(fromClassId);
      const next = prior?.toClassId
        ? Data.classNameOf(prior.toClassId)
        : d.outcome === 'pooled'
          ? Progression.poolClassName()
          : d.outcome === 'promoted'
            ? (Progression.classAfter(fromClassId) ? Data.classNameOf(Progression.classAfter(fromClassId)) : '—')
          : d.outcome === 'graduated'
            ? '— (graduates)'
          : d.outcome === 'repeat'
            ? `Repeats ${cls?.name || 'year'}`
          : '—';
      return { id: s.id, name: s.name, classId: fromClassId, className: cls?.name || '—', decision: d, next };
    });
}

export function renderProgressionDecisions() {
  const currentUser = getCurrentUser();
  const gate = Data.promotionsGate();
  if (!gate.open) {
    set_prRows([]);
    $('pr-summary-badge').textContent = '—';
    $('pr-note').textContent = gate.reason;
    $('pr-decisions-table').innerHTML =
      `<tr><td colspan="7" class="muted-cell">${esc(termNameOf(gate.term))} results have to be published before any student is marked promoted. Publish them above to close the session and unlock the decisions.</td></tr>`;
    return;
  }
  const rows = prDecisionRows();
  set_prRows(rows);
  const counts = {};
  rows.forEach(r => { counts[r.decision.outcome] = (counts[r.decision.outcome] || 0) + 1; });
  $('pr-summary-badge').textContent = rows.length
    ? `${rows.length} students · ${counts.promoted || 0} promote · ${counts.pooled || 0} to pool · ${counts.graduated || 0} graduate · ${counts.repeat || 0} repeat`
    : 'No active students';
  $('pr-note').textContent = rows.length
    ? 'Preview only. Commit writes the promotion records and moves pooled students into the Grade 10 placement pool (a holding container, not a teaching class) until they are placed in Science, Arts, or Commercial.'
    : 'Nothing to evaluate yet — add students and enter scores first.';
  $('pr-decisions-table').innerHTML = rows.map(r => {
    const d = r.decision, ch = d.check || {};
    const chip = d.outcome === 'promoted' ? '<span class="status promoted">Promote</span>'
      : d.outcome === 'pooled' ? '<span class="status review">Pool</span>'
      : d.outcome === 'graduated' ? '<span class="status promoted">Graduate</span>'
      : '<span class="status repeat">Repeat</span>';
    const hint = d.outcome === 'repeat' && d.reason === 'no_marks' ? '<small class="muted-cell"> no marks</small>' : '';
    const override = Progression.overrideOf(r.id);
    const overrideTag = override
      ? `<small class="muted-cell">admin → ${override.decision}</small>`
      : '';
    return `<tr>
      <td><strong>${esc(r.name)}</strong></td>
      <td>${esc(r.className)}</td>
      <td>${ch.english ?? '—'}</td>
      <td>${ch.maths ?? '—'}</td>
      <td>${ch.avg ?? '—'}</td>
      <td>${chip}${hint}${overrideTag}</td>
      <td>${esc(r.next)}</td>
      <td class="role-row-actions" style="white-space:nowrap">
        ${override
          ? `<button class="btn-sm-outline" data-clear-override="${r.id}" title="Revert to the rule">↩ Clear</button>`
          : `<button class="btn-sm-save" data-override="${r.id}" ${d.outcome === 'repeat' || d.outcome === 'promoted' ? '' : 'disabled'} title="Manually promote a student below the line">Manual</button>`}
        <button class="btn-sm-outline" data-passport="${r.id}" title="Print the Student Achievement Passport">Passport</button>
      </td>
    </tr>`;
  }).join('');
  $all('#pr-decisions-table [data-override]').forEach(btn => btn.addEventListener('click', () => {
    const row = _prRows.find(x => x.id === btn.dataset.override); if (!row) return;
    askSensitiveConfirm('Manually promote this student?',
      `${row.name} fell below the 50-mark line, but as Administrator you can still promote them. The manual decision overrides the automatic rule for this session. Confirm with your password.`,
      () => runSetOverride(row.id, 'promoted', 'Manual promotion by admin'));
  }));
  $all('#pr-decisions-table [data-clear-override]').forEach(btn => btn.addEventListener('click', () => {
    const row = _prRows.find(x => x.id === btn.dataset.clearOverride); if (!row) return;
    askSensitiveConfirm('Revert to the automatic rule?',
      `${row.name}'s manual decision will be removed and the ${passMark()}-mark rule will apply again for this session.`,
      () => runClearOverride(row.id));
  }));
  $all('#pr-decisions-table [data-passport]').forEach(btn => btn.addEventListener('click', () => {
    renderPassport(btn.dataset.passport);
  }));
}

export async function runSetOverride(studentId, decision, reason) {
  const currentUser = getCurrentUser();
  await Progression.setOverride(studentId, decision, reason, currentUser.id);
  renderProgressionDecisions();
  toast('Manual decision recorded — the override wins for this session.');
}

export async function runClearOverride(studentId) {
  await Progression.clearOverride(studentId);
  renderProgressionDecisions();
  toast('Override removed.');
}

export async function runProgressionCommit() {
  const currentUser = getCurrentUser();
  const gate = Data.promotionsGate();
  if (!gate.open) { toast(gate.reason, 'error'); return; }
  if (!_prRows.length) renderProgressionDecisions();
  const rows = _prRows;
  const poolId = Progression.poolClass()?.id || null;
  const sessionId = Data.session()._id;
  for (const r of rows) {
    const d = r.decision, ch = d.check || {};
    // A committed session is immutable on a rerun: reuse the recorded decision
    // instead of recomputing it from the student's class after they have moved.
    const prior = Data.promotions().find(p =>
      String(p.sessionId) === String(sessionId) && String(p.studentId) === String(r.id));
    const fromClassId = prior?.fromClassId || r.classId;
    const outcome     = prior?.outcome || d.outcome;
    const toClassId   = prior?.toClassId ||
      (outcome === 'pooled' ? poolId : outcome === 'promoted' ? Progression.classAfter(fromClassId) : null);
    await Progression.snapshotPromotions([{
      studentId: r.id, fromClassId, toClassId, outcome,
      avg: prior?.avg ?? ch.avg ?? null,
      en:  prior?.en  ?? ch.english ?? null,
      ma:  prior?.ma  ?? ch.maths ?? null
    }]);
    const currentClassId = Data.student(r.id)?.classId;
    if (outcome === 'pooled' && toClassId && String(currentClassId) !== String(toClassId)) {
      await Progression.assignClass(r.id, toClassId, { reason: 'pool_placement', note: 'End-of-session promotion', userId: currentUser.id });
    } else if (outcome === 'promoted' && toClassId && String(currentClassId) !== String(toClassId)) {
      await Progression.assignClass(r.id, toClassId, { reason: 'promotion', note: 'Met the promotion rule', userId: currentUser.id });
    }
  }
  renderProgressionDecisions();
  renderProgressionPool();
  toast('Promotion decisions committed.');
}

export function renderProgressionPool() {
  const entrants = Progression.poolEntrants();
  $('pr-pool-table').innerHTML = entrants.length ? entrants.map(s => `
    <tr>
      <td><strong>${esc(s.name)}</strong></td>
      <td>${esc(s.admissionNo || '—')}</td>
      <td><button class="outline-button" data-place="${s.id}">Place in track</button></td>
    </tr>`).join('')
    : `<tr><td colspan="3" class="muted-cell">${Progression.poolClass() ? 'No entrants in the pool right now.' : 'No Grade 10 placement pool configured yet.'}</td></tr>`;
  $all('#pr-pool-table [data-place]').forEach(btn => btn.addEventListener('click', () => openPlacementModal(btn.dataset.place)));
  const closeBtn = $('pr-close-pool-btn');
  closeBtn.disabled = !entrants.length;
}

export function openPlacementModal(studentId) {
  const s = Data.student(studentId); if (!s) return;
  set_placementId(String(studentId));
  let targets = Data.classes().filter(c => c.level === 'SS' && c.year === 10 && c.stream && c.selectionMode !== 'pool');
  if (!targets.length) targets = Data.classes().filter(c => c.level === 'SS' && c.stream && c.selectionMode !== 'pool');
  $('pl-student').textContent = `${s.name} · ${Data.cls(s.classId)?.name || 'Grade 10 placement pool'}`;
  $('pl-eyebrow').textContent = `Picks the senior subject list of the chosen track.`;
  $('pl-class').innerHTML = targets.length
    ? targets.map(c => `<option value="${c.id}">${esc(c.name)} · ${esc(c.stream)}</option>`).join('')
    : '<option value="">— No track classes available —</option>';
  $('pl-note').value = ''; $('pl-password').value = '';
  const f = $('pl-feedback'); f.textContent = ''; f.hidden = true;
  openModal('place-student-modal');
}

export async function runPlacement() {
  const currentUser = getCurrentUser();
  const f = $('pl-feedback');
  const { ok, error: pwError } = await Data.verifyPassword({ userId: currentUser.id, password: $('pl-password').value });
  if (!ok) {
    f.textContent = pwError || 'That password is not right for this account.'; f.hidden = false; return;
  }
  const to = $('pl-class').value;
  if (!to) { f.textContent = 'Choose a target class first.'; f.hidden = false; return; }
  closeModal('place-student-modal');
  await Progression.assignClass(Data.student(_placementId).id, to, {
    reason: 'pool_placement', note: $('pl-note').value.trim(), userId: currentUser.id });
  toast('Student placed in their track class.');
  renderProgressionDecisions(); renderProgressionPool();
}

export async function runClosePool() {
  const currentUser = getCurrentUser();
  const n = await Progression.closePool(currentUser.id);
  renderProgressionPool(); renderProgressionDecisions();
  toast(n ? `${n} unplaced entrant(s) marked inactive.` : 'Nothing to close.');
}

export async function runStartNewSession() {
  const currentUser = getCurrentUser();
  let next;
  try { next = await Data.startNewSession({ userId: currentUser.id }); }
  catch (error) { toast(error.message || 'Could not load the session data.', 'error'); return; }
  if (!next) { toast('Publish the final term results before starting the next session.', 'error'); return; }
  toast(`Started ${next.name}. Reloading…`);
  setTimeout(() => location.reload(), 600);
}

export function termCoverageProgression(term) {
  const cov = Progression.coverage(term);
  let entered = 0, total = 0;
  Object.values(cov).forEach(cl => cl.subjects.forEach(s => { entered += s.entered; total += s.total; }));
  return total ? Math.round(entered / total * 100) : 100;
}

export function renderProgressionPublish() {
  const currentUser = getCurrentUser();
  const el = $('pr-publish-form');
  el.innerHTML = Data.session().terms.map(t => {
    const pct  = termCoverageProgression(t.term);
    const isPub = Data.published(t.term);
    const state = isPub ? 'Published' : pct >= 100 ? 'Ready to publish' : `Waiting on ${Math.min(100, 100 - pct)}% of classes`;
    return `<div class="form-group">
      <label>${esc(t.name)}</label>
      <div class="toggle-row">
        <span class="${isPub ? 'open-label' : pct >= 100 ? 'closed-label' : 'closed-label'}">${state}</span>
        <button class="btn-primary" data-publish="${t.term}" ${isPub ? 'data-unpublish=""' : ''} ${isPub || pct >= 100 ? '' : 'disabled'}>${isPub ? 'Unpublish' : 'Publish'}</button>
      </div>
    </div>`;
  }).join('');
  $all('#pr-publish-form [data-publish]').forEach(btn => btn.addEventListener('click', async () => {
    const term = +btn.dataset.publish;
    const on = !('unpublish' in btn.dataset);
    if (on && await vpGate('publish_results', { term_id: Data.session().terms[term - 1]?._id ?? null, term })) return;
    await Progression.setTermPublished(term, on, currentUser.id);
    renderProgressionPublish();
    toast(on ? `Term ${term} results published.` : `Term ${term} results taken offline.`);
  }));
}

export async function renderProgressionPositions() {
  const term = +$('pr-pos-term').value;
  const rows = await Progression.positions(term);
  const sorted = [...rows].sort((a, b) => a.yearPosition - b.yearPosition || a.classPosition - b.classPosition);
  $('pr-positions-table').innerHTML = sorted.length ? sorted.map((r, i) => {
    const s = Data.student(r.studentId), cl = Data.cls(r.classId);
    return `<tr>
      <td>${i + 1}</td>
      <td><strong>${esc(s?.name || '—')}</strong></td>
      <td>${esc(cl?.name || '—')}</td>
      <td>${r.classPosition}</td>
      <td>${r.yearPosition}</td>
      <td>${r.termAvg ?? '—'}</td>
      <td>${r.sessionAvg ?? '—'}</td>
    </tr>`;
  }).join('') : '<tr><td colspan="7" class="muted-cell">No positions yet for this term.</td></tr>';
}

export function renderProgressionApprovals() {
  const currentUser = getCurrentUser();
  const list = $('pr-approvals-list');
  const rows = Progression.approvalsFor();
  list.innerHTML = rows.length ? rows.map(a => {
    const who = a.requestedBy ? Data.user(a.requestedBy) : null;
    const action = String(a.actionType || 'approve').replace(/_/g, ' ');
    return `<div class="event-mini-row">
      <span class="event-dot event-academic"></span>
      <div><strong>${esc(a.note || action)}</strong>
      <small>${esc(action)} · ${esc(a.entityType || '')}${who ? ' · requested by ' + esc(who.name) : ''} · ${formatDate(a.at)}</small></div>
      <span class="role-row-actions">
        <button class="outline-button" data-approval-ok="${a.id}">Approve</button>
        <button class="outline-button" data-approval-no="${a.id}">Reject</button>
      </span>
    </div>`;
  }).join('') : '<p class="muted-cell">Nothing awaiting your decision.</p>';
  $all('[data-approval-ok]').forEach(b => b.addEventListener('click', async () => {
    await Progression.decideApproval(b.dataset.approvalOk, true, currentUser.id);
    renderProgressionApprovals(); toast('Request approved.');
  }));
  $all('[data-approval-no]').forEach(b => b.addEventListener('click', async () => {
    await Progression.decideApproval(b.dataset.approvalNo, false, currentUser.id);
    renderProgressionApprovals(); toast('Request rejected.');
  }));
}

export function renderAdminProgression() {
  const root = $('react-admin-progression');
  if (!root) return;
  import('../react/mount.js').then(({ mount, unmount }) => {
    // A previous visit left a React root bound to this container. Wiping the
    // container with innerHTML while that root is still alive strands the
    // mount, leaving the panel stuck on the loading placeholder forever. Tear
    // the old root down before replacing the placeholder.
    unmount('react-admin-progression');
    root.innerHTML = '<div class="panel mt16" role="status">Loading progression workspace…</div>';
    return import('../react/components/AdminProgression.jsx').then(({ default: AdminProgression }) => {
      mount('react-admin-progression', AdminProgression, {});
    });
  }).catch(error => {
    console.error('[HMA] Progression workspace failed to load:', error);
    root.innerHTML = `<div class="panel mt16 section-load-error" role="alert">
      <h2>Progression could not load</h2>
      <p class="role-muted">The app could not load the current progression module. Reload to fetch the latest app files, then try again.</p>
      <button type="button" class="outline-button section-reload">Reload app</button>
    </div>`;
    root.querySelector('.section-reload')?.addEventListener('click', () => window.location.reload());
  });
}

export function bindProgressionModals() {
  // No-op: AdminProgression.jsx owns its own modal state.
  // The Alpine sensitive-confirm-modal and place-student-modal
  // in index.html are no longer needed for progression flow
  // (the React component uses inline modals). Binding is omitted.
  // DayStructureForm is also handled inside AdminProgression.jsx;
  // bindDayStructureForm() is NOT called here because its target
  // elements (dstr-reset-breaks, save-day-structure-btn) were
  // removed from index.html when the progression view was replaced
  // with the React mount point.
}

// ── Passport actions binder (print / download) ────────────────
export function bindPassportActions() {
  const doPrint = () => {
    document.body.classList.add('printing');
    const done = () => {
      document.body.classList.remove('printing');
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
  };
  $('passport-print-btn')?.addEventListener('click', doPrint);
  $('passport-download-btn')?.addEventListener('click', doPrint);
}

// ── Single bootstrap entry for all admin modal binders ────────
export function initAdminModals() {
  bindResetPasswordModal();
  bindProgressionModals();
  bindPassportActions();
}

// ── Admin · Recognition ───────────────────────────────────────
export function renderAdminRecognition() {
  const currentUser = getCurrentUser();
  const lb = Growth.leaderboard();
  $('rec-leaderboard').innerHTML = lb.length
    ? lb.map((r, i) => {
        const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}`;
        const rec   = r.rec, hon = (rec.honors || []).map(h => h.kind.replace(/_/g, ' ')).join(', ');
        return `<div class="leaderboard-row${i === 0 && rec.points > 0 ? ' lb-leader' : ''}">
          <span class="lb-rank">${medal}</span>
          <span class="avatar ${toneClass(r.tone)}">${r.initials || avatarInitials(r.name)}</span>
          <div class="lb-name"><strong>${esc(r.name)}</strong>
            <small>${rec.mentorNotes} mentor note${rec.mentorNotes !== 1 ? 's' : ''} &middot; ${rec.verifications} verified artifact${rec.verifications !== 1 ? 's' : ''}${rec.masterRegister ? ' &middot; Master Register' : ''}${hon ? ' &middot; ' + esc(hon) : ''}</small></div>
          <b class="lb-points">${rec.points} pts</b>
        </div>`;
      }).join('')
    : '<p class="muted-cell">No teacher has earned recognition points yet.</p>';

  const log = [...(Data.teacherRecognitions() || []), ...(Data.parentEngagements() || [])]
    .sort((a, b) => String(b.at || b.awardedAt || '').localeCompare(String(a.at || a.awardedAt || '')));
  $('rec-log').innerHTML = log.length
    ? log.slice(0, 8).map(e => {
        const honor   = e.awardedAt !== undefined;
        const when    = formatDate(honor ? e.awardedAt : e.at);
        const subject = honor ? Data.user(e.teacherId) : Data.user(e.parentId);
        const label   = `${subject?.name || '—'} · ${String(e.kind).replace(/_/g, ' ')}`;
        return `<div class="event-mini-row">
          <span class="event-dot ${honor ? 'event-academic' : 'event-session'}"></span>
          <div><strong>${esc(label)}</strong><small>${esc(e.note || '')}</small></div>
          <time>${when}</time>
        </div>`;
      }).join('')
    : '<p class="muted-cell">No awards or engagements logged yet.</p>';

  const teachers = Data.users().filter(isTeacher);
  $('rec-teacher').innerHTML = teachers.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
  $('rec-award-btn').onclick = async () => {
    await Growth.recordTeacherRecognition({ teacherId: $('rec-teacher').value, kind: $('rec-kind').value, note: $('rec-note').value.trim() });
    $('rec-note').value = '';
    renderAdminRecognition();
    toast('Honor awarded.');
  };

  const arts = (Data.artifacts() || []).filter(a => a.status === 'pending');
  $('rec-portfolio').innerHTML = arts.length
    ? arts.map(a => {
        const stu = Data.student(a.studentId);
        return `<tr>
          <td><div class="student">${stu ? `<button type="button" class="student-avatar ${toneClass(stu.tone)}" data-student-report="${stu.id}" aria-label="Open report for ${esc(stu.name)}" title="Open report for ${esc(stu.name)}">${stu.initials}</button>` : '<span class="student-avatar blue">?</span>'}${esc(stu?.name || a.studentId)}</div></td>
          <td><strong>${esc(a.title)}</strong><small class="muted-cell"> ${esc(a.kind)}${a.note ? ' · ' + esc(a.note) : ''}</small></td>
          <td><span class="status review">Pending</span></td>
          <td class="role-row-actions">
            <button class="btn-sm-save" data-verify="${a.id}">Verify</button>
            <button class="btn-sm-outline" data-reject="${a.id}">Reject</button>
          </td>
        </tr>`;
      }).join('')
    : '<tr><td colspan="4" class="muted-cell">Nothing waiting for verification.</td></tr>';
  $all('[data-verify]').forEach(b => b.addEventListener('click', async () => {
    await Growth.decideArtifact(b.dataset.verify, true, currentUser.id);
    renderAdminRecognition(); toast('Artifact verified — +150 XP credited to the student.');
  }));
  $all('[data-reject]').forEach(b => b.addEventListener('click', async () => {
    await Growth.decideArtifact(b.dataset.reject, false, currentUser.id);
    renderAdminRecognition(); toast('Artifact rejected.');
  }));
}

// openClassReportModal is imported from ./shared.js (above)
