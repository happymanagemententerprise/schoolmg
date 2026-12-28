import { Data } from '../data/index.js';
import { parseCsv, csvRowsToObjects } from '../csv.js';
import { $, esc, downloadCsv, toast } from '../utils.js';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^\+?[0-9][0-9\s().-]{5,18}$/;
const normalized = value => String(value || '').trim().toLowerCase();
const phoneDigits = value => String(value || '').replace(/\D/g, '');
const pick = (row, ...keys) => keys.map(key => row[key]).find(value => value != null && String(value).trim() !== '') || '';
const accountOfMatch = (kind, matchId) => {
  if (!matchId) return null;
  if (kind === 'students') {
    const student = Data.student(matchId);
    return student?._userId ? Data.user(student._userId) : Data.users().find(user => String(user.studentId) === String(matchId)) || null;
  }
  return Data.user(matchId);
};

function childIdsFromRow(row) {
  return pick(row, 'children', 'childadmissionnos', 'studentadmissionnos')
    .split(/[;|]/).map(normalized).filter(Boolean)
    .map(admission => Data.students().find(student => normalized(student.admissionNo) === admission)?.id)
    .filter(Boolean).map(String);
}

// Match a CSV row to an existing school record. Students match on admission
// number (or email), people on email, classes on name, subjects on code/name.
function matchExisting(kind, row) {
  if (kind === 'students') {
    const admission = normalized(pick(row, 'admissionno', 'admissionnumber', 'admissionid'));
    const email = normalized(pick(row, 'email', 'emailaddress'));
    let student = admission ? Data.students().find(s => normalized(s.admissionNo) === admission) : null;
    if (!student && email) {
      const user = Data.users().find(u => normalized(u.email) === email && u.role === 'Student');
      if (user?.studentId) student = Data.student(user.studentId);
    }
    return student ? { matchId: student.id, label: `${student.name} (${student.admissionNo || 'no admission no.'})` } : null;
  }
  if (kind === 'parents' || kind === 'teachers') {
    const email = normalized(pick(row, 'email', 'emailaddress'));
    if (!email) return null;
    const user = Data.users().find(u => normalized(u.email) === email &&
      (kind === 'parents' ? u.role === 'Parent' : ['Subject Teacher', 'Class Teacher', 'HOD'].includes(u.role)));
    return user ? { matchId: user.id, label: `${user.name} (${user.email})` } : null;
  }
  if (kind === 'classes') {
    const name = normalized(pick(row, 'name', 'classname'));
    const klass = name ? Data.classes().find(c => normalized(c.name) === name) : null;
    return klass ? { matchId: klass.id, label: klass.name } : null;
  }
  const code = normalized(pick(row, 'code', 'subjectcode'));
  const name = normalized(pick(row, 'name', 'subject', 'subjectname'));
  const subject = (code && Data.subjects().find(s => normalized(s.code) === code)) ||
    (name && Data.subjects().find(s => normalized(s.name) === name));
  return subject ? { matchId: subject.id, label: `${subject.name} (${subject.code})` } : null;
}

function validateCsv(kind, rows) {
  const issues = new Map();
  const add = (line, message) => issues.set(line, [...(issues.get(line) || []), message]);
  const admissions = new Map(Data.students().map(student => [normalized(student.admissionNo), student]).filter(([key]) => key));
  const emails = new Set(Data.users().map(user => normalized(user.email)).filter(Boolean));
  const phones = new Set(Data.users().map(user => phoneDigits(user.phone)).filter(Boolean));
  const classes = new Map(Data.classes().map(klass => [normalized(klass.name), klass]));
  const subjectCodes = new Set(Data.subjects().map(subject => normalized(subject.code)).filter(Boolean));
  const subjectNames = new Set(Data.subjects().map(subject => normalized(subject.name)).filter(Boolean));
  const batchAdmissions = new Set(), batchEmails = new Set(), batchPhones = new Set();
  const batchClasses = new Set(), batchSubjectCodes = new Set(), batchSubjectNames = new Set();
  const matchedIds = new Set();
  const plan = [];

  rows.forEach(row => {
    const line = row.__line;
    const name = pick(row, 'name', 'fullname', 'studentname', 'parentname', 'teachername');
    const email = normalized(pick(row, 'email', 'emailaddress'));
    const phone = pick(row, 'phone', 'phonenumber', 'mobile');
    const match = matchExisting(kind, row);
    const isUpdate = !!match;

    if (isUpdate) {
      if (matchedIds.has(String(match.matchId))) {
        add(line, 'This record is updated more than once in the CSV.');
      }
      matchedIds.add(String(match.matchId));
    }
    plan.push({ row, action: isUpdate ? 'update' : 'create', matchId: match?.matchId || null, matchLabel: match?.label || '' });

    if (['students', 'parents', 'teachers'].includes(kind)) {
      if (!name) add(line, 'Name is required.');
      if (!email || !emailPattern.test(email)) add(line, 'Enter a valid email address.');
      else if (emails.has(email) && (!isUpdate || normalized(accountOfMatch(kind, match.matchId)?.email) !== email)) {
        add(line, 'Email already belongs to a different account in this school.');
      }
      if (email) {
        if (batchEmails.has(email)) add(line, 'Email appears more than once in this CSV.');
        batchEmails.add(email);
      }
      if (phone && !phonePattern.test(phone)) add(line, 'Enter a valid phone number.');
      const digits = phoneDigits(phone);
      if (digits) {
        if (phones.has(digits) && (!isUpdate || phoneDigits(accountOfMatch(kind, match.matchId)?.phone) !== digits)) {
          add(line, 'Phone number already belongs to a different account in this school.');
        }
        if (batchPhones.has(digits)) add(line, 'Phone number appears more than once in this CSV.');
        batchPhones.add(digits);
      }
    }
    if (kind === 'parents') {
      const children = pick(row, 'children', 'childadmissionnos', 'studentadmissionnos').split(/[;|]/).map(normalized).filter(Boolean);
      children.forEach(admission => { if (!admissions.has(admission)) add(line, `Child admission number ${admission} was not found. Import students first.`); });
    }
    if (kind === 'students') {
      const admission = normalized(pick(row, 'admissionno', 'admissionnumber', 'admissionid'));
      const className = normalized(pick(row, 'class', 'classname', 'classnameorid'));
      if (!admission) add(line, 'Admission number is required.');
      else {
        if (admissions.has(admission) && (!isUpdate || normalized(Data.student(match.matchId)?.admissionNo) !== admission)) {
          add(line, 'Admission number already belongs to a different student.');
        }
        if (batchAdmissions.has(admission)) add(line, 'Admission number appears more than once in this CSV.');
        batchAdmissions.add(admission);
      }
      if (!className || (!classes.has(className) && !batchClasses.has(className))) add(line, 'Class is missing or does not match an existing class. Import classes first.');
      const parentEmail = normalized(pick(row, 'parentemail', 'guardianemail'));
      if (parentEmail) {
        if (!emailPattern.test(parentEmail)) add(line, 'Parent email must be valid.');
        else if (!Data.users().some(user => normalized(user.email) === parentEmail && user.role === 'Parent')) add(line, 'Parent email must match an existing parent account. Import parents first.');
      }
      const gender = String(pick(row, 'gender') || 'M').trim().toUpperCase();
      if (!['M', 'F'].includes(gender)) add(line, 'Gender must be M or F.');
    }
    if (kind === 'classes') {
      const className = normalized(pick(row, 'name', 'classname'));
      if (!className) add(line, 'Class name is required.');
      else if (batchClasses.has(className) && !isUpdate) add(line, 'Class appears more than once in this CSV.');
      batchClasses.add(className);
      const level = String(pick(row, 'level') || (isUpdate ? Data.cls(match.matchId)?.level || 'JSS' : 'JSS')).toUpperCase();
      if (!['JSS', 'SS'].includes(level)) add(line, 'Level must be JSS or SS.');
      const stream = String(pick(row, 'stream') || '').trim();
      if (stream && !['Science', 'Commercial', 'Arts'].includes(stream)) add(line, 'Stream must be Science, Commercial, or Arts.');
    }
    if (kind === 'subjects') {
      const code = normalized(pick(row, 'code', 'subjectcode'));
      const subjectName = normalized(pick(row, 'name', 'subject', 'subjectname'));
      if (!subjectName) add(line, 'Subject name is required.');
      if (!code) add(line, 'Subject code is required.');
      if (isUpdate) {
        if (code && subjectCodes.has(code) && normalized(Data.subject(match.matchId)?.code) !== code) add(line, 'Subject code already belongs to a different subject.');
        if (subjectName && subjectNames.has(subjectName) && normalized(Data.subject(match.matchId)?.name) !== subjectName) add(line, 'Subject name already belongs to a different subject.');
      } else {
        if (code && subjectCodes.has(code)) add(line, 'Subject code already exists in this school.');
        if (subjectName && subjectNames.has(subjectName)) add(line, 'Subject name already exists in this school.');
      }
      if (code && batchSubjectCodes.has(code)) add(line, 'Subject code appears more than once in this CSV.');
      if (subjectName && batchSubjectNames.has(subjectName)) add(line, 'Subject name appears more than once in this CSV.');
      batchSubjectCodes.add(code);
      batchSubjectNames.add(subjectName);
      const level = String(pick(row, 'level') || 'BOTH').toUpperCase();
      if (!['JSS', 'SS', 'BOTH'].includes(level)) add(line, 'Level must be JSS, SS, or BOTH.');
      const group = String(pick(row, 'group') || '').trim();
      if (group && !['General', 'Science', 'Commercial', 'Arts'].includes(group)) add(line, 'Group must be General, Science, Commercial, or Arts.');
    }
  });
  return { issues, plan };
}

function displayRow(kind, row) {
  if (kind === 'students') return [row.__line, pick(row, 'name', 'fullname'), pick(row, 'admissionno', 'admissionnumber'), pick(row, 'class', 'classname'), pick(row, 'email', 'emailaddress'), pick(row, 'parentemail', 'guardianemail')];
  if (kind === 'parents') return [row.__line, pick(row, 'name', 'fullname'), pick(row, 'email', 'emailaddress'), pick(row, 'phone', 'phonenumber')];
  if (kind === 'teachers') return [row.__line, pick(row, 'name', 'fullname'), pick(row, 'email', 'emailaddress'), pick(row, 'staffrole', 'role') || 'Subject Teacher'];
  if (kind === 'classes') return [row.__line, pick(row, 'name', 'classname'), pick(row, 'level') || 'JSS', pick(row, 'stream', 'group')];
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
    await Data.addUser({ name, email, phone, password, role: 'Parent', tone: 'blue', childIds: childIdsFromRow(row) });
  } else if (kind === 'teachers') {
    const staffRole = pick(row, 'staffrole', 'role') || 'Subject Teacher';
    if (!['Subject Teacher', 'Class Teacher', 'HOD'].includes(staffRole)) throw new Error('Staff role must be Subject Teacher, Class Teacher, or HOD.');
    await Data.addUser({ name, email, phone, password, role: staffRole, tone: 'blue' });
  } else if (kind === 'classes') {
    const klass = await Data.addClass({
      name: pick(row, 'name', 'classname').trim(),
      level: String(pick(row, 'level') || 'JSS').toUpperCase(),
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

function updateRow(kind, matchId, row) {
  const name = pick(row, 'name', 'fullname', 'studentname', 'parentname', 'teachername');
  const phone = pick(row, 'phone', 'phonenumber', 'mobile');
  if (kind === 'students') {
    return Data.updateCsvImportRow({
      kind, matchId,
      payload: {
        name, phone,
        admissionno: pick(row, 'admissionno', 'admissionnumber', 'admissionid').trim(),
        class: pick(row, 'class', 'classname').trim(),
        gender: String(pick(row, 'gender') || 'M').trim().toUpperCase()
      }
    });
  }
  if (kind === 'parents') {
    return Data.updateCsvImportRow({
      kind, matchId,
      payload: { name, phone, childIds: childIdsFromRow(row) }
    });
  }
  if (kind === 'teachers') {
    return Data.updateCsvImportRow({
      kind, matchId,
      payload: { name, phone, staffrole: pick(row, 'staffrole', 'role') || 'Subject Teacher' }
    });
  }
  if (kind === 'classes') {
    return Data.updateCsvImportRow({
      kind, matchId,
      payload: {
        level: String(pick(row, 'level') || Data.cls(matchId)?.level || 'JSS').toUpperCase(),
        stream: pick(row, 'stream', 'group').trim(),
        year: pick(row, 'year') ? Number(pick(row, 'year')) : ''
      }
    });
  }
  return Data.updateCsvImportRow({
    kind, matchId,
    payload: {
      name: pick(row, 'name', 'subject', 'subjectname').trim(),
      code: pick(row, 'code', 'subjectcode').trim().toUpperCase(),
      level: String(pick(row, 'level') || 'BOTH').toUpperCase(),
      group: pick(row, 'group', 'stream').trim() || 'General',
      type: String(pick(row, 'type') || '').toLowerCase() === 'core' ? 'core' : 'additional'
    }
  });
}

export function bindSchoolCsvImport() {
  const root = $('school-csv-import');
  if (!root || root.dataset.wired) return;
  root.dataset.wired = 'true';
  const kind = $('school-csv-kind');
  const file = $('school-csv-file');
  const validateButton = $('school-csv-validate');
  const importButton = $('school-csv-import-button');
  const preview = $('school-csv-preview');
  const summary = $('school-csv-summary');
  const status = $('school-csv-status');
  $('school-csv-help').textContent = 'Rows matching an existing admission number, email, class name, or subject code are updated; others are created. Parents may list child admission numbers separated by semicolons. New accounts receive temporary passwords that can be downloaded after import.';
  let rows = [];
  let validation = new Map();
  let plan = [];
  let validated = false;

  const reset = () => {
    rows = []; validation = new Map(); plan = []; validated = false;
    preview.innerHTML = '';
    summary.hidden = true; summary.innerHTML = '';
    validateButton.disabled = true;
    importButton.disabled = true;
    status.hidden = true;
    $('school-csv-credentials').hidden = true;
  };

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

  file.onchange = () => {
    reset();
    const selected = file.files?.[0];
    if (!selected) return;
    if (selected.size > 5 * 1024 * 1024) {
      status.hidden = false; status.className = 'form-feedback error mt8';
      status.textContent = 'Choose a CSV file smaller than 5 MB.';
      return;
    }
    validateButton.disabled = false;
    status.hidden = false;
    status.className = 'form-feedback mt8';
    status.textContent = `${selected.name} selected (${(selected.size / 1024).toFixed(1)} KB). Run a dry run to validate every row.`;
  };

  validateButton.onclick = async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    validateButton.disabled = true;
    status.hidden = false;
    status.className = 'form-feedback mt8';
    status.textContent = 'Running dry run…';
    try {
      const objects = csvRowsToObjects(parseCsv(await selected.text()));
      if (!objects.length) throw new Error('The CSV has a header row but no data rows.');
      const result = validateCsv(kind.value, objects);
      rows = objects;
      validation = result.issues;
      plan = result.plan;
      validated = true;
      const creates = plan.filter(item => item.action === 'create').length;
      const updates = plan.filter(item => item.action === 'update').length;
      const invalidCount = validation.size;
      const labels = kind.value === 'students' ? ['Row','Name','Admission no.','Class','Email','Parent email']
        : kind.value === 'parents' ? ['Row','Name','Email','Phone']
        : kind.value === 'teachers' ? ['Row','Name','Email','Role']
        : kind.value === 'classes' ? ['Row','Class','Level','Stream'] : ['Row','Subject','Code','Level'];
      preview.innerHTML = `<div class="csv-import-preview mt8"><table><thead><tr>${labels.map(label => `<th>${esc(label)}</th>`).join('')}<th>Action</th><th>Validation</th></tr></thead><tbody>${rows.slice(0, 100).map((row, index) => {
        const item = plan[index];
        const rowIssues = validation.get(row.__line) || [];
        const action = item.action === 'update' ? `<span class="status warn">Update</span><br><small class="muted-cell">${esc(item.matchLabel)}</small>` : '<span class="status promoted">Create</span>';
        return `<tr>${displayRow(kind.value, row).map(value => `<td>${esc(value)}</td>`).join('')}<td>${action}</td><td>${rowIssues.length ? `<span class="status repeat">${esc(rowIssues.join(' '))}</span>` : '<span class="status ok">Ready</span>'}</td></tr>`;
      }).join('')}</tbody></table>${rows.length > 100 ? `<p class="role-muted">Showing first 100 of ${rows.length} rows. All rows are validated before import.</p>` : ''}</div>`;
      summary.hidden = false;
      summary.innerHTML = `<span class="status promoted">${creates} create</span>
        <span class="status warn">${updates} update</span>
        ${invalidCount ? `<span class="status repeat">${invalidCount} need correction</span>` : ''}
        <small>No records have been changed yet.</small>`;
      status.className = `form-feedback ${invalidCount ? 'error' : 'success'} mt8`;
      status.textContent = `Dry run complete: ${rows.length} rows read — ${creates} to create, ${updates} to update${invalidCount ? `, ${invalidCount} row${invalidCount === 1 ? ' needs' : 's need'} correction.` : '. All rows pass validation.'}`;
      importButton.disabled = invalidCount > 0;
    } catch (error) {
      status.className = 'form-feedback error mt8';
      status.textContent = error.message || 'Could not read this CSV.';
      validated = false;
      importButton.disabled = true;
    } finally { validateButton.disabled = false; }
  };

  kind.onchange = () => { file.value = ''; reset(); };
  importButton.onclick = async () => {
    if (!validated || !rows.length || validation.size) return;
    importButton.disabled = true;
    validateButton.disabled = true;
    importButton.textContent = 'Importing…';
    const credentials = [];
    const failures = [];
    let created = 0, updated = 0;
    const filename = file.files?.[0]?.name || '';
    for (const item of plan) {
      try {
        const credential = item.action === 'update'
          ? await updateRow(kind.value, item.matchId, item.row)
          : await createRow(kind.value, item.row);
        if (item.action === 'update') updated++;
        else created++;
        if (credential) credentials.push(credential);
      } catch (error) {
        failures.push([item.row.__line, error.message || 'Import failed.']);
      }
    }
    const exportCredentials = () => downloadCsv('school-import-temporary-credentials.csv', [['Name','Email','Temporary password'], ...credentials.map(item => [item.name,item.email,item.password])]);
    $('school-csv-credentials').hidden = credentials.length === 0;
    if (credentials.length) $('school-csv-credentials').onclick = exportCredentials;
    let auditNote = '';
    try {
      await Data.recordCsvImportBatch({ kind: kind.value, created, updated, failed: failures.length, filename });
      auditNote = ' Import batch recorded in the audit log.';
    } catch (error) {
      auditNote = ` Could not record the import batch in the audit log: ${error.message}`;
    }
    status.hidden = false;
    status.className = `form-feedback ${failures.length || auditNote.includes('Could not') ? 'error' : 'success'} mt8`;
    status.textContent = `${created} created, ${updated} updated, ${failures.length} failed of ${rows.length} rows.${failures.length ? ` ${failures.map(([line, message]) => `Row ${line}: ${message}`).join(' ')}` : ' Export temporary credentials before closing this page.'}${auditNote}`;
    toast(`${created} created, ${updated} updated${failures.length ? `, ${failures.length} failed` : ''}.`, failures.length ? 'error' : 'success');
    if (!failures.length) {
      reset();
      status.hidden = false;
      status.textContent = `Import complete: ${created} created, ${updated} updated.${auditNote}`;
      $('school-csv-credentials').hidden = credentials.length === 0;
      if (credentials.length) $('school-csv-credentials').onclick = exportCredentials;
    }
    importButton.textContent = 'Import rows';
    validateButton.disabled = false;
  };
}
