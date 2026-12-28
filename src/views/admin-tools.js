import { Data, Academic } from '../data/index.js';
import { $, esc, downloadCsv, gradeLabel, printReportPdf } from '../utils.js';
import { downloadOperationalReportPdf } from '../pdf/operationalReportPdf.js';

const listNames = items => items.slice(0, 3).map(item => item.name || item).join(', ') + (items.length > 3 ? ` +${items.length - 3}` : '');
const printable = value => String(value ?? '');
const safeHtml = value => esc(printable(value));
const inDateRange = (dateText, from, to) => {
  const day = String(dateText || '').slice(0, 10);
  if (from && day && day < from) return false;
  if (to && day && day > to) return false;
  return true;
};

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

function attendanceStats(student, term, range = {}) {
  const daily = Data.dailyAttendance(term);
  const dates = Data.dailyAttendanceDates(term);
  let present = 0, late = 0, absent = 0, marked = 0;
  Object.entries(daily).forEach(([week, byStudent]) => {
    const statuses = byStudent[String(student.id)] || [];
    const stamps = dates[week]?.[String(student.id)] || [];
    const hasDatedMarks = stamps.some(Boolean);
    statuses.forEach((status, index) => {
      if (!['present', 'late', 'absent'].includes(status)) return;
      const date = stamps[index];
      if (hasDatedMarks && date && !inDateRange(date, range.from, range.to)) return;
      marked++;
      if (status === 'present') present++;
      else if (status === 'late') late++;
      else absent++;
    });
  });
  return { present, late, absent, marked, pct: marked ? Math.round((present + late) / marked * 100) : 0 };
}

function attendanceRegisterRows(classId, term, summary = false, range = {}) {
  const klass = Data.cls(classId);
  const students = Data.studentsByClass(classId);
  const daily = Data.dailyAttendance(term);
  const dates = Data.dailyAttendanceDates(term);
  const rows = [];
  if (summary) {
    students.forEach(student => {
      const { present, late, absent, marked, pct } = attendanceStats(student, term, range);
      rows.push([student.admissionNo || '', student.name, present, late, absent, marked, marked ? `${pct}%` : '']);
    });
    return { title: `${klass?.name || 'Class'} attendance summary · Term ${term}`, headers: ['Admission no.', 'Student', 'Present', 'Late', 'Absent', 'Marked days', 'Attendance %'], rows };
  }
  Object.entries(daily).sort((a, b) => Number(a[0].slice(1)) - Number(b[0].slice(1))).forEach(([week, byStudent]) => {
    students.forEach(student => {
      const statuses = byStudent[String(student.id)] || [];
      const stamps = dates[week]?.[String(student.id)] || [];
      const hasDatedMarks = stamps.some(Boolean);
      statuses.forEach((status, index) => {
        const date = stamps[index];
        if (!date && !status) return;
        if (hasDatedMarks && date && !inDateRange(date, range.from, range.to)) return;
        rows.push([student.admissionNo || '', student.name, week, index + 1, date || '', status || 'Unmarked']);
      });
    });
  });
  return { title: `${klass?.name || 'Class'} attendance register · Term ${term}`, headers: ['Admission no.', 'Student', 'Week', 'Day', 'Date', 'Status'], rows };
}

function lowAttendanceRows(classId, term, threshold, range = {}) {
  const klass = Data.cls(classId);
  const students = classId ? Data.studentsByClass(classId) : Data.students().filter(student => student.status !== 'archived');
  const rows = students.map(student => ({ student, stats: attendanceStats(student, term, range) }))
    .filter(({ stats }) => stats.marked > 0 && stats.pct < threshold)
    .sort((a, b) => a.stats.pct - b.stats.pct)
    .map(({ student, stats }) => [Data.cls(student.classId)?.name || '', student.admissionNo || '', student.name,
      stats.present, stats.late, stats.absent, stats.marked, `${stats.pct}%`]);
  return {
    title: `Attendance below ${threshold}% · Term ${term}`,
    headers: ['Class', 'Admission no.', 'Student', 'Present', 'Late', 'Absent', 'Marked days', 'Attendance %'],
    rows
  };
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

async function feeDefaultersRows({ from, to, classId } = {}) {
  const ledger = await Data.feeLedger();
  const due = ledger.fees.filter(fee => fee.outstanding > 0 && inDateRange(fee.createdAt, from, to));
  return {
    title: 'Fee defaulters',
    headers: ['Admission no.', 'Student', 'Class', 'Fee', 'Term', 'Amount due', 'Paid', 'Balance'],
    rows: due.map(fee => {
      const record = Data.student(fee.studentId);
      if (classId && String(record?.classId) !== String(classId)) return null;
      return [record?.admissionNo || '', record?.name || `Student ${fee.studentId}`, Data.cls(record?.classId)?.name || '',
        fee.label, fee.termId || '', fee.amountDue, fee.amountPaid, fee.outstanding];
    }).filter(Boolean)
  };
}

async function arrearsByClassRows({ classId, term, from, to } = {}) {
  const ledger = await Data.feeLedger();
  const termRow = (Data.session().terms || []).find(item => Number(item.term) === Number(term));
  const groups = new Map();
  ledger.fees.forEach(fee => {
    if (fee.outstanding <= 0 || !inDateRange(fee.createdAt, from, to)) return;
    if (termRow?._id && fee.termId && fee.termId !== String(termRow._id)) return;
    const student = Data.student(fee.studentId);
    if (classId && String(student?.classId) !== String(classId)) return;
    const className = Data.cls(student?.classId)?.name || 'Unassigned';
    const termName = fee.termId && String(fee.termId) === String(termRow?._id)
      ? (termRow?.name || `Term ${term}`) : (fee.termId ? `Term ID ${fee.termId}` : 'No term');
    const key = `${className}||${termName}`;
    const entry = groups.get(key) || { className, termName, students: new Set(), due: 0, paid: 0, balance: 0 };
    entry.students.add(String(fee.studentId));
    entry.due += Number(fee.amountDue) || 0;
    entry.paid += Number(fee.amountPaid) || 0;
    entry.balance += Number(fee.outstanding) || 0;
    groups.set(key, entry);
  });
  const rows = [...groups.values()]
    .sort((a, b) => b.balance - a.balance || a.className.localeCompare(b.className))
    .map(entry => [entry.className, entry.termName, entry.students.size, entry.due, entry.paid, entry.balance]);
  return {
    title: `Arrears by class / term · Term ${term}`,
    headers: ['Class', 'Term', 'Students with arrears', 'Total due', 'Total paid', 'Total balance'],
    rows
  };
}

function printReport(report) {
  const existing = document.getElementById('report-drawer');
  const prevDisplay = existing?.style.display;
  if (existing) existing.style.display = 'none';
  const drawer = document.createElement('div');
  drawer.className = 'report-drawer temp-print-drawer';
  drawer.innerHTML = `<div class="drawer"><div class="drawer-content">
    <p class="eyebrow">${safeHtml(Data.activeSchool()?.name || 'School')}</p>
    <h2>${safeHtml(report.title)}</h2>
    ${report.subtitle ? `<p class="drawer-meta">${safeHtml(report.subtitle)}</p>` : ''}
    <div class="table-wrap fit-table-wrap"><table><thead><tr>${report.headers.map(cell => `<th>${safeHtml(cell)}</th>`).join('')}</tr></thead>
    <tbody>${report.rows.map(row => `<tr>${row.map(cell => `<td>${safeHtml(cell)}</td>`).join('')}</tr>`).join('') ||
      `<tr><td colspan="${report.headers.length || 1}">No records found.</td></tr>`}</tbody></table></div>
  </div></div>`;
  document.body.appendChild(drawer);
  const cleanup = () => {
    drawer.remove();
    if (existing) existing.style.display = prevDisplay || '';
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  try { printReportPdf(report.title, 'printing-report'); }
  catch (error) { cleanup(); throw error; }
}

const DATED_KINDS = new Set(['attendance-register', 'attendance-summary', 'low-attendance', 'fees', 'arrears-by-class']);
const CLASS_REQUIRED_KINDS = new Set(['broadsheet', 'attendance-register', 'attendance-summary']);

export function renderAdminReports() {
  const kind = $('admin-report-kind');
  if (!kind) return;
  const klass = $('admin-report-class');
  const student = $('admin-report-student');
  const term = $('admin-report-term');
  const threshold = $('admin-report-threshold');
  const from = $('admin-report-from');
  const to = $('admin-report-to');
  const status = $('admin-report-status');
  const preview = $('admin-report-preview');
  if (!klass || !student || !term || !status) return;

  klass.innerHTML = '<option value="">All classes</option>' +
    Data.classes().map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');
  student.innerHTML = Data.students().map(item => `<option value="${esc(item.id)}">${esc(item.name)} · ${esc(item.admissionNo || 'No admission no.')}</option>`).join('');
  term.innerHTML = (Data.session().terms || []).map(item => `<option value="${item.term}" ${Number(item.term) === Number(Data.currentTerm()) ? 'selected' : ''}>${esc(item.name)}</option>`).join('');

  const fields = {
    class: $('admin-report-class-field'), student: $('admin-report-student-field'),
    term: $('admin-report-term-field'), threshold: $('admin-report-threshold-field'),
    dates: $('admin-report-date-fields')
  };
  const refreshScope = () => {
    const value = kind.value;
    if (fields.class) fields.class.hidden = value === 'student' || value === 'fees';
    if (fields.student) fields.student.hidden = value !== 'student';
    if (fields.term) fields.term.hidden = value === 'class-list';
    if (fields.threshold) fields.threshold.hidden = value !== 'low-attendance';
    if (fields.dates) fields.dates.hidden = !DATED_KINDS.has(value);
    const allOption = klass.querySelector('option[value=""]');
    if (allOption) allOption.hidden = CLASS_REQUIRED_KINDS.has(value);
    if (CLASS_REQUIRED_KINDS.has(value) && !klass.value) klass.selectedIndex = 1;
  };
  kind.onchange = refreshScope;
  refreshScope();

  const range = () => ({ from: from?.value || null, to: to?.value || null });
  const subtitle = () => {
    const dates = range();
    const parts = [];
    if (dates.from || dates.to) parts.push(`From ${dates.from || 'start'} to ${dates.to || 'today'}`);
    return parts.join(' · ');
  };
  const getReport = async () => {
    const classId = klass.value;
    const termNum = Number(term.value || Data.currentTerm());
    const period = range();
    if (CLASS_REQUIRED_KINDS.has(kind.value) && !classId) throw new Error('Select a class for this report.');
    let report;
    switch (kind.value) {
      case 'broadsheet': report = classReportRows(classId, termNum); break;
      case 'attendance-register': report = attendanceRegisterRows(classId, termNum, false, period); break;
      case 'attendance-summary': report = attendanceRegisterRows(classId, termNum, true, period); break;
      case 'low-attendance': report = lowAttendanceRows(classId, termNum, Math.max(1, Math.min(100, Number(threshold?.value) || 75)), period); break;
      case 'class-list': report = classListRows(classId || null); break;
      case 'student':
        if (!student.value) throw new Error('Select a student for this report.');
        report = studentResultRows(student.value, termNum);
        break;
      case 'fees': report = await feeDefaultersRows({ ...period, classId }); break;
      case 'arrears-by-class': report = await arrearsByClassRows({ classId, term: termNum, ...period }); break;
      default: report = classReportRows(classId, termNum);
    }
    return { ...report, subtitle: subtitle() };
  };

  const buttons = ['admin-report-preview', 'admin-report-csv', 'admin-report-pdf', 'admin-report-print']
    .map(id => $(id)).filter(Boolean);
  const withBusy = async (action) => {
    buttons.forEach(button => { button.disabled = true; });
    status.textContent = 'Preparing report…';
    try {
      await action();
    } catch (error) {
      status.textContent = error.message || 'Could not create report.';
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  };
  const showPreview = report => {
    if (!preview) return;
    preview.hidden = false;
    $('admin-report-title').textContent = report.title;
    $('admin-report-meta').textContent = [report.subtitle, `${report.rows.length} row${report.rows.length === 1 ? '' : 's'}`]
      .filter(Boolean).join(' · ');
    $('admin-report-table').innerHTML = `<thead><tr>${report.headers.map(cell => `<th>${safeHtml(cell)}</th>`).join('')}</tr></thead>
      <tbody>${report.rows.map(row => `<tr>${row.map(cell => `<td>${safeHtml(cell)}</td>`).join('')}</tr>`).join('') ||
      `<tr><td colspan="${report.headers.length || 1}" class="muted-cell">No records found.</td></tr>`}</tbody>`;
  };

  if ($('admin-report-preview')) {
    $('admin-report-preview').onclick = () => withBusy(async () => {
      const report = await getReport();
      showPreview(report);
      status.textContent = `Preview ready: ${report.rows.length} row${report.rows.length === 1 ? '' : 's'}.`;
    });
  }
  if ($('admin-report-csv')) {
    $('admin-report-csv').onclick = () => withBusy(async () => {
      const report = await getReport();
      showPreview(report);
      downloadCsv(`${report.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`, [report.headers, ...report.rows]);
      status.textContent = `Downloaded ${report.rows.length} row${report.rows.length === 1 ? '' : 's'} as CSV.`;
    });
  }
  if ($('admin-report-pdf')) {
    $('admin-report-pdf').onclick = () => withBusy(async () => {
      const report = await getReport();
      showPreview(report);
      const brand = Data.activeSchool() || {};
      await downloadOperationalReportPdf({ brand, ...report });
      status.textContent = 'Downloaded branded PDF.';
    });
  }
  if ($('admin-report-print')) {
    $('admin-report-print').onclick = () => withBusy(async () => {
      const report = await getReport();
      showPreview(report);
      printReport(report);
      status.textContent = 'Opened print dialog.';
    });
  }
}

// Kept for callers that previously bound reports from the Overview page.
export const bindOperationalReports = renderAdminReports;
