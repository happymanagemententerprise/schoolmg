import { Data } from '../data/index.js';
import { parseCsv, csvRowsToObjects } from '../csv.js';
import { $, esc, downloadCsv, toast } from '../utils.js';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^\+?[0-9][0-9\s().-]{5,18}$/;
const normalized = value => String(value || '').trim().toLowerCase();
const phoneDigits = value => String(value || '').replace(/\D/g, '');
const pick = (row, ...keys) => keys.map(key => row[key]).find(value => value != null && String(value).trim() !== '') || '';

function validateCsv(kind, rows) {
  const issues = new Map();
  const add = (line, message) => issues.set(line, [...(issues.get(line) || []), message]);
  const admissions = new Map(Data.students().map(student => [normalized(student.admissionNo), student]));
  const emails = new Set(Data.users().map(user => normalized(user.email)).filter(Boolean));
  const phones = new Set(Data.users().map(user => phoneDigits(user.phone)).filter(Boolean));
  const classes = new Map(Data.classes().map(klass => [normalized(klass.name), klass]));
  const subjectCodes = new Set(Data.subjects().map(subject => normalized(subject.code)).filter(Boolean));
  const subjectNames = new Set(Data.subjects().map(subject => normalized(subject.name)));
  const batchAdmissions = new Set(), batchEmails = new Set(), batchPhones = new Set();
  const batchClasses = new Set(), batchSubjectCodes = new Set(), batchSubjectNames = new Set();

  rows.forEach(row => {
    const line = row.__line;
    const name = pick(row, 'name', 'fullname', 'studentname', 'parentname', 'teachername');
    const email = normalized(pick(row, 'email', 'emailaddress'));
    const phone = pick(row, 'phone', 'phonenumber', 'mobile');
    if (['students', 'parents', 'teachers'].includes(kind)) {
      if (!name) add(line, 'Name is required.');
      if (!email || !emailPattern.test(email)) add(line, 'Enter a valid email address.');
      else if (emails.has(email) || batchEmails.has(email)) add(line, 'Email already exists in this school or import file.');
      if (email) batchEmails.add(email);
      if (phone && !phonePattern.test(phone)) add(line, 'Enter a valid phone number.');
      const digits = phoneDigits(phone);
      if (digits && (phones.has(digits) || batchPhones.has(digits))) add(line, 'Phone number already exists in this school or import file.');
      if (digits) batchPhones.add(digits);
    }
    if (kind === 'parents') {
      const children = pick(row, 'children', 'childadmissionnos', 'studentadmissionnos').split(/[;|]/).map(normalized).filter(Boolean);
      children.forEach(admission => { if (!admissions.has(admission)) add(line, `Child admission number ${admission} was not found. Import students first.`); });
    }
    if (kind === 'students') {
      const admission = normalized(pick(row, 'admissionno', 'admissionnumber', 'admissionid'));
      const className = normalized(pick(row, 'class', 'classname', 'classnameorid'));
      if (!admission) add(line, 'Admission number is required.');
      else if (admissions.has(admission) || batchAdmissions.has(admission)) add(line, 'Admission number already exists in this school or import file.');
      if (admission) batchAdmissions.add(admission);
      if (!className || !classes.has(className) && !batchClasses.has(className)) add(line, 'Class is missing or does not match an existing class. Import classes first.');
      const parentEmail = normalized(pick(row, 'parentemail', 'guardianemail'));
      if (parentEmail) {
        if (!emailPattern.test(parentEmail)) add(line, 'Parent email must be valid.');
        else if (!Data.users().some(user => normalized(user.email) === parentEmail && user.role === 'Parent')) add(line, 'Parent email must match an existing parent account. Import parents first.');
      }
    }
    if (kind === 'classes') {
      const className = normalized(pick(row, 'name', 'classname'));
      if (!className) add(line, 'Class name is required.');
      else if (classes.has(className) || batchClasses.has(className)) add(line, 'Class already exists in this school or import file.');
      batchClasses.add(className);
      const level = String(pick(row, 'level') || 'BOTH').toUpperCase();
      if (!['JSS', 'SS', 'BOTH'].includes(level)) add(line, 'Level must be JSS, SS, or BOTH.');
    }
    if (kind === 'subjects') {
      const code = normalized(pick(row, 'code', 'subjectcode'));
      const subjectName = normalized(pick(row, 'name', 'subject', 'subjectname'));
      if (!subjectName) add(line, 'Subject name is required.');
      if (!code) add(line, 'Subject code is required.');
      else if (subjectCodes.has(code) || batchSubjectCodes.has(code)) add(line, 'Subject code already exists in this school or import file.');
      if (subjectName && (subjectNames.has(subjectName) || batchSubjectNames.has(subjectName))) add(line, 'Subject name already exists in this school or import file.');
      batchSubjectCodes.add(code);
      batchSubjectNames.add(subjectName);
      const level = String(pick(row, 'level') || 'BOTH').toUpperCase();
      if (!['JSS', 'SS', 'BOTH'].includes(level)) add(line, 'Level must be JSS, SS, or BOTH.');
    }
  });
  return issues;
}

function displayRow(kind, row) {
  if (kind === 'students') return [row.__line, pick(row, 'name', 'fullname'), pick(row, 'admissionno', 'admissionnumber'), pick(row, 'class', 'classname'), pick(row, 'email', 'emailaddress'), pick(row, 'parentemail', 'guardianemail')];
  if (kind === 'parents') return [row.__line, pick(row, 'name', 'fullname'), pick(row, 'email', 'emailaddress'), pick(row, 'phone', 'phonenumber')];
  if (kind === 'teachers') return [row.__line, pick(row, 'name', 'fullname'), pick(row, 'email', 'emailaddress'), pick(row, 'staffrole', 'role') || 'Subject Teacher'];
  if (kind === 'classes') return [row.__line, pick(row, 'name', 'classname'), pick(row, 'level') || 'BOTH', pick(row, 'stream', 'group')];
  return [row.__line, pick(row, 'name', 'subject', 'subjectname'), pick(row, 'code', 'subjectcode'), pick(row, 'level') || 'BOTH'];
}

async function createRow(kind, row) {
  const name = pick(row, 'name', 'fullname', 'studentname', 'parentname', 'teachername');
  const email = pick(row, 'email', 'emailaddress').trim();
  const phone = pick(row, 'phone', 'phonenumber', 'mobile').trim() || null;
  const password = Data.generateTempPassword();
  if (kind === 'students') {
    const admissionNo = pick(row, 'admissionno', 'admissionnumber', 'admissionid').trim();
    const klass = Data.classes().find(item => normalized(item.name) === normalized(pick(row, 'class', 'classname')));
    if (!klass) throw new Error('Class not found. Import classes first.');
    const student = await Data.addStudent({ name, classId: klass.id, admissionNo, email, phone, password, gender: String(pick(row, 'gender') || 'M').toUpperCase() });
    const parentEmail = normalized(pick(row, 'parentemail', 'guardianemail'));
    if (parentEmail) {
      const parent = Data.users().find(user => normalized(user.email) === parentEmail && user.role === 'Parent');
      if (!parent) throw new Error('Parent account was not found after validation.');
      await Data.setParentChildren(parent.id, [...(parent.childIds || []), student.id]);
    }
  } else if (kind === 'parents') {
    const admissionIds = pick(row, 'children', 'childadmissionnos', 'studentadmissionnos').split(/[;|]/).map(value => normalized(value)).filter(Boolean);
    const childIds = admissionIds.map(admission => Data.students().find(student => normalized(student.admissionNo) === admission)?.id).filter(Boolean);
    await Data.addUser({ name, email, phone, password, role: 'Parent', tone: 'blue', childIds });
  } else if (kind === 'teachers') {
    const staffRole = pick(row, 'staffrole', 'role') || 'Subject Teacher';
    if (!['Subject Teacher', 'Class Teacher', 'HOD'].includes(staffRole)) throw new Error('Staff role must be Subject Teacher, Class Teacher, or HOD.');
    await Data.addUser({ name, email, phone, password, role: staffRole, tone: 'blue' });
  } else if (kind === 'classes') {
    const klass = await Data.addClass({
      name: pick(row, 'name', 'classname').trim(),
      level: String(pick(row, 'level') || 'BOTH').toUpperCase(),
      stream: pick(row, 'stream', 'group').trim() || null,
      year: pick(row, 'year') ? Number(pick(row, 'year')) : null
    }, { strict: !Data.isDemoMode() });
    if (!Data.isDemoMode() && /^CL/.test(String(klass?.id))) throw new Error('Class was not saved to the database.');
  } else {
    const subject = await Data.addSubject({
      name: pick(row, 'name', 'subject', 'subjectname').trim(),
      code: pick(row, 'code', 'subjectcode').trim().toUpperCase(),
      level: String(pick(row, 'level') || 'BOTH').toUpperCase(),
      group: pick(row, 'group', 'stream').trim() || 'General',
      type: String(pick(row, 'type') || '').toLowerCase() === 'core' ? 'core' : 'additional'
    }, { strict: !Data.isDemoMode() });
    if (!Data.isDemoMode() && /^SUB/.test(String(subject?.id))) throw new Error('Subject was not saved to the database.');
  }
  return ['students', 'parents', 'teachers'].includes(kind) ? { name, email, password } : null;
}

export function bindSchoolCsvImport() {
  const root = $('school-csv-import');
  if (!root || root.dataset.wired) return;
  root.dataset.wired = 'true';
  const kind = $('school-csv-kind');
  const file = $('school-csv-file');
  const preview = $('school-csv-preview');
  const importButton = $('school-csv-import-button');
  const status = $('school-csv-status');
  $('school-csv-help').textContent = 'Parents may list child admission numbers separated by semicolons. New accounts receive temporary passwords that can be downloaded after import.';
  let rows = [];
  let validation = new Map();

  $('school-csv-template').onclick = () => {
    const templates = {
      students: [['name','email','phone','class','admissionNo','gender','parentEmail']],
      parents: [['name','email','phone','children']],
      teachers: [['name','email','phone','staffRole']],
      classes: [['name','level','stream','year']],
      subjects: [['name','code','level','group','type']]
    };
    downloadCsv(`school_${kind.value}_template.csv`, templates[kind.value]);
  };
  file.onchange = async () => {
    rows = []; validation = new Map();
    preview.innerHTML = '';
    importButton.disabled = true;
    status.hidden = true;
    $('school-csv-credentials').hidden = true;
    const selected = file.files?.[0];
    if (!selected) return;
    if (selected.size > 5 * 1024 * 1024) { status.hidden = false; status.textContent = 'Choose a CSV file smaller than 5 MB.'; return; }
    try {
      const objects = csvRowsToObjects(parseCsv(await selected.text()));
      if (!objects.length) throw new Error('The CSV has a header row but no data rows.');
      rows = objects;
      validation = validateCsv(kind.value, rows);
      const labels = kind.value === 'students' ? ['Row','Name','Admission no.','Class','Email','Parent email']
        : kind.value === 'parents' ? ['Row','Name','Email','Phone']
        : kind.value === 'teachers' ? ['Row','Name','Email','Role']
        : kind.value === 'classes' ? ['Row','Class','Level','Stream'] : ['Row','Subject','Code','Level'];
      preview.innerHTML = `<div class="table-wrap mt8"><table><thead><tr>${labels.map(label => `<th>${esc(label)}</th>`).join('')}<th>Validation</th></tr></thead><tbody>${rows.slice(0, 100).map(row => {
        const rowIssues = validation.get(row.__line) || [];
        return `<tr>${displayRow(kind.value, row).map(value => `<td>${esc(value)}</td>`).join('')}<td>${rowIssues.length ? `<span class="status repeat">${esc(rowIssues.join(' '))}</span>` : '<span class="status promoted">Ready</span>'}</td></tr>`;
      }).join('')}</tbody></table></div>${rows.length > 100 ? `<p class="role-muted">Showing first 100 of ${rows.length} rows. All rows are validated before import.</p>` : ''}`;
      const invalidCount = validation.size;
      status.hidden = false;
      status.textContent = `${rows.length} rows read. ${invalidCount ? `${invalidCount} row${invalidCount === 1 ? '' : 's'} need correction.` : 'All rows pass validation.'}`;
      importButton.disabled = invalidCount > 0;
    } catch (error) {
      status.hidden = false;
      status.textContent = error.message || 'Could not read this CSV.';
    }
  };
  kind.onchange = () => { if (file.files?.[0]) file.onchange(); };
  importButton.onclick = async () => {
    if (!rows.length || validation.size) return;
    importButton.disabled = true;
    importButton.textContent = 'Importing…';
    const credentials = [];
    const failures = [];
    for (const row of rows) {
      try {
        const credential = await createRow(kind.value, row);
        if (credential) credentials.push(credential);
      } catch (error) {
        failures.push([row.__line, error.message || 'Import failed.']);
      }
    }
    if (credentials.length) {
      $('school-csv-credentials').hidden = false;
      $('school-csv-credentials').onclick = () => downloadCsv('school-import-temporary-credentials.csv', [['Name','Email','Temporary password'], ...credentials.map(item => [item.name,item.email,item.password])]);
    }
    status.hidden = false;
    status.textContent = `${rows.length - failures.length} of ${rows.length} rows imported.${failures.length ? ` ${failures.length} failed. ${failures.map(([line, message]) => `Row ${line}: ${message}`).join(' ')}` : ' Export temporary credentials before closing this page.'}`;
    toast(`${rows.length - failures.length} ${kind.value} rows imported.${failures.length ? ` ${failures.length} failed.` : ''}`, failures.length ? 'error' : 'success');
    if (!failures.length) { rows = []; file.value = ''; preview.innerHTML = ''; }
    importButton.textContent = 'Import valid rows';
    importButton.disabled = true;
  };
}
