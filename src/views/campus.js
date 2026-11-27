import { Data } from '../data/index.js';
import { getCurrentUser } from '../state.js';
import { $, $q, $all, esc, toast } from '../utils.js';
import { campusApi, watchCampusEvents } from '../campus-api.js';
import { compressToDataUrl } from '../image.js';
import { isAdmin, isTeacher, schoolBrandName } from '../auth.js';

// Gate thumbprints are never public. If a signed URL has expired, mint a fresh
// one at click time; the API re-checks the caller's school and role first.
document.addEventListener('click', async event => {
  const target = event.target instanceof Element ? event.target.closest('a[data-thumbprint-path]') : null;
  if (!target) return;
  event.preventDefault();
  try {
    const resolved = await Data.resolvePrivateMedia([target.dataset.thumbprintPath]);
    const url = resolved[target.dataset.thumbprintPath]?.url || target.getAttribute('href');
    if (url && url !== '#') window.open(url, '_blank', 'noopener');
  } catch { /* The guard can retry the link. */ }
}, true);

const userRole = () => getCurrentUser()?.role;
const isGuard = () => userRole() === 'Security Guard';
const isHostelStaff = () => userRole() === 'Hostel Supervisor';
let stopCampusEvents = null;
// Demo-only campus events live in memory. They are never submitted to Supabase.
const demoGateEvents = new Map();
const demoHostelPresence = new Map();
let activeGateRoster = [];
let gateSubmitting = false;
const feedback = (message, isError = false) => {
  const el = $('campus-feedback');
  if (!el) return;
  el.textContent = message;
  el.className = `form-feedback mt8${isError ? ' error' : ''}`;
  el.hidden = !message;
};

export async function renderCampus() {
  const currentUser = getCurrentUser();
  if (!isAdmin(currentUser) && !isGuard() && !isHostelStaff()) {
    $('campus-content').innerHTML = '<div class="panel empty-state">Campus operations are available to school administrators and security staff.</div>';
    return;
  }
  const hostelEnabled = Data.hasFeature('hostel');
  // Gate and hostel are separate add-ons. A hostel-only school must still be
  // able to use its register without enabling the campus gate.
  const gateEnabled = ['campus_gate', 'security_guard', 'pickup_alerts'].some(feature => Data.hasFeature(feature)) || isGuard();
  const admin = isAdmin(getCurrentUser());
  const canGate = gateEnabled && (admin || isGuard());
  const canHostel = hostelEnabled && (admin || isHostelStaff());
  if (!canGate && !canHostel) {
    $('campus-content').innerHTML = `<div class="panel mt16">
      <div class="panel-heading"><div><p class="eyebrow">Plan required</p><h2>Campus safety</h2></div></div>
      <p class="role-muted" style="padding:24px">Campus safety, gate check-in/out, hostel tracking and parent pickup alerts are included in the <strong>Premium</strong> plan. Contact your school owner to upgrade.</p>
    </div>`;
    return;
  }
  if (Data.isDemoMode()) {
    renderLocalCampusDemo();
    return;
  }
  if (!stopCampusEvents) stopCampusEvents = watchCampusEvents((type) => {
    if ($('view-campus')?.hidden) return;
    if (type === 'residence-updated') {
      if (canGate) loadGateRoster();
      if (canHostel) loadHostelDashboard();
    }
    if (type === 'gate-event' && canGate) loadGateRoster();
    if (type === 'hostel-event' && canHostel) loadHostelDashboard();
    if (type === 'swap-updated' && admin) loadPeriodsAndSwaps();
  });
  const content = $('campus-content');
  const sections = [];
  if (canGate) sections.push(renderGateSection());
  if (canHostel) sections.push(renderHostelSection());
  if (admin) sections.push(renderPeriodSection());
  if (canHostel && admin) sections.push(renderHostelSetup());
  content.innerHTML = sections.join('') || '<div class="panel empty-state">Your account does not have a campus operations assignment.</div>';
  $('campus-refresh').onclick = renderCampus;
  await Promise.all([
    canGate ? loadGateRoster() : Promise.resolve(),
    canHostel ? loadHostelDashboard() : Promise.resolve(),
    admin ? loadPeriodsAndSwaps() : Promise.resolve(),
    (canHostel && admin) ? bindHostelSetup() : Promise.resolve()
  ]);
}

function renderLocalCampusDemo() {
  const content = $('campus-content');
  const students = Data.students();
  const parents = Data.users().filter(user => user.role === 'Parent');
  const dayStudents = students.filter(s => s.residenceStatus === 'DAY_STUDENT' && s.status !== 'archived').map(s => ({
    id: s.id, admission_no: s.admissionNo, users: { name: s.name }, classes: { class_name: s.className || Data.cls(s.classId)?.name || '—' },
    guardians: parents.filter(parent => (parent.childIds || []).map(String).includes(String(s.id))).map(parent => ({ id: parent.id, name: parent.name }))
  }));
  const boarders = students.filter(s => Number(s.id) % 2 === 0);
  const showGate = isGuard() || isAdmin(getCurrentUser());
  const showHostel = isHostelStaff() || isAdmin(getCurrentUser());

  content.innerHTML = [
    showGate ? `${renderGateSection()}<p class="muted-cell mt8">Local demo register · sample day students only. Events stay in this browser.</p>` : '',
    showHostel ? `${renderHostelSection()}<p class="muted-cell mt8">Local demo hostel · sample boarders only. Presence changes stay in this browser.</p>` : ''
  ].join('') || '<div class="panel empty-state">Your account does not have a campus operations assignment.</div>';

  if (showGate) renderLocalGateRoster(dayStudents);
  if (showHostel) renderLocalHostelRoster(boarders);
  $('campus-refresh').onclick = renderCampus;
}

function renderLocalGateRoster(roster) {
  activeGateRoster = roster;
  drawGateRoster(roster.map(student => ({ ...student, last_gate_event: demoGateEvents.get(String(student.id)) || null })));
  wireGateForm(async payload => {
    const student = activeGateRoster.find(row =>
      String(row.admission_no).trim().toLowerCase() === payload.admissionNumber.toLowerCase());
    if (!student) throw new Error('No student found with that admission number.');
    const storedName = String(student.users?.name || '').toLowerCase();
    const enteredName = payload.studentName.toLowerCase();
    if (storedName && !storedName.includes(enteredName) && !enteredName.includes(storedName)) {
      throw new Error('The student name does not match that admission number.');
    }
    const time = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const message = `${schoolBrandName()}: ${student.users?.name || payload.studentName} has arrived at school by ${time}.`;
    const event = { event_type: 'arrival', time, notification_message: message, parent_sms_status: 'demo', thumbprint_url: payload.thumbprint || null };
    demoGateEvents.set(String(student.id), event);
    drawGateRoster(activeGateRoster.map(row => ({ ...row, last_gate_event: demoGateEvents.get(String(row.id)) || null })));
    toast('Local demo check-in recorded. No SMS was sent.');
  });
}

function drawGateRoster(roster) {
  const root = $('gate-roster');
  if (!root) return;
  root.innerHTML = roster.length ? `<div class="table-wrap"><table><thead><tr><th>Student</th><th>Class</th><th>Admission no.</th><th>Last check-in</th></tr></thead><tbody>${roster.map(student => {
    const event = student.last_gate_event;
    const when = event?.event_at ? new Date(event.event_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : event?.time || '';
    const thumbprint = event?.thumbprint_url || event?.thumbprint_path
      ? `<a href="${esc(event.thumbprint_url || '#')}" data-thumbprint-path="${esc(event.thumbprint_path || '')}" target="_blank" rel="noopener">Thumbprint</a>`
      : '';
    const details = event ? [esc(event.notification_message || 'Check-in recorded'), when, event.parent_sms_status ? esc(event.parent_sms_status) : '', thumbprint].filter(Boolean).join(' · ') : '—';
    return `<tr><td>${esc(student.users?.name || 'Student')}</td><td>${esc(student.classes?.class_name || '—')}</td><td>${esc(student.admission_no)}</td><td>${details}</td></tr>`;
  }).join('')}</tbody></table></div>` : '<p class="muted-cell">No students are available in the roster.</p>';
}

function wireGateForm(onSave) {
  const form = $('gate-checkin-form');
  if (!form) return;
  const thumbInput = $('gate-thumbprint');
  const thumbPreview = $('gate-thumbprint-preview');
  let thumbUrl = null;
  const clearPreview = () => {
    if (thumbUrl) { URL.revokeObjectURL(thumbUrl); thumbUrl = null; }
    if (thumbPreview) { thumbPreview.hidden = true; thumbPreview.innerHTML = ''; }
  };

  thumbInput?.addEventListener('change', () => {
    const file = thumbInput.files?.[0];
    if (!thumbPreview) return;
    clearPreview();
    if (!file) return;
    thumbUrl = URL.createObjectURL(file);
    thumbPreview.innerHTML = `<img src="${thumbUrl}" alt="Thumbprint preview">`;
    thumbPreview.hidden = false;
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (gateSubmitting) return;
    const submit = $('gate-record-btn');
    const studentName = $('gate-student-name').value.trim();
    const admissionNumber = $('gate-admission-number').value.trim();
    if (!studentName) return feedback('Enter the student’s name.', true);
    if (!admissionNumber) return feedback('Enter the admission number.', true);
    const thumbFile = thumbInput?.files?.[0] || null;
    const payload = { studentName, admissionNumber, idempotencyKey: crypto.randomUUID() };
    gateSubmitting = true;
    if (submit) { submit.disabled = true; submit.textContent = 'Saving check-in…'; }
    try {
      if (thumbFile) {
        payload.thumbprint = await compressToDataUrl(thumbFile, { maxSize: 640, quality: 0.7 });
      }
      await onSave(payload);
      form.reset();
      clearPreview();
      feedback('');
    } catch (error) { feedback(error.message || 'Could not save the check-in.', true); }
    finally { gateSubmitting = false; if (submit) { submit.disabled = false; submit.textContent = 'Check in and notify parent'; } }
  });
}

function renderLocalHostelRoster(roster) {
  const root = $('hostel-dashboard');
  if (!root) return;
  const date = new Date().toLocaleDateString();
  const draw = () => {
    root.innerHTML = `<div class="mt16"><div class="panel-heading"><h3>Demo Boarding House</h3><span class="read-only-badge">${esc(date)} · ${roster.length} sample boarders</span></div><div class="table-wrap mt8"><table><thead><tr><th>Boarder</th><th>Class</th><th>Presence</th><th>Update</th></tr></thead><tbody>${roster.map(s => {
      const present = demoHostelPresence.get(String(s.id)) ?? (Number(s.id) % 4 !== 0);
      return `<tr><td>${esc(s.users?.name || 'Student')} <small class="muted-cell">${esc(s.admission_no)}</small></td><td>${esc(s.classes?.class_name || '—')}</td><td>${present ? '<span class="status promoted">Present</span>' : '<span class="status review">Out</span>'}</td><td><button type="button" class="btn-sm-save" data-local-hostel="in" data-student="${esc(s.id)}">Check in</button> <button type="button" class="btn-sm-save" data-local-hostel="out" data-student="${esc(s.id)}">Check out</button></td></tr>`;
    }).join('')}</tbody></table></div></div>`;
    root.querySelectorAll('[data-local-hostel]').forEach(button => button.addEventListener('click', () => {
      demoHostelPresence.set(String(button.dataset.student), button.dataset.localHostel === 'in');
      draw();
      toast('Demo hostel presence updated locally.');
    }));
  };
  draw();
}

function renderGateSection() {
  return `<section class="panel mt16">
    <div class="panel-heading"><div><h2>Student check-in</h2><p class="muted-cell">Enter the student’s name and admission number, and attach their thumbprint. Linked parents receive a check-in SMS when messaging is configured.</p></div><span class="read-only-badge">Gate staff</span></div>
    <form id="gate-checkin-form" class="gate-checkin-form mt16">
      <div class="form-row"><label>Student name<input id="gate-student-name" type="text" maxlength="100" autocomplete="off" required placeholder="Student’s full name"></label><label>Admission number<input id="gate-admission-number" type="text" maxlength="40" autocomplete="off" required placeholder="Admission number"></label></div>
      <div class="form-row mt16">
        <label>Student thumbprint <small class="muted-cell">(optional)</small>
          <input id="gate-thumbprint" type="file" accept="image/jpeg,image/png,image/webp" capture="environment">
        </label>
        <div class="thumbprint-preview" id="gate-thumbprint-preview" hidden></div>
      </div>
      <div class="mt16"><button class="btn-primary gate-submit" id="gate-record-btn" type="submit">Check in and notify parent</button></div>
    </form>
    <div class="mt24"><h3>Recent check-ins</h3><div class="mt8" id="gate-roster"><p class="muted-cell">Loading student roster…</p></div></div>
  </section>`;
}

function renderHostelSection() {
  return `<section class="panel mt16">
    <div class="panel-heading"><div><h2>Hostel presence</h2><p class="muted-cell">Check boarders in or out and review the latest daily close summary.</p></div></div>
    <div id="hostel-dashboard" class="mt16"><p class="muted-cell">Loading assigned hostels…</p></div>
  </section>`;
}

function renderPeriodSection() {
  return `<section class="panel mt16">
    <div class="panel-heading"><div><h2>My class periods</h2><p class="muted-cell">Mark subject-period attendance. Approved cover assignments change the teacher who can submit the register.</p></div></div>
    <div id="period-attendance" class="mt16"><p class="muted-cell">Loading today’s periods…</p></div>
  </section>
  <section class="panel mt16">
    <div class="panel-heading"><div><h2>Request class cover</h2><p class="muted-cell">A school administrator must approve teacher cover requests.</p></div></div>
    <div class="form-row mt16"><label>My period<select id="swap-period"><option value="">Choose a period</option>${ownTimetableOptions()}</select></label><label>Covering teacher<select id="swap-teacher"><option value="">Choose a teacher</option>${Data.users().filter(u => isTeacher(u) && String(u.id) !== String(getCurrentUser().id)).map(u => `<option value="${esc(u.id)}">${esc(u.name)} · ${esc(u.role)}</option>`).join('')}</select></label><label>Reason<input id="swap-reason" maxlength="240" placeholder="Reason for cover"></label><button type="button" class="btn-primary" id="swap-request-btn">Request cover</button></div>
    <div class="table-wrap mt16" id="swap-requests"><p class="muted-cell">Loading cover requests…</p></div>
  </section>`;
}

function ownTimetableOptions() {
  const currentTerm = Data.session()?.currentTerm;
  return Data.timetables().filter(p => String(p.teacherId) === String(getCurrentUser()?.id) && Number(p.term) === Number(currentTerm)).map(p => {
    const slot = Data.timeSlots().find(t => String(t.id) === String(p.timeSlotId));
    const cl = Data.cls(p.classId), subject = Data.subject(p.subjectId);
    return `<option value="${esc(p.id)}">${esc(cl?.name || 'Class')} · ${esc(subject?.name || 'Subject')} · ${esc(slot?.day || '')} ${esc(slot?.start || '')}</option>`;
  }).join('');
}

function renderHostelSetup() {
  return `<section class="panel mt16">
    <div class="panel-heading"><div><h2>Hostel setup</h2><p class="muted-cell">Add hostels and assign a hostel supervisor account.</p></div></div>
    <div class="form-row mt16"><label>New hostel name<input id="new-hostel-name" maxlength="80" placeholder="e.g. Girls’ Hostel"></label><button class="btn-sm-save" id="add-hostel-btn" type="button">Add hostel</button><label>Hostel<select id="setup-hostel"><option value="">Choose a hostel</option></select></label><label>Supervisor<select id="setup-hostel-staff"><option value="">Choose a supervisor</option>${Data.users().filter(u => u.role === 'Hostel Supervisor').map(u => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('')}</select></label><button class="btn-sm-save" id="assign-hostel-staff-btn" type="button">Assign supervisor</button></div>
    <p class="muted-cell mt16">Assign each boarder to a hostel from People → Students. You can add supervisors as staff with the Hostel Supervisor role.</p>
  </section>`;
}

async function bindHostelSetup() {
  const fill = async () => {
    const hostels = await campusApi('/api/hostels');
    $('setup-hostel').innerHTML = '<option value="">Choose a hostel</option>' + hostels.map(h => `<option value="${h.id}">${esc(h.name)}</option>`).join('');
  };
  try { await fill(); } catch (err) { feedback(err.message, true); }
  $('add-hostel-btn')?.addEventListener('click', async () => {
    try { await campusApi('/api/hostels', { method: 'POST', body: JSON.stringify({ name: $('new-hostel-name').value }) }); $('new-hostel-name').value = ''; await fill(); toast('Hostel added.'); }
    catch (err) { feedback(err.message, true); }
  });
  $('assign-hostel-staff-btn')?.addEventListener('click', async () => {
    try {
      const hostelId = $('setup-hostel').value, userId = $('setup-hostel-staff').value;
      if (!hostelId || !userId) throw new Error('Choose both a hostel and a supervisor.');
      await campusApi(`/api/hostels/${hostelId}/staff`, { method: 'POST', body: JSON.stringify({ userId }) }); toast('Supervisor assigned.');
    } catch (err) { feedback(err.message, true); }
  });
}

async function loadGateRoster() {
  try {
    const roster = await campusApi('/api/campus/roster');
    activeGateRoster = roster;
    drawGateRoster(roster);
    wireGateForm(recordGate);
  } catch (err) { $('gate-roster').innerHTML = `<p class="form-feedback error">${esc(err.message)}</p>`; }
}

async function recordGate(payload) {
  const event = await campusApi('/api/gate/checkin', { method: 'POST', body: JSON.stringify(payload) });
  const student = activeGateRoster.find(row =>
    String(row.admission_no).trim().toLowerCase() === payload.admissionNumber.toLowerCase());
  if (student) student.last_gate_event = event;
  drawGateRoster(activeGateRoster);
  toast(`Check-in saved · parent SMS ${event.parent_sms_status}.`);
  window.dispatchEvent(new CustomEvent('hma:gate-event', { detail: event }));
}

async function loadHostelDashboard() {
  const root = $('hostel-dashboard');
  try {
    const hostels = await campusApi('/api/hostel/dashboard');
    if (!hostels.length) { root.innerHTML = '<p class="muted-cell">No hostel is assigned to your account yet.</p>'; return; }
    root.innerHTML = hostels.map(h => `<div class="mt16"><div class="panel-heading"><h3>${esc(h.name)}</h3><span class="read-only-badge">${esc(h.date)} · ${h.summary.checked_in_count} check-ins · ${h.summary.auto_checkout_count} automatic close-outs</span></div><div class="table-wrap mt8"><table><thead><tr><th>Boarder</th><th>Class</th><th>Presence</th><th>Update</th></tr></thead><tbody>${h.roster.map(s => `<tr data-hostel-student="${s.id}" data-hostel-id="${h.id}"><td>${esc(s.name || 'Student')} <small class="muted-cell">${esc(s.admission_no)}</small></td><td>${esc(s.class_name || '—')}</td><td data-presence>${s.presence === 'present' ? '<span class="status promoted">Present</span>' : '<span class="status review">Out</span>'}</td><td><button type="button" class="btn-sm-save" data-hostel-event="check_in" data-student="${s.id}" data-hostel="${h.id}">Check in</button> <button type="button" class="btn-sm-save" data-hostel-event="check_out" data-student="${s.id}" data-hostel="${h.id}">Check out</button></td></tr>`).join('')}</tbody></table></div></div>`).join('');
    $all('[data-hostel-event]').forEach(button => button.addEventListener('click', async () => {
      try {
        await campusApi('/api/hostel/presence', { method: 'POST', body: JSON.stringify({ hostelId: button.dataset.hostel, studentId: button.dataset.student, eventType: button.dataset.hostelEvent }) });
        toast('Hostel presence saved.'); await loadHostelDashboard();
      } catch (err) { feedback(err.message, true); }
    }));
  } catch (err) { root.innerHTML = `<p class="form-feedback error">${esc(err.message)}</p>`; }
}

async function loadPeriodsAndSwaps() {
  try {
    const periods = await campusApi('/api/teacher/periods');
    const root = $('period-attendance');
    root.innerHTML = periods.length ? periods.map(p => `<div class="mt16"><div class="panel-heading"><h3>${esc(p.subjects?.name || 'Subject')} · ${esc(p.classes?.class_name || 'Class')}</h3><span class="read-only-badge">${esc(p.slot.start_time)}–${esc(p.slot.end_time)}</span></div><div class="table-wrap mt8"><table><thead><tr><th>Student</th><th>Status</th><th>Mark</th></tr></thead><tbody>${p.students.map(s => `<tr><td>${esc(s.name || 'Student')} · ${esc(s.admission_no)}</td><td>${esc(s.status || 'Unmarked')}</td><td>${['present','absent','late','excused'].map(status => `<button type="button" class="btn-sm-save" data-period-mark="${status}" data-period="${p.id}" data-student="${s.id}">${status[0].toUpperCase()}${status.slice(1)}</button>`).join(' ')}</td></tr>`).join('')}</tbody></table></div></div>`).join('') : '<p class="muted-cell">No periods are assigned to you today.</p>';
    root.querySelectorAll('[data-period-mark]').forEach(button => button.addEventListener('click', async () => {
      try { await campusApi('/api/period-attendance', { method: 'POST', body: JSON.stringify({ timetableId: button.dataset.period, studentId: button.dataset.student, status: button.dataset.periodMark }) }); toast('Period attendance saved.'); await loadPeriodsAndSwaps(); }
      catch (err) { feedback(err.message, true); }
    }));
  } catch (err) { $('period-attendance').innerHTML = `<p class="form-feedback error">${esc(err.message)}</p>`; }
  $('swap-request-btn')?.addEventListener('click', async () => {
    try { await campusApi('/api/timetable-swaps', { method: 'POST', body: JSON.stringify({ timetableId: $('swap-period').value, coveringTeacherId: $('swap-teacher').value, reason: $('swap-reason').value }) }); toast('Cover request sent for approval.'); await loadPeriodsAndSwaps(); }
    catch (err) { feedback(err.message, true); }
  });
  try {
    const swaps = await campusApi('/api/timetable-swaps');
    $('swap-requests').innerHTML = swaps.length ? `<table><thead><tr><th>Period</th><th>Covering teacher</th><th>Reason</th><th>Status</th>${isAdmin(getCurrentUser()) ? '<th>Decision</th>' : ''}</tr></thead><tbody>${swaps.map(s => `<tr><td>${esc(s.timetables?.classes?.class_name || 'Class')} · ${esc(s.timetables?.subjects?.name || 'Subject')}</td><td>${esc(s.covering?.name || 'Teacher')}</td><td>${esc(s.reason)}</td><td>${esc(s.status)}</td>${isAdmin(getCurrentUser()) ? `<td>${s.status === 'pending' ? `<button class="btn-sm-save" data-swap-decision="approved" data-swap-id="${s.id}">Approve</button> <button class="btn-sm-save" data-swap-decision="rejected" data-swap-id="${s.id}">Reject</button>` : '—'}</td>` : ''}</tr>`).join('')}</tbody></table>` : '<p class="muted-cell">No class cover requests.</p>';
    $all('[data-swap-decision]').forEach(button => button.addEventListener('click', async () => {
      try { await campusApi(`/api/timetable-swaps/${button.dataset.swapId}/decision`, { method: 'POST', body: JSON.stringify({ status: button.dataset.swapDecision }) }); toast(`Cover ${button.dataset.swapDecision}.`); await loadPeriodsAndSwaps(); }
      catch (err) { feedback(err.message, true); }
    }));
  } catch (err) { $('swap-requests').innerHTML = `<p class="form-feedback error">${esc(err.message)}</p>`; }
}

window.addEventListener('hma:gate-event', () => { if (!$('view-campus')?.hidden && !isHostelStaff()) loadGateRoster(); });
window.addEventListener('hma:hostel-event', () => { if (!$('view-campus')?.hidden && !isGuard()) loadHostelDashboard(); });
window.addEventListener('hma:residence-updated', () => { if (!$('view-campus')?.hidden) renderCampus(); });
window.addEventListener('hma:swap-updated', () => { if (!$('view-campus')?.hidden) loadPeriodsAndSwaps(); });
window.addEventListener('hma:logout', () => { stopCampusEvents?.(); stopCampusEvents = null; });
