// ============================================================
//  Happy Man Academy — Parent views
// ============================================================

import { Data, Academic, Progression } from '../data/index.js';
import { getCurrentUser } from '../state.js';
import {
  $, $all, esc, toast, currentTerm, passMark, gradeLabel, toneClass, subjectChip, statusClass
} from '../utils.js';
import { openStudentReport } from './reports.js';
import { renderTimetableFor, resultsLockedNote, termNameOf, renderEventsList, attendanceGridHTML, monthlyAttendanceHTML, assignmentRowsHTML } from './shared.js';
import { campusApi } from '../campus-api.js';
import { assertParentChild, currentChildId, rememberChild } from '../parent-state.js';

// ── Parent dashboard ──────────────────────────────────────────
export function renderParentDashboard() {
  const currentUser = getCurrentUser();
  const children = (currentUser.childIds || []).map(id => Data.student(id)).filter(Boolean);
  const term     = currentTerm();
  const released = Data.published(term);
  // Promotion is only final once all three terms are published. Until then a
  // child can still move between Promoted/Review/Repeat, so the dashboard must
  // not label a term projection as a decision.
  const allTermsPublished = [1, 2, 3].every(t => Data.published(t));

  $('par-eyebrow').textContent       = `Parent portal · ${children.length} child${children.length !== 1 ? 'ren' : ''} linked · ${currentUser.phone || 'no phone on file'}`;
  $('par-welcome').textContent       = `Good morning, ${currentUser.name.split(' ')[0]}.`;
  $('par-stat-children').textContent = children.length;
  $('par-stat-names').textContent    = children.map(c => c.name.split(' ')[0]).join(' · ') || '—';
  const atts = children.map(c => parseInt(Academic.attendancePct(c.id), 10) || 0);
  $('par-stat-att').textContent = (atts.length ? Math.round(atts.reduce((a, b) => a + b, 0) / atts.length) : 0) + '%';
  const avgs = children.map(c => Academic.termAverage(c.id, term));
  $('par-stat-avg').textContent    = released && avgs.length ? Math.round(avgs.reduce((a, b) => a + b, 0) / avgs.length) + '%' : '—';
  $('par-stat-events').textContent = Data.events().length;

  $('par-children-list').innerHTML = children.map(s => {
    const cl     = Data.cls(s.classId);
    const avg    = Academic.termAverage(s.id, term);
    const att    = Academic.attendancePct(s.id);
    const status = Academic.promotionStatus(s.id, term);
    const mentor = Data.mentor(s.mentorId);
    const check  = Academic.promotionCheck(s.id, term);
    return `<div class="child-card">
      <div class="student-profile">
        <button type="button" class="avatar ${toneClass(s.tone)}" data-student-report="${s.id}" aria-label="Open report for ${esc(s.name)}" title="Open report for ${esc(s.name)}">${s.initials}</button>
        <div><strong>${esc(s.name)}</strong><span>${esc(cl?.name || '—')} · ${esc(s.admissionNo || s.id)}</span></div>
        <div class="child-mentor ml-auto">
          <small>Mentor</small>
          <strong>${esc(mentor?.name || 'Not assigned')}</strong>
          ${mentor?.phone ? `<small>${esc(mentor.phone)}</small>` : ''}
        </div>
      </div>
      <div class="child-metrics">
        <span><small>Term avg</small><b>${released ? avg + '%' : '—'}</b></span>
        <span><small>CA / Exam</small><b>${released ? (check.english >= 0 ? `${Academic.termScores(s.id, term).filter(r => r.ca !== null).length} subjects` : '—') : '—'}</b></span>
        <span><small>Attendance</small><b>${att}</b></span>
        <span class="status ${allTermsPublished ? statusClass(status) : 'review'}">${allTermsPublished ? status : (released ? 'Pending' : 'Locked')}</span>
        ${released ? `<button class="text-button" data-child="${s.id}">CA &amp; exam scores ↗</button>` : '<small class="muted-cell">Awaiting release</small>'}
        <button type="button" class="text-button" data-report-child="${s.id}">View report history ↗</button>
      </div>
    </div>`;
  }).join('') || '<p class="muted-cell">No children are linked to this account.</p>';

  $all('[data-child]').forEach(btn => btn.addEventListener('click', () => {
    if (!assertParentChild(currentUser, btn.dataset.child)) return;
    rememberChild(currentUser, btn.dataset.child);
    showChildResults(btn.dataset.child);
  }));
  $all('[data-student]').forEach(btn => btn.addEventListener('click', () => {
    if (assertParentChild(currentUser, btn.dataset.student)) openStudentReport(btn.dataset.student);
  }));
  $all('[data-report-child]').forEach(btn => btn.addEventListener('click', () => {
    if (assertParentChild(currentUser, btn.dataset.reportChild)) openStudentReport(btn.dataset.reportChild);
  }));

  if (children.length) {
    const sel = $('par-child-sel');
    const selected = currentChildId(currentUser, children[0].id);
    sel.innerHTML = children.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    sel.value = selected;
    showChildResults(selected);
    sel.onchange = () => {
      if (!rememberChild(currentUser, sel.value)) return;
      showChildResults(sel.value);
    };
  } else {
    $('par-results-table').innerHTML = '<tr><td colspan="8" class="muted-cell">No children linked.</td></tr>';
    $('par-results-meta').textContent = '';
  }

  renderEventsList('par-events-list', 5);
  const pinPanel = $('parent-pickup-pin-form')?.closest('.panel');
  if (pinPanel) {
    pinPanel.hidden = !Data.hasFeature('campus_gate');
  }
  bindPickupPinForm();
}

function bindPickupPinForm() {
  const form = $('parent-pickup-pin-form');
  if (!form || form.dataset.bound === 'true') return;
  form.dataset.bound = 'true';
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const pin = $('parent-pickup-pin').value;
    const confirmPin = $('parent-pickup-pin-confirm').value;
    const feedback = $('parent-pickup-pin-feedback');
    if (!/^\d{6}$/.test(pin)) return showFeedback('Enter a six-digit PIN.', true);
    if (pin !== confirmPin) return showFeedback('The PIN entries do not match.', true);
    const submit = $('parent-pickup-pin-save');
    submit.disabled = true;
    submit.textContent = 'Saving…';
    try {
      if (Data.isDemoMode()) {
        localStorage.setItem('hma_demo_pickup_pin', pin);
      } else {
        await campusApi('/api/gate/pickup-pin', { method: 'POST', body: JSON.stringify({ pin }) });
      }
      form.reset();
      showFeedback(Data.isDemoMode() ? 'Demo PIN saved in this browser only.' : 'Pickup PIN saved securely. Share it only with authorized caregivers.');
    } catch (error) {
      showFeedback(error.message || 'Could not save the pickup PIN.', true);
    } finally {
      submit.disabled = false;
      submit.textContent = 'Save pickup PIN';
    }
    function showFeedback(message, isError = false) {
      feedback.textContent = message;
      feedback.className = `form-feedback mt8${isError ? ' error' : ''}`;
      feedback.hidden = false;
    }
  });
}

export function showChildResults(studentId) {
  if (!assertParentChild(getCurrentUser(), studentId)) return;
  const s     = Data.student(studentId);
  if (!s) return;
  const term  = currentTerm();
  const cl    = Data.cls(s.classId);
  const grading = Data.gradingBreakdownForLevel(cl?.level);
  const midtermParts = grading.midtermParts || [];
  const check = Academic.promotionCheck(studentId, term);
  const headRow = $('par-results-head');
  if (headRow) {
    headRow.innerHTML = `<th>Subject</th>
      <th>${esc(grading.fields.midterm.label)} (${grading.fields.midterm.max})</th>
      <th>${esc(grading.fields.test.label)} (${grading.fields.test.max})</th>
      <th>${esc(grading.fields.exam.label)} (${grading.fields.exam.max})</th>
      <th>Total</th><th>Grade</th><th>Breakdown</th><th>Status</th>`;
  }

  const termPublished    = Data.published(term);
  const midtermPublished = Progression.midtermPublished(term);
  const caPublished      = Progression.caPublished(term);

  if (!termPublished && !midtermPublished && !caPublished) {
    $('par-results-meta').textContent = `${s.name} · ${cl?.name || '—'} · ${termNameOf(term)} · awaiting release`;
    $('par-results-table').innerHTML  = `<tr><td colspan="8" class="muted-cell">${resultsLockedNote(term)}</td></tr>`;
    return;
  }

  const rows  = Academic.termScores(studentId, term);
  $('par-results-meta').textContent = termPublished
    ? `${s.name} · ${cl?.name || '—'} · Term ${term} · average ${check.avg}% · ${check.pass ? 'on track to promote' : 'needs improvement'}`
    : `${s.name} · ${cl?.name || '—'} · ${termNameOf(term)} · partial scores released`;

  $('par-results-table').innerHTML = rows.length ? rows.map(sub => {
    const total = termPublished ? sub.score : null;
    const pass  = total !== null && total >= passMark();
    // A full term release publishes every component. Before that, only the
    // component the admin explicitly released is visible (matching the student
    // results view). Without this a published term showed "—" in the mid-term
    // and second-half CA columns while the total and breakdown used those marks.
    const released = termPublished || midtermPublished;
    const partsText = midtermParts.length && sub.parts
      ? midtermParts.map(part => `${part.label} ${sub.parts[part.key] ?? 0}`).join(' + ')
      : '';
    const midCell  = released
      ? `${sub.midterm ?? '—'}${partsText ? `<small class="midterm-parts">${partsText}</small>` : ''}`
      : '—';
    const caCell   = (termPublished || caPublished)      ? (sub.ca     ?? '—') : '—';
    const examCell = termPublished                       ? (sub.exam   ?? '—') : '—';
    const breakdown = termPublished && sub.ca !== null && sub.exam !== null
      ? `${partsText ? `${partsText} = ${sub.midterm}; ` : (sub.midterm == null ? '' : `${sub.midterm} + `)}${sub.ca} + ${sub.exam} = ${sub.score}`
      : (midtermPublished && partsText ? `${partsText} = ${sub.midterm}` : '-');
    return `<tr>
      <td><div class="student">${subjectChip(sub)}${esc(sub.name)}</div></td>
      <td class="muted-cell">${midCell}</td>
      <td class="muted-cell">${caCell}</td>
      <td class="muted-cell">${examCell}</td>
      <td><strong>${total ?? '—'}</strong></td>
      <td>${total !== null ? gradeLabel(total) : '—'}</td>
      <td class="cr-caexam">${breakdown}</td>
      <td><span class="status ${total === null ? 'review' : pass ? 'promoted' : 'repeat'}">${total === null ? '—' : pass ? 'Pass' : 'Fail'}</span></td>
    </tr>`;
  }).join('') : '<tr><td colspan="8" class="muted-cell">No results recorded.</td></tr>';
}

// ── Shared child selector helper ──────────────────────────────
function parentChildSelect(selId, onPick) {
  const currentUser = getCurrentUser();
  const sel = $(selId); if (!sel) return;
  const children = (currentUser.childIds || []).map(id => Data.student(String(id))).filter(Boolean);
  sel.innerHTML = children.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  if (!children.length) return;
  const selected = currentChildId(currentUser, children[0].id);
  sel.value = selected;
  onPick(selected);
  sel.onchange = () => {
    if (!rememberChild(currentUser, sel.value)) return;
    onPick(sel.value);
  };
}

export function renderParentAttendance() {
  const mode = () => ($('par-att-mode')?.querySelector('button.active')?.dataset.mode) || 'weekly';
  parentChildSelect('par-att-child', childId => {
    const s = Data.student(childId); if (!s) return;
    $('par-att-meta').textContent = `${s.name} · ${esc(Data.cls(s.classId)?.name || '')} · ${termNameOf(currentTerm())}`;
    $('par-att-grid').innerHTML = mode() === 'monthly'
      ? monthlyAttendanceHTML(childId, currentTerm())
      : attendanceGridHTML(childId, currentTerm(), { fullTerm: true, showFutureWeeks: true });
  });
  $all('#par-att-mode button').forEach(b => b.onclick = () => {
    $all('#par-att-mode button').forEach(x => x.classList.toggle('active', x === b));
    const sel = $('par-att-child');
    if (sel) sel.onchange();
  });
}

export function renderParentAssignments() {
  parentChildSelect('par-assign-child', childId => {
    const s = Data.student(childId); if (!s) return;
    $('par-assign-meta').textContent = `${s.name} · ${esc(Data.cls(s.classId)?.name || '')}`;
    $('par-assign-list').innerHTML   = assignmentRowsHTML(s.classId);
  });
}

export function renderParentTimetable() {
  parentChildSelect('par-tt-child', childId => {
    const s = Data.student(childId); if (!s) return;
    $('par-tt-meta').textContent = `${s.name} · ${esc(Data.cls(s.classId)?.name || '')} · Term ${currentTerm()}`;
    renderTimetableFor(s.classId, 'par-tt-grid');
  });
}

// ── Parent exemptions (Exempted attendance) ──────────────────
// Live changes go through the campus API, which re-checks the parent link and
// school scope. Demo changes stay in this browser only.
const _demoExemptions = [];
const _demoAlerts = [];
const _isoDay = offset => {
  const d = new Date(); d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

function exemptionFeedback(message, tone = '') {
  const el = $('parent-exemption-feedback');
  if (!el) return;
  el.textContent = message || '';
  el.className = tone ? `form-feedback ${tone}` : 'form-feedback';
}

async function loadExemptionData(currentUser) {
  if (Data.isDemoMode()) {
    const childId = currentUser?.childIds?.[0];
    if (childId && !_demoAlerts.length) {
      _demoAlerts.push({
        dispatchKey: `no_checkin:demo-school:${_isoDay(0)}:${childId}:parent:${currentUser.id}`,
        studentId: childId,
        studentName: Data.student(childId)?.name || 'Your child',
        date: _isoDay(0), acknowledged: false
      });
    }
    return { exemptions: _demoExemptions, alerts: _demoAlerts };
  }
  const [exemptions, alerts] = await Promise.all([
    campusApi('/api/parent/exemptions'),
    campusApi('/api/parent/absence-alerts')
  ]);
  return { exemptions: exemptions || [], alerts: alerts || [] };
}

function drawExemptionAlerts(alerts) {
  const host = $('parent-exempt-alerts');
  if (!host) return;
  const pending = (alerts || []).filter(alert => !alert.acknowledged);
  host.innerHTML = pending.length ? pending.map(alert => `
    <div class="exemption-alert">
      <span>
        <strong>${esc(alert.studentName || 'Your child')} missed the noon check-in on ${esc(alert.date)}</strong>
        <small>If they were absent with your knowledge, confirm below so the school does not treat it as a no-show.</small>
      </span>
      <button type="button" class="btn-sm-save" data-confirm-alert="${esc(alert.dispatchKey)}">Confirm &amp; notify school</button>
    </div>`).join('') : '';
  $all('[data-confirm-alert]').forEach(button => button.onclick = async () => {
    const key = button.dataset.confirmAlert;
    button.disabled = true;
    try {
      if (Data.isDemoMode()) {
        const alert = _demoAlerts.find(item => item.dispatchKey === key);
        if (alert) alert.acknowledged = true;
        toast('Confirmed locally in the demo. The school would be notified in a live school.');
      } else {
        await campusApi('/api/parent/absence-alerts/ack', {
          method: 'POST', body: JSON.stringify({ dispatchKey: key })
        });
        toast('Confirmed. The school has been notified.');
      }
      const currentUser = getCurrentUser();
      const data = await loadExemptionData(currentUser);
      drawExemptionAlerts(data.alerts);
      drawExemptionList(data.exemptions);
    } catch (err) {
      button.disabled = false;
      toast(err.message || 'Could not confirm this alert.', 'error');
    }
  });
}

function drawExemptionList(exemptions) {
  const host = $('parent-exemption-list');
  if (!host) return;
  host.innerHTML = exemptions.length ? exemptions.map(item => `
    <div class="exemption-row">
      <span>
        <strong>${esc(item.studentName || 'Your child')} &middot; Exempted</strong>
        <small>${esc(item.startDate)}${item.endDate !== item.startDate ? ` to ${esc(item.endDate)}` : ''}${item.reason ? ` &middot; ${esc(item.reason)}` : ''}</small>
      </span>
      ${item.status === 'active' ? `<button type="button" class="text-button" data-cancel-exemption="${esc(item.id)}">Cancel</button>` : '<span class="read-only-badge">Cancelled</span>'}
    </div>`).join('') : '<p class="muted-cell exemption-empty">No exemptions yet. Advance notice marks the days Exempted and stops the noon alert.</p>';
  $all('[data-cancel-exemption]').forEach(button => button.onclick = async () => {
    const id = button.dataset.cancelExemption;
    try {
      if (Data.isDemoMode()) {
        const item = _demoExemptions.find(entry => String(entry.id) === String(id));
        if (item) item.status = 'cancelled';
        toast('Exemption cancelled in this browser only.');
      } else {
        await campusApi(`/api/parent/exemptions/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast('Exemption cancelled.');
      }
      const data = await loadExemptionData(getCurrentUser());
      drawExemptionList(data.exemptions);
    } catch (err) {
      toast(err.message || 'Could not cancel this exemption.', 'error');
    }
  });
}

export async function renderParentExemptions() {
  const currentUser = getCurrentUser();
  const children = (currentUser?.childIds || []).map(id => Data.student(id)).filter(Boolean);
  const select = $('parent-exemption-child');
  if (select) {
    select.innerHTML = children.map(child => `<option value="${esc(child.id)}">${esc(child.name)}</option>`).join('');
    if (!children.length) select.innerHTML = '<option value="">No linked children</option>';
  }
  const start = $('parent-exemption-start'), end = $('parent-exemption-end');
  if (start && !start.value) start.value = _isoDay(0);
  if (end && !end.value) end.value = _isoDay(7);

  const form = $('parent-exemption-form');
  if (form && !form.dataset.bound) {
    form.dataset.bound = '1';
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const studentId = Number(select?.value);
      const startDate = start?.value, endDate = end?.value;
      const reason = ($('parent-exemption-reason')?.value || '').trim();
      if (!children.some(child => String(child.id) === String(studentId))) {
        exemptionFeedback('Select one of your children.', 'error'); return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || endDate < startDate) {
        exemptionFeedback('Choose a valid start and end date.', 'error'); return;
      }
      if (startDate < _isoDay(0)) {
        exemptionFeedback('Exemptions must start today or later. Confirm a past alert instead.', 'error'); return;
      }
      if ((new Date(endDate) - new Date(startDate)) / 86400000 > 60) {
        exemptionFeedback('Exemptions can cover up to 60 days at a time.', 'error'); return;
      }
      const submit = $('parent-exemption-submit');
      submit.disabled = true;
      exemptionFeedback('Notifying the school…');
      try {
        if (Data.isDemoMode()) {
          _demoExemptions.unshift({
            id: `demo-${Date.now()}`, studentId, studentName: Data.student(studentId)?.name || 'Your child',
            startDate, endDate, reason, status: 'active'
          });
          exemptionFeedback('Exempted dates recorded in this browser only. The school would be notified in a live school.', 'success');
        } else {
          await campusApi('/api/parent/exemptions', {
            method: 'POST', body: JSON.stringify({ studentId, startDate, endDate, reason })
          });
          exemptionFeedback('The school has been notified. Those dates are marked Exempted.', 'success');
        }
        const data = await loadExemptionData(currentUser);
        drawExemptionList(data.exemptions);
        drawExemptionAlerts(data.alerts);
      } catch (err) {
        exemptionFeedback(err.message || 'Could not save the exemption.', 'error');
      } finally {
        submit.disabled = false;
      }
    });
  }

  try {
    const data = await loadExemptionData(currentUser);
    drawExemptionList(data.exemptions);
    drawExemptionAlerts(data.alerts);
  } catch (err) {
    console.warn('[HMA] exemptions unavailable:', err.message);
    drawExemptionList([]);
    drawExemptionAlerts([]);
  }
}
