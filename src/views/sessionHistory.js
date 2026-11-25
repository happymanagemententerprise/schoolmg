// ============================================================
//  Happy Man Academy � Session History (Previous Sessions)
// ============================================================

import { Data } from '../data/index.js';
import { getCurrentUser } from '../state.js';
import { isAdmin, isTeacher, isStudent, isParent } from '../auth.js';
import { $, esc, toneClass, printReportPdf } from '../utils.js';
import { mount as reactMount } from '../react/mount.js';
import PreviousSessionPanel from '../react/components/PreviousSessionPanel.jsx';
import { getSessionsWithData } from '../data/prevSessionCache.js';

const _emptyState = () => ({ studentId: null, sessionId: null, sessionName: null });
let _state = _emptyState();
let _allowedStudentIds = new Set();

export async function renderSessionHistory() {
  const user = getCurrentUser();
  if (!user) return;

  const container = $('view-session-history');
  if (!container) return;

  // A role/user switch must not inherit the previous viewer's selection.
  _state = _emptyState();
  _allowedStudentIds = new Set();

  let students = Data.students() || [];
  if (isStudent(user)) {
    students = students.filter(s => s._userId === String(user.id) || s.id === String(user.studentId));
  } else if (isParent(user)) {
    // Only children actually linked to this parent can be selected.
    const childIds = new Set((user.childIds || []).map(String));
    students = students.filter(s => childIds.has(String(s.id)));
  } else if (isTeacher(user)) {
    const cl = Data.classes().find(c =>
      c.classTeacherId !== null && String(c.classTeacherId) === String(user.id)
    );
    if (cl) {
      students = Data.studentsByClass(cl.id);
    } else {
      students = [];
    }
  }
  _allowedStudentIds = new Set(students.map(s => String(s.id)));

  const sel = $('sh-student-select');
  if (sel) {
    sel.innerHTML = students.length
      ? '<option value=\"\">Select student...</option>' +
        students.map(s => {
          const cl = Data.cls(s.classId);
          return '<option value=\"' + s.id + '\">' + esc(s.name) + (cl ? ' � ' + esc(cl.name) : '') + '</option>';
        }).join('')
      : '<option value=\"\">No students available</option>';
    sel.onchange = () => {
      const sid = sel.value;
      if (sid && !_allowedStudentIds.has(String(sid))) {
        _state = _emptyState();
        renderSessionSelector();
        return;
      }
      _state = { studentId: sid || null, sessionId: null, sessionName: null };
      renderSessionSelector();
    };
  }

  if (isStudent(user) && students[0]) {
    const sid = students[0].id;
    if (sel) sel.value = sid;
    _state.studentId = sid;
  } else if (isParent(user) && students.length === 1) {
    const sid = students[0].id;
    if (sel) sel.value = sid;
    _state.studentId = sid;
  }

  renderSessionSelector();
}

async function renderSessionSelector() {
  const sel = $('sh-session-select');
  const empty = $('sh-empty');
  const mount = $('sh-panel-mount');
  if (!sel) return;

  if (!_state.studentId || !_allowedStudentIds.has(String(_state.studentId))) {
    if (_state.studentId) _state = _emptyState();
    sel.innerHTML = '<option value=\"\">Select a student first</option>';
    sel.disabled = true;
    if (empty) { empty.hidden = false; empty.textContent = 'Select a student to view their previous session records.'; }
    if (mount) mount.innerHTML = '';
    return;
  }

  sel.disabled = false;
  if (empty) empty.hidden = true;
  if (mount) mount.innerHTML = '';

  if (Data.isDemoMode()) {
    sel.innerHTML = '<option value="">Local demo mode</option>';
    if (empty) { empty.hidden = false; empty.textContent = 'Previous session records are not available in local demo mode.'; }
    return;
  }

  try {
    const studentId = _state.studentId;
    const sessions = await getSessionsWithData(studentId);
    // The viewer may have changed while the async lookup was in flight.
    if (!_state.studentId || String(_state.studentId) !== String(studentId) ||
        !_allowedStudentIds.has(String(studentId))) return;
    if (sessions.length === 0) {
      sel.innerHTML = '<option value=\"\">No previous sessions with data</option>';
      if (empty) { empty.hidden = false; empty.textContent = 'No previous session records found for this student.'; }
      return;
    }
    sel.innerHTML = '<option value=\"\">Select a session...</option>' +
      sessions.map(s => '<option value=\"' + s.id + '\" data-name=\"' + esc(s.name) + '\">' + esc(s.name) + (s.isClosed ? ' (Closed)' : '') + '</option>').join('');
    sel.onchange = () => {
      const sid = sel.value;
      if (!sid) { if (mount) mount.innerHTML = ''; return; }
      const opt = sel.selectedOptions[0];
      _state.sessionId = sid;
      _state.sessionName = opt && opt.dataset ? opt.dataset.name || sid : sid;
      renderPanel();
    };
  } catch (e) {
    sel.innerHTML = '<option value=\"\">Error loading sessions</option>';
    if (empty) { empty.hidden = false; empty.textContent = 'Could not load previous sessions: ' + e.message; }
  }
}

function renderPanel() {
  const mount = $('sh-panel-mount');
  if (!mount) return;
  if (!_state.studentId || !_state.sessionId ||
      !_allowedStudentIds.has(String(_state.studentId))) { mount.innerHTML = ''; return; }
  reactMount('sh-panel-mount', PreviousSessionPanel, {
    studentId: _state.studentId,
    sessionId: _state.sessionId,
    sessionName: _state.sessionName,
    onPrint: hint => printReportPdf(hint, 'printing-prev-session')
  });
}
