import { Data, Academic } from '../data/index.js';
import { $, esc, downloadCsv, gradeLabel } from '../utils.js';

const listNames = items => items.slice(0, 3).map(item => item.name || item).join(', ') + (items.length > 3 ? ` +${items.length - 3}` : '');
const printable = value => String(value ?? '');

export function renderHealthChecks() {
  const root = $('admin-health-checks');
  if (!root) return;
  const students = Data.students().filter(student => student.status !== 'archived');
  const users = Data.users();
  const parents = users.filter(user => user.role === 'Parent');
  const teachers = Data.teachers();
  const classes = Data.classes().filter(klass => klass.selectionMode !== 'pool');
  const issues = [];
  const add = (label, list) => { if (list.length) issues.push({ label, count: list.length, examples: listNames(list) }); };
  add('Students missing admission number', students.filter(student => !String(student.admissionNo || '').trim()));
  add('Students missing class', students.filter(student => !student.classId || !Data.cls(student.classId)));
  add('Students without a linked parent', students.filter(student => !parents.some(parent => (parent.childIds || []).some(id => String(id) === String(student.id)))));
  const admissionGroups = new Map();
  students.forEach(student => {
    const key = String(student.admissionNo || '').trim().toLowerCase();
    if (key) admissionGroups.set(key, [...(admissionGroups.get(key) || []), student]);
  });
  add('Duplicate admission numbers', [...admissionGroups.values()].filter(group => group.length > 1).map(group => `${group[0].admissionNo} (${group.length})`));
  const phoneGroups = new Map();
  users.forEach(user => {
    const key = String(user.phone || '').replace(/\D/g, '');
    if (key) phoneGroups.set(key, [...(phoneGroups.get(key) || []), user]);
  });
  add('Duplicate phone numbers', [...phoneGroups.values()].filter(group => group.length > 1).map(group => `${group[0].phone} (${group.length})`));
  add('Teachers without class or subject assignment', teachers.filter(teacher =>
    !classes.some(klass => String(klass.classTeacherId) === String(teacher.id)) &&
    !Data.teacherSubjects().some(link => String(link.teacherId) === String(teacher.id))
  ));
  add('Classes without a class teacher', classes.filter(klass => !klass.classTeacherId));
  const terms = Data.session().terms || [];
  const unpublished = [];
  students.forEach(student => {
    const scores = Data.studentScores(student.id);
    for (const [subjectId, byTerm] of Object.entries(scores)) {
      for (const [termKey, entry] of Object.entries(byTerm || {})) {
        const term = Number(termKey);
        if (entry && (entry.midterm != null || entry.test != null || entry.exam != null) && terms.some(item => Number(item.term) === term) && !Data.published(term)) {
          unpublished.push(`${student.name} · ${Data.subject(subjectId)?.name || 'Subject'} · Term ${term}`);
        }
      }
    }
  });
  add('Saved results not published', unpublished);
  root.innerHTML = `<div class="panel-heading"><div><p class="eyebrow">Data quality</p><h2>Health checks</h2><p class="subcopy">Checks run against current school records.</p></div><span class="status ${issues.length ? 'review' : 'promoted'}">${issues.length ? `${issues.length} checks need attention` : 'All checks clear'}</span></div>
    ${issues.length ? `<div class="health-check-list">${issues.map(issue => `<div class="health-check-row"><strong>${esc(issue.label)}</strong><span class="status repeat">${issue.count}</span><small>${esc(issue.examples || 'Review records')}</small></div>`).join('')}</div>` : '<p class="role-muted mt16">No missing links, duplicates, unassigned teachers, unassigned classes, or unpublished saved results were found.</p>'}`;
}

function classReportRows(classId, term) {
  const klass = Data.cls(classId);
  const report = Academic.classReport(classId, term);
  const headers = ['Admission no.', 'Student', ...report.subjects.flatMap(subject => [
    `${subject.name} midterm`, `${subject.name} CA`, `${subject.name} exam`, `${subject.name} total`
  ]), 'Average', 'Status'];
  const rows = report.students.map(student => [student.student.admissionNo || '', student.student.name,
    ...student.rows.flatMap(score => [score.midterm ?? '', score.ca ?? '', score.exam ?? '', score.score ?? '']), student.average, student.status]);
  return { title: `${klass?.name || 'Class'} broadsheet · Term ${term}`, headers, rows };
}

function classListRows(classId) {
  const klass = Data.cls(classId);
  const students = classId ? Data.studentsByClass(classId) : Data.students();
  return { title: `${klass?.name || 'School'} class list`, headers: ['Class', 'Admission no.', 'Student', 'Gender', 'Status'],
    rows: students.map(student => [Data.cls(student.classId)?.name || '', student.admissionNo || '', student.name, student.gender || '', student.status || 'active']) };
}

function attendanceRegisterRows(classId, term, summary = false) {
  const klass = Data.cls(classId);
  const students = Data.studentsByClass(classId);
  const daily = Data.dailyAttendance(term);
  const rows = [];
  if (summary) {
    students.forEach(student => {
      let present = 0, late = 0, absent = 0, marked = 0;
      Object.values(daily).forEach(byStudent => (byStudent[String(student.id)] || []).forEach(status => {
        if (!status) return;
        marked++;
        if (status === 'present') present++;
        else if (status === 'late') late++;
        else if (status === 'absent') absent++;
      }));
      rows.push([student.admissionNo || '', student.name, present, late, absent, marked, marked ? `${Math.round((present + late) / marked * 100)}%` : '']);
    });
    return { title: `${klass?.name || 'Class'} attendance summary · Term ${term}`, headers: ['Admission no.', 'Student', 'Present', 'Late', 'Absent', 'Marked days', 'Attendance %'], rows };
  }
  Object.entries(daily).sort((a, b) => Number(a[0].slice(1)) - Number(b[0].slice(1))).forEach(([week, byStudent]) => {
    students.forEach(student => {
      const statuses = byStudent[String(student.id)] || [];
      statuses.forEach((status, index) => {
        rows.push([student.admissionNo || '', student.name, week, index + 1, Data.dailyAttendanceDates(term)?.[week]?.[String(student.id)]?.[index] || '', status || 'Unmarked']);
      });
    });
  });
  return { title: `${klass?.name || 'Class'} attendance register · Term ${term}`, headers: ['Admission no.', 'Student', 'Week', 'Day', 'Date', 'Status'], rows };
}

function studentResultRows(studentId, term) {
  const student = Data.student(studentId);
  const klass = student && Data.cls(student.classId);
  if (!student) return { title: 'Student results', headers: [], rows: [] };
  const scores = Academic.termScores(student.id, term);
  const profile = Data.user(student._userId || student.userId);
  return { title: `${student.name} result · Term ${term}`, headers: ['Student', 'Admission no.', 'Class', 'Gender', 'Phone', 'Email', 'Subject', 'Midterm', 'CA', 'Exam', 'Total', 'Grade', 'Published'],
    rows: scores.map(score => [student.name, student.admissionNo || '', klass?.name || '', student.gender || '', profile?.phone || '', profile?.email || '', score.name, score.midterm ?? '', score.ca ?? '', score.exam ?? '', score.score ?? '', score.score == null ? '' : gradeLabel(score.score), Data.published(term) ? 'Yes' : 'No']) };
}

function safeHtml(value) { return esc(printable(value)); }
function printReport(report, popup) {
  popup = popup || window.open('', '_blank', 'width=1000,height=760');
  if (!popup || popup.closed) throw new Error('Allow pop-ups to print this report.');
  popup.opener = null;
  popup.document.open();
  popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${safeHtml(report.title)}</title><style>
    body{font:12px Arial,sans-serif;color:#182a27;margin:24px}h1{font-size:19px;margin:0 0 8px}p{color:#566b66;margin:0 0 18px}button{padding:8px 14px;margin-bottom:16px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #b8c7c3;padding:6px;text-align:left;vertical-align:top}th{background:#eef4f2}thead{display:table-header-group}@media print{button{display:none}body{margin:0}}
  </style></head><body><button onclick="window.print()">Print / Save as PDF</button><h1>${safeHtml(report.title)}</h1><p>Generated ${safeHtml(new Date().toLocaleString('en-NG'))}</p><table><thead><tr>${report.headers.map(cell => `<th>${safeHtml(cell)}</th>`).join('')}</tr></thead><tbody>${report.rows.map(row => `<tr>${row.map(cell => `<td>${safeHtml(cell)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${report.headers.length || 1}">No records found.</td></tr>`}</tbody></table></body></html>`);
  popup.document.close();
}

export function bindOperationalReports() {
  const kind = $('admin-report-kind');
  const klass = $('admin-report-class');
  const student = $('admin-report-student');
  const term = $('admin-report-term');
  if (!kind || kind.dataset.wired) return;
  kind.dataset.wired = 'true';
  klass.innerHTML = Data.classes().map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');
  student.innerHTML = Data.students().map(item => `<option value="${esc(item.id)}">${esc(item.name)} · ${esc(item.admissionNo || 'No admission no.')}</option>`).join('');
  term.innerHTML = (Data.session().terms || []).map(item => `<option value="${item.term}" ${Number(item.term) === Number(Data.currentTerm()) ? 'selected' : ''}>${esc(item.name)}</option>`).join('');
  const refreshScope = () => { student.hidden = kind.value !== 'student'; klass.hidden = ['student','fees'].includes(kind.value); term.hidden = kind.value === 'class-list'; };
  kind.onchange = refreshScope;
  refreshScope();
  const getReport = async () => {
    const classId = klass.value;
    const termNum = Number(term.value || Data.currentTerm());
    switch (kind.value) {
      case 'broadsheet': return classReportRows(classId, termNum);
      case 'attendance-register': return attendanceRegisterRows(classId, termNum, false);
      case 'attendance-summary': return attendanceRegisterRows(classId, termNum, true);
      case 'class-list': return classListRows(classId || null);
      case 'student': return studentResultRows(student.value, termNum);
      case 'fees': {
        const ledger = await Data.feeLedger();
        const due = ledger.fees.filter(fee => fee.outstanding > 0);
        return { title: 'Fee defaulters', headers: ['Admission no.', 'Student', 'Class', 'Fee', 'Term', 'Amount due', 'Paid', 'Balance'],
          rows: due.map(fee => { const record = Data.student(fee.studentId); return [record?.admissionNo || '', record?.name || `Student ${fee.studentId}`, Data.cls(record?.classId)?.name || '', fee.label, fee.termId || '', fee.amountDue, fee.amountPaid, fee.outstanding]; }) };
      }
      default: return classReportRows(classId, termNum);
    }
  };
  $('admin-report-csv').onclick = async () => {
    const button = $('admin-report-csv');
    button.disabled = true;
    try {
      const report = await getReport();
      downloadCsv(`${report.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`, [report.headers, ...report.rows]);
    } catch (error) { $('admin-report-status').textContent = error.message || 'Could not create report.'; }
    finally { button.disabled = false; }
  };
  $('admin-report-pdf').onclick = async () => {
    const button = $('admin-report-pdf');
    const popup = window.open('', '_blank', 'width=1000,height=760');
    if (!popup) { $('admin-report-status').textContent = 'Allow pop-ups to print this report.'; return; }
    button.disabled = true;
    try { printReport(await getReport(), popup); }
    catch (error) { popup.close(); $('admin-report-status').textContent = error.message || 'Could not create report.'; }
    finally { button.disabled = false; }
  };
}
