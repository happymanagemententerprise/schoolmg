// ============================================================
//  Happy Man Academy — Data Layer (Supabase-backed)
//
//  Strategy: load everything from Supabase into an in-memory cache
//  on startup, expose a synchronous read API for app.js, and flush
//  writes back to Supabase in the background.
//
//  Curriculum model
//    classes  : level JSS (Grade 7-9) or SS (Grade 10-12),
//               senior classes carry a stream: Science |
//               Commercial | Arts
//    subjects : level JSS | SS | BOTH and group General |
//               Science | Commercial | Arts
//    timetable: generated for the whole school without booking a
//               teacher into two classes at the same time
// ============================================================

// ── Supabase client (inline to avoid module issues in plain HTML) ──
import { createClient } from '@supabase/supabase-js';
import { getCurrentUser } from './src/state.js';

const supabaseUrl = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_SUPABASE_URL) || 'https://erlhyrswcqpqpqzbgmgb.supabase.co';
const supabaseAnonKey = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_SUPABASE_ANON_KEY) || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVybGh5cnN3Y3FwcXBxemJnbWdiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA0MzczNzQsImV4cCI6MjEwNjAxMzM3NH0.64Swd6hsUE0h3jzpmJFbq1z4aTTey4YoTxuxlJV0pUc';

const _sb = createClient(supabaseUrl, supabaseAnonKey);

// Local demo sessions use the bundled fixture school only. This PostgREST
// shim deliberately resolves queries without sending them to Supabase while
// demo mode is active, so demo edits cannot reach the live database.
let _demoMode = false;
const DEMO_SESSION_KEY = 'hma_local_demo_email';
const _supabaseFrom = _sb.from.bind(_sb);
const _supabaseRpc = _sb.rpc.bind(_sb);
const _planCatalogueCache = new Map();
const _planCatalogueTtl = 5 * 60 * 1000;
const ACTIVE_SCHOOL_KEY = 'hma_active_school_id';
const TENANT_BASE_DOMAIN = String(import.meta.env.VITE_TENANT_BASE_DOMAIN || '').trim().toLowerCase().replace(/^\.|\.$/g, '');
function hostnameSchoolSlug() {
  const host = String(window.location.hostname || '').toLowerCase().split(':')[0];
  if (TENANT_BASE_DOMAIN) {
    const suffix = `.${TENANT_BASE_DOMAIN}`;
    if (host.endsWith(suffix)) {
      const label = host.slice(0, -suffix.length);
      return label && !label.includes('.') ? label : null;
    }
  }
  if (host.endsWith('.localhost')) return host.slice(0, -'.localhost'.length).split('.')[0] || null;
  return null;
}
const _tenantSlug = hostnameSchoolSlug();
// Baseline modules are on for every school; add-ons must be explicitly granted.
// The campus gate and gate-first attendance are Premium entitlements, not baseline.
const BASELINE_FEATURES = new Set([
  'people','classes','subjects','timetable','attendance','grades',
  'report_cards','promotion','student_portal','parent_portal','fees'
]);
// The local demo is a Premium showcase only. These flags live in browser
// memory and never change a real school's subscription or entitlements.
const DEMO_FEATURES = [
  ...BASELINE_FEATURES,
  'assignments','lms','analytics','leaderboards','parent_attendance',
  'push','campus_gate','security_guard','pickup_alerts','hostel'
];
let _activeSchoolId = null;
const SCHOOL_SCOPED_TABLES = new Set([
  'approval_requests', 'assignments', 'attendance', 'attendance_daily', 'attendance_weekly',
  'school_configuration',
  'class_period_attendance', 'classes', 'commendations', 'departments', 'events', 'gate_events',
  'grades', 'hostel_daily_summaries', 'hostel_presence_events', 'hostel_staff_assignments',
  'hostels', 'lms_attempts', 'lms_discussions', 'lms_lessons', 'lms_posts', 'lms_questions',
  'lms_quizzes', 'notification_dispatches', 'parent_engagements', 'parent_pickup_pins',
  'parent_students', 'path_requests', 'portfolio_artifacts', 'promotion_overrides', 'promotions',
  'push_subscriptions', 'remarks', 'rooms', 'score_uploads', 'sessions', 'student_transfers',
  'students', 'subject_choice_group_items', 'subject_choice_groups', 'subject_selection_rules',
  'subject_selections', 'subjects', 'teacher_classes',
  'teacher_recognitions', 'teacher_subjects', 'terms', 'time_slots', 'timetable_settings',
  'timetable_swaps', 'timetables', 'users', 'weekly_topics',
  'grading_structures', 'fee_structures', 'student_fees', 'payment_transactions',
  'user_device_tokens', 'school_notifications', 'push_outbox'
]);
function demoQuery() {
  const result = { data: null, error: null };
  let builder;
  builder = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then') return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      return () => builder;
    }
  });
  return builder;
}
function scopeSchoolQuery(builder, table) {
  return new Proxy(builder, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop === 'then') return value.bind(target);
      return (...args) => {
        if (!_activeSchoolId) throw new Error(`No active school selected for ${table}.`);
        let next;
        if (prop === 'insert' || prop === 'upsert') {
          const stamp = row => ({ ...row, school_id: _activeSchoolId });
          const payload = Array.isArray(args[0]) ? args[0].map(stamp) : stamp(args[0] || {});
          next = value.call(target, payload, ...args.slice(1));
        } else {
          next = value.apply(target, args);
        }
        if (prop === 'select' || prop === 'update' || prop === 'delete') next = next.eq('school_id', _activeSchoolId);
        return scopeSchoolQuery(next, table);
      };
    }
  });
}
_sb.from = (table, ...args) => {
  if (_demoMode) return demoQuery();
  const builder = _supabaseFrom(table, ...args);
  return SCHOOL_SCOPED_TABLES.has(table) ? scopeSchoolQuery(builder, table) : builder;
};
_sb.rpc = (...args) => _demoMode ? Promise.resolve({ data: null, error: null }) : _supabaseRpc(...args);

// ── In-memory store ──────────────────────────────────────────
const _cache = {
  session:        null,   // { id, name, currentTerm, uploadOpen, terms[] }
  users:          [],
  subjects:       [],
  classes:        [],
  students:       [],
  mentors:        [],     // teachers who can mentor
  scores:         {},     // { studentId: { subjectId: { term: {test,exam} } } }
  assignments:    [],
  events:         [],
  teacherSubjects:[],
  departments:    [],
  attendance:     {},     // { term: { studentId: { W1: days, ... } } }
  attendanceDaily:{},     // { term: { Wk: { studentId: [P/L/A per weekday] } } }
  attendanceDailyDates:{}, // { term: { Wk: { studentId: [school-date per weekday] } } }
  feedback:       {},     // { studentId: { term, text, status, submitted } }
  remarks:        [],     // { studentId, term, text, status, decidedBy, ... }
  sessionsAll:    [],     // every academic session (current + archived)
  timetables:     [],     // generated timetable rows
  timeSlots:      [],
  lmsLessons:     [],
  lmsQuizzes:     [],
  lmsQuestions:   [],
  lmsAttempts:    [],
  lmsDiscussions: [],
  lmsPosts:       [],
  promotionOverrides: [],   // admin manual promotion decisions
  artifacts:          [],   // student portfolio proof-of-work
  commendations:      [],   // teacher/mentor leadership notes
  parentEngagements: [],   // parent logins, acknowledges, PTA, early payments
  teacherRecognitions: [], // educator recognition awards
  gradingStructuresCache: {},  // school_level -> { components: [{key,label,max}] }
  schoolConfiguration: null,
  loaded:         false,
  failed:         [],     // tables that could not be read
  schools:        [],     // schools accessible to the signed-in account
  platformAccount: null,
  platformSchools: []
};

// ── localStorage fallback for session persistence ───────────
const DB = {
  get(key)     { try { return JSON.parse(localStorage.getItem('hma_' + key)); } catch { return null; } },
  set(key, val){ localStorage.setItem('hma_' + key, JSON.stringify(val)); }
};

let _attendanceSaveQueued = false;
let _lastAttendanceBlock = null;
let _attendanceFlushRunning = false;
let _attendanceSyncInstalled = false;
let _usingSeedFallback = false;
const ATTENDANCE_QUEUE_KEY = 'hma-attendance-outbox-v1';
function attendanceDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB unavailable'));
    const request = indexedDB.open('hma-offline', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('attendance', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function attendanceQueueGet() {
  try {
    const db = await attendanceDb();
    const indexed = await new Promise((resolve, reject) => {
      const tx = db.transaction('attendance', 'readonly');
      const req = tx.objectStore('attendance').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    const local = DB.get(ATTENDANCE_QUEUE_KEY) || [];
    return [...new Map([...indexed, ...local].map(row => [row.id, row])).values()];
  } catch { return DB.get(ATTENDANCE_QUEUE_KEY) || []; }
}
async function attendanceQueuePut(record) {
  try {
    const db = await attendanceDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('attendance', 'readwrite');
      tx.objectStore('attendance').put(record);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const rows = DB.get(ATTENDANCE_QUEUE_KEY) || [];
    DB.set(ATTENDANCE_QUEUE_KEY, [...rows.filter(row => row.id !== record.id), record]);
  }
}
async function attendanceQueueDelete(id) {
  try {
    const db = await attendanceDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('attendance', 'readwrite');
      tx.objectStore('attendance').delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {}
  try { DB.set(ATTENDANCE_QUEUE_KEY, (DB.get(ATTENDANCE_QUEUE_KEY) || []).filter(row => row.id !== id)); } catch {}
}
function installAttendanceSync() {
  if (_attendanceSyncInstalled || typeof window === 'undefined') return;
  _attendanceSyncInstalled = true;
  window.addEventListener('online', () => flushAttendanceQueue());
  navigator.serviceWorker?.ready?.then(reg => reg.sync?.register('hma-attendance-sync')).catch(() => {});
  navigator.serviceWorker?.addEventListener('message', event => {
    if (event.data?.type === 'SYNC_ATTENDANCE') flushAttendanceQueue();
  });
}
async function flushAttendanceQueue() {
  if (_demoMode || _attendanceFlushRunning || typeof navigator !== 'undefined' && !navigator.onLine) return;
  _attendanceFlushRunning = true;
  try {
    const records = await attendanceQueueGet();
    for (const record of records) {
      const { error } = await _sb.from('attendance_daily').upsert(record.upsert, { onConflict: 'student_id,term_id,week_number,day_index' });
      if (error) throw error;
      const { error: weeklyError } = await _sb.from('attendance_weekly').upsert(record.weekly, { onConflict: 'student_id,term_id,week_number' });
      if (weeklyError) throw weeklyError;
      await attendanceQueueDelete(record.id);
    }
  } catch (err) { console.warn('[HMA] offline attendance sync deferred:', err?.message || err); }
  finally { _attendanceFlushRunning = false; }
}
async function applyQueuedAttendanceToCache() {
  const records = await attendanceQueueGet();
  for (const record of records) {
    for (const row of record.upsert || []) {
      const term = _termNumFromId(row.term_id), week = `W${row.week_number}`;
      _cache.attendanceDaily[term] = _cache.attendanceDaily[term] || {};
      _cache.attendanceDaily[term][week] = _cache.attendanceDaily[term][week] || {};
      const days = (_cache.attendanceDaily[term][week][String(row.student_id)] || Array(5).fill('')).slice();
      days[row.day_index] = row.status === 'unmarked' ? '' : row.status;
      _cache.attendanceDaily[term][week][String(row.student_id)] = days;
      _cache.attendanceDailyDates[term] = _cache.attendanceDailyDates[term] || {};
      _cache.attendanceDailyDates[term][week] = _cache.attendanceDailyDates[term][week] || {};
      const dates = (_cache.attendanceDailyDates[term][week][String(row.student_id)] || Array(5).fill(null)).slice();
      dates[row.day_index] = row.attendance_date;
      _cache.attendanceDailyDates[term][week][String(row.student_id)] = dates;
    }
    for (const row of record.weekly || []) {
      const term = _termNumFromId(row.term_id), week = `W${row.week_number}`;
      _cache.attendance[term] = _cache.attendance[term] || {};
      _cache.attendance[term][String(row.student_id)] = _cache.attendance[term][String(row.student_id)] || {};
      _cache.attendance[term][String(row.student_id)][week] = row.days_present;
    }
  }
}

// ── Query map: one failure must not break the whole app ─────
const _sources = {
  session:      () => _sb.from('sessions').select('*').eq('is_current', true).limit(1),
  sessionsAll:  () => _sb.from('sessions').select('*').order('id', { ascending: false }),
  terms:        () => _sb.from('terms').select('id,session_id,name,is_current,start_date,end_date,results_published,midterm_published,ca_published'),
  // Password credentials are managed by Supabase Auth and are never selected here.
  users:        () => _sb.from('users').select(
    'id, auth_user_id, name, initials, email, role, staff_role, tone, phone, ' +
    'is_mentor, mentor_subject, mentor_bio, admin_tier, custom_title, custom_features'
  ).order('id'),
  subjects:     () => _sb.from('subjects').select('*').order('name'),
  classes:      () => _sb.from('classes').select('*').order('year'),
  teacherClasses: () => _sb.from('teacher_classes').select('teacher_id, class_id'),
  // students has two foreign keys into users (user_id and mentor_id), so the
  // relationship has to be named or PostgREST cannot pick one.
  students:     () => _sb.from('students').select(
    'id,user_id,class_id,mentor_id,gender,admission_no,photo_path,photo_url,residence_status,hostel_id,status,status_reason,' +
    'users!students_user_id_fkey(name,initials,tone),classes(class_name)'
  ),
  parents:      () => _sb.from('parent_students').select('*'),
  teacherSubs:  () => _sb.from('teacher_subjects').select('*'),
  departments:  () => _sb.from('departments').select('*'),
  grades:       () => _sb.from('grades').select('student_id,subject_id,term_id,midterm_score,ca_score,exam_score,midterm_parts,assessment_locks'),
  attendance:   () => _sb.from('attendance_weekly').select('student_id,term_id,week_number,days_present'),
  attendanceDaily:() => _sb.from('attendance_daily').select('student_id,term_id,week_number,day_index,status,attendance_date'),
  assignments:  () => _sb.from('assignments').select('id,subject_id,class_id,teacher_id,term_id,title,description,due_date'),
  events:       () => _sb.from('events').select('*').order('date'),
  remarks:      () => _sb.from('remarks').select('*'),
  timetables:   () => _sb.from('timetables').select('id,class_id,subject_id,teacher_id,time_slot_id,term_id,room_id,rooms(room_name)'),
  timeSlots:    () => _sb.from('time_slots').select('*'),
  promotions:   () => _sb.from('promotions').select('*'),
  pathRequests: () => _sb.from('path_requests').select('*'),
  subjectSelections: () => _sb.from('subject_selections').select('*'),
  selectionRules: () => _sb.from('subject_selection_rules').select('*').limit(1),
  approvalRequests: () => _sb.from('approval_requests').select('*'),
  transfers:   () => _sb.from('student_transfers').select('*'),
  scoreUploads:() => _sb.from('score_uploads').select('*'),
  weeklyTopics:() => _sb.from('weekly_topics').select('*'),
  lmsLessons:    () => _sb.from('lms_lessons').select('*').order('created_at', { ascending: false }),
  lmsQuizzes:    () => _sb.from('lms_quizzes').select('*'),
  lmsQuestions:  () => _sb.rpc('lms_questions_for_current_user'),
  lmsAttempts:   () => _sb.from('lms_attempts').select('*'),
  lmsDiscussions:() => _sb.from('lms_discussions').select('*'),
  lmsPosts:      () => _sb.from('lms_posts').select('*'),
  ttSettings:  () => _sb.from('timetable_settings').select('*').limit(1),
  promotionOverrides: () => _sb.from('promotion_overrides').select('*'),
  artifacts:  () => _sb.from('portfolio_artifacts').select('*'),
  commendations: () => _sb.from('commendations').select('*'),
  parentEngagements: () => _sb.from('parent_engagements').select('*'),
  teacherRecognitions: () => _sb.from('teacher_recognitions').select('*'),
  schoolConfiguration: () => _sb.from('school_configuration').select('*').limit(1),
};

// ── Map raw database rows into the synchronous cache ─────────
// Shared by the live Supabase read and the bundled demo school so both
// paths always produce the same cache shape.
function _hydrate(raw, destination = _cache) {
  // Deferred reads hydrate into a temporary cache so existing local edits are
  // preserved when a new section is opened.
  const _cache = destination;
  // PostgREST select queries return arrays. If an edge/cache returns a single
  // object or malformed payload, normalize it here instead of letting a
  // downstream .map() crash the entire dashboard (notably Progression).
  for (const key of Object.keys(_sources)) {
    if (!Array.isArray(raw[key])) {
      if (raw[key] != null) console.warn(`[HMA] ${key} response was not a row list; using an empty list.`);
      raw[key] = [];
    }
  }

  // ── session + terms
  _cache.session = _mapSession(raw.session, raw.terms);
  _cache.schoolConfiguration = raw.schoolConfiguration[0]?.configuration || null;

  // ── every academic session, newest first (session management screen)
  _cache.sessionsAll = (raw.sessionsAll || [])
    .map(s => ({
      id:        String(s.id),
      name:      s.name,
      isCurrent: !!s.is_current,
      isClosed:  !!s.is_closed,
      createdAt: s.created_at || null,
      closedAt:  s.closed_at  || null
    }))
    .sort((a, b) => String(b.name).localeCompare(String(a.name)));

  // ── subjects
  _cache.subjects = raw.subjects.map(s => ({
    id:    String(s.id),
    name:  s.name,
    code:  s.code || s.name.slice(0, 2).toUpperCase(),
    type:  s.is_core ? 'core' : 'additional',
    color: s.color || 'blue',
    level: s.level  || 'BOTH',            // JSS | SS | BOTH
    group: s.group_name || 'General'      // General | Science | Commercial | Arts
  }));

  // ── classes
  // Build a map of class_id → teacher_id from the separately-fetched
  // teacher_classes table (more reliable than the embedded select which
  // can return empty arrays when RLS blocks the nested query).
  const teacherClassMap = new Map(
    (raw.teacherClasses || []).map(r => [String(r.class_id), String(r.teacher_id)])
  );

  _cache.classes = raw.classes.map(c => ({
    id:             String(c.id),
    name:           c.class_name,
    level:          c.level  || null,     // JSS | SS
    stream:         c.stream || null,     // Science | Commercial | Arts
    year:           c.year   ?? null,     // 7 - 12
    selectionMode:  c.selection_mode || 'normal',  // normal | pool | graduate
    nextClassId:    c.next_class_id ? String(c.next_class_id) : null,
    classTeacherId: teacherClassMap.get(String(c.id)) || null
  }));

  // ── students
  _cache.students = raw.students.map(s => ({
    id:          String(s.id),
    _userId:     s.user_id ? String(s.user_id) : null,
    name:        s.users?.name || `Student ${s.id}`,
    initials:    s.users?.initials || avatarInitials(s.users?.name || ''),
    tone:        s.users?.tone || 'blue',
    classId:     String(s.class_id),
    className:   s.classes?.class_name || null,
    mentorId:    s.mentor_id ? String(s.mentor_id) : null,
    gender:      s.gender || 'M',
    admissionNo: s.admission_no,
    photoPath:   s.photo_path || null,
    photoUrl:    s.photo_url || null,
    photoExpiresAt: null,
    residenceStatus: s.residence_status || 'DAY_STUDENT',
    hostelId: s.hostel_id ? String(s.hostel_id) : null,
    status:      s.status || 'active',     // active | inactive | withdrawn | archived
    statusReason: s.status_reason || null  // pool_timeout | ss3_completed | archived ...
  }));

  // ── users (admins, teachers, students, parents)
  const studentByUser = new Map(_cache.students.map(s => [s._userId, s.id]));
  const childMap = {};
  raw.parents.forEach(p => {
    const key = String(p.parent_id);
    (childMap[key] = childMap[key] || []).push(String(p.student_id));
  });

  _cache.users = raw.users.map(u => ({
    id:           String(u.id),
    authUserId:   u.auth_user_id || null,
    role:         _mapRole(u.role, u.staff_role),
    name:         u.name,
    initials:     u.initials || avatarInitials(u.name),
    tone:         u.tone || 'blue',
    email:        u.email,
    phone:        u.phone || null,
    // Authentication secrets remain exclusively in Supabase Auth.
    isMentor:     !!u.is_mentor,
    mentorSubject: u.mentor_subject || '',
    mentorBio:    u.mentor_bio || 'Experienced educator and mentor.',
    studentId:    studentByUser.get(String(u.id)) || null,
    childIds:     childMap[String(u.id)] || [],
    adminTier:    u.admin_tier || null,     // principal | vice_principal | school_owner | school_group_owner (null = full rights)
    customTitle:  u.custom_title || null,
    customFeatures: u.custom_features || {}
  }));

  // ── teacher_subjects (mapped before mentors so mentor subjects resolve)
  _cache.teacherSubjects = raw.teacherSubs.map(r => ({
    id: r.id ? String(r.id) : null,
    teacherId: String(r.teacher_id),
    subjectId: String(r.subject_id),
    classId:   String(r.class_id)
  }));

  // ── mentors: every teacher can mentor, the flagged ones lead the list
  _cache.mentors = _cache.users
    .filter(u => STAFF_ROLES.includes(u.role))
    .map(u => {
      const taught = _cache.teacherSubjects
        .filter(ts => ts.teacherId === u.id)
        .map(ts => _cache.subjects.find(s => s.id === ts.subjectId)?.code)
        .filter(Boolean);
      return {
        id:       u.id,
        name:     u.name,
        initials: u.initials,
        tone:     u.tone,
        phone:    u.phone,
        role:     u.role,
        isMentor: u.isMentor,
        subject:  u.mentorSubject || ([...new Set(taught)].slice(0, 2).join(', ') || 'General'),
        bio:      u.mentorBio
      };
    })
    .sort((a, b) => Number(b.isMentor) - Number(a.isMentor));

  // ── scores — grades table → nested object
  _cache.scores = {};
  for (const g of raw.grades) {
    const sid = String(g.student_id);
    const sub = String(g.subject_id);
    if (!_cache.scores[sid]) _cache.scores[sid] = {};
    if (!_cache.scores[sid][sub]) _cache.scores[sid][sub] = {};
    _cache.scores[sid][sub][_termNumFromId(g.term_id)] = {
      midterm: g.midterm_score == null ? null : Number(g.midterm_score),
      test: Number(g.ca_score) || 0,     // second-half CA, max 20 for the new three-part scheme
      exam: Number(g.exam_score) || 0,    // examination, max 60; legacy CA+exam rows stay identifiable
      parts: g.midterm_parts && typeof g.midterm_parts === 'object' ? g.midterm_parts : null,
      locks: g.assessment_locks && typeof g.assessment_locks === 'object' ? g.assessment_locks : {}
    };
  }

  // ── assignments
  _cache.assignments = raw.assignments.map(a => ({
    id:        String(a.id),
    title:     a.title,
    subjectId: String(a.subject_id),
    classId:   String(a.class_id),
    teacherId: String(a.teacher_id),
    term:      _termNumFromId(a.term_id),
    due:       a.due_date,
    note:      a.description || ''
  }));

  // ── events
  _cache.events = raw.events.map(e => ({
    id: String(e.id), title: e.title, date: e.date,
    type: e.type || 'academic', note: e.note || ''
  }));

  // ── departments
  _cache.departments = raw.departments.map(d => ({
    id:         String(d.id),
    name:       d.name,
    hodId:      d.hod_id ? String(d.hod_id) : null,
    subjectIds: (d.subject_ids || []).map(String)
  }));

  // ── weekly attendance, grouped per term
  _cache.attendance = {};
  for (const a of raw.attendance) {
    const term = _termNumFromId(a.term_id);
    const sid  = String(a.student_id);
    _cache.attendance[term] = _cache.attendance[term] || {};
    _cache.attendance[term][sid] = _cache.attendance[term][sid] || {};
    _cache.attendance[term][sid][`W${a.week_number || 1}`] = a.days_present || 0;
  }

  // ── daily attendance, grouped per term / week / student
  _cache.attendanceDaily = {};
  _cache.attendanceDailyDates = {};
  for (const a of raw.attendanceDaily) {
    const term  = _termNumFromId(a.term_id);
    const wk    = `W${a.week_number || 1}`;
    const sid   = String(a.student_id);
    _cache.attendanceDaily[term] = _cache.attendanceDaily[term] || {};
    _cache.attendanceDaily[term][wk] = _cache.attendanceDaily[term][wk] || {};
    _cache.attendanceDailyDates[term] = _cache.attendanceDailyDates[term] || {};
    _cache.attendanceDailyDates[term][wk] = _cache.attendanceDailyDates[term][wk] || {};
    const arr = _cache.attendanceDaily[term][wk][sid] || [];
    const dates = _cache.attendanceDailyDates[term][wk][sid] || [];
    arr[a.day_index] = a.status;
    dates[a.day_index] = a.attendance_date || null;
    _cache.attendanceDaily[term][wk][sid] = arr;
    _cache.attendanceDailyDates[term][wk][sid] = dates;
  }

  // ── teacher remarks — prefer the remark for the current term.
  //    Each remark carries its approval status so the admin queue and the
  //    report card can tell a pending remark from a published one.
  _cache.remarks = (raw.remarks || []).map(r => ({
    id:           String(r.id),
    studentId:    String(r.student_id),
    term:         _termNumFromId(r.term_id),
    termId:       r.term_id ? String(r.term_id) : null,
    text:         r.teacher_remark || '',
    principalNote:r.principal_remark || '',
    status:       r.status || 'approved',
    submittedBy:  r.submitted_by ? String(r.submitted_by) : null,
    submittedAt:  r.submitted_at || null,
    decidedBy:    r.decided_by ? String(r.decided_by) : null,
    decidedAt:    r.decided_at || null,
    rejectReason: r.reject_reason || ''
  }));
  _cache.feedback = {};
  const curTerm = _cache.session?.currentTerm;
  for (const r of _cache.remarks) {
    const sid  = r.studentId;
    const term = r.term;
    const existing = _cache.feedback[sid];
    if (!existing || (term === curTerm && existing.term !== curTerm)) {
      _cache.feedback[sid] = {
        term,
        text:         r.text,
        status:       r.status,
        rejectReason: r.rejectReason,
        remarkId:     r.id,
        submitted:    !!(r.text && r.text.trim())
      };
    }
  }

  // ── timetables
  _cache.timeSlots  = raw.timeSlots.map(t => ({
    id: t.id, day: t.day_of_week, start: t.start_time, end: t.end_time,
    isBreak: !!t.is_break, label: t.label || ''
  }));
  _cache.timetables = raw.timetables.map(t => ({
    id:         String(t.id),
    classId:    String(t.class_id),
    subjectId:  String(t.subject_id),
    teacherId:  t.teacher_id ? String(t.teacher_id) : null,
    timeSlotId: t.time_slot_id ? String(t.time_slot_id) : null,
    term:       _termNumFromId(t.term_id),
    roomName:   t.rooms?.room_name || ''
  }));

  // ── term results-publish flags (from the summary fields on terms)
  _cache.published         = {};
  _cache.midtermPublished  = {};
  _cache.caPublished       = {};
  for (const t of (raw.terms || [])) {
    const n = _termNumFromId(t.id);
    _cache.published[n]        = !!t.results_published;
    _cache.midtermPublished[n] = !!t.midterm_published;
    _cache.caPublished[n]      = !!t.ca_published;
  }

  // ── promotions — one row per student per session, end-of-session decisions
  _cache.promotions = (raw.promotions || []).map(p => ({
    id:          String(p.id),
    studentId:   String(p.student_id),
    sessionId:   String(p.session_id),
    termId:      p.term_id ? String(p.term_id) : null,
    fromClassId: p.from_class_id ? String(p.from_class_id) : null,
    toClassId:   p.to_class_id   ? String(p.to_class_id)   : null,
    outcome:     p.outcome || 'promoted',
    avg:         p.avg ?? null,
    en:          p.en_score ?? null,
    ma:          p.ma_score ?? null,
    classPosition: p.class_position ?? null,
    yearPosition:  p.year_position  ?? null,
    decidedBy:   p.decided_by ? String(p.decided_by) : null
  }));

  // ── path requests — the student's preference is kept separately from the
  // school's final decision. `stream` stays the preference for compatibility;
  // `effectiveStream` is what actually wins.
  _cache.pathRequests = (raw.pathRequests || []).map(r => {
    const studentStream = r.requested_stream || null;
    const adminStream   = r.admin_stream || null;
    return {
      id:         String(r.id),
      studentId:  String(r.student_id),
      sessionId:  String(r.session_id),
      stream:     studentStream,
      studentStream,
      adminStream,
      effectiveStream: adminStream || studentStream,
      decisionSource: r.decision_source || (adminStream ? 'admin' : 'student'),
      targetClassId: r.target_class_id ? String(r.target_class_id) : null,
      status:     r.status || 'pending',
      requestedBy: r.requested_by ? String(r.requested_by) : null,
      decidedBy:  r.decided_by ? String(r.decided_by) : null,
      decidedAt:  r.decided_at || null,
      note:       r.note || '',
      at:         r.created_at || null
    };
  });

  // ── subject selections — one row per chosen subject; group per student
  _cache.subjectSelections = {};
  for (const s of (raw.subjectSelections || [])) {
    const sid = String(s.student_id);
    const cur = _cache.subjectSelections[sid] || { status: 'effective', subjectIds: [] };
    if (s.status === 'effective' || cur.status !== 'effective') cur.status = s.status;
    cur.subjectIds.push(String(s.subject_id));
    cur.id        = s.id ? String(s.id) : cur.id;
    cur.termId    = s.term_id ? String(s.term_id) : cur.termId;
    cur.decidedBy = s.decided_by ? String(s.decided_by) : cur.decidedBy;
    _cache.subjectSelections[sid] = cur;
  }

  // ── subject selection rules (single row; UI falls back to defaults)
  _cache.selectionRules = (raw.selectionRules || [])[0] || null;

  // ── approval requests — every privileged action a VP makes
  _cache.approvalRequests = (raw.approvalRequests || []).map(a => ({
    id:         String(a.id),
    actionType: a.action_type,
    entityType: a.entity_type,
    entityId:   a.entity_id ? String(a.entity_id) : null,
    payload:    a.payload || {},
    status:     a.status || 'pending',
    requestedBy: a.requested_by ? String(a.requested_by) : null,
    decidedBy:  a.decided_by ? String(a.decided_by) : null,
    note:       a.decision_note || '',
    at:         a.created_at || null
  }));

  // ── student transfers — administrator reclassification, also feeds records
  _cache.transfers = (raw.transfers || []).map(t => ({
    id:         String(t.id),
    studentId:  String(t.student_id),
    sessionId:  String(t.session_id),
    termId:     t.term_id ? String(t.term_id) : null,
    fromClassId: t.from_class_id ? String(t.from_class_id) : null,
    toClassId:  t.to_class_id ? String(t.to_class_id) : null,
    reason:     t.reason || 'admin_correction',
    note:       t.reason_note || '',
    status:     t.status || 'pending_approval',
    requestedBy: t.requested_by ? String(t.requested_by) : null,
    approvedBy: t.approved_by ? String(t.approved_by) : null
  }));

  // ── score upload markers — part of the publish-coverage picture
  _cache.scoreUploads = (raw.scoreUploads || []).map(u => ({
    id:        String(u.id),
    sessionId: String(u.session_id),
    termId:    String(u.term_id),
    classId:   String(u.class_id),
    subjectId: String(u.subject_id),
    kind:      u.kind || 'ca',
    status:    u.status || 'not_started',
    rowCount:  u.row_count || 0,
    teacherId: u.teacher_id ? String(u.teacher_id) : null,
    at:        u.submitted_at || null
  }));

  // ── weekly topics — what a subject teacher covered each week
  _cache.weeklyTopics = (raw.weeklyTopics || []).map(t => ({
    id:        String(t.id),
    sessionId: String(t.session_id),
    classId:   String(t.class_id),
    subjectId: String(t.subject_id),
    week:      t.week_no || 0,
    topic:     t.topic || '',
    summary:   t.summary || '',
    teacherId: t.teacher_id ? String(t.teacher_id) : null
  }));

  // ── LMS — lessons, quizzes, questions, attempts, discussions, posts
  _cache.lmsLessons = (raw.lmsLessons || []).map(l => ({
    id:        String(l.id),
    sessionId: l.session_id ? String(l.session_id) : null,
    termId:    l.term_id   ? String(l.term_id)   : null,
    subjectId: String(l.subject_id),
    classId:   String(l.class_id),
    teacherId: l.teacher_id ? String(l.teacher_id) : null,
    week:      Number.isInteger(Number(l.week_number)) && Number(l.week_number) >= 1 ? Number(l.week_number) : null,
    title:     l.title,
    content:   l.content,
    createdAt: l.created_at || null
  }));

  _cache.lmsQuizzes = (raw.lmsQuizzes || []).map(q => ({
    id:          String(q.id),
    sessionId:   q.session_id ? String(q.session_id) : null,
    termId:      q.term_id    ? String(q.term_id)    : null,
    subjectId:   String(q.subject_id),
    classId:     String(q.class_id),
    teacherId:   q.teacher_id ? String(q.teacher_id) : null,
    title:       q.title,
    description: q.description || '',
    isPublished: !!q.is_published,
    createdAt:   q.created_at || null
  }));

  _cache.lmsQuestions = (raw.lmsQuestions || []).map(q => ({
    id:            String(q.id),
    quizId:        String(q.quiz_id),
    questionText:  q.question_text,
    questionType:  q.question_type || 'mc',
    options: {
      A: q.option_a || '', B: q.option_b || '',
      C: q.option_c || '', D: q.option_d || ''
    },
    correctAnswer: q.correct_answer || '',
    points:        Number(q.points) || 1,
    position:      Number(q.position ?? q.question_position) || 0
  }));

  _cache.lmsAttempts = (raw.lmsAttempts || []).map(a => ({
    id:          String(a.id),
    quizId:      String(a.quiz_id),
    studentId:   String(a.student_id),
    score:       Number(a.score) || 0,
    total:       Number(a.total) || 0,
    answers:     a.answers || {},
    submittedAt: a.submitted_at || null
  }));

  _cache.lmsDiscussions = (raw.lmsDiscussions || []).map(d => ({
    id:        String(d.id),
    sessionId: d.session_id ? String(d.session_id) : null,
    termId:    d.term_id    ? String(d.term_id)    : null,
    subjectId: String(d.subject_id),
    classId:   String(d.class_id),
    teacherId: d.teacher_id ? String(d.teacher_id) : null,
    title:     d.title,
    body:      d.body || '',
    createdAt: d.created_at || null
  }));

  _cache.lmsPosts = (raw.lmsPosts || []).map(p => ({
    id:           String(p.id),
    discussionId: String(p.discussion_id),
    userId:       p.user_id ? String(p.user_id) : null,
    body:         p.body,
    parentId:     p.parent_id ? String(p.parent_id) : null,
    createdAt:    p.created_at || null
  }));

  // ── growth system — portfolio artifacts, commendations, parent
  // engagements, teacher recognition and manual promotion overrides.
  _cache.promotionOverrides = (raw.promotionOverrides || []).map(o => ({
    id:          String(o.id),
    studentId:   String(o.student_id),
    sessionId:   String(o.session_id),
    decision:    o.decision,
    reason:      o.reason || '',
    setBy:       o.set_by ? String(o.set_by) : null,
    setAt:       o.set_at || null
  }));

  _cache.artifacts = (raw.artifacts || []).map(a => ({
    id:          String(a.id),
    studentId:   String(a.student_id),
    kind:        a.kind || 'other',        // code | debate | sport | leadership | other
    title:       a.title || '',
    note:        a.note || '',
    status:      a.status || 'pending',    // pending | verified | rejected
    createdBy:   a.created_by ? String(a.created_by) : null,
    verifiedBy:  a.verified_by ? String(a.verified_by) : null,
    decidedAt:   a.decided_at || null,
    createdAt:   a.created_at || null
  }));

  _cache.commendations = (raw.commendations || []).map(c => ({
    id:          String(c.id),
    studentId:   String(c.student_id),
    teacherId:   String(c.teacher_id),
    note:        c.note || '',
    createdAt:   c.created_at || null
  }));

  _cache.parentEngagements = (raw.parentEngagements || []).map(p => ({
    id:        String(p.id),
    parentId:  String(p.parent_id),
    kind:      p.kind || 'login',          // login | ack_results | pta | early_payment
    sessionId: p.session_id ? String(p.session_id) : null,
    at:        p.at || p.created_at || null
  }));

  _cache.teacherRecognitions = (raw.teacherRecognitions || []).map(t => ({
    id:         String(t.id),
    teacherId:  String(t.teacher_id),
    kind:       t.kind || 'honor',         // master_register | honor | teacher_of_month
    sessionId:  t.session_id ? String(t.session_id) : null,
    note:       t.note || '',
    awardedAt:  t.awarded_at || t.created_at || null
  }));

  // ── timetable_settings — the school day (single row, else defaults)
  const tt = (raw.ttSettings || [])[0] || null;
  _cache.ttSettings = tt ? {
    periods:  Number(tt.periods_per_day) || 7,
    start:    (tt.start_time || '08:00').slice(0, 5),
    minutes:  Number(tt.period_minutes) || 45,
    breaks:   Array.isArray(tt.breaks) ? tt.breaks : []
  } : null;

  _cache.loaded = true;
}

// The UI reads from a synchronous cache. Load its shared identity and school
// context first, then hydrate additional groups before a view uses them.
const _baseSources = [
  'session', 'terms', 'users', 'subjects', 'classes', 'teacherClasses',
  'students', 'parents', 'teacherSubs', 'departments', 'schoolConfiguration'
];
const _dashboardSources = {
  admin: ['grades', 'attendance', 'attendanceDaily', 'events', 'assignments'],
  teacher: ['grades', 'attendance', 'attendanceDaily', 'assignments', 'events',
    'timetables', 'timeSlots', 'ttSettings', 'weeklyTopics'],
  student: ['grades', 'attendance', 'attendanceDaily', 'assignments', 'events',
    'promotions', 'promotionOverrides', 'pathRequests', 'subjectSelections',
    'selectionRules', 'weeklyTopics', 'artifacts', 'commendations', 'teacherRecognitions'],
  parent: ['grades', 'attendance', 'attendanceDaily', 'assignments', 'events',
    'promotions', 'promotionOverrides', 'pathRequests', 'subjectSelections',
    'selectionRules', 'artifacts', 'commendations', 'teacherRecognitions'],
  custom_staff: ['grades', 'attendance', 'attendanceDaily', 'assignments', 'events',
    'timetables', 'timeSlots', 'ttSettings', 'weeklyTopics']
};
const _reports = ['grades', 'attendance', 'attendanceDaily', 'remarks', 'promotions',
  'promotionOverrides', 'artifacts', 'commendations', 'teacherRecognitions'];
const _progression = [..._reports, 'pathRequests', 'subjectSelections', 'selectionRules',
  'approvalRequests', 'transfers'];
const _timetable = ['timetables', 'timeSlots', 'ttSettings', 'weeklyTopics'];
const _learning = ['lmsLessons', 'lmsQuizzes', 'lmsQuestions', 'lmsAttempts',
  'lmsDiscussions', 'lmsPosts', 'weeklyTopics', 'attendanceDaily'];
const _viewSources = {
  'view-admin-overview': [..._dashboardSources.admin],
  'view-subject-dashboard': [..._dashboardSources.teacher],
  'view-student-dashboard': [..._dashboardSources.student],
  'view-parent-dashboard': [..._dashboardSources.parent],
  'view-admin-people': [..._reports, 'transfers', 'approvalRequests'],
  'view-admin-classes': [..._reports, ..._timetable],
  'view-admin-subjects': ['selectionRules', 'subjectSelections'],
  'view-admin-progression': _progression,
  'view-admin-timetable': _timetable,
  'view-find-students': _timetable,
  'view-admin-analytics': [..._reports, 'events', 'assignments'],
  'view-admin-leaderboard': _reports,
  'view-admin-recognition': [..._reports, 'parentEngagements'],
  'view-admin-setup': ['sessionsAll', 'events'],
  'view-admin-grading': ['grades', 'scoreUploads'],
  'view-admin-approvals': ['approvalRequests', 'transfers'],
  'view-admin-fees': [],
  'view-parent-fees': [],
  'view-campus': [],
  'view-teacher-devices': [],
  'view-subject-scores': ['grades', 'scoreUploads', 'remarks'],
  'view-class-overview': [..._reports, 'assignments', ..._timetable],
  'view-class-report': _reports,
  'view-class-attendance': ['attendance', 'attendanceDaily'],
  'view-class-feedback': ['remarks', 'grades'],
  'view-hod-dashboard': [..._reports, 'assignments', ..._timetable],
  'view-teacher-timetable': _timetable,
  'view-teacher-lessons': _learning,
  'view-teacher-quizzes': _learning,
  'view-teacher-discussions': _learning,
  'view-student-results': _reports,
  'view-student-pathway': _progression,
  'view-student-lessons': _learning,
  'view-student-quizzes': _learning,
  'view-student-discussions': _learning,
  'view-student-attendance': ['attendance', 'attendanceDaily'],
  'view-student-assignments': ['assignments'],
  'view-student-timetable': _timetable,
  'view-parent-attendance': ['attendance', 'attendanceDaily'],
  'view-parent-exemptions': ['attendance', 'attendanceDaily'],
  'view-parent-assignments': ['assignments'],
  'view-parent-learning': _learning,
  'view-parent-timetable': _timetable,
  'view-session-history': ['sessionsAll', ..._reports],
  'view-school-owner-activity': ['sessionsAll', 'attendance', 'attendanceDaily', 'scoreUploads', 'events']
};
// Only replace the cache fields belonging to newly fetched sources. Rebuilding
// the entire cache here would overwrite edits made since sign-in.
const _sourceFields = {
  session: ['session'], terms: ['session', 'published', 'midtermPublished', 'caPublished'],
  sessionsAll: ['sessionsAll'], users: ['users', 'mentors'], subjects: ['subjects'],
  classes: ['classes'], teacherClasses: ['classes'], students: ['students'],
  parents: ['users', 'mentors'], teacherSubs: ['teacherSubjects', 'mentors'],
  departments: ['departments'], grades: ['scores'], attendance: ['attendance'],
  attendanceDaily: ['attendanceDaily', 'attendanceDailyDates'], assignments: ['assignments'],
  events: ['events'], remarks: ['remarks', 'feedback'], timetables: ['timetables'],
  timeSlots: ['timeSlots'], promotions: ['promotions'], pathRequests: ['pathRequests'],
  subjectSelections: ['subjectSelections'], selectionRules: ['selectionRules'],
  approvalRequests: ['approvalRequests'], transfers: ['transfers'], scoreUploads: ['scoreUploads'],
  weeklyTopics: ['weeklyTopics'], lmsLessons: ['lmsLessons'], lmsQuizzes: ['lmsQuizzes'],
  lmsQuestions: ['lmsQuestions'], lmsAttempts: ['lmsAttempts'],
  lmsDiscussions: ['lmsDiscussions'], lmsPosts: ['lmsPosts'], ttSettings: ['ttSettings'],
  promotionOverrides: ['promotionOverrides'], artifacts: ['artifacts'],
  commendations: ['commendations'], parentEngagements: ['parentEngagements'],
  teacherRecognitions: ['teacherRecognitions'], schoolConfiguration: ['schoolConfiguration']
};
let _lazyState = null;

const _currentTermSources = new Set([
  'grades', 'attendance', 'attendanceDaily', 'assignments', 'remarks', 'timetables'
]);
const _pagedSources = new Set([
  'users', 'students', 'grades', 'attendance', 'attendanceDaily', 'assignments',
  'remarks', 'timetables', 'weeklyTopics', 'lmsLessons', 'lmsQuizzes',
  'lmsAttempts', 'lmsDiscussions', 'lmsPosts', 'artifacts', 'commendations'
]);
const _readPageSize = 500;

async function _readSource(key, raw) {
  const makeQuery = () => {
    let query = _sources[key]();
    if (_currentTermSources.has(key)) {
      const sessionId = raw.session?.[0]?.id;
      const termIds = (raw.terms || [])
        .filter(term => String(term.session_id) === String(sessionId))
        .map(term => term.id);
      if (!sessionId || !termIds.length) return null;
      query = query.in('term_id', termIds);
    }
    return _pagedSources.has(key) ? query.order('id') : query;
  };
  if (!_pagedSources.has(key)) {
    const query = makeQuery();
    return query ? await query : { data: [], error: null };
  }
  const rows = [];
  for (let offset = 0; ; offset += _readPageSize) {
    const query = makeQuery();
    if (!query) return { data: [], error: null };
    const result = await query.range(offset, offset + _readPageSize - 1);
    // PostgREST may return 416 when the last page exactly fills the range.
    if (offset && result.status === 416) break;
    if (result.error) return result;
    const page = result.data || [];
    rows.push(...page);
    if (page.length < _readPageSize) break;
  }
  return { data: rows, error: null };
}

async function _fetchSources(keys, raw, loaded) {
  const needed = [...new Set(keys)].filter(key => _sources[key] && !loaded.has(key));
  const results = await Promise.allSettled(needed.map(key => _readSource(key, raw)));
  const successful = [];
  const failed = [];
  needed.forEach((key, index) => {
    const result = results[index];
    if (result.status === 'fulfilled' && !result.value.error) {
      raw[key] = result.value.data || [];
      loaded.add(key);
      successful.push(key);
    } else failed.push(key);
  });
  return { successful, failed };
}

function _ensureSources(keys) {
  const state = _lazyState;
  if (_demoMode || !state) return Promise.resolve();
  const task = state.queue.then(async () => {
    if (_lazyState !== state) throw new Error('The active session changed.');
    const { successful, failed } = await _fetchSources(keys, state.raw, state.loaded);
    if (_lazyState !== state) throw new Error('The active session changed.');
    if (successful.length) {
      const next = { ..._cache };
      _hydrate(state.raw, next);
      for (const key of successful) {
        for (const field of _sourceFields[key] || []) _cache[field] = next[field];
      }
    }
    _cache.failed = _cache.failed.filter(key => !state.loaded.has(key));
    if (failed.length) {
      _cache.failed = [...new Set([..._cache.failed, ...failed])];
      throw new Error('Some school data could not be loaded. Please try again.');
    }
  });
  state.queue = task.catch(() => {});
  return task;
}

// ── Bootstrap — called once from DOMContentLoaded ────────────
async function loadFromSupabase() {
  _lazyState = null;
  // A fresh visitor only needs the login shell. Do not query school records
  // with the unauthenticated anon client before an Auth session exists.
  let session = null;
  let sessionError = null;
  try {
    const { data, error } = await _sb.auth.getSession();
    if (error) throw error;
    session = data?.session || null;
  } catch (err) {
    console.warn('[HMA] could not check the Supabase session:', err?.message || err);
    sessionError = err;
  }

  // Prefer a real Auth session over a demo marker left in this browser. This
  // matters when an invited user opens their link on the SaaS owner's device.
  const demoEmail = localStorage.getItem(DEMO_SESSION_KEY);
  if (session && demoEmail) {
    localStorage.removeItem(DEMO_SESSION_KEY);
    _demoMode = false;
    _usingSeedFallback = false;
  } else if (demoEmail) {
    _demoMode = true;
    _usingSeedFallback = true;
    _cache.failed = [];
    _loadDemoSchool();
    console.info('[HMA] Local demo session restored; Supabase reads and writes are disabled.');
    return { ready: true, demo: true };
  } else if (sessionError) {
    _cache.failed = Object.keys(_sources);
    return { ready: false, error: sessionError?.message || 'Could not check the session.' };
  }
  if (!session) {
    _cache.failed = [];
    _cache.schools = [];
    _cache.platformAccount = null;
    _cache.platformSchools = [];
    _activeSchoolId = null;
    return { ready: false, authenticated: false };
  }

  // SaaS owners have a separate platform membership and do not need a
  // school profile or school-level membership to use the owner console.
  _demoMode = false;
  _usingSeedFallback = false;
  _cache.platformAccount = null;
  _cache.platformSchools = [];
  try {
    const { data: membership, error: membershipError } = await _supabaseFrom('platform_memberships')
      .select('auth_user_id,platform_role,is_active')
      .eq('auth_user_id', session.user.id)
      .eq('platform_role', 'saas_owner')
      .eq('is_active', true)
      .maybeSingle();
    if (!membershipError && membership) {
      const { data: rows, error: dashboardError } = await _supabaseFrom('platform_school_dashboard')
        .select('*').order('school_name');
      if (dashboardError) throw dashboardError;
      _cache.platformAccount = {
        authUserId: session.user.id,
        email: session.user.email || '',
        platformRole: membership.platform_role
      };
      _cache.platformSchools = rows || [];
      _cache.schools = [];
      _activeSchoolId = null;
      _cache.failed = [];
      return { ready: true, authenticated: true, platformOwner: true };
    }
  } catch (err) {
    console.warn('[HMA] platform-owner access could not be checked:', err?.message || err);
  }

  // RLS limits this list to schools linked to the authenticated account.
  // Prefer the school_entitlements view (carries the active plan + feature
  // set) so the app can gate Pro/Premium features per tier; the plain schools
  // fallback is for older databases and only exposes baseline modules because
  // add-ons fail closed when the entitlement view is unavailable.
  let accessibleSchools = null, schoolsError = null;
  try {
    const r = await _supabaseFrom('school_entitlements')
      .select('id,name,status,plan_code,plan_name,features,logo_url,primary_color,additional_colors').eq('status', 'active').order('name');
    accessibleSchools = r.data; schoolsError = r.error;
  } catch (e) { schoolsError = e; }
  if (schoolsError || !accessibleSchools?.length) {
    const r2 = await _supabaseFrom('schools')
      .select('id,name,status').eq('status', 'active').order('name');
    accessibleSchools = r2.data; schoolsError = r2.error;
  }
  if (schoolsError || !accessibleSchools?.length) {
    _cache.failed = ['schools'];
    _cache.schools = [];
    _activeSchoolId = null;
    return { ready: false, authenticated: true, missing: ['schools'], error: schoolsError?.message || 'No active school access is linked to this account.' };
  }
  _cache.schools = accessibleSchools.map(s => ({
    id: String(s.id), name: s.name, status: s.status,
    planCode: s.plan_code || null, planName: s.plan_name || null,
    logoUrl: s.logo_url || null, primaryColor: s.primary_color || null,
    additionalColors: Array.isArray(s.additional_colors) ? s.additional_colors : [],
    features: s.features || null
  }));
  // Slugs are fetched separately so older entitlement views remain compatible.
  if (_cache.schools.length) {
    const slugResult = await _supabaseFrom('schools').select('id,slug').in('id', _cache.schools.map(s => s.id));
    if (!slugResult.error) {
      const slugs = new Map((slugResult.data || []).map(row => [String(row.id), row.slug]));
      _cache.schools.forEach(school => { school.slug = slugs.get(String(school.id)) || null; });
    }
  }
  const savedSchoolId = localStorage.getItem(ACTIVE_SCHOOL_KEY);
  const tenantSchool = _tenantSlug ? _cache.schools.find(school => school.slug === _tenantSlug) : null;
  _activeSchoolId = tenantSchool?.id || (accessibleSchools.some(school => String(school.id) === String(savedSchoolId)) ? String(savedSchoolId) : String(accessibleSchools[0].id));
  localStorage.setItem(ACTIVE_SCHOOL_KEY, _activeSchoolId);

  // A real Auth session must never inherit demo/fallback state from an earlier
  // visit in the same tab.
  _demoMode = false;
  _usingSeedFallback = false;
  _cache.failed = [];
  const raw = {};
  const loaded = new Set();
  const base = await _fetchSources(_baseSources, raw, loaded);
  if (raw.session?.[0]?.id) {
    raw.terms = (raw.terms || []).filter(term => String(term.session_id) === String(raw.session[0].id));
  }
  const profile = (raw.users || []).find(user =>
    String(user.auth_user_id) === String(session.user.id) ||
    String(user.email || '').toLowerCase() === String(session.user.email || '').toLowerCase()
  );
  let dashboard = _dashboardSources[profile?.role] || [];
  if (profile?.role === 'admin' && ['school_owner', 'school_group_owner'].includes(profile.admin_tier)) {
    dashboard = _viewSources['view-school-owner-activity'];
  }
  const initial = await _fetchSources(dashboard, raw, loaded);
  _cache.failed = [...base.failed, ...initial.failed];

  _hydrate(raw);
  _lazyState = { raw, loaded, queue: Promise.resolve() };
  // Private photos are stored outside the public bucket. Resolve them through
  // the school-scoped API after the cache is built; failures are non-fatal.
  try {
    const photoPaths = _cache.students.map(student => student.photoPath).filter(Boolean);
    if (photoPaths.length) {
      const resolved = await Data.resolvePrivateMedia(photoPaths);
      _cache.students.forEach(student => {
        const item = student.photoPath ? resolved[student.photoPath] : null;
        if (!item) return;
        student.photoUrl = item.url || null;
        student.photoExpiresAt = item.expiresAt || null;
      });
    }
  } catch (err) {
    console.warn('[HMA] private media could not be resolved:', err?.message || err);
  }
  installAttendanceSync();
  if (typeof window !== 'undefined' && window.navigator?.onLine) flushAttendanceQueue();
  if (_cache.failed.length) console.warn('[HMA] could not read:', _cache.failed.join(', '));

  // Never turn a failed authenticated production load into a demo account.
  // RLS may legitimately return no students for a newly added teacher, or no
  // linked students for a parent. Require the caller's own profile, not global
  // school rows, before allowing sign-in. Report other empty sources for
  // troubleshooting without rejecting valid limited-scope accounts.
  if (!_cache.users.length) {
    console.warn('[HMA] authenticated profile was not returned; demo records were not used as fallback');
    return { ready: false, authenticated: true, missing: ['users'], failed: _cache.failed.slice() };
  }
  const empty = ['students', 'classes', 'subjects'].filter(key => !_cache[key].length);
  if (empty.length) console.warn('[HMA] authenticated data sources are empty:', empty.join(', '));
  await applyQueuedAttendanceToCache();
  console.log('[HMA] Supabase data loaded ✓');

  // Load grading structures so _computeScore uses the school's configured
  // rules from the first render. Silent on failure — legacy model is fallback.
  try {
    const { data: gs } = await _supabaseFrom('grading_structures')
      .select('school_level,components').eq('is_active', true);
    if (gs?.length) {
      _cache.gradingStructuresCache = {};
      gs.forEach(row => { _cache.gradingStructuresCache[row.school_level] = row; });
    }
  } catch { /* grading_structures table may not exist yet — silent */ }

  return { ready: true, authenticated: true, empty, failed: _cache.failed.slice() };
}

// ── Session mapping ─────────────────────────────────────────
function _mapSession(sessionRows, termRows) {
  const sessRow = (sessionRows || [])[0];
  const name    = sessRow?.name || '2026 / 2027';
  const myTerms = (termRows || []).filter(t => String(t.session_id) === String(sessRow?.id));
  const terms   = myTerms.length
    ? myTerms
        .map(t => ({
          _id:      t.id,
          term:     ['1st Term', '2nd Term', '3rd Term'].indexOf(t.name) + 1,
          name:     t.name,
          isCurrent: !!t.is_current,
          start:    t.start_date,
          end:      t.end_date
        }))
        .sort((a, b) => a.term - b.term)
    : [
        { _id: null, term: 1, name: '1st Term', isCurrent: true,  start: null, end: null },
        { _id: null, term: 2, name: '2nd Term', isCurrent: false, start: null, end: null },
        { _id: null, term: 3, name: '3rd Term', isCurrent: false, start: null, end: null }
      ];
  const current = terms.find(t => t.isCurrent) || terms[0];
  return {
    _id:          sessRow?.id || null,
    name,
    currentTerm:  current.term,
    uploadOpen:   { midterm: false, test: false, exam: false, ...(sessRow?.upload_open || {}) },
    midtermBreak: sessRow?.midterm_break || { start: null, end: null },
    terms
  };
}

// ── Helpers ────────────────────────────────────────────────
function _termNumFromId(termId) {
  if (!termId || !_cache.session) return 1;
  const t = _cache.session.terms.find(t => String(t._id) === String(termId));
  return t ? t.term : 1;
}
function _termIdFromNum(num) {
  if (!_cache.session) return null;
  const t = _cache.session.terms.find(t => t.term === Number(num));
  return t ? t._id : null;
}

// Next academic-year label for "2026 / 2027" -> "2027 / 2028".
function nextSessionLabel(name) {
  const years = String(name || '').match(/\d{4}/g) || [];
  const end = years.length ? Math.max(...years.map(Number)) : new Date().getFullYear();
  return `${end} / ${end + 1}`;
}

// Shift the current session's term dates forward one year for the new year.
function nextTermDates(terms) {
  return (terms || []).slice(0, 3).map(t => {
    const shift = s => { if (!s) return null; const d = new Date(s); if (isNaN(d.getTime())) return null; d.setFullYear(d.getFullYear() + 1); return d.toISOString().slice(0, 10); };
    return { start: shift(t.start), end: shift(t.end) };
  });
}
function _isoDateInSchoolTimezone(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(date);
}
function _addIsoDays(isoDate, count) {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}
function avatarInitials(n) {
  if (!n) return '?';
  return n.split(' ').map(w => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
}

// ── Fallback — used when the database is unreachable or un-migrated ──
// A localStorage mirror wins; with no mirror either, the app boots a
// bundled demo school so the prototype stays explorable without a backend.
function _loadSeedFallback() {
  if (!DB.get('users')?.length) { _loadDemoSchool(); return; }

  _cache.session = DB.get('session') || {
    _id: null, name: '2026 / 2027', currentTerm: 1,
    uploadOpen: { midterm: false, test: false, exam: true },
    midtermBreak: { start: null, end: null },
    terms: [
      { _id: null, term: 1, name: '1st Term', start: null, end: null },
      { _id: null, term: 2, name: '2nd Term', start: null, end: null },
      { _id: null, term: 3, name: '3rd Term', start: null, end: null }
    ]
  };
  _cache.session.uploadOpen = { midterm: false, test: false, exam: false, ...(_cache.session.uploadOpen || {}) };
  _cache.users          = DB.get('users')          || [];
  _cache.subjects       = DB.get('subjects')       || [];
  _cache.classes        = DB.get('classes')        || [];
  _cache.students       = DB.get('students')       || [];
  _cache.assignments    = DB.get('assignments')    || [];
  _cache.events         = DB.get('events')         || [];
  _cache.teacherSubjects= DB.get('teacherSubjects')|| [];
  _cache.departments    = DB.get('departments')    || [];
  _cache.attendance     = DB.get('attendance')     || {};
  _cache.attendanceDaily= DB.get('attendanceDaily')|| {};
  _cache.attendanceDailyDates= DB.get('attendanceDailyDates')|| {};
  _cache.feedback       = DB.get('feedback')       || {};
  _cache.remarks        = DB.get('remarks')        || [];
  _cache.sessionsAll    = DB.get('sessionsAll')    || [{
    id:        _cache.session?._id || 'current',
    name:      _cache.session?.name || '2026 / 2027',
    isCurrent: true,
    isClosed:  false,
    createdAt: null,
    closedAt:  null
  }];
  _cache.mentors        = _cache.users
    .filter(u => STAFF_ROLES.includes(u.role))
    .map(u => ({ id: u.id, name: u.name, initials: u.initials, tone: u.tone,
                 phone: u.phone, role: u.role, isMentor: !!u.isMentor,
                 subject: u.mentorSubject || 'General', bio: u.mentorBio || '' }));
  _cache.promotions        = DB.get('promotions')     || [];
  _cache.pathRequests      = DB.get('pathRequests')   || [];
  _cache.subjectSelections = DB.get('subjectSelections') || {};
  _cache.selectionRules    = DB.get('selectionRules') || null;
  _cache.approvalRequests  = DB.get('approvalRequests') || [];
  _cache.transfers         = DB.get('transfers')      || [];
  _cache.scoreUploads      = DB.get('scoreUploads')   || [];
  _cache.weeklyTopics      = DB.get('weeklyTopics')   || [];
  _cache.lmsLessons     = DB.get('lmsLessons')     || [];
  _cache.lmsQuizzes     = DB.get('lmsQuizzes')     || [];
  _cache.lmsQuestions   = DB.get('lmsQuestions')   || [];
  _cache.lmsAttempts    = DB.get('lmsAttempts')    || [];
  _cache.lmsDiscussions = DB.get('lmsDiscussions') || [];
  _cache.lmsPosts       = DB.get('lmsPosts')       || [];
  _cache.ttSettings        = DB.get('ttSettings')     || null;
  _cache.promotionOverrides= DB.get('promotionOverrides') || [];
  _cache.artifacts         = DB.get('artifacts')         || [];
  _cache.commendations     = DB.get('commendations')     || [];
  _cache.parentEngagements = DB.get('parentEngagements') || [];
  _cache.teacherRecognitions = DB.get('teacherRecognitions') || [];
  _cache.published         = DB.get('published')      || {};
  _cache.loaded = true;
  console.warn('[HMA] running on local cache — data is read-only');
}

// ── Bundled demo school ───────────────────────────────────────
// Mirrors supabase/seed.sql so every screen has data without a
// backend. Nothing here is persisted; edits stay in memory only.
function _loadDemoSchool() {
  _cache.platformAccount = null;
  _cache.platformSchools = [];
  // A presentation-only Premium school keeps demo screens fully populated.
  // No write here reaches Supabase, so no live tier is ever affected.
  _cache.schools = [{
    id: 'demo-school', name: 'Happy Man Academy', status: 'active',
    planCode: 'premium', planName: 'Premium',
    features: Object.fromEntries(DEMO_FEATURES.map(feature => [feature, true])),
    logoUrl: null, primaryColor: '#254c46', additionalColors: []
  }];
  _activeSchoolId = 'demo-school';
  _cache.schoolConfiguration = DB.get('school_configuration') || null;
  // Deterministic PRNG
  const rand = seed => { const x = Math.sin(seed * 12.9898) * 43758.5453; return x - Math.floor(x); };
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

  const session = [{ id: 1, name: '2026 / 2027', is_current: true, upload_open: { midterm: false, test: false, exam: true }, midterm_break: { start: '2026-10-26', end: '2026-10-30' } }];
  const terms = [
    { id: 1, session_id: 1, name: '1st Term', is_current: true,  start_date: '2026-09-07', end_date: '2026-12-18', midterm_published: false, ca_published: false },
    { id: 2, session_id: 1, name: '2nd Term', is_current: false, start_date: '2027-01-11', end_date: '2027-04-09', midterm_published: false, ca_published: false },
    { id: 3, session_id: 1, name: '3rd Term', is_current: false, start_date: '2027-04-26', end_date: '2027-07-23', midterm_published: false, ca_published: false }
  ];

  const SUBJECTS = [
    ['English Studies','ENG',true,'BOTH','General','blue'],
    ['Mathematics','MAT',true,'BOTH','General','green'],
    ['Nigerian History','NHI',false,'BOTH','General','coral'],
    ['Yoruba','YOR',false,'BOTH','General','yellow'],
    ['Hausa','HAU',false,'BOTH','General','coral'],
    ['Igbo','IGB',false,'BOTH','General','green'],
    ['Christian Religious Studies','CRS',false,'BOTH','General','blue'],
    ['Islamic Studies','ISL',false,'BOTH','General','green'],
    ['Intermediate Science','ISC',false,'JSS','General','coral'],
    ['Social and Citizenship Studies','SOC',false,'JSS','General','blue'],
    ['Digital Technologies','DGT',false,'JSS','General','yellow'],
    ['Physical & Health Education','PHE',false,'JSS','General','green'],
    ['Cultural & Creative Arts','CCA',false,'JSS','General','coral'],
    ['Business Studies','BUS',false,'JSS','General','yellow'],
    ['Physics','PHY',false,'SS','Science','blue'],
    ['Chemistry','CHM',false,'SS','Science','coral'],
    ['Biology','BIO',false,'SS','Science','green'],
    ['Further Mathematics','FUR',false,'SS','Science','yellow'],
    ['Agricultural Science','AGR',false,'SS','Science','green'],
    ['Technical Drawing','TEC',false,'SS','Science','blue'],
    ['Geography','GEO',false,'SS','Science','coral'],
    ['Foods & Nutrition','FNS',false,'SS','Science','yellow'],
    ['Health Education','HEL',false,'SS','Science','green'],
    ['Financial Accounting','ACC',false,'SS','Commercial','blue'],
    ['Commerce','COM',false,'SS','Commercial','coral'],
    ['Economics','ECO',false,'SS','Commercial','green'],
    ['Marketing','MKT',false,'SS','Commercial','yellow'],
    ['Office Practice','OFF',false,'SS','Commercial','blue'],
    ['Literature-in-English','LIT',false,'SS','Arts','coral'],
    ['Government','GOV',false,'SS','Arts','blue'],
    ['Visual Arts','VAS',false,'SS','Arts','green'],
    ['Music','MUS',false,'SS','Arts','yellow'],
    ['French','FRE',false,'SS','Arts','blue'],
    ['Arabic','ARA',false,'SS','Arts','coral']
  ];
  const subjects = SUBJECTS.map((s, i) => ({
    id: i + 1, name: s[0], code: s[1], is_core: s[2],
    level: s[3], group_name: s[4], color: s[5]
  }));

  const CLASSES = [
    ['Grade 7','JSS',null,7], ['Grade 8','JSS',null,8], ['Grade 9','JSS',null,9],
    ['Grade 10 Science','SS','Science',10], ['Grade 10 Commercial','SS','Commercial',10], ['Grade 10 Arts','SS','Arts',10],
    ['Grade 11 Science','SS','Science',11], ['Grade 11 Commercial','SS','Commercial',11], ['Grade 11 Arts','SS','Arts',11],
    ['Grade 12 Science','SS','Science',12], ['Grade 12 Commercial','SS','Commercial',12], ['Grade 12 Arts','SS','Arts',12],
    ['Grade 10 Pool','SS',null,10,'pool']
  ];
  const classes = CLASSES.map((c, i) => ({
    id: i + 1, class_name: c[0], level: c[1], stream: c[2], year: c[3],
    selection_mode: c[4] || 'normal',
    teacher_classes: []
  }));
  const classByName = new Map(classes.map(c => [c.class_name, c]));
  const subjByName  = new Map(subjects.map(s => [s.name, s]));

  // name, email, password, role, phone, tone, staff_role, is_mentor, mentor_subject, mentor_bio
  // 20 teachers. The curriculum is 174 class+subject pairs and a teacher can
  // teach at most 30 periods a week, so the school needs this many staff for
  // a clash-free whole-school timetable.
  const USERS = [
    ['Amara Mensah','admin@happyman.edu','demo-only','admin','08031234567','coral',null,false,null,null],
    // general studies
    ['Adwoa Addo','subject@happyman.edu','demo-only','teacher','08031234569','green','Subject Teacher',false,null,null],
    ['Samuel Ofori','english2@happyman.edu','demo-only','teacher','08031234577','blue','Subject Teacher',false,null,null],
    ['Daniel Quaye','maths2@happyman.edu','demo-only','teacher','08031234578','coral','Subject Teacher',false,null,null],
    ['Sandra Kumi','maths3@happyman.edu','demo-only','teacher','08031234579','yellow','Subject Teacher',false,null,null],
    ['Ibrahim Musa','history@happyman.edu','demo-only','teacher','08031234580','green','Subject Teacher',false,null,null],
    ['Akosua Frimpong','yoruba@happyman.edu','demo-only','teacher','08031234582','blue','Subject Teacher',false,null,null],
    ['Kofi Mensah','languages@happyman.edu','demo-only','teacher','08031234575','blue','HOD',true,'Nigerian History','Head of General Studies. Nigerian history and social studies.'],
    ['Vida Nyarko','crs@happyman.edu','demo-only','teacher','08031234581','coral','Subject Teacher',false,null,null],
    ['Joseph Aidoo','jss2@happyman.edu','demo-only','teacher','08031234576','green','Subject Teacher',false,null,null],
    ['Zainab Haruna','islamic@happyman.edu','demo-only','teacher','08031234586','yellow','Subject Teacher',false,null,null],
    // junior secondary
    ['Kwame Owusu','class@happyman.edu','demo-only','teacher','08031234568','blue','Class Teacher',true,'Digital Technologies','Class teacher of Grade 7. Focused on practical computing and study habits.'],
    ['Abena Sarpong','jss@happyman.edu','demo-only','teacher','08031234574','yellow','HOD',true,'Intermediate Science','Head of Junior Secondary. Loves practical experiments with the JSS learners.'],
    ['Michael Tetteh','jss3@happyman.edu','demo-only','teacher','08031234587','coral','Subject Teacher',false,null,null],
    // science
    ['Dr. Yaw Asante','hod@happyman.edu','demo-only','teacher','08031234570','yellow','HOD',false,null,null],
    ['Peter Asare','physics2@happyman.edu','demo-only','teacher','08031234583','green','Subject Teacher',false,null,null],
    ['Nii Tetteh','science2@happyman.edu','demo-only','teacher','08031234573','green','Class Teacher',true,'Health Education','Class teacher of Grade 10 Science and mentor to senior students.'],
    // commercial
    ['Fatima Bello','commercial@happyman.edu','demo-only','teacher','08031234571','coral','HOD',false,null,null],
    ['Clement Anane','commerce2@happyman.edu','demo-only','teacher','08031234584','blue','Subject Teacher',false,null,null],
    // arts
    ['Emeka Obi','arts@happyman.edu','demo-only','teacher','08031234572','blue','HOD',false,null,null],
    ['Ruth Opoku','arts2@happyman.edu','demo-only','teacher','08031234585','coral','Subject Teacher',false,null,null],
    ['Demo Security Guard','security@happyman.edu','HMA_Demo_2026!','security_guard','08031234588','blue',null,false,null,null],
    ['Demo Hostel Supervisor','hostel@happyman.edu','HMA_Demo_2026!','hostel_staff','08031234589','green',null,false,null,null]
  ];
  // name, email, phone, tone
  const STUDENT_USERS = [
    ['Ama Osei','ama.osei@happyman.edu','08040000001','coral'],
    ['Yaw Boateng','yaw.boateng@happyman.edu','08040000002','blue'],
    ['Esi Armah','esi.armah@happyman.edu','08040000003','green'],
    ['Kojo Mensah','kojo.mensah@happyman.edu','08040000004','yellow'],
    ['Chidi Nwosu','chidi.nwosu@happyman.edu','08040000005','blue'],
    ['Fatima Yusuf','fatima.yusuf@happyman.edu','08040000006','coral'],
    ['Zainab Lawal','zainab.lawal@happyman.edu','08040000007','green'],
    ['Tunde Bakare','tunde.bakare@happyman.edu','08040000008','blue'],
    ['Amina Garba','amina.garba@happyman.edu','08040000009','yellow'],
    ['Tolu Akinwale','tolu.akinwale@happyman.edu','08040000010','coral'],
    ['Chidinma Eze','chidinma.eze@happyman.edu','08040000011','green'],
    // Repeated student — failed Grade 8 last session, still in Grade 8
    ['Emeka Okafor','emeka.okafor@happyman.edu','08040000012','yellow']
  ];

  const users = [];
  USERS.forEach((u, i) => {
    users.push({
      id: i + 1, name: u[0], email: u[1],
      role: u[3], phone: u[4],
      tone: u[5], staff_role: u[6], is_mentor: u[7], mentor_subject: u[8], mentor_bio: u[9]
    });
  });
  const staffCount = USERS.length;
  STUDENT_USERS.forEach((u, i) => {
    users.push({
      id: staffCount + i + 1, name: u[0], email: u[1],
      role: 'student', phone: u[2], tone: u[3],
      staff_role: null, is_mentor: false, mentor_subject: null, mentor_bio: null
    });
  });
  const parentId = users.length + 1;
  users.push({
    id: parentId, name: 'Mrs. Comfort Osei', email: 'parent@happyman.edu',
    role: 'parent', phone: '08099887766', tone: 'coral',
    staff_role: null, is_mentor: false, mentor_subject: null, mentor_bio: null
  });
  const uid = email => users.find(u => u.email === email).id;

  // one class teacher per class
  const CLASS_TEACHERS = [
    ['class@happyman.edu','Grade 7'],
    ['jss@happyman.edu','Grade 8'],
    ['languages@happyman.edu','Grade 9'],
    ['science2@happyman.edu','Grade 10 Science'],
    ['commercial@happyman.edu','Grade 11 Commercial'],
    ['arts@happyman.edu','Grade 12 Arts']
  ];
  CLASS_TEACHERS.forEach(([email, className]) => {
    classByName.get(className).teacher_classes = [{ teacher_id: uid(email) }];
  });

  // name, class_name, admission_no, gender, mentor_email
  const STUDENTS = [
    ['Ama Osei','Grade 7','HMA/2026/001','F','class@happyman.edu'],
    ['Yaw Boateng','Grade 7','HMA/2026/002','M','class@happyman.edu'],
    ['Esi Armah','Grade 8','HMA/2026/003','F','jss@happyman.edu'],
    ['Kojo Mensah','Grade 8','HMA/2026/004','M','jss@happyman.edu'],
    ['Chidi Nwosu','Grade 9','HMA/2026/005','M','languages@happyman.edu'],
    ['Fatima Yusuf','Grade 10 Science','HMA/2026/006','F','science2@happyman.edu'],
    ['Zainab Lawal','Grade 10 Science','HMA/2026/007','F','science2@happyman.edu'],
    ['Tunde Bakare','Grade 11 Commercial','HMA/2026/008','M','commercial@happyman.edu'],
    ['Amina Garba','Grade 11 Arts','HMA/2026/009','F','arts@happyman.edu'],
    ['Tolu Akinwale','Grade 12 Science','HMA/2026/010','M','science2@happyman.edu'],
    ['Chidinma Eze','Grade 12 Arts','HMA/2026/011','F','arts@happyman.edu'],
    // Repeated: failed Grade 8 last session (avg 34%), now repeating Grade 8
    ['Emeka Okafor','Grade 8','HMA/2025/012','M','jss@happyman.edu']
  ];
  const students = STUDENTS.map((s, i) => {
    const u = users.find(x => x.name === s[0] && x.role === 'student');
    return {
      id: i + 1, user_id: u.id, class_id: classByName.get(s[1]).id,
      admission_no: s[2], gender: s[3], mentor_id: uid(s[4]),
      users:     { name: u.name, initials: avatarInitials(u.name), tone: u.tone },
      classes:   { class_name: s[1] }
    };
  });

  // ── teacher → subject → class allocations (mirrors seed.sql)
  // Every subject in a class's curriculum has a teacher, and the two
  // core subjects are split across two teachers each so the generator
  // can always find someone free.
  const byName = (...names) => new Set(names);
  const JUNIOR  = ['Grade 7','Grade 8','Grade 9','Grade 10 Science','Grade 10 Commercial','Grade 10 Arts'];
  const SENIOR  = ['Grade 11 Science','Grade 11 Commercial','Grade 11 Arts','Grade 12 Science','Grade 12 Commercial','Grade 12 Arts'];
  const inSet   = set => c => set.has(c.class_name);
  const all     = () => true;
  const JSS     = c => c.level === 'JSS';
  const SCI     = c => c.stream === 'Science';
  const COM     = c => c.stream === 'Commercial';
  const ART     = c => c.stream === 'Arts';
  const RULES = [
    // General studies — offered to every class
    ['subject@happyman.edu',  ['English Studies'], inSet(byName(...JUNIOR))],
    ['english2@happyman.edu', ['English Studies'], inSet(byName(...SENIOR))],
    ['maths2@happyman.edu',   ['Mathematics'],     inSet(byName(...JUNIOR))],
    ['maths3@happyman.edu',   ['Mathematics'],     inSet(byName(...SENIOR))],
    ['history@happyman.edu',  ['Nigerian History'], all],
    ['yoruba@happyman.edu',   ['Yoruba'], all],
    ['languages@happyman.edu',['Hausa'],  all],
    ['crs@happyman.edu',      ['Igbo'],   all],
    ['jss2@happyman.edu',     ['Christian Religious Studies'], all],
    ['islamic@happyman.edu',  ['Islamic Studies'], all],
    // Junior secondary
    ['jss@happyman.edu',   ['Intermediate Science','Social and Citizenship Studies'], JSS],
    ['class@happyman.edu', ['Digital Technologies','Physical & Health Education'], JSS],
    ['jss3@happyman.edu',  ['Cultural & Creative Arts','Business Studies'], JSS],
    // Science
    ['hod@happyman.edu',       ['Physics','Chemistry','Biology'], SCI],
    ['physics2@happyman.edu',  ['Further Mathematics','Geography','Agricultural Science','Technical Drawing'], SCI],
    ['science2@happyman.edu',  ['Health Education','Foods & Nutrition'], SCI],
    // Commercial
    ['commercial@happyman.edu',['Financial Accounting','Commerce','Economics'], COM],
    ['commerce2@happyman.edu', ['Marketing','Office Practice'], COM],
    // Arts
    ['arts@happyman.edu',  ['Literature-in-English','Government','Visual Arts'], ART],
    ['arts2@happyman.edu', ['Music','French','Arabic'], ART]
  ];
  const teacherSubs = [];
  let tsId = 1;
  RULES.forEach(([email, names, match]) => {
    names.forEach(name => {
      classes.filter(match).forEach(c => {
        teacherSubs.push({ id: tsId++, teacher_id: uid(email), subject_id: subjByName.get(name).id, class_id: c.id });
      });
    });
  });

  const departments = [
    { id: 1, name: 'Junior Secondary', hod_id: uid('jss@happyman.edu'),        subject_ids: ['Intermediate Science','Social and Citizenship Studies','Digital Technologies','Physical & Health Education','Cultural & Creative Arts','Business Studies'] },
    { id: 2, name: 'Science',          hod_id: uid('hod@happyman.edu'),        subject_ids: ['Physics','Chemistry','Biology','Further Mathematics','Agricultural Science','Technical Drawing','Geography','Foods & Nutrition','Health Education'] },
    { id: 3, name: 'Commercial',       hod_id: uid('commercial@happyman.edu'), subject_ids: ['Financial Accounting','Commerce','Economics','Marketing','Office Practice'] },
    { id: 4, name: 'Arts',             hod_id: uid('arts@happyman.edu'),       subject_ids: ['Literature-in-English','Government','Visual Arts','Music','French','Arabic'] },
    { id: 5, name: 'General Studies',  hod_id: uid('languages@happyman.edu'),  subject_ids: ['English Studies','Mathematics','Nigerian History','Yoruba','Hausa','Igbo','Christian Religious Studies','Islamic Studies'] }
  ].map(d => ({ ...d, subject_ids: d.subject_ids.map(n => subjByName.get(n).id) }));

  // ── grades — top three are strong so the promotion rule is visible
  const grades = [];
  let gId = 1;
  students.forEach((st, r) => {
    const strength = r < 3 ? 0.80 : (r === 3 ? 0.22 : 0.42 + rand(r * 7.7) * 0.20);
    const subsInClass = subjects.filter(s => teacherSubs.some(t => t.class_id === st.class_id && t.subject_id === s.id));
    subsInClass.forEach(s => {
      [1, 2].forEach(termId => {
        const wobble = (rand(r * 31 + s.id * 13 + termId * 5) - 0.5) * 0.12;
        const base = clamp(strength + wobble, 0.05, 0.98);
        grades.push({
          id: gId++, student_id: st.id, subject_id: s.id, term_id: termId,
          midterm_score: clamp(Math.round(base * 20 + rand(s.id + termId) * 1.5), 0, 20),
          ca_score: clamp(Math.round(base * 20 + rand(s.id + termId) * 1.5), 0, 20),
          exam_score: clamp(Math.round(base * 60 + rand(s.id * 2 + termId) * 4), 0, 60)
        });
      });
    });
  });

  // ── Emeka Okafor — repeated Grade 8 student
  // His scores from last session were low (avg ~34%). Seed two terms of
  // current-session scores at a "recovery" level (~42%) so teachers and
  // parents can see him catching up but still below the 50% gate.
  const emeka = students.find(s => s.users.name === 'Emeka Okafor');
  if (emeka) {
    const emekaStrength = 0.34;   // last-session failure level
    const emekaRecovery = 0.42;   // current session — improving but not there yet
    const subsInEmeka = subjects.filter(s =>
      teacherSubs.some(t => t.class_id === emeka.class_id && t.subject_id === s.id));
    subsInEmeka.forEach(s => {
      [1, 2].forEach(termId => {
        const base = clamp(emekaRecovery + (rand(emeka.id * 31 + s.id * 13 + termId * 5) - 0.5) * 0.10, 0.05, 0.55);
        grades.push({
          id: gId++, student_id: emeka.id, subject_id: s.id, term_id: termId,
          midterm_score: clamp(Math.round(base * 20), 0, 20),
          ca_score:   clamp(Math.round(base * 20), 0, 20),
          exam_score: clamp(Math.round(base * 60), 0, 60)
        });
      });
    });
  }

  // ── weekly attendance
  const attendance = [];
  let aId = 1;
  students.forEach((st, r) => {
    [1, 2].forEach(termId => {
      [1, 2, 3, 4, 5].forEach(w => {
        const present = clamp(Math.round(5 - rand(r * 17 + w * 3 + termId) * 3), 0, 5);
        attendance.push({ id: aId++, student_id: st.id, term_id: termId, week_number: w, days_present: present });
      });
    });
  });

  // ── daily attendance derived from the weekly roll-up, so the class
  // teacher's daily register agrees with the weekly summaries.
  const attendanceDaily = [];
  let adId = 1;
  students.forEach((st, r) => {
    [1, 2].forEach(termId => {
      [1, 2, 3, 4, 5].forEach(w => {
        const present = clamp(Math.round(5 - rand(r * 17 + w * 3 + termId) * 3), 0, 5);
        for (let d = 0; d < present; d++) {
          attendanceDaily.push({
            id: adId++, student_id: st.id, term_id: termId,
            week_number: w, day_index: d,
            status: (d === present - 1 && present < 5 && rand(r * 31 + w * 7 + d + termId) > 0.55)
              ? 'late' : 'present'
          });
        }
      });
    });
  });

  const REMARKS = [
    'Very consistent effort. Keep participating in class discussion.',
    'A quiet learner who needs more confidence. Encourage extra reading.',
    'Excellent in practical work. Leadership qualities are showing.',
    'Needs to focus more on written assignments.',
    'Steady progress. Watch the weak topics in the next topic.',
    'Hardworking and respectful. Aim higher in Mathematics.',
    'Good classroom behaviour. More practice in exam conditions will help.',
    'Improving steadily. Continue the evening reading routine.',
    'Talented in the arts. Balance with core subjects.',
    'Solid performance. Prepare carefully for the coming examinations.',
    'Talented and responsible. Could contribute more in group work.'
  ];
  const remarks = students.map((st, i) => ({
    id: i + 1, student_id: st.id, term_id: 1, teacher_remark: REMARKS[i]
  }));

  const assignments = [];
  classes.forEach((c, ci) => {
    const subsInClass = subjects.filter(s => teacherSubs.some(t => t.class_id === c.id && t.subject_id === s.id));
    subsInClass.slice(0, 2).forEach((s, k) => {
      const t = teacherSubs.find(x => x.class_id === c.id && x.subject_id === s.id);
      assignments.push({
        id: ci * 2 + k + 1, title: `${s.name} — Assignment ${k + 1}`,
        subject_id: s.id, class_id: c.id, teacher_id: t.teacher_id, term_id: 1,
        due_date: `2026-1${k}-15`, description: `Complete the exercises on ${s.name.toLowerCase()} and submit before the deadline.`
      });
    });
  });

  const events = [
    { id: 1, title: 'Inter-house sports',            date: '2026-10-12', type: 'sports',   note: 'All classes report to the field by 8:00am.' },
    { id: 2, title: 'Mid-term break',                date: '2026-10-26', type: 'academic', note: 'Schools resume on 3 November 2026.' },
    { id: 3, title: 'Parent–teacher conference',     date: '2026-11-09', type: 'meeting',  note: 'Book a slot with your child’s class teacher.' },
    { id: 4, title: 'Mathematics quiz competition',  date: '2026-11-20', type: 'academic', note: 'Selected students from Grades 7 to 12.' }
  ];

  // ── LMS demo content (mirrors the seed: English · Grade 7)
  const g7   = classes.find(c => c.class_name === 'Grade 7');
  const eng  = subjByName.get('English Studies');
  const engT = uid('subject@happyman.edu');
  const lmsLessons = g7 && eng ? [{
    id: 1, session_id: 1, term_id: 1, subject_id: eng.id, class_id: g7.id,
    teacher_id: engT, title: 'Nouns and their types',
    content: 'A noun names a person, place, thing or idea.\n\nCommon nouns name general things (girl, town, book), proper nouns name specific ones (Ama, Kumasi, Treasure Island).\n\nRead the short passage and list five common nouns and two proper nouns you find.',
    created_at: '2026-09-18T09:00:00Z'
  }] : [];
  const lmsQuizzes = g7 && eng ? [{
    id: 1, session_id: 1, term_id: 1, subject_id: eng.id, class_id: g7.id,
    teacher_id: engT, title: 'Parts of speech',
    description: 'Quick check on nouns and verbs from this week\'s work.',
    is_published: true, created_at: '2026-09-20T09:00:00Z'
  }] : [];
  const lmsQuestions = g7 && eng ? [
    { id: 1, quiz_id: 1, question_text: 'Which word is a proper noun?', question_type: 'mc', option_a: 'town', option_b: 'Ama', option_c: 'book', option_d: 'idea', correct_answer: 'Ama', points: 1, position: 0 },
    { id: 2, quiz_id: 1, question_text: 'Which phrase is a collective noun?', question_type: 'mc', option_a: 'a flock of birds', option_b: 'a red car', option_c: 'a tall tree', option_d: 'a sweet mango', correct_answer: 'a flock of birds', points: 1, position: 1 },
    { id: 3, quiz_id: 1, question_text: 'A verb is an action word.', question_type: 'tf', option_a: 'True', option_b: 'False', option_c: '', option_d: '', correct_answer: 'True', points: 1, position: 2 }
  ] : [];
  const lmsAttempts = g7 && eng && students.length ? [{
    id: 1, quiz_id: 1, student_id: students[0].id, score: 2, total: 3,
    answers: { '1': 'Ama', '2': 'a flock of birds', '3': 'False' },
    submitted_at: '2026-09-21T11:00:00Z'
  }] : [];
  const lmsDiscussions = g7 && eng ? [{
    id: 1, session_id: 1, term_id: 1, subject_id: eng.id, class_id: g7.id,
    teacher_id: engT, title: 'Why do you like reading?',
    body: 'Tell us about a book or story you loved this term and why. Keep it to three or four sentences.',
    created_at: '2026-09-19T10:00:00Z'
  }] : [];
  const lmsPosts = g7 && eng ? [{
    id: 1, discussion_id: 1, user_id: engT,
    body: 'I loved Treasure Island best — the map and the pirates make it exciting.',
    created_at: '2026-09-19T12:00:00Z'
  }] : [];

  // ── Growth system demo content — a few verified artifacts, one pending
  // project, commendations, parent engagements and a recognition award so
  // the passports, badges and leaderboard have something to show.
  const demoTeacherId = uid('class@happyman.edu');
  const artifacts = [
    // Ama Osei (id 1) — matches the sample passport
    { id: 1, student_id: students[0].id, kind: 'code', title: 'Automated Access Log Application',
      note: 'Built a custom vehicle traffic logging tool using Google Apps Script for campus security access control.',
      status: 'verified', created_by: demoTeacherId, verified_by: demoTeacherId,
      decided_at: '2026-09-25T10:00:00Z', created_at: '2026-09-20T09:00:00Z' },
    { id: 2, student_id: students[0].id, kind: 'leadership', title: 'Assistant Head Prefect',
      note: 'Appointed for the 2026/2027 session. Managed student council and organized inter-house debates.',
      status: 'verified', created_by: demoTeacherId, verified_by: demoTeacherId,
      decided_at: '2026-09-25T10:05:00Z', created_at: '2026-09-15T09:00:00Z' },
    // Fatima Yusuf (id 6) earned the Sportsperson badge
    { id: 3, student_id: students[5].id, kind: 'sport', title: 'Inter-house athletics team',
      note: 'Represented Grade 10 in the annual inter-house athletics championships.',
      status: 'verified', created_by: demoTeacherId, verified_by: demoTeacherId,
      decided_at: '2026-10-01T10:00:00Z', created_at: '2026-09-28T09:00:00Z' },
    // Yaw Boateng (id 2) — a pending project awaiting teacher verification
    { id: 4, student_id: students[1].id, kind: 'code', title: 'Class timetable helper',
      note: 'A small website that turns a paper timetable into a clean weekly grid.',
      status: 'pending', created_by: students[1].user_id,
      verified_by: null, decided_at: null, created_at: '2026-10-05T09:00:00Z' }
  ];
  const commendations = [
    { id: 1, student_id: students[0].id, teacher_id: demoTeacherId,
      note: 'Took the lead organising the class reading corner this term.', created_at: '2026-09-30T11:00:00Z' }
  ];
  const parentEngagements = [
    { id: 1, parent_id: parentId, kind: 'login',          session_id: 1, at: '2026-09-08T08:00:00Z' },
    { id: 2, parent_id: parentId, kind: 'login',          session_id: 1, at: '2026-09-22T08:00:00Z' },
    { id: 3, parent_id: parentId, kind: 'early_payment',  session_id: 1, at: '2026-09-12T09:00:00Z' },
    { id: 4, parent_id: parentId, kind: 'ack_results',    session_id: 1, at: '2026-09-21T18:00:00Z' },
    { id: 5, parent_id: parentId, kind: 'pta',            session_id: 1, at: '2026-09-15T15:00:00Z' }
  ];
  const teacherRecognitions = [
    { id: 1, teacher_id: demoTeacherId, kind: 'master_register', session_id: 1,
      note: 'Submitted every CA and Exam score ahead of the deadline.', awarded_at: '2026-09-30T12:00:00Z' }
  ];

  // ── Emeka Okafor's previous-session promotion record (Repeat)
  // session_id 0 = the previous academic year (before the current session=1).
  // This appears in his history chips on the report drawer and admin view.
  const emekaPromotion = emeka ? [{
    id: 1,
    student_id:   emeka.id,
    session_id:   0,               // previous session
    from_class_id: emeka.class_id, // stayed in Grade 8
    to_class_id:   emeka.class_id, // same class — repeated
    outcome:      'repeat',
    avg:          34,
    en_score:     28,
    ma_score:     30,
    class_position: null,
    year_position:  null,
    decided_by:   null
  }] : [];

  // Build the flat teacherClasses array from the class objects
  const teacherClasses = classes
    .filter(c => c.teacher_classes?.[0]?.teacher_id)
    .map(c => ({ class_id: c.id, teacher_id: c.teacher_classes[0].teacher_id }));

  _hydrate({
    session, terms, sessionsAll: session,
    users, subjects, classes, students, parents: [
      { parent_id: parentId, student_id: students[0].id },
      { parent_id: parentId, student_id: students[5].id }
    ],
    teacherClasses,
    teacherSubs, departments, grades, attendance, assignments, events, remarks,
    attendanceDaily,
    lmsLessons, lmsQuizzes, lmsQuestions, lmsAttempts, lmsDiscussions, lmsPosts,
    promotionOverrides: [], promotions: emekaPromotion,
    artifacts, commendations, parentEngagements, teacherRecognitions,
    timetables: [],
    timeSlots: [
      { id: 1, day_of_week: 1, start_time: '08:00', end_time: '08:45' },
      { id: 2, day_of_week: 1, start_time: '08:45', end_time: '09:30' },
      { id: 3, day_of_week: 1, start_time: '10:15', end_time: '11:00' }
    ]
  });
  console.warn('[HMA] Supabase unavailable — started the bundled demo school (edits are not saved)');
}

// ============================================================
//  SYNCHRONOUS DATA API  (app.js calls these directly)
// ============================================================
const Data = {
  hasViewData(page) {
    if (_demoMode || !_lazyState) return true;
    const keys = _viewSources[page] || Object.keys(_sources);
    return keys.every(key => _lazyState.loaded.has(key));
  },
  ensureViewData(page) {
    return _ensureSources(_viewSources[page] || Object.keys(_sources));
  },
  ensureReportData() { return _ensureSources(_reports); },
  hasReportData() {
    return _demoMode || !_lazyState || _reports.every(key => _lazyState.loaded.has(key));
  },

  configuration() { return _cache.schoolConfiguration || (_demoMode ? DB.get('school_configuration') : null) || {}; },
  gradingScale() {
    const configured = this.configuration().gradingScale;
    return Array.isArray(configured) && configured.length ? configured : [
      { label: 'A', min: 80 }, { label: 'B', min: 70 }, { label: 'C', min: 60 },
      { label: 'D', min: 50 }, { label: 'F', min: 0 }
    ];
  },
  feeItems() { return this.configuration().feeItems || []; },
  async saveConfiguration(configuration) {
    const previous = this.configuration();
    _cache.schoolConfiguration = configuration;
    if (_demoMode) {
      DB.set('school_configuration', configuration);
      return true;
    }
    try {
      const { error } = await _sb.from('school_configuration').upsert({ id: 1, configuration }, { onConflict: 'school_id,id' });
      if (error) throw error;
      return true;
    } catch (err) {
      _cache.schoolConfiguration = previous;
      console.warn('[HMA] school configuration not saved:', err?.message || err);
      return false;
    }
  },

  schools() { return _cache.schools.slice(); },
  isPlatformOwner() { return _cache.platformAccount?.platformRole === 'saas_owner'; },
  platformAccount() { return _cache.platformAccount; },
  platformUser(authUser = {}) {
    const account = _cache.platformAccount;
    if (!account) return null;
    return {
      id: account.authUserId, authUserId: account.authUserId,
      email: authUser.email || account.email,
      name: 'Happy Management Enterprise', initials: 'HM', tone: 'teal',
      role: 'SaaS Owner', platformOwner: true
    };
  },
  platformSchools() {
    if (!this.isPlatformOwner()) return [];
    return _cache.platformSchools.map(row => ({
      id: String(row.school_id), name: row.school_name, status: row.school_status,
      studentCount: Number(row.student_count) || 0,
      planName: row.plan ? String(row.plan).replace(/\b\w/g, char => char.toUpperCase()) : null,
      price: row.price_per_student_per_term == null ? null : Number(row.price_per_student_per_term),
      subscriptionStatus: row.subscription_status || null,
      prepaidTerms: row.prepaid_terms ?? null,
      discountPercent: row.discount_percent ?? null,
      logoUrl: row.logo_url || null,
      primaryColor: row.primary_color || '#254c46'
    })).sort((a, b) => a.name.localeCompare(b.name));
  },
  async platformPlans() {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const key = String(_cache.platformAccount.authUserId);
    const cached = _planCatalogueCache.get(key);
    if (cached && cached.expires > Date.now()) return cached.promise;
    const entry = { expires: Date.now() + _planCatalogueTtl, promise: null };
    entry.promise = Promise.resolve(_supabaseRpc('platform_available_plans')).then(({ data, error }) => {
      if (error) throw new Error(error.message || 'Could not load subscription plans.');
      return data || [];
    }).catch(error => {
      if (_planCatalogueCache.get(key) === entry) _planCatalogueCache.delete(key);
      throw error;
    });
    _planCatalogueCache.set(key, entry);
    return entry.promise;
  },
  async platformAccounting() {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const { data, error } = await _supabaseRpc('platform_accounting_breakdown');
    if (error) throw new Error(error.message || 'Could not load platform accounting.');
    return data || [];
  },
  async setPlatformSubscriptionCancelled(schoolId, cancelled, reason = '') {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const { data, error } = await _supabaseRpc('platform_set_subscription_cancelled', {
      p_school_id: schoolId, p_cancelled: cancelled, p_reason: reason || null
    });
    if (error) throw new Error(error.message || 'Could not update the subscription.');
    return data;
  },
  async platformSchoolGroups() {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const { data, error } = await _supabaseRpc('platform_school_groups');
    if (error) throw new Error(error.message || 'Could not load school groups.');
    return (data || []).map(group => group.name).filter(Boolean);
  },
  async refreshPlatformSchools() {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const { data, error } = await _supabaseFrom('platform_school_dashboard').select('*').order('school_name');
    if (error) throw new Error(error.message || 'Could not refresh the school directory.');
    _cache.platformSchools = data || [];
    return this.platformSchools();
  },
  async platformSchoolDetails(schoolId) {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const { data, error } = await _supabaseRpc('platform_school_details', { p_school_id: schoolId });
    if (error) throw new Error(error.message || 'Could not load school details.');
    return data;
  },
  async updatePlatformSchool(input) {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const { data, error } = await _supabaseRpc('platform_update_school', {
      p_school_id: input.schoolId,
      p_school_name: input.name,
      p_school_status: input.status,
      p_primary_color: input.primaryColor,
      p_plan_code: input.planCode,
      p_prepaid_terms: input.prepaidTerms,
      p_discount_percent: input.discountPercent,
      p_group_names: input.groupNames
    });
    if (error) throw new Error(error.message || 'Could not save school changes.');
    return data;
  },
  async onboardPlatformSchool(input) {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const payload = {
      p_organization_name: input.organizationName,
      p_school_name: input.schoolName,
      p_admin_name: input.adminName,
      p_admin_email: input.adminEmail,
      p_plan_code: input.planCode,
      p_primary_color: input.primaryColor || null,
      p_group_names: input.groupNames || []
    };
    // Owner tiers are provisioned only by SaaS-owner onboarding, never by the
    // school administrator's Add person form.
    for (const [key, value] of [
      ['p_school_owner_name', input.schoolOwnerName],
      ['p_school_owner_email', input.schoolOwnerEmail],
      ['p_group_owner_name', input.groupOwnerName],
      ['p_group_owner_email', input.groupOwnerEmail]
    ]) {
      if (value !== undefined && value !== null && value !== '') payload[key] = value;
    }
    // The owner UI no longer exposes billing terms; omit them so the database
    // defaults (1 term, 0% discount) are used. Explicit values are still sent
    // when provided by other callers.
    if (input.prepaidTerms !== undefined && input.prepaidTerms !== null && input.prepaidTerms !== '') {
      payload.p_prepaid_terms = input.prepaidTerms;
    }
    if (input.discountPercent !== undefined && input.discountPercent !== null && input.discountPercent !== '') {
      payload.p_discount_percent = input.discountPercent;
    }
    const { data, error } = await _supabaseRpc('platform_onboard_school', payload);
    if (error) throw new Error(error.message || 'Could not create the school.');
    const result = Array.isArray(data) ? data[0] : data;
    if (!result?.school_id) throw new Error('School creation returned no school record.');
    return result;
  },
  // Standard-tier onboarding can layer up to two Premium features onto the
  // new school. The database keeps these in schools.enabled_features, which
  // school_has_feature and school_entitlements already merge with the plan.
  async setPlatformSchoolFeatures(schoolId, features) {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const list = Array.isArray(features) ? features.filter(Boolean).slice(0, 2) : [];
    const enabled = Object.fromEntries(list.map(feature => [feature, true]));
    const { error } = await _supabaseRpc('platform_set_school_enabled_features', {
      p_school_id: schoolId,
      p_features: enabled
    });
    if (error) throw new Error(error.message || 'Could not apply the selected features.');
    return enabled;
  },
  async uploadPlatformSchoolLogo(schoolId, file) {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const base = String(import.meta.env.VITE_CAMPUS_API_URL || 'https://erlhyrswcqpqpqzbgmgb.supabase.co/functions/v1/campus-api').replace(/\/$/, '');
    if (!base) throw new Error('VITE_CAMPUS_API_URL is not configured.');
    const token = await this.getAccessToken();
    const form = new FormData();
    form.append('logo', file);
    const res = await fetch(`${base}/api/platform/schools/${encodeURIComponent(schoolId)}/logo`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Could not upload the school logo.');
    return json;
  },
  async inviteSchoolAdmin({ email, name, redirectTo = '' }) {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const base = String(import.meta.env.VITE_CAMPUS_API_URL || 'https://erlhyrswcqpqpqzbgmgb.supabase.co/functions/v1/campus-api').replace(/\/$/, '');
    if (!base) throw new Error('VITE_CAMPUS_API_URL is not configured.');
    const token = await this.getAccessToken();
    const res = await fetch(`${base}/api/platform/invite-admin`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, name, redirectTo })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Could not send the invitation.');
    return json;
  },
  async exportPlatformSchool(schoolId) {
    if (!this.isPlatformOwner()) throw new Error('SaaS-owner access is required.');
    const base = String(import.meta.env.VITE_CAMPUS_API_URL || 'https://erlhyrswcqpqpqzbgmgb.supabase.co/functions/v1/campus-api').replace(/\/$/, '');
    const token = await this.getAccessToken();
    const res = await fetch(`${base}/api/platform/schools/${encodeURIComponent(schoolId)}/export`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || 'Could not export school data.');
    }
    const blob = await res.blob();
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = /filename="([^"]+)"/i.exec(disposition);
    return { blob, filename: match ? match[1] : `happy-campus-export-${schoolId}.zip` };
  },
  async auditLogFeed({ actorUserId = null, action = null, schoolId = null, from = null, to = null, query = null, limit = 100, offset = 0 } = {}) {
    const { data, error } = await _supabaseRpc('audit_log_feed', {
      p_actor_user_id: actorUserId ? Number(actorUserId) : null,
      p_action: action || null,
      p_school_id: schoolId || null,
      p_from: from || null,
      p_to: to || null,
      p_query: query || null,
      p_limit: Number(limit) || 100,
      p_offset: Number(offset) || 0
    });
    if (error) throw new Error(error.message || 'Could not load audit events.');
    return data || [];
  },
  async auditLogFilterOptions() {
    const { data, error } = await _supabaseRpc('audit_log_filter_options');
    if (error) throw new Error(error.message || 'Could not load audit filter options.');
    return data || { actions: [], actors: [] };
  },
  async recordAuditLogExport(rowCount = 0, filters = {}) {
    const { error } = await _supabaseRpc('record_audit_log_export', {
      p_row_count: Number(rowCount) || 0,
      p_filters: filters || {}
    });
    if (error) throw new Error(error.message || 'Could not record audit export.');
    return true;
  },
  async updateCsvImportRow({ kind, matchId, payload }) {
    const school = this.activeSchool();
    if (!school) throw new Error('Select an active school first.');
    const { data, error } = await _sb.rpc('admin_csv_update_row', {
      p_school_id: school.id,
      p_kind: kind,
      p_match_id: Number(matchId),
      p_payload: payload
    });
    if (error) throw new Error(error.message);
    // Keep the in-memory cache aligned so the People / Classes / Subjects
    // tables show the updated row immediately without a full page reload.
    const id = String(matchId);
    if (kind === 'students') {
      const st = _cache.students.find(item => String(item.id) === id);
      if (st) {
        const targetClass = String(payload.class || '').trim().toLowerCase();
        const klass = targetClass ? this.classes().find(c => String(c.name || '').trim().toLowerCase() === targetClass) : null;
        if (payload.name) st.name = String(payload.name).trim();
        if (payload.gender) st.gender = String(payload.gender).trim().toUpperCase();
        if (payload.admissionno) st.admissionNo = String(payload.admissionno).trim();
        if (payload.phone !== undefined && st._userId) {
          const u = _cache.users.find(item => String(item.id) === String(st._userId));
          if (u) u.phone = String(payload.phone || '').trim() || null;
        }
        if (payload.name && st._userId) {
          const u = _cache.users.find(item => String(item.id) === String(st._userId));
          if (u) u.name = st.name;
        }
        if (klass) { st.classId = String(klass.id); st.className = klass.name; }
        DB.set('students', _cache.students);
        DB.set('users', _cache.users);
      }
    } else if (kind === 'parents' || kind === 'teachers') {
      const u = _cache.users.find(item => String(item.id) === id);
      if (u) {
        if (payload.name) u.name = String(payload.name).trim();
        if (payload.phone !== undefined) u.phone = String(payload.phone || '').trim() || null;
        if (kind === 'teachers' && payload.staffrole) u.role = String(payload.staffrole).trim();
        if (kind === 'parents' && Array.isArray(payload.childIds)) u.childIds = payload.childIds.map(String);
        DB.set('users', _cache.users);
      }
    } else if (kind === 'classes') {
      const c = _cache.classes.find(item => String(item.id) === id);
      if (c) {
        if (payload.level) c.level = String(payload.level).trim().toUpperCase();
        if (payload.stream !== undefined) c.stream = String(payload.stream || '').trim() || null;
        if (payload.year !== undefined) c.year = payload.year === '' ? null : Number(payload.year);
        DB.set('classes', _cache.classes);
      }
    } else if (kind === 'subjects') {
      const s = _cache.subjects.find(item => String(item.id) === id);
      if (s) {
        if (payload.name) s.name = String(payload.name).trim();
        if (payload.code) s.code = String(payload.code).trim().toUpperCase();
        if (payload.level) s.level = String(payload.level).trim().toUpperCase();
        if (payload.group) s.group = String(payload.group).trim();
        if (payload.type) s.type = String(payload.type).trim().toLowerCase() === 'core' ? 'core' : 'additional';
        DB.set('subjects', _cache.subjects);
      }
    }
    return data;
  },
  async recordCsvImportBatch({ kind, created = 0, updated = 0, failed = 0, filename = '' }) {
    const school = this.activeSchool();
    if (!school) throw new Error('Select an active school first.');
    const { error } = await _sb.rpc('record_csv_import_batch', {
      p_school_id: school.id,
      p_kind: kind,
      p_created: Number(created),
      p_updated: Number(updated),
      p_failed: Number(failed),
      p_filename: filename || null
    });
    if (error) throw new Error(error.message);
  },
  activeSchool() { return _cache.schools.find(school => String(school.id) === String(_activeSchoolId)) || null; },
  tenantSlug() { return _tenantSlug; },
  tenantMatchesActiveSchool() { return !_tenantSlug || this.activeSchool()?.slug === _tenantSlug; },
  async loadPublicTenantBrand() {
    if (!_tenantSlug) return null;
    const { data, error } = await _supabaseRpc('public_school_brand_by_slug', { p_slug: _tenantSlug });
    if (error) throw error;
    const brand = Array.isArray(data) ? data[0] : data;
    if (brand) {
      const school = { name: brand.name, logoUrl: brand.logo_url, primaryColor: brand.primary_color,
        additionalColors: Array.isArray(brand.additional_colors) ? brand.additional_colors : [] };
      _cache.publicTenantBrand = school;
      return school;
    }
    return null;
  },
  publicTenantBrand() { return _cache.publicTenantBrand || null; },
  // Local demo only: show every module as a Premium preview. Live schools
  // still resolve features from the DB-backed entitlement view below.
  demoPlan() { return _demoMode ? { code: 'premium', name: 'Premium (demo preview)' } : null; },
  hasFeature(feature) {
    if (_demoMode) return true;
    // The DB-backed entitlement view is the authority. If an older database
    // has not deployed that view yet, only the baseline modules remain usable;
    // add-ons fail closed instead of silently unlocking for every school.
    const school = this.activeSchool();
    if (!school) return false;                  // platform owner console is gated separately
    if (school.features && Object.prototype.hasOwnProperty.call(school.features, feature)) {
      return school.features[feature] === true;
    }
    return BASELINE_FEATURES.has(feature);
  },
  // Exchange private object paths for short-lived, school-scoped signed URLs.
  // The campus API re-authorizes every path, so a guessed student/gate path
  // from another tenant is never signed.
  async resolvePrivateMedia(paths) {
    const unique = [...new Set((paths || []).filter(Boolean))].slice(0, 200);
    if (!unique.length || _demoMode) return {};
    const token = await this.getAccessToken();
    const school = this.activeSchool();
    if (!token || !school?.id) return {};
    const base = String(import.meta.env.VITE_CAMPUS_API_URL || 'https://erlhyrswcqpqpqzbgmgb.supabase.co/functions/v1/campus-api').replace(/\/$/, '');
    const resolved = {};
    for (let i = 0; i < unique.length; i += 50) {
      try {
        const res = await fetch(`${base}/api/media/signed-urls`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-School-ID': String(school.id),
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ paths: unique.slice(i, i + 50) })
        });
        if (!res.ok) continue;
        const json = await res.json();
        for (const item of json.urls || []) if (item?.path) resolved[item.path] = item;
      } catch { /* Media is optional — never block the rest of the app. */ }
    }
    return resolved;
  },
  setActiveSchool(schoolId) {
    const school = _cache.schools.find(item => String(item.id) === String(schoolId));
    if (!school) return false;
    _activeSchoolId = String(school.id);
    localStorage.setItem(ACTIVE_SCHOOL_KEY, _activeSchoolId);
    return true;
  },

  // ── Session ───────────────────────────────────────────────
  session()  { return _cache.session; },
  saveSession(s) {
    _cache.session = s;
    DB.set('session', s);
    if (!s._id) return;
    _sb.from('sessions').update({ name: s.name, upload_open: s.uploadOpen, midterm_break: s.midtermBreak })
       .eq('id', s._id).then(() => {});
    const termRow = s.terms?.find(t => t.term === s.currentTerm);
    if (termRow?._id) {
      _sb.from('terms').update({ is_current: true }).eq('id', termRow._id).then(() => {});
      s.terms.filter(t => t.term !== s.currentTerm).forEach(t => {
        if (t._id) _sb.from('terms').update({ is_current: false }).eq('id', t._id).then(() => {});
      });
    }
  },

  // ── Session & term management ──────────────────────────────
  // The admin Setup screen lists every academic session and lets the
  // school open a new one, switch the active session, close one, and
  // edit the current session's term dates. All synchronous views read
  // the optimistic cache first, so each mutation updates it immediately
  // and persists in the background.
  sessions() { return _cache.sessionsAll || []; },
  terms()    { return _cache.session?.terms || []; },

  async schoolOwnerActivity(options = {}) {
    // grades has no timestamp column; score_uploads records when results were
    // actually submitted, so it is the source for result-update activity.
    // All reads use the signed-in owner's JWT so RLS keeps them school-scoped.
    const requestedIds = Array.isArray(options.schoolIds) ? options.schoolIds.map(String).filter(Boolean) : [];
    const accessible = (this.schools() || []).map(school => ({ id: String(school.id), name: school.name || 'School' }));
    const scope = requestedIds.length
      ? accessible.filter(school => requestedIds.includes(school.id))
      : (accessible.length ? accessible : [{ id: String(_activeSchoolId || this.activeSchool()?.id || ''), name: this.activeSchool()?.name || 'School' }].filter(s => s.id));
    const schoolIds = scope.map(school => school.id).filter(Boolean);
    const singleSchoolId = schoolIds.length === 1 ? schoolIds[0] : null;

    const readPaged = async (query, pageSize = 500) => {
      const rows = [];
      for (let offset = 0; ; offset += pageSize) {
        const result = await query.range(offset, offset + pageSize - 1);
        if (result.error) return result;
        const page = result.data || [];
        rows.push(...page);
        if (page.length < pageSize) break;
      }
      return { data: rows, error: null };
    };
    const scoped = (table, select) => {
      let query = _supabaseFrom(table).select(select);
      if (singleSchoolId) query = query.eq('school_id', singleSchoolId);
      else if (schoolIds.length) query = query.in('school_id', schoolIds);
      return query;
    };
    const [sessionResult, termResult, attendanceResult, eventResult, uploadResult, gradeResult] = await Promise.all([
      scoped('sessions', 'id,school_id,name,is_current').order('id'),
      scoped('terms', 'id,school_id,session_id,name,is_current,start_date,end_date,results_published,midterm_published,ca_published').order('start_date'),
      readPaged(scoped('attendance_daily', 'school_id,student_id,attendance_date,status,term_id').order('id')),
      scoped('events', 'id,school_id,title,date,type').order('date', { ascending: false }),
      readPaged(scoped('score_uploads', '*').order('id')),
      readPaged(scoped('grades', 'school_id,student_id,subject_id,term_id,ca_score,exam_score,midterm_score').order('id'))
    ]);
    for (const result of [sessionResult, termResult, attendanceResult, eventResult, uploadResult, gradeResult]) {
      if (result.error) throw new Error(result.error.message || 'Could not load school activity.');
    }
    const sessions = sessionResult.data || [];
    const terms = termResult.data || [];
    const events = eventResult.data || [];
    const attendance = attendanceResult.data || [];
    const allUploads = uploadResult.data || [];
    const uploads = allUploads.filter(row => ['submitted', 'locked'].includes(row.status));
    const grades = gradeResult.data || [];
    const schoolName = id => scope.find(school => school.id === String(id))?.name || this.activeSchool()?.name || 'School';
    return sessions.map(session => {
      const schoolId = String(session.school_id || singleSchoolId || '');
      const termIds = new Set(terms
        .filter(term => String(term.session_id) === String(session.id) && (!schoolId || String(term.school_id || '') === schoolId))
        .map(term => String(term.id)));
      const sessionTerms = terms.filter(term => termIds.has(String(term.id)));
      const start = sessionTerms.map(term => term.start_date).filter(Boolean).sort()[0] || '';
      const end = sessionTerms.map(term => term.end_date).filter(Boolean).sort().at(-1) || '';
      const attendanceRows = attendance.filter(row => termIds.has(String(row.term_id)));
      const sessionUploads = allUploads.filter(row => termIds.has(String(row.term_id)));
      const uploadRows = uploads.filter(row => termIds.has(String(row.term_id)));
      const eventRows = events.filter(row => String(row.school_id || schoolId) === schoolId && (!start || row.date >= start) && (!end || row.date <= end));
      const scoreRows = grades.filter(row => termIds.has(String(row.term_id)));
      return {
        id: String(session.id), schoolId, schoolName: schoolName(schoolId),
        name: session.name, isCurrent: !!session.is_current, start, end,
        terms: sessionTerms.map(term => ({
          id: String(term.id), name: term.name, isCurrent: !!term.is_current,
          start: term.start_date || '', end: term.end_date || '',
          caPublished: !!term.ca_published,
          midtermPublished: !!term.midterm_published,
          resultsPublished: !!term.results_published
        })),
        attendance: attendanceRows.map(row => ({ date: row.attendance_date, status: row.status, studentId: row.student_id ? String(row.student_id) : null })),
        grades: uploadRows.map(row => ({ date: String(row.submitted_at || row.updated_at || '').slice(0, 10), id: row.id, kind: row.kind })),
        uploads: sessionUploads.map(row => ({
          id: String(row.id),
          date: String(row.submitted_at || row.updated_at || '').slice(0, 10),
          at: row.submitted_at || row.updated_at || null,
          termId: String(row.term_id), classId: String(row.class_id), subjectId: String(row.subject_id),
          kind: row.kind || 'ca', status: row.status || 'not_started',
          rowCount: Number(row.row_count) || 0,
          teacherId: row.teacher_id ? String(row.teacher_id) : null,
          submittedBy: row.submitted_by ? String(row.submitted_by) : null
        })),
        scoreRows: scoreRows.map(row => ({
          termId: String(row.term_id), subjectId: String(row.subject_id), studentId: String(row.student_id),
          ca: row.ca_score == null ? null : Number(row.ca_score),
          exam: row.exam_score == null ? null : Number(row.exam_score),
          midterm: row.midterm_score == null ? null : Number(row.midterm_score)
        })),
        events: eventRows.map(row => ({ date: row.date, title: row.title, type: row.type }))
      };
    });
  },

  async createSession(name, userId) {
    const label = (name || '').trim() || nextSessionLabel(_cache.session?.name);
    let row = { id: uid('sess_'), name: label, isCurrent: false, isClosed: false };
    try {
      const { data, error } = await _sb.from('sessions')
        .insert({ name: label, is_current: false, upload_open: { midterm: false, test: false, exam: false } })
        .select().single();
      if (error) throw error;
      row = { id: String(data.id), name: label, isCurrent: false, isClosed: false };
      await _sb.from('terms').insert([
        { session_id: Number(data.id), name: '1st Term', is_current: false, start_date: null, end_date: null },
        { session_id: Number(data.id), name: '2nd Term', is_current: false, start_date: null, end_date: null },
        { session_id: Number(data.id), name: '3rd Term', is_current: false, start_date: null, end_date: null }
      ]);
    } catch (err) {
      console.warn('[HMA] new session not saved remotely:', err?.message || err);
    }
    _cache.sessionsAll = [row, ...(_cache.sessionsAll || [])];
    DB.set('sessionsAll', _cache.sessionsAll);
    return row;
  },

  // Switch the active academic year. The chosen session becomes current
  // (and open); every other session is marked not-current.
  async activateSession(id) {
    const sid = String(id);
    _cache.sessionsAll = (_cache.sessionsAll || []).map(s =>
      ({ ...s, isCurrent: s.id === sid, isClosed: s.id === sid ? false : s.isClosed }));
    try {
      await _sb.from('sessions').update({ is_current: false }).neq('id', Number(sid));
      await _sb.from('sessions').update({ is_current: true, is_closed: false }).eq('id', Number(sid));
      const { data: s } = await _sb.from('sessions').select('*').eq('id', Number(sid)).single();
      const { data: ts } = await _sb.from('terms').select('*').eq('session_id', Number(sid));
      if (s) _cache.session = _mapSession([s], ts || []);
      DB.set('session', _cache.session);
    } catch (err) {
      console.warn('[HMA] session not activated remotely:', err?.message || err);
    }
    DB.set('sessionsAll', _cache.sessionsAll);
    return _cache.session;
  },

  async closeSession(id, userId) {
    const sid = String(id);
    _cache.sessionsAll = (_cache.sessionsAll || []).map(s =>
      s.id === sid ? { ...s, isClosed: true, isCurrent: false, closedAt: new Date().toISOString() } : s);
    DB.set('sessionsAll', _cache.sessionsAll);
    try {
      await _sb.from('sessions').update({
        is_current: false, is_closed: true,
        closed_at: new Date().toISOString(), closed_by: userId ? Number(userId) : null
      }).eq('id', Number(sid));
    } catch (err) {
      console.warn('[HMA] session not closed remotely:', err?.message || err);
    }
  },

  async reopenSession(id) {
    const sid = String(id);
    _cache.sessionsAll = (_cache.sessionsAll || []).map(s =>
      s.id === sid ? { ...s, isClosed: false } : s);
    DB.set('sessionsAll', _cache.sessionsAll);
    try { await _sb.from('sessions').update({ is_closed: false }).eq('id', Number(sid)); }
    catch (err) { console.warn('[HMA] session not reopened remotely:', err?.message || err); }
  },

  // Set the active term inside the current session.
  async setCurrentTerm(termNum) {
    const s = _cache.session; if (!s) return;
    const num = Number(termNum);
    s.currentTerm = num;
    s.terms.forEach(t => { t.isCurrent = t.term === num; });
    DB.set('session', s);
    try {
      await _sb.from('terms').update({ is_current: false }).eq('session_id', Number(s._id));
      const target = s.terms.find(t => t.term === num);
      if (target?._id) await _sb.from('terms').update({ is_current: true }).eq('id', Number(target._id));
    } catch (err) {
      console.warn('[HMA] current term not saved remotely:', err?.message || err);
    }
  },

  // Edit the current session's term start/end dates.
  async saveTermDates(termNum, start, end) {
    const s = _cache.session; if (!s) return;
    const t = s.terms.find(x => x.term === Number(termNum)); if (!t) return;
    if (!start || new Date(`${start}T12:00:00Z`).getUTCDay() !== 1) return false;
    t.start = start || null;
    t.end   = end   || null;
    DB.set('session', s);
    if (!t._id) return true;
    try {
      const { error } = await _sb.from('terms').update({ start_date: t.start, end_date: t.end }).eq('id', Number(t._id));
      if (error) throw error;
      return true;
    } catch (err) {
      console.warn('[HMA] term dates not saved remotely:', err?.message || err);
      return false;
    }
  },

  // ── Promotion gate ─────────────────────────────────────────
  // Promotions ("Promote / Pool / Graduate / Repeat") are only shown once
  // the admin closes the session by publishing the final term's results.
  promotionsGate() {
    const sess = this.session();
    const terms = (sess?.terms || []).slice();
    const last  = terms.length ? Math.max(...terms.map(t => t.term)) : 3;
    const name  = terms.find(t => t.term === last)?.name || `Term ${last}`;
    if (!sess || !terms.length)
      return { open: false, term: last, reason: 'No session is configured yet.' };
    if ((sess.currentTerm || 0) < last)
      return { open: false, term: last, reason: `${name} has not begun — promotion decisions unlock after you close the session on ${name} results.` };
    if (!this.published(last))
      return { open: false, term: last, reason: `${name} results are not published yet — publish them to close the session and unlock promotion decisions.` };
    return { open: true, term: last, reason: `${name} results are published — promotion decisions are unlocked.` };
  },

  // Cached promotion records for one student (any session they were in).
  promotionsFor(studentId) {
    return (_cache.promotions || []).filter(p => String(p.studentId) === String(studentId));
  },

  // True when an account is barred from signing in (archived student).
  accountBlocked(user) {
    if (!user || user.role !== 'Student') return false;
    return this.student(user.studentId)?.status === 'archived';
  },

  // Next academic-year label, e.g. "2026 / 2027" -> "2027 / 2028".
  nextSessionLabel() { return nextSessionLabel(this.session()?.name); },

  // ── New academic session ───────────────────────────────────
  // The end-of-session close. Final promotion records are snapshot for the
  // year just ending, the sessions row is closed, and a brand-new sessions
  // row + three terms are opened. Classes, teachers and student placements
  // carry over (they were already moved by the promotion commit); scores,
  // attendance and term content belong to the new term ids, so the new year
  // starts clean while all previous records remain in the database.
  async startNewSession({ name, userId } = {}) {
    const sess     = this.session();
    const terms    = (sess?.terms || []).slice();
    const gate     = this.promotionsGate();
    if (!gate.open) return null;
    // Final decisions need the full progression data even when the setup
    // screen was opened directly after sign-in.
    await _ensureSources(_progression);

    // 1. Final promotion records for the closing year (all active students).
    const rows = Data.students()
      .filter(s => s.status === 'active')
      .map(s => {
        const d = Progression.decision(s.id);
        const poolId = Progression.poolClass()?.id || null;
        return {
          studentId: s.id,
          fromClassId: s.classId,
          toClassId: d.outcome === 'pooled' ? poolId
            : d.outcome === 'promoted' ? Progression.classAfter(s.classId) : null,
          outcome:  d.outcome,
          avg:      d.check?.avg      ?? null,
          en:       d.check?.english  ?? null,
          ma:       d.check?.maths    ?? null
        };
      });
    if (rows.length) await Progression.snapshotPromotions(rows);

    // 2. Close the current session.
    if (sess && sess._id) {
      try {
        await _sb.from('sessions')
          .update({ is_current: false, is_closed: true, closed_at: new Date().toISOString(), closed_by: Number(userId) || null })
          .eq('id', Number(sess._id));
      } catch (err) {
        console.warn('[HMA] session close not saved:', err?.message || err);
      }
    }

    // 3. Open the next year: a fresh session + three terms (dates shifted
    //    a year forward from the current session where available).
    const label = name || nextSessionLabel(sess?.name);
    const dates = nextTermDates(terms);
    let newId = null, termRows = [];
    try {
      const { data: s } = await _sb.from('sessions')
        .insert({ name: label, is_current: true, upload_open: { midterm: false, test: false, exam: false }, midterm_break: null })
        .select().single();
      newId = s?.id ?? null;
      if (newId) {
        await _sb.from('terms').insert([
          { session_id: Number(newId), name: '1st Term', is_current: true,  start_date: dates[0]?.start || null, end_date: dates[0]?.end || null },
          { session_id: Number(newId), name: '2nd Term', is_current: false, start_date: dates[1]?.start || null, end_date: dates[1]?.end || null },
          { session_id: Number(newId), name: '3rd Term', is_current: false, start_date: dates[2]?.start || null, end_date: dates[2]?.end || null }
        ]);
        const { data: ts } = await _sb.from('terms').select('id,name,start_date,end_date,is_current').eq('session_id', Number(newId));
        termRows = Array.isArray(ts) ? ts : [];
      }
    } catch (err) {
      console.warn('[HMA] new session not saved:', err?.message || err);
    }

    // 4. Point the cache at the new session so the page renders the same
    //    year without waiting for a reload (a reload re-reads everything).
    const def = t => ({ _id: null, term: t, name: ['1st Term','2nd Term','3rd Term'][t - 1], isCurrent: t === 1, start: null, end: null });
    const fromDb = num => {
      const r = termRows.find(x => x.name === ['1st Term','2nd Term','3rd Term'][num - 1]);
      return r ? { _id: String(r.id), term: num, name: r.name, isCurrent: !!r.is_current, start: r.start_date, end: r.end_date } : def(num);
    };
    _cache.session = {
      _id: newId ? String(newId) : null,
      name: label,
      currentTerm: 1,
      uploadOpen: { midterm: false, test: false, exam: false },
      midtermBreak: { start: null, end: null },
      terms: termRows.length ? [1, 2, 3].map(fromDb) : [def(1), def(2), def(3)]
    };
    _cache.published = { 1: false, 2: false, 3: false };
    DB.set('session', _cache.session);
    DB.set('published', _cache.published);
    return _cache.session;
  },

  // ── Student lifecycle ──────────────────────────────────────
  // Active ⇄ archived. An archived student cannot sign in, but scores,
  // attendance, promotions and transfers are never deleted, so the admin
  // can still open their full records.
  async setStudentStatus(studentId, status, reason, { userId } = {}) {
    const st = this.student(studentId);
    if (!st) return null;
    const previous = { status: st.status, statusReason: st.statusReason };
    st.status = status;
    st.statusReason = reason || null;
    if (_demoMode) {
      DB.set('students', _cache.students);
      return st;
    }
    const { error } = await _sb.from('students').update({
      status,
      status_reason: reason || null,
      status_changed_at: new Date().toISOString(),
      status_session_id: Data.session()?._id ? Number(Data.session()._id) : null
    }).eq('id', Number(studentId));
    if (error) {
      st.status = previous.status;
      st.statusReason = previous.statusReason;
      throw new Error(error.message || 'Could not update this student’s status.');
    }
    DB.set('students', _cache.students);
    return st;
  },

  failedSources() { return _cache.failed.slice(); },

  // ── Users ─────────────────────────────────────────────────
  users()            { return _cache.users; },
  userByEmail(email) { return _cache.users.find(u => u.email === email) || null; },
  userByAuthId(authUserId) {
    if (!authUserId) return null;
    return _cache.users.find(u => u.authUserId === authUserId) || null;
  },
  // Prefer the verified Auth ID. Email is a legacy fallback only when that
  // profile has no Auth link, so a renamed email cannot resolve to a different
  // mapped account.
  userForAuthUser(authUser = {}) {
    const byId = this.userByAuthId(authUser.id);
    if (byId) return byId;
    const byEmail = this.userByEmail(String(authUser.email || '').trim().toLowerCase());
    return byEmail && (!byEmail.authUserId || byEmail.authUserId === authUser.id) ? byEmail : null;
  },
  async emailExists(email) {
    const normalised = String(email || '').trim().toLowerCase();
    if (!normalised) return false;
    if (_cache.users.some(u => String(u.email || '').toLowerCase() === normalised)) return true;
    try {
      const { data, error } = await _sb.from('users').select('id').eq('email', normalised).limit(1).maybeSingle();
      if (error) throw error;
      return !!data;
    } catch (err) {
      console.warn('[HMA] email availability could not be checked remotely:', err?.message || err);
      return false;
    }
  },
  user(id)           { return _cache.users.find(u => u.id === String(id)) || null; },
  teachers()         { return _cache.users.filter(u => ['Subject Teacher','Class Teacher','HOD'].includes(u.role)); },

  // passwordMatches(user, typed) — REMOVED. No password hashes are available client-side.
  passwordMatches(user, typed) {
    console.warn('[HMA] passwordMatches() is deprecated and always returns false.');
    return false;
  },

  // loginWithPassword — REMOVED. Use Data.signIn({ email, password }) instead.
  // The old SHA-256 path is no longer supported.
  async loginWithPassword() {
    throw new Error(
      '[HMA] loginWithPassword() has been removed. ' +
      'Call Data.signIn({ email, password }) to sign in via Supabase Auth.'
    );
  },

  generateTempPassword: () => generateTempPassword(),

  // verifyPassword({ userId, password })
  //   Re-authenticates a logged-in user for sensitive actions.
  //   Returns { ok: true } or { error: string }.
  async verifyPassword({ userId, password }) {
    try {
      const { data: current, error: currentError } = await _sb.auth.getUser();
      if (currentError || !current?.user?.email) return { ok: false, error: 'Sign in again to continue.' };
      const profile = _cache.users.find(u => String(u.id) === String(userId));
      if (!profile || profile.email?.toLowerCase() !== current.user.email.toLowerCase()) {
        return { ok: false, error: 'You can only verify your own account.' };
      }
      const { data: reauth, error } = await _sb.auth.signInWithPassword({ email: current.user.email, password });
      if (error || reauth?.user?.id !== current.user.id) return { ok: false, error: 'Invalid credentials' };
      return { ok: true };
    } catch {
      return { ok: false, error: 'Could not reach the server.' };
    }
  },


  //   - an Administrator may reset anyone (staff who forgot their password)
  //   - a Class Teacher may reset students in their own class
  // Everything else is refused client-side (the same best-effort boundary
  // as the rest of the app).
  async resetPassword(userId, newPassword, actor) {
    const user = this.user(userId);
    const { data: authData } = await _sb.auth.getUser();
    const actorRec = authData?.user?.email
      ? _cache.users.find(candidate => candidate.email?.toLowerCase() === authData.user.email.toLowerCase())
      : (actor ? this.user(actor.id) : null);
    if (!user || !actorRec) return null;
    const targetIsStaff = STAFF_ROLES.includes(user.role) || user.role === 'Administrator';
    if (actorRec.role !== 'Administrator') {
      if (targetIsStaff) return null;
      const cls = this.classes().find(c => String(c.classTeacherId) === String(actorRec.id))
        || this.classes().find(c => (c.teacherIds || []).map(String).includes(String(actorRec.id)));
      const stu = this.student(user.studentId || userId);
      if (!cls || !stu || String(stu.classId) !== String(cls.id)) return null;
    }
    if (['Security Guard', 'Hostel Supervisor'].includes(user.role)) {
      const token = await this.getAccessToken();
      const base = String(import.meta.env.VITE_CAMPUS_API_URL || 'https://erlhyrswcqpqpqzbgmgb.supabase.co/functions/v1/campus-api').replace(/\/$/, '');
      const response = await fetch(`${base}/api/users/${encodeURIComponent(userId)}/password`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-School-ID': String(_activeSchoolId || this.activeSchool()?.id || ''), 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: newPassword })
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || 'Could not update this campus staff password.');
      }
      return { ok: true };
    }
    const token = await this.getAccessToken();
    const base = String(import.meta.env.VITE_CAMPUS_API_URL || 'https://erlhyrswcqpqpqzbgmgb.supabase.co/functions/v1/campus-api').replace(/\/$/, '');
    const response = await fetch(`${base}/api/users/${encodeURIComponent(userId)}/password`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-School-ID': String(_activeSchoolId || this.activeSchool()?.id || ''), 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: newPassword })
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || 'Could not update this account password.');
    }
    return { ok: true };
  },

  async addUser(u) {
    const token = await this.getAccessToken();
    const schoolId = _activeSchoolId || this.activeSchool()?.id;
    if (!schoolId) throw new Error('Select an active school and try again.');
    const base = String(import.meta.env.VITE_CAMPUS_API_URL || 'https://erlhyrswcqpqpqzbgmgb.supabase.co/functions/v1/campus-api').replace(/\/$/, '');
    const payload = {
      name: u.name, email: u.email,
      role: _unmapRole(u.role), staff_role: ['Class Teacher','Subject Teacher','HOD'].includes(u.role) ? u.role : null,
      admin_tier: u.adminTier || null,
      phone: u.phone || null, tone: u.tone || 'blue',
      initials: u.initials || avatarInitials(u.name),
      is_mentor: !!u.isMentor,
      ...(u.role === 'Custom staff' ? {
        custom_title: u.customTitle || null,
        custom_features: u.customFeatures || {}
      } : {}),
      ...(u.student ? { student: u.student } : {})
    };
    // Add locally first so the caller can redraw without waiting on the
    // network, then reconcile with the row the database returns.
    const { password: _discardedPassword, ...safeUser } = u;
    const record = { ...safeUser, id: u.id || uid('U'), studentId: null,
      childIds: [...new Set((u.childIds || []).map(String))], passwordHash: null, passwordSalt: null };
    _cache.users.push(record);
    DB.set('users', _cache.users);
    const response = await fetch(`${base}/api/users`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-School-ID': String(schoolId), 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, admin_tier: u.adminTier || null, password: u.password })
    });
    const saved = await response.json().catch(() => ({}));
    if (!response.ok) { _cache.users = _cache.users.filter(x => x !== record); DB.set('users', _cache.users); throw new Error(saved.error || 'Could not create this account.'); }
    Object.assign(record, { id: String(saved.id), role: _mapRole(saved.role, saved.staff_role), name: saved.name,
      initials: saved.initials || record.initials, tone: saved.tone || record.tone, email: saved.email, phone: saved.phone,
      isMentor: !!saved.is_mentor, mentorSubject: saved.mentor_subject || '', mentorBio: saved.mentor_bio || '',
      customTitle: saved.custom_title || null, customFeatures: saved.custom_features || {},
      adminTier: saved.admin_tier || null });
    if (saved.student) Object.assign(record, {
      student: saved.student, studentId: String(saved.student.id),
      classId: String(saved.student.class_id), admissionNo: saved.student.admission_no,
      gender: saved.student.gender, mentorId: saved.student.mentor_id ? String(saved.student.mentor_id) : null
    });
    DB.set('users', _cache.users);
    if (record.role === 'Parent') await this.setParentChildren(record.id, record.childIds);
    return record;
  },

  async updateUser(id, patch) {
    const user = this.user(id);
    if (!user) return null;
    const rest = { ...patch };
    delete rest.password;
    Object.assign(user, rest);
    DB.set('users', _cache.users);
    const payload = {};
    if (patch.phone      !== undefined) payload.phone = patch.phone;
    if (patch.name       !== undefined) payload.name = patch.name;
    if (patch.isMentor   !== undefined) { payload.is_mentor = patch.isMentor; }
    if (patch.role !== undefined) {
      payload.role = _unmapRole(patch.role);
      const isStaff = ['Class Teacher', 'Subject Teacher', 'HOD'].includes(patch.role);
      payload.staff_role = isStaff ? patch.role : null;
      // A user who is no longer staff cannot mentor. Keep the existing
      // flag when the role is unchanged and no flag was supplied.
      if (!isStaff) { payload.is_mentor = false; user.isMentor = false; }
      else if (patch.isMentor === undefined) { user.isMentor = !!user.isMentor; }
    }
    if (patch.adminTier !== undefined) payload.admin_tier = patch.adminTier;
    if (patch.customTitle !== undefined) payload.custom_title = patch.customTitle;
    if (patch.customFeatures !== undefined) payload.custom_features = patch.customFeatures;
    if (patch.mentorSubject !== undefined) payload.mentor_subject = patch.mentorSubject;
    if (patch.mentorBio  !== undefined) payload.mentor_bio = patch.mentorBio;
    if (Object.keys(payload).length) {
      const { error } = await _sb.rpc('admin_update_user', { p_user_id: Number(id), p_patch: payload });
      if (error) throw new Error(error.message || 'Could not update this user.');
    }
    if (patch.childIds !== undefined) await this.setParentChildren(id, patch.childIds);
    if (patch.password) await this.resetPassword(id, patch.password);
    return user;
  },

  // Parent → children is a many-to-many link. Admins create the user first,
  // then we replace the link rows so one parent can open every child's record.
  async setParentChildren(parentId, studentIds) {
    const user = this.user(parentId);
    if (!user) return null;
    const ids = [...new Set((studentIds || []).map(String))].filter(id => !!this.student(id));
    if (_demoMode) {
      user.childIds = ids;
      DB.set('users', _cache.users);
      return ids;
    }
    const { error: deleteError } = await _sb.from('parent_students').delete().eq('parent_id', Number(parentId));
    if (deleteError) throw new Error(deleteError.message || 'Could not clear the parent’s child links.');
    if (ids.length) {
      const { error } = await _sb.from('parent_students').insert(ids.map(studentId => ({
        parent_id: Number(parentId), student_id: Number(studentId)
      })));
      if (error) throw new Error(error.message || 'Could not link the selected children.');
    }
    user.childIds = ids;
    DB.set('users', _cache.users);
    return ids;
  },

  // ── Students ──────────────────────────────────────────────
  students()           { return _cache.students; },
  student(id)          { return _cache.students.find(s => s.id === String(id)) || null; },
  studentsByClass(cid) { return _cache.students.filter(s => s.classId === String(cid)); },

  async updateResidenceStatus(studentId, residenceStatus, hostelId = null) {
    if (!this.hasFeature('hostel')) throw new Error('Hostel management requires the Premium hostel feature.');
    if (!['BOARDER', 'DAY_STUDENT'].includes(residenceStatus)) throw new Error('Choose boarder or day student.');
    if (residenceStatus === 'BOARDER' && (!hostelId || !Number.isInteger(Number(hostelId)))) throw new Error('Assign a hostel to every boarder.');
    const { data: auth } = await _sb.auth.getUser();
    const actor = auth?.user?.id ? _cache.users.find(u => u.email === auth.user.email) : null;
    if (!actor || actor.role !== 'Administrator') throw new Error('Only an administrator can change student residence status.');
    const patch = { residence_status: residenceStatus, hostel_id: residenceStatus === 'BOARDER' && hostelId ? Number(hostelId) : null };
    const { error } = await _sb.from('students').update(patch).eq('id', Number(studentId));
    if (error) throw error;
    const row = this.student(studentId);
    if (row) { row.residenceStatus = residenceStatus; row.hostelId = patch.hostel_id ? String(patch.hostel_id) : null; }
    return row;
  },

  async fetchHostels() {
    if (!this.hasFeature('hostel')) throw new Error('Hostel management requires the Premium hostel feature.');
    const { data, error } = await _sb.from('hostels').select('id,name,active').eq('active', true).order('name');
    if (error) throw error;
    return data || [];
  },

  startRealtime() {
    if (_demoMode || _cache.platformAccount || typeof window === 'undefined' || window._hmaRealtime) return;
    window._hmaRealtime = _sb.channel('hma-campus-live')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'students' }, payload => {
        const row = this.student(payload.new?.id);
        if (!row) return;
        row.residenceStatus = payload.new.residence_status || 'DAY_STUDENT';
        row.hostelId = payload.new.hostel_id ? String(payload.new.hostel_id) : null;
        window.dispatchEvent(new CustomEvent('hma:residence-updated', { detail: { studentId: row.id, residenceStatus: row.residenceStatus } }));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'gate_events' }, payload => window.dispatchEvent(new CustomEvent('hma:gate-event', { detail: payload })))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'hostel_presence_events' }, payload => window.dispatchEvent(new CustomEvent('hma:hostel-event', { detail: payload })))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'timetable_swaps' }, payload => window.dispatchEvent(new CustomEvent('hma:swap-updated', { detail: payload })))
      .subscribe();
    flushAttendanceQueue();
  },

  // Shared browser client. prevSessionCache.js must reuse this instance instead
  // of constructing another Supabase client: every client creates its own
  // GoTrueAuthClient, which triggers "Multiple GoTrueClient instances detected"
  // and can silently miss session updates made after an earlier client was built.
  supabaseClient: () => _sb,
  getAccessToken: async () => _demoMode ? null : (await _sb.auth.getSession()).data?.session?.access_token || null,
  lastDailySaveQueued: () => _attendanceSaveQueued,
  lastAttendanceBlock: () => _lastAttendanceBlock,

  async addStudent({ name, classId, gender = 'M', admissionNo, email, password = 'demo-only', phone = null, mentorId = null }) {
    let classIdNum = Number(classId);
    if (!Number.isFinite(classIdNum)) {
      const { data } = await _sb.from('classes').select('id').eq('class_name', classId).maybeSingle();
      classIdNum = data?.id;
    }

    // Production: create the Auth user, school profile, membership and student
    // row together. The API stamps school_id and derives a collision-free
    // admission number, so the selected class assignment is actually saved.
    if (!_demoMode) {
      const userRow = await this.addUser({
        name, email, password, phone, role: 'Student', tone: 'blue', initials: avatarInitials(name),
        student: { classId: classIdNum, gender, admissionNo: admissionNo || null, mentorId: mentorId || null }
      });
      const profile = userRow.student || {};
      const record = {
        id: profile.id ? String(profile.id) : String(userRow.id),
        _userId: userRow.id, name, initials: avatarInitials(name), tone: 'blue',
        classId: profile.class_id ? String(profile.class_id) : String(classId),
        className: Data.cls(classId)?.name || null,
        mentorId: profile.mentor_id ? String(profile.mentor_id) : mentorId ? String(mentorId) : null,
        gender: profile.gender || gender,
        admissionNo: profile.admission_no || admissionNo || null
      };
      _cache.students.push(record);
      userRow.studentId = record.id;
      DB.set('students', _cache.students);
      DB.set('users', _cache.users);
      return record;
    }

    // Local demo mode keeps its existing in-memory-only behaviour.
    const userRow = await this.addUser({
      name, email, password, phone, role: 'Student', tone: 'blue', initials: avatarInitials(name)
    });
    const adm = admissionNo || `HMA/${new Date().getFullYear()}/${String(_cache.students.length + 1).padStart(3, '0')}`;
    let studentId = null;
    try {
      const { data, error } = await _sb.from('students').insert({
        user_id: Number(userRow.id), class_id: classIdNum, admission_no: adm,
        gender, mentor_id: mentorId ? Number(mentorId) : null
      }).select().single();
      if (error) throw error;
      studentId = String(data.id);
    } catch (err) {
      console.warn('[HMA] student not saved remotely:', err?.message || err);
    }
    const record = {
      id: studentId || uid('S'), _userId: userRow.id, name, initials: avatarInitials(name),
      tone: 'blue', classId: String(classId), className: Data.cls(classId)?.name || null,
      mentorId: mentorId ? String(mentorId) : null, gender, admissionNo: adm
    };
    _cache.students.push(record);
    userRow.studentId = record.id;
    DB.set('students', _cache.students);
    DB.set('users', _cache.users);
    return record;
  },

  // ── Classes ───────────────────────────────────────────────
  classes()  {
    // Always return sorted by year (7→12), then stream, then name
    // so all dropdowns and tables display Grade 7 before Grade 8
    // and Grade 7 A before Grade 7 B regardless of insertion order.
    return [..._cache.classes].sort((a, b) => {
      const ya = a.year ?? 99, yb = b.year ?? 99;
      if (ya !== yb) return ya - yb;
      const sa = a.stream || '', sb = b.stream || '';
      if (sa !== sb) return sa.localeCompare(sb);
      return (a.name || '').localeCompare(b.name || '', undefined, { numeric: true, sensitivity: 'base' });
    });
  },
  cls(id)    { return _cache.classes.find(c => c.id === String(id)) || null; },
  classNameOf(id) { return this.cls(id)?.name || '—'; },
  juniorClasses() { return _cache.classes.filter(c => c.level === 'JSS'); },
  seniorClasses() { return _cache.classes.filter(c => c.level === 'SS'); },

  async addClass({ name, level, stream, year, classTeacherId }, { strict = false } = {}) {
    const record = { id: uid('CL'), name, level: level || null, stream: stream || null,
                     year: year ?? null, classTeacherId: classTeacherId || null };
    // Add locally first so the caller can redraw without waiting on the
    // network, then swap in the real id once the database confirms.
    _cache.classes.push(record);
    DB.set('classes', _cache.classes);
    try {
      const { data, error } = await _sb.from('classes')
        .insert({ class_name: name, level: level || null, stream: stream || null, year: year ?? null })
        .select().single();
      if (error) throw error;
      record.id = String(data.id);
      if (classTeacherId) {
        await _sb.from('teacher_classes')
          .insert({ class_id: data.id, teacher_id: Number(classTeacherId) });
      }
      DB.set('classes', _cache.classes);
    } catch (err) {
      if (strict) {
        _cache.classes = _cache.classes.filter(item => item !== record);
        DB.set('classes', _cache.classes);
        throw err;
      }
      console.warn('[HMA] class not saved remotely:', err?.message || err);
    }
    return record;
  },

  // A class has exactly one class teacher: clear every other row, then set ours.
  async assignClassTeacher(classId, teacherId) {
    const klass = this.cls(classId);
    if (!klass) return null;
    const cid = Number(klass.id);
    const tid = teacherId ? Number(teacherId) : null;
    // A teacher may lead at most ONE class. Releasing any other class the
    // teacher currently leads keeps that rule true no matter when this runs.
    const previous = new Map([[String(klass.id), klass.classTeacherId]]);
    const released = [];
    if (tid !== null) {
      _cache.classes.forEach(c => {
        if (c.id !== String(classId) && c.classTeacherId && String(c.classTeacherId) === String(tid)) {
          previous.set(c.id, c.classTeacherId);
          c.classTeacherId = null;
          released.push(Number(c.id));
        }
      });
    }
    // Applied before the network call so the UI can redraw immediately.
    klass.classTeacherId = tid === null ? null : String(tid);
    DB.set('classes', _cache.classes);

    if (Number.isFinite(cid) && !String(klass.id).startsWith('CL')) {
      try {
        for (const rid of released) {
          const { error: relErr } = await _sb.from('teacher_classes').delete().eq('class_id', rid);
          if (relErr) throw relErr;
        }
        const { error: delErr } = await _sb.from('teacher_classes').delete().eq('class_id', cid);
        if (delErr) throw delErr;
        if (tid !== null) {
          const { error: insErr } = await _sb.from('teacher_classes')
            .insert({ class_id: cid, teacher_id: tid });
          if (insErr) throw insErr;
        }
      } catch (err) {
        // The UI already redrew from the optimistic cache; put the previous
        // mapping back so a rejected write cannot masquerade as saved.
        _cache.classes.forEach(c => {
          if (previous.has(c.id)) c.classTeacherId = previous.get(c.id);
        });
        DB.set('classes', _cache.classes);
        console.warn('[HMA] class teacher not saved remotely:', err?.message || err);
      }
    } else {
      console.warn('[HMA] class teacher not saved remotely: local-only class');
    }
    return klass;
  },

  // ── Subjects ──────────────────────────────────────────────
  subjects()  { return _cache.subjects; },
  subject(id) { return _cache.subjects.find(s => s.id === String(id)) || null; },
  subjectsByLevel(level) {
    return _cache.subjects.filter(s => !level || level === 'ALL' || s.level === 'BOTH' || s.level === level);
  },
  // Subjects offered by a class, honouring level and senior stream
  subjectsForClass(classId) {
    const cl = this.cls(classId);
    if (!cl) return _cache.subjects;
    return _cache.subjects.filter(s => {
      const levelOk = !cl.level || s.level === 'BOTH' || s.level === cl.level;
      const groupOk = !cl.stream || s.group === 'General' || s.group === cl.stream;
      return levelOk && groupOk;
    });
  },
  // The subjects that must follow a student's class/path automatically.
  // Stream electives are deliberately excluded: they are the student's pick.
  coreSubjectsForClass(classId) {
    return this.subjectsForClass(classId).filter(s =>
      s.type === 'core' || !s.group || s.group === 'General');
  },

  async addSubject({ name, code, type = 'additional', color = 'blue', level = 'BOTH', group = 'General' }, { strict = false } = {}) {
    let record = { id: uid('SUB'), name, code, type, color, level, group };
    try {
      const { data, error } = await _sb.from('subjects')
        .insert({ name, code, is_core: type === 'core', color, level, group_name: group })
        .select().single();
      if (error) throw error;
      record.id = String(data.id);
    } catch (err) {
      if (strict) throw err;
      console.warn('[HMA] subject not saved remotely:', err?.message || err);
    }
    _cache.subjects.push(record);
    DB.set('subjects', _cache.subjects);
    return record;
  },

  // ── Scores ────────────────────────────────────────────────
  studentScores(sid)   { return _cache.scores[String(sid)] || {}; },
  saveScores(obj)      { _cache.scores = obj; DB.set('scores', obj); },

  // Write a single CA/exam entry for one student+subject+term to both the
  // in-memory cache and the Supabase grades table. `parts` optionally carries
  // the individual tests that make up the mid-term; pass null to clear them or
  // omit the argument to leave the existing breakdown untouched.
  async saveGrade(studentId, subjectId, term, midterm, ca, exam, parts, changedFields = []) {
    const sid  = String(studentId);
    const sub  = String(subjectId);
    const termId = _termIdFromNum(term);
    if (!termId) { console.warn('[HMA] saveGrade: unknown term', term); return false; }
    const previous = _cache.scores[sid]?.[sub]?.[term]
      ? { ..._cache.scores[sid][sub][term] }
      : null;
    // Update cache immediately so the UI reflects the change without a reload
    if (!_cache.scores[sid]) _cache.scores[sid] = {};
    if (!_cache.scores[sid][sub]) _cache.scores[sid][sub] = {};
    // Use the school's configured grading structure maxima so custom
    // component limits are respected (F-002 fix). Falls back to the legacy
    // 20/20/60 model when no structure is configured for this level.
    const _student = this.student(sid);
    const _level   = _student ? (this.cls(_student.classId)?.level) : null;
    const _norm    = !_level ? 'JSS' : _level === 'SS' ? 'SSS' : _level;
    const _maxFor  = (key) => this.scoreLimitForField(_norm, key);

    // Mid-term breakdown: blanks count as zero, and the summed tests become
    // midterm_score so every existing total/ranking path keeps working.
    const _partsConfig = this.midtermPartsForLevel(_norm);
    let cleanParts = _partsConfig.length ? (previous?.parts ?? null) : null;
    let partsTotal = null;
    if (parts === null) {
      cleanParts = null;
    } else if (parts && typeof parts === 'object' && _partsConfig.length) {
      cleanParts = {};
      for (const part of _partsConfig) {
        const raw = parts[part.key];
        const value = raw === '' || raw == null ? 0 : Number(raw);
        cleanParts[part.key] = Math.min(part.max, Math.max(0, Number.isFinite(value) ? value : 0));
      }
      partsTotal = Object.values(cleanParts).reduce((sum, value) => sum + value, 0);
    }

    const cleanMidterm = partsTotal !== null
      ? partsTotal
      : Math.min(_maxFor('midterm'), Math.max(0, Number(midterm) || 0));
    const cleanCa      = Math.min(_maxFor('test'),    Math.max(0, Number(ca)      || 0));
    const cleanExam    = Math.min(_maxFor('exam'),     Math.max(0, Number(exam)   || 0));
    const submitted = [...new Set(changedFields.map(field => field === 'midterm-part' ? 'midterm' : field))]
      .filter(field => ['midterm', 'test', 'exam'].includes(field));
    const locks = { ...(previous?.locks || {}) };
    _cache.scores[sid][sub][term] = {
      midterm: submitted.includes('midterm') ? cleanMidterm : (previous?.midterm ?? null),
      test: submitted.includes('test') ? cleanCa : (previous?.test ?? 0),
      exam: submitted.includes('exam') ? cleanExam : (previous?.exam ?? 0),
      parts: submitted.includes('midterm') ? cleanParts : (previous?.parts ?? null),
      locks
    };
    try {
      const scorePatch = {};
      if (submitted.includes('midterm')) {
        scorePatch.midterm_score = cleanMidterm;
        scorePatch.midterm_parts = cleanParts;
      }
      if (submitted.includes('test')) scorePatch.ca_score = cleanCa;
      if (submitted.includes('exam')) scorePatch.exam_score = cleanExam;
      const { error } = await _sb.from('grades').upsert({
        student_id: Number(sid),
        subject_id: Number(sub),
        term_id:    Number(termId),
        // RLS scopes grade writes to class/subject assignments. Without the
        // class id the teacher policy sees NULL and rejects every mark.
        class_id:   _student?.classId ? Number(_student.classId) : null,
        school_id:  Data.activeSchool?.()?.id || null,
        ...scorePatch,
        submitted_fields: submitted
      }, { onConflict: 'student_id,subject_id,term_id' });
      if (error) throw error;
      for (const field of submitted) locks[field] = true;
      return true;
    } catch (err) {
      if (_cache.scores[sid]?.[sub]) {
        if (previous) _cache.scores[sid][sub][term] = previous;
        else delete _cache.scores[sid][sub][term];
      }
      console.warn('[HMA] grade not saved:', err?.message || err);
      return false;
    }
  },

  async unlockGradeAssessment(studentId, subjectId, term, field) {
    if (!['midterm', 'test', 'exam'].includes(field)) return false;
    const termId = _termIdFromNum(term);
    if (!termId) return false;
    const { data, error } = await _sb.rpc('admin_unlock_grade_assessment', {
      p_student_id: Number(studentId), p_subject_id: Number(subjectId),
      p_term_id: Number(termId), p_field: field
    });
    if (error || data !== true) { console.warn('[HMA] grade unlock rejected:', error?.message || 'No matching grade record.'); return false; }
    const entry = _cache.scores[String(studentId)]?.[String(subjectId)]?.[term];
    if (entry) entry.locks = { ...(entry.locks || {}), [field]: false };
    return true;
  },

  // ── Mentors ───────────────────────────────────────────────
  mentors()  { return _cache.mentors; },
  mentor(id) { return _cache.mentors.find(m => m.id === String(id)) || null; },
  mentorOf(studentId)  { return this.mentor(this.student(studentId)?.mentorId); },
  mentees(teacherId)   { return _cache.students.filter(s => s.mentorId === String(teacherId)); },
  async setMentor(studentId, teacherId) {
    const s = this.student(studentId);
    if (!s) return null;
    const previousId = s.mentorId;
    s.mentorId = teacherId ? String(teacherId) : null;
    if (_demoMode) {
      DB.set('students', _cache.students);
      return this.mentor(s.mentorId);
    }
    const { error } = await _sb.from('students')
      .update({ mentor_id: teacherId ? Number(teacherId) : null })
      .eq('id', Number(studentId));
    if (error) {
      s.mentorId = previousId;
      throw new Error(error.message || 'Could not assign this mentor. Ask an administrator to make the change.');
    }
    DB.set('students', _cache.students);
    return this.mentor(s.mentorId);
  },

  // ── Assignments ───────────────────────────────────────────
  assignments()  { return _cache.assignments; },
  async addAssignment(a) {
    const termId = _termIdFromNum(a.term);
    let record = { id: uid('A'), ...a };
    try {
      const { data, error } = await _sb.from('assignments').insert({
        title: a.title, subject_id: Number(a.subjectId), class_id: Number(a.classId),
        teacher_id: Number(a.teacherId), term_id: termId, due_date: a.due
      }).select().single();
      if (error) throw error;
      record.id = String(data.id);
    } catch (err) {
      console.warn('[HMA] assignment not saved remotely:', err?.message || err);
    }
    _cache.assignments.push(record);
    DB.set('assignments', _cache.assignments);
    return record;
  },

  // ── Events ────────────────────────────────────────────────
  events()  { return _cache.events; },
  isHoliday(date) {
    return !!date && (this.events() || []).some(e => e.type === 'holiday' && e.date === date);
  },
  async addEvent(e) {
    let record = { id: uid('EV'), ...e };
    try {
      const { data, error } = await this.isDemoMode()
        ? { data: null, error: null }
        : await _sb.from('events')
            .insert({ title: e.title, date: e.date, type: e.type, note: e.note })
            .select().single();
      if (error) throw error;
      if (data?.id) record.id = String(data.id);
    } catch (err) {
      console.warn('[HMA] event not saved remotely:', err?.message || err);
    }
    _cache.events.push(record);
    _cache.events.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    DB.set('events', _cache.events);
    return record;
  },
  async deleteEvent(id) {
    const key = String(id);
    try {
      if (!this.isDemoMode()) {
        const { error } = await _sb.from('events').delete().eq('id', Number(key));
        if (error) throw error;
      }
    } catch (err) {
      console.warn('[HMA] event not deleted remotely:', err?.message || err);
      return false;
    }
    _cache.events = _cache.events.filter(e => String(e.id) !== key);
    DB.set('events', _cache.events);
    return true;
  },

  // ── Teacher assignments ───────────────────────────────────
  teacherSubjects() { return _cache.teacherSubjects; },
  teacherFor(subjectId, classId) {
    const row = _cache.teacherSubjects.find(
      ts => ts.subjectId === String(subjectId) && ts.classId === String(classId)
    );
    return row ? row.teacherId : null;
  },
  async saveTeacherSubjects(arr) {
    const previous = _cache.teacherSubjects;
    _cache.teacherSubjects = arr;
    DB.set('teacherSubjects', arr);
    try {
      // Reconcile instead of delete-all/insert-all: the table is shared by every
      // class in the school, so a wiped delete or one bad row would take the
      // whole allocation sheet with it.
      const { data: existing, error: readErr } = await _sb
        .from('teacher_subjects').select('id,teacher_id,subject_id,class_id');
      if (readErr) throw readErr;
      const key = r => `${r.teacherId ?? r.teacher_id}|${r.subjectId ?? r.subject_id}|${r.classId ?? r.class_id}`;
      const want = new Set(arr.map(key));
      const have = new Set((existing || []).map(key));
      const removed = (existing || []).filter(r => !want.has(key(r))).map(r => r.id);
      const added = arr.filter(r => !have.has(key(r)));
      if (removed.length) {
        const { error } = await _sb.from('teacher_subjects').delete().in('id', removed);
        if (error) throw error;
      }
      if (added.length) {
        const { error } = await _sb.from('teacher_subjects').insert(added.map(r => ({
          teacher_id: Number(r.teacherId), subject_id: Number(r.subjectId), class_id: Number(r.classId)
        })));
        if (error) throw error;
      }
    } catch (err) {
      _cache.teacherSubjects = previous;
      DB.set('teacherSubjects', previous);
      console.warn('[HMA] teacher assignments not saved remotely:', err?.message || err);
    }
  },

  // Releasing a teacher role must not leave the person leading a class or a
  // department, or holding subject rows the role can no longer use.
  async releaseTeacherAssignments(teacherId) {
    const tid = String(teacherId);
    const led = _cache.classes.filter(c => String(c.classTeacherId) === tid);
    for (const klass of led) {
      await this.assignClassTeacher(klass.id, null);
    }
    if (_cache.departments.some(d => String(d.hodId) === tid)) {
      _cache.departments.forEach(d => { if (String(d.hodId) === tid) d.hodId = null; });
      await this.saveDepartments(_cache.departments);
    }
    if (_cache.teacherSubjects.some(ts => String(ts.teacherId) === tid)) {
      _cache.teacherSubjects = _cache.teacherSubjects.filter(ts => String(ts.teacherId) !== tid);
      DB.set('teacherSubjects', _cache.teacherSubjects);
      if (Number.isFinite(Number(tid))) {
        try {
          const { error } = await _sb.from('teacher_subjects').delete().eq('teacher_id', Number(tid));
          if (error) throw error;
        } catch (err) {
          console.warn('[HMA] teacher assignments not released remotely:', err?.message || err);
        }
      }
    }
  },

  // ── Departments ───────────────────────────────────────────
  departments()  { return _cache.departments; },
  department(id) { return _cache.departments.find(d => d.id === String(id)) || null; },
  departmentOf(userId) { return _cache.departments.find(d => d.hodId === String(userId)) || null; },
  departmentSubjects(deptId) {
    const dept = this.department(deptId);
    if (!dept) return [];
    return dept.subjectIds.map(id => this.subject(id)).filter(Boolean);
  },
  async saveDepartments(arr) {
    _cache.departments = arr;
    DB.set('departments', arr);
    try {
      for (const d of arr) {
        const payload = { name: d.name, hod_id: d.hodId ? Number(d.hodId) : null, subject_ids: d.subjectIds };
        if (d.id && !isNaN(Number(d.id))) await _sb.from('departments').update(payload).eq('id', Number(d.id));
        else await _sb.from('departments').insert(payload);
      }
    } catch (err) {
      console.warn('[HMA] departments not saved remotely:', err?.message || err);
    }
  },
  // A department has one HOD. Assigning a teacher to it releases that teacher
  // from any other department so the HOD dashboard has a single home.
  async assignDepartmentHod(deptId, teacherId) {
    const dept = this.department(deptId);
    if (!dept) return null;
    const tid = teacherId ? String(teacherId) : null;
    if (tid) {
      _cache.departments.forEach(d => {
        if (String(d.id) !== String(deptId) && String(d.hodId) === tid) d.hodId = null;
      });
    }
    dept.hodId = tid;
    await this.saveDepartments(_cache.departments);
    return dept;
  },

  // ── Attendance (weekly) ───────────────────────────────────
  attendance(term) { return _cache.attendance[term || this.currentTerm()] || {}; },
  studentAttendance(sid, term) { return (this.attendance(term)[String(sid)]) || {}; },
  async saveAttendance(obj, term) {
    const t = term || this.currentTerm();
    _cache.attendance[t] = obj;
    DB.set('attendance', _cache.attendance);
    const termId = _termIdFromNum(t);
    const rows = [];
    for (const [sid, weeks] of Object.entries(obj)) {
      for (const [week, days] of Object.entries(weeks)) {
        rows.push({
          student_id: Number(sid), term_id: termId,
          week_number: parseInt(String(week).replace('W', ''), 10), days_present: days
        });
        // keep the daily register in step with a manual weekly edit
        this._writeWeekDaily(t, sid, parseInt(String(week).replace('W', ''), 10),
                             Math.min(5, Math.max(0, +days || 0)), termId);
      }
    }
    if (!rows.length || !termId) return;
    try {
      const { error } = await _sb.from('attendance_weekly')
        .upsert(rows, { onConflict: 'student_id,term_id,week_number' });
      if (error) throw error;
    } catch (err) {
      console.warn('[HMA] attendance not saved remotely:', err?.message || err);
    }
  },

  // ── Attendance (daily) ────────────────────────────────────
  dailyAttendance(term) { return _cache.attendanceDaily[term || this.currentTerm()] || {}; },
  dailyAttendanceDates(term) { return _cache.attendanceDailyDates[term || this.currentTerm()] || {}; },
  todayDate() { return _isoDateInSchoolTimezone(); },
  // Students marked absent on a real calendar date. Both the class-teacher
  // daily register and period attendance are checked so an admin sees a
  // student who was absent from school even when only one register was used.
  async absenteesOnDate(date) {
    const day = String(date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
    const ids = new Set();
    try {
      if (this.isDemoMode()) {
        Object.entries(_cache.attendanceDailyDates || {}).forEach(([term, weeks]) => {
          Object.entries(weeks || {}).forEach(([week, byStudent]) => {
            Object.entries(byStudent || {}).forEach(([sid, dates]) => {
              (dates || []).forEach((d, idx) => {
                if (d !== day) return;
                if (_cache.attendanceDaily?.[term]?.[week]?.[sid]?.[idx] === 'absent') ids.add(String(sid));
              });
            });
          });
        });
      } else {
        const [daily, periods] = await Promise.all([
          _sb.from('attendance_daily').select('student_id').eq('attendance_date', day).eq('status', 'absent'),
          _sb.from('class_period_attendance').select('student_id').eq('attendance_date', day).eq('status', 'absent')
        ]);
        if (daily.error) throw daily.error;
        if (periods.error) throw periods.error;
        (daily.data || []).forEach(row => ids.add(String(row.student_id)));
        (periods.data || []).forEach(row => ids.add(String(row.student_id)));
      }
    } catch (err) {
      console.warn('[HMA] could not load absentees:', err?.message || err);
    }
    return [...ids]
      .map(id => this.student(id))
      .filter(st => st && st.status !== 'archived')
      .sort((a, b) => (a.className || '').localeCompare(b.className || '') || a.name.localeCompare(b.name))
      .map(st => ({
        id: st.id,
        name: st.name,
        initials: st.initials,
        tone: st.tone,
        className: st.className || '—',
        admissionNo: st.admissionNo || '—'
      }));
  },
  attendanceDates(term) {
    const termRow = this.session()?.terms?.find(t => t.term === Number(term || this.currentTerm()));
    if (!termRow?.start) return [];
    const start = termRow.start;
    const breakStart = this.session()?.midtermBreak?.start || null;
    const breakEnd = this.session()?.midtermBreak?.end || breakStart;
    const schoolDates = [];
    for (let date = start, guard = 0; schoolDates.length < 80 && guard < 400; date = _addIsoDays(date, 1), guard++) {
      const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
      if (dow === 0 || dow === 6) continue;
      if (breakStart && breakEnd && date >= breakStart && date <= breakEnd) continue;
      schoolDates.push(date);
    }
    return schoolDates;
  },
  dayStatus(sid, week, dayIdx, term) {
    const arr = this.dailyAttendance(term)[`W${week || 1}`]?.[String(sid)];
    return (arr && arr[dayIdx]) || null;
  },
  // Present/late marks only become valid after a same-day gate arrival.
  // Gate-event details stay on the server: this RPC returns student IDs only.
  async gateCheckinsForDate(date) {
    const schoolId = _activeSchoolId || this.activeSchool()?.id;
    if (!schoolId) throw new Error('No active school selected.');
    const { data, error } = await _supabaseRpc('gate_checkins_for_school_date', {
      p_school_id: schoolId,
      p_date: date
    });
    if (error) throw new Error(error.message || 'Could not load gate check-ins.');
    return new Set((data || []).map(row => String(row?.student_id ?? row)));
  },
  // Returns a block description or null. The rule applies only to schools
  // entitled to gate-first attendance; missing/unavailable check-in data then
  // fails closed for positive marks. Absences never need a gate arrival.
  async gateCheckinBlock(pairs) {
    // The local demo has no real gate feed; keep the Premium module visible
    // without blocking ordinary demo attendance marks.
    if (_demoMode || !this.hasFeature('gate_first_attendance')) return null;
    const byDate = new Map();
    for (const pair of pairs || []) {
      if (pair.status !== 'present' && pair.status !== 'late') continue;
      const key = String(pair.date ?? '');
      if (!byDate.has(key)) byDate.set(key, new Set());
      byDate.get(key).add(Number(pair.studentId));
    }
    if (!byDate.size) return null;
    for (const [date, ids] of byDate) {
      let checked;
      try {
        checked = await this.gateCheckinsForDate(date === 'undefined' ? null : date);
      } catch (err) {
        return { reason: 'gate_checkin_unavailable', date, studentIds: [...ids], error: err?.message };
      }
      const blocked = [...ids].filter(id => !checked.has(String(id)));
      if (blocked.length) return { reason: 'gate_checkin', date, studentIds: blocked };
    }
    return null;
  },
  // Upload a full week of daily marks. rows: { studentId: [status ×5] }.
  async saveDailyWeek(week, rows, term) {
    const t   = term || this.currentTerm();
    const wk  = `W${week}`;
    const termId = _termIdFromNum(t);
    const dates = this.attendanceDates(t);
    const weekDates = Array.from({ length: 5 }, (_, d) => dates[(Number(week) - 1) * 5 + d] || null);
    const gatePairs = [];
    for (const [sid, statuses] of Object.entries(rows || {})) {
      for (let d = 0; d < 5; d++) {
        const st = statuses && statuses[d];
        if (st === 'present' || st === 'late') {
          gatePairs.push({ studentId: Number(sid), status: st, date: weekDates[d] });
        }
      }
    }
    const block = await this.gateCheckinBlock(gatePairs);
    if (block) {
      _lastAttendanceBlock = block;
      console.warn('[HMA] daily attendance blocked by gate check-in:', block);
      return false;
    }
    _lastAttendanceBlock = null;
    const day   = this.dailyAttendance(t);
    day[wk] = day[wk] || {};
    _cache.attendanceDailyDates[t] = _cache.attendanceDailyDates[t] || {};
    _cache.attendanceDailyDates[t][wk] = _cache.attendanceDailyDates[t][wk] || {};
    const inserts = [];
    const touched = [];
    const weekly  = [];
    for (const [sid, statuses] of Object.entries(rows || {})) {
      const arr = [];
      let any = false;
      for (let d = 0; d < 5; d++) {
        const st = statuses && statuses[d];
        if (['present', 'late', 'absent', 'exempted'].includes(st)) { arr[d] = st; any = true; }
        else arr[d] = '';
      }
      day[wk][String(sid)] = arr;
      _cache.attendanceDailyDates[t][wk][String(sid)] = weekDates.slice();
      if (!any) continue;
      const presentDays = arr.filter(st => st === 'present' || st === 'late').length;
      touched.push(Number(sid));
      weekly.push({ student_id: Number(sid), term_id: termId, week_number: week, days_present: presentDays });
      // roll the touched students into the weekly summary
      const att = _cache.attendance[t] || {};
      att[String(sid)] = att[String(sid)] || {};
      att[String(sid)][wk] = presentDays;
      _cache.attendance[t] = att;
      for (let d = 0; d < 5; d++) {
        if (arr[d]) inserts.push({ student_id: Number(sid), term_id: termId, week_number: week, day_index: d, attendance_date: weekDates[d], status: arr[d] });
      }
    }
    DB.set('attendanceDaily', _cache.attendanceDaily);
    DB.set('attendanceDailyDates', _cache.attendanceDailyDates);
    DB.set('attendance', _cache.attendance);
    if (!termId || !touched.length) return true;
    try {
      // a snapshot: delete the week for these students, re-insert the marks,
      // and push the derived weekly roll-up.
      await _sb.from('attendance_daily').delete()
        .eq('term_id', termId).eq('week_number', week)
        .in('student_id', touched);
      const { error } = await _sb.from('attendance_daily').insert(inserts);
      if (error) throw error;
      const { error: wErr } = await _sb.from('attendance_weekly')
        .upsert(weekly, { onConflict: 'student_id,term_id,week_number' });
      if (wErr) throw wErr;
      return true;
    } catch (err) {
      console.warn('[HMA] daily attendance not saved remotely:', err?.message || err);
      return false;
    }
  },
  // Mark one school day for the whole class.
  // marks = { studentId: 'present' | 'absent' }; the week's roll-up and the
  // student/parent/admin views all update from this single save.
  async saveDailyDay(week, dayIdx, marks, term, attendanceDate) {
    _attendanceSaveQueued = false;
    _lastAttendanceBlock = null;
    const t      = term || this.currentTerm();
    const wk     = `W${week}`;
    const termId = _termIdFromNum(t);
    const day    = this.dailyAttendance(t);
    const slot = (Number(week) - 1) * 5 + Number(dayIdx);
    const expectedDate = this.attendanceDates(t)[slot];
    if (!expectedDate || attendanceDate !== expectedDate || attendanceDate !== this.todayDate()) {
      console.warn('[HMA] attendance can only be changed for the current school date.');
      return false;
    }
    if (_usingSeedFallback && typeof navigator !== 'undefined' && !navigator.onLine) {
      console.warn('[HMA] offline attendance is disabled until the school roster has loaded from Supabase.');
      return false;
    }
    const gateBlock = await this.gateCheckinBlock(
      Object.entries(marks || {}).map(([sid, st]) => ({ studentId: Number(sid), status: st, date: attendanceDate }))
    );
    if (gateBlock) {
      _lastAttendanceBlock = gateBlock;
      console.warn('[HMA] daily attendance blocked by gate check-in:', gateBlock);
      return false;
    }
    day[wk] = day[wk] || {};
    _cache.attendanceDailyDates[t] = _cache.attendanceDailyDates[t] || {};
    _cache.attendanceDailyDates[t][wk] = _cache.attendanceDailyDates[t][wk] || {};
    const upsert = [];
    const touchedStudentIds = [];
    const weekly = [];
    const previousMarks = new Map();
    for (const [sid, st] of Object.entries(marks)) {
      if (st !== '' && st !== 'present' && st !== 'late' && st !== 'absent') continue;
      const key = String(sid);
      const attendanceCache = _cache.attendance[t] || {};
      previousMarks.set(key, {
        daily: day[wk][key] ? day[wk][key].slice() : null,
        dates: _cache.attendanceDailyDates[t][wk][key]
          ? _cache.attendanceDailyDates[t][wk][key].slice() : null,
        weekly: attendanceCache[key]?.[wk] ?? null,
        hadWeekly: attendanceCache[key] && Object.prototype.hasOwnProperty.call(attendanceCache[key], wk)
      });
      const arr = (day[wk][String(sid)] || []).slice();
      arr[dayIdx] = st || '';
      day[wk][String(sid)] = arr;
      const dates = (_cache.attendanceDailyDates[t][wk][String(sid)] || []).slice();
      dates[dayIdx] = attendanceDate;
      _cache.attendanceDailyDates[t][wk][String(sid)] = dates;
      touchedStudentIds.push(Number(sid));
      upsert.push({
        student_id: Number(sid), term_id: termId,
        week_number: Number(week), day_index: Number(dayIdx), attendance_date: attendanceDate, status: st || 'unmarked'
      });
      // recompute that student's week from the five cells now that the day is in
      const presentDays = arr.filter(x => x === 'present' || x === 'late').length;
      weekly.push({ student_id: Number(sid), term_id: termId, week_number: Number(week), days_present: presentDays });
      const att = _cache.attendance[t] || {};
      att[String(sid)] = att[String(sid)] || {};
      att[String(sid)][wk] = presentDays;
      _cache.attendance[t] = att;
    }
    DB.set('attendanceDaily', _cache.attendanceDaily);
    DB.set('attendanceDailyDates', _cache.attendanceDailyDates);
    DB.set('attendance', _cache.attendance);
    if (!touchedStudentIds.length) return false;
    if (!termId) return true;
    const restorePreviousMarks = () => {
      for (const [sid, previous] of previousMarks) {
        if (previous.daily) day[wk][sid] = previous.daily;
        else delete day[wk][sid];
        if (previous.dates) _cache.attendanceDailyDates[t][wk][sid] = previous.dates;
        else delete _cache.attendanceDailyDates[t][wk][sid];
        const att = _cache.attendance[t] || {};
        att[sid] = att[sid] || {};
        if (previous.hadWeekly) att[sid][wk] = previous.weekly;
        else delete att[sid][wk];
      }
      DB.set('attendanceDaily', _cache.attendanceDaily);
      DB.set('attendanceDailyDates', _cache.attendanceDailyDates);
      DB.set('attendance', _cache.attendance);
    };
    const queuedRecord = { id: `${termId}:${week}:${dayIdx}:${attendanceDate}`, upsert, weekly };
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await attendanceQueuePut(queuedRecord);
        _attendanceSaveQueued = true;
        return true;
      }
      if (upsert.length) {
        const { error } = await _sb.from('attendance_daily')
          .upsert(upsert, { onConflict: 'student_id,term_id,week_number,day_index' });
        if (error) throw error;
      }
      const { error: wErr } = await _sb.from('attendance_weekly')
        .upsert(weekly, { onConflict: 'student_id,term_id,week_number' });
      if (wErr) throw wErr;
      await attendanceQueueDelete(queuedRecord.id);
      return true;
    } catch (err) {
      console.warn('[HMA] daily attendance not saved remotely:', err?.message || err);
      if (err instanceof TypeError || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        try {
          await attendanceQueuePut(queuedRecord);
          _attendanceSaveQueued = true;
          return true;
        } catch (queueError) {
          console.warn('[HMA] attendance could not be queued:', queueError?.message || queueError);
        }
      }
      restorePreviousMarks();
      return false;
    }
  },
  // Derive a week of daily marks from a manually-entered weekly total.
  async _writeWeekDaily(term, sid, week, days, termId) {
    const t  = term || this.currentTerm();
    const wk = `W${week}`;
    const dates = this.attendanceDates(t);
    const weekDates = Array.from({ length: 5 }, (_, d) => dates[(Number(week) - 1) * 5 + d] || null);
    const gatePairs = Array.from({ length: days }, (_, d) => ({ studentId: Number(sid), status: 'present', date: weekDates[d] }));
    const block = await this.gateCheckinBlock(gatePairs);
    if (block) {
      _lastAttendanceBlock = block;
      console.warn('[HMA] daily attendance blocked by gate check-in:', block);
      return false;
    }
    _lastAttendanceBlock = null;
    const arr = [];
    for (let d = 0; d < 5; d++) arr[d] = d < days ? 'present' : '';
    const day = this.dailyAttendance(t);
    day[wk] = day[wk] || {};
    day[wk][String(sid)] = arr;
    _cache.attendanceDailyDates[t] = _cache.attendanceDailyDates[t] || {};
    _cache.attendanceDailyDates[t][wk] = _cache.attendanceDailyDates[t][wk] || {};
    _cache.attendanceDailyDates[t][wk][String(sid)] = weekDates.slice();
    DB.set('attendanceDaily', _cache.attendanceDaily);
    DB.set('attendanceDailyDates', _cache.attendanceDailyDates);
    if (!termId) return true;
    (async () => {
      try {
        await _sb.from('attendance_daily').delete()
          .eq('student_id', Number(sid)).eq('term_id', termId).eq('week_number', week);
        if (days) {
          await _sb.from('attendance_daily').insert(
            Array.from({ length: days }, (_, d) => ({
              student_id: Number(sid), term_id: termId, week_number: week,
              day_index: d, attendance_date: weekDates[d], status: 'present'
            })));
        }
      } catch (err) {
        console.warn('[HMA] attendance daily not synced remotely:', err?.message || err);
      }
    })();
    return true;
  },
  currentTerm() { return _cache.session?.currentTerm || 1; },

  // ── Feedback / remarks ────────────────────────────────────
  feedback()          { return _cache.feedback; },

  // Every remark row, newest approval state included.
  remarks()           { return _cache.remarks || []; },
  remarkFor(studentId, term) {
    const t = Number(term || this.currentTerm());
    return this.remarks().find(r => r.studentId === String(studentId) && r.term === t) || null;
  },
  // The published text only — what a report card is allowed to show.
  approvedRemark(studentId, term) {
    const r = this.remarkFor(studentId, term);
    return r && r.status === 'approved' ? r.text : '';
  },
  pendingRemarks()    { return this.remarks().filter(r => r.status === 'pending'); },

  // A teacher submits remarks. Each written remark enters the queue as
  // 'pending' for an administrator to approve or reject.
  async saveFeedback(obj, userId) {
    _cache.feedback = obj;
    DB.set('feedback', obj);
    const termNum = _cache.session?.currentTerm || 1;
    const termId  = _termIdFromNum(termNum);
    if (!termId) return;
    const now = new Date().toISOString();

    (obj ? Object.entries(obj) : []).forEach(([sid, fb]) => {
      if (!fb || !fb.text || !fb.text.trim()) return;
      let r = this.remarkFor(sid, termNum);
      if (!r) {
        r = { id: uid('rem_'), studentId: String(sid), term: termNum, termId: String(termId),
              text: fb.text, principalNote: '', status: 'pending',
              submittedBy: userId ? String(userId) : null, submittedAt: now,
              decidedBy: null, decidedAt: null, rejectReason: '' };
        _cache.remarks = [...(_cache.remarks || []), r];
      } else {
        r.text         = fb.text;
        r.status       = 'pending';
        r.rejectReason = '';
        r.submittedBy  = userId ? String(userId) : r.submittedBy;
        r.submittedAt  = now;
        r.decidedBy    = null;
        r.decidedAt    = null;
      }
      if (_cache.feedback[sid]) {
        _cache.feedback[sid].status = 'pending';
        _cache.feedback[sid].rejectReason = '';
      }
    });
    DB.set('remarks', _cache.remarks);

    const rows = Object.entries(obj).map(([sid, fb]) => ({
      student_id: Number(sid), term_id: termId, teacher_remark: fb.text,
      status: (fb.text && fb.text.trim()) ? 'pending' : 'approved',
      submitted_by: userId ? Number(userId) : null,
      submitted_at: now
    }));
    if (!rows.length) return;
    try {
      const { error } = await _sb.from('remarks')
        .upsert(rows, { onConflict: 'student_id,term_id' });
      if (error) throw error;
    } catch (err) {
      console.warn('[HMA] remarks not saved remotely:', err?.message || err);
    }
  },

  // An administrator approves or rejects a submitted remark. The write is
  // authoritative: a failed save rolls the in-memory state back and throws so
  // the approver sees the failure instead of a false success.
  async decideRemark(studentId, term, approved, userId, reason = '') {
    const t = Number(term || this.currentTerm());
    const r = this.remarkFor(studentId, t);
    if (!r) return null;
    await Progression._requireAdminActor();
    const fb = _cache.feedback[r.studentId];
    const fbTouched = fb && fb.term === t;
    const previous = {
      status: r.status, decidedBy: r.decidedBy, decidedAt: r.decidedAt, rejectReason: r.rejectReason,
      fbStatus: fbTouched ? fb.status : undefined,
      fbReject: fbTouched ? fb.rejectReason : undefined
    };
    r.status       = approved ? 'approved' : 'rejected';
    r.decidedBy    = userId ? String(userId) : null;
    r.decidedAt    = new Date().toISOString();
    r.rejectReason = approved ? '' : (reason || '');
    if (fbTouched) { fb.status = r.status; fb.rejectReason = r.rejectReason; }
    DB.set('remarks', _cache.remarks);
    if (r.termId && !_demoMode) {
      const { error } = await _sb.from('remarks').update({
        status:        r.status,
        decided_by:    userId ? Number(userId) : null,
        decided_at:    r.decidedAt,
        reject_reason: r.rejectReason || null
      }).eq('student_id', Number(studentId)).eq('term_id', Number(r.termId));
      if (error) {
        r.status       = previous.status;
        r.decidedBy    = previous.decidedBy;
        r.decidedAt    = previous.decidedAt;
        r.rejectReason = previous.rejectReason;
        if (fbTouched) { fb.status = previous.fbStatus; fb.rejectReason = previous.fbReject; }
        DB.set('remarks', _cache.remarks);
        throw new Error(error.message || 'Could not save the remark decision.');
      }
    }
    return r;
  },

  // ── Timetable ─────────────────────────────────────────────
  timetables() { return _cache.timetables; },
  timeSlots()  { return _cache.timeSlots; },

  // ── Progression (promotions, requests, selections, day structure) ──
  promotions()        { return _cache.promotions || []; },
  promotionFor(sid)   { return this.promotions().find(p => p.studentId === String(sid)) || null; },
  pathRequests()      { return _cache.pathRequests || []; },
  subjectSelections() { return _cache.subjectSelections || {}; },
  selectionRules()    { return _cache.selectionRules; },
  approvalRequests()  { return _cache.approvalRequests || []; },
  // ── Grading structures + calculation engine ────────────────
  // Returns the configured components for a given school level from the
  // in-memory cache, falling back to the legacy fixed model so the sheet
  // always has usable columns even before grading_structures is configured.
  gradingComponentsForLevel(schoolLevel) {
    const level = !schoolLevel ? 'JSS' : schoolLevel === 'SS' ? 'SSS' : schoolLevel;
    const struct = _cache.gradingStructuresCache?.[level]
      || _cache.gradingStructuresCache?.['JSS'];
    if (struct?.components?.length) return struct.components;
    // Legacy fixed model
    return [
      { key: 'midterm', label: 'Mid-term', max: 20, target: 'midterm' },
      { key: 'ca',      label: 'Second-half CA', max: 20, target: 'test' },
      { key: 'exam',    label: 'Exam', max: 60, target: 'exam' }
    ];
  },
  // A configured component can now choose where its score is stored. Old
  // configs without `target` are inferred from the key so existing schools
  // keep their current behaviour.
  scoreFieldForComponent(component) {
    if (!component) return null;
    const target = String(component.target || '').toLowerCase();
    if (['midterm', 'test', 'exam'].includes(target)) return target;
    const key = String(component.key || '').toLowerCase();
    const aliases = {
      midterm: 'midterm', mid: 'midterm', ca1: 'midterm',
      ca: 'test', ca2: 'test', test: 'test', secondca: 'test',
      exam: 'exam'
    };
    return aliases[key] || aliases[key.replace(/\d+$/, '')] || null;
  },
  // The max for a stored field is the largest configured component that
  // writes to it. This lets a new CA pushed into Mid-term use that CA's own
  // maximum while the database still stores a single midterm_score column.
  scoreLimitForField(schoolLevel, field) {
    const components = this.gradingComponentsForLevel(schoolLevel);
    const maxima = components
      .filter(c => this.scoreFieldForComponent(c) === field)
      .map(c => Number(c.max))
      .filter(n => Number.isFinite(n) && n > 0);
    if (maxima.length) return Math.max(...maxima);
    return field === 'exam' ? 60 : 20;
  },
  // Optional tests that make up the mid-term (e.g. Test 1 + Test 2). The
  // admin configures them per school level; a school with two tests simply
  // configures two entries. The total is still stored in midterm_score.
  midtermPartsForLevel(schoolLevel) {
    const components = this.gradingComponentsForLevel(schoolLevel);
    const midterm = components.find(c =>
      this.scoreFieldForComponent(c) === 'midterm'
      && Array.isArray(c.parts)
      && c.parts.length
    );
    if (!midterm) return [];
    return midterm.parts
      .map((part, index) => ({
        key: String(part.key || `test${index + 1}`).trim() || `test${index + 1}`,
        label: String(part.label || `Test ${index + 1}`).trim() || `Test ${index + 1}`,
        max: Math.max(0, Number(part.max) || 0)
      }))
      .filter(part => part.max > 0);
  },
  midtermTotalFromParts(parts) {
    if (!parts || typeof parts !== 'object') return null;
    const values = Object.values(parts)
      .map(value => Number(value))
      .filter(value => Number.isFinite(value));
    return values.length ? values.reduce((sum, value) => sum + value, 0) : 0;
  },
  scoreLimitsForLevel(schoolLevel) {
    return {
      midterm: this.scoreLimitForField(schoolLevel, 'midterm'),
      test:    this.scoreLimitForField(schoolLevel, 'test'),
      exam:    this.scoreLimitForField(schoolLevel, 'exam')
    };
  },
  // User-facing labels follow the school's configured grading structure. The
  // formula lists every configured component (so two components sharing a
  // stored field are still shown separately), while the field labels are used
  // for the three score columns every report table renders.
  gradingBreakdownForLevel(schoolLevel) {
    const components = this.gradingComponentsForLevel(schoolLevel);
    const defaults = {
      midterm: { label: 'Mid-term', max: 20 },
      test:    { label: 'Second-half CA', max: 20 },
      exam:    { label: 'Exam', max: 60 }
    };
    const grouped = Object.fromEntries(Object.keys(defaults).map(field =>
      [field, { labels: [], max: 0 }]));
    components.forEach(component => {
      const field = this.scoreFieldForComponent(component) || 'test';
      if (!grouped[field]) return;
      const label = String(component.label || '').trim() || defaults[field].label;
      if (!grouped[field].labels.includes(label)) grouped[field].labels.push(label);
      grouped[field].max = Math.max(grouped[field].max, Number(component.max) || 0);
    });
    const fields = {};
    Object.keys(defaults).forEach(field => {
      fields[field] = grouped[field].labels.length
        ? { label: grouped[field].labels.join(' / '), max: grouped[field].max }
        : { ...defaults[field] };
    });
    const totalMax = components.reduce((sum, c) => sum + (Number(c.max) || 0), 0) || 100;
    const formula = components.map(component => {
      const field = this.scoreFieldForComponent(component) || 'test';
      const label = String(component.label || '').trim() || defaults[field]?.label || 'Component';
      return `${label} (${Number(component.max) || 0})`;
    }).join(' + ');
    const midtermParts = this.midtermPartsForLevel(schoolLevel);
    return { fields, formula, totalMax, totalLabel: 'Total (100)', midtermParts };
  },
  async gradingStructures() {    const { data, error } = await _sb.from('grading_structures')
      .select('id,school_level,components,is_active').order('school_level');
    if (error) throw new Error(error.message);
    return data || [];
  },
  async saveGradingStructure(schoolLevel, components) {
    const school = this.activeSchool();
    if (!school) throw new Error('Select an active school first.');
    const { data, error } = await _sb.from('grading_structures')
      .upsert({ school_id: school.id, school_level: schoolLevel, components, is_active: true },
              { onConflict: 'school_id,school_level' })
      .select('id,school_level,components,is_active').single();
    if (error) throw new Error(error.message);
    // Update the live cache so _computeScore picks up the new rules immediately.
    _cache.gradingStructuresCache[schoolLevel] = data;
    return data;
  },
  async computeFinalScore(componentsMax, scores) {
    const { data, error } = await _sb.rpc('grading_compute',
      { p_components_max: componentsMax, p_scores: scores });
    if (error) throw new Error(error.message);
    return Number(data) || 0;
  },
  // ── Principal approval workflow ────────────────────────────
  async pendingApprovals() {
    const { data, error } = await _sb.from('approval_requests')
      .select('id,action_type,entity_type,entity_id,payload,status,requested_by,created_at')
      .eq('status', 'pending').order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return data || [];
  },
  async decideApproval(requestId, approve, note) {
    const { data, error } = await _sb.rpc('principal_decide_request',
      { p_request_id: Number(requestId), p_approve: !!approve, p_note: note || null });
    if (error) throw new Error(error.message);
    return data;
  },
  async requestPrincipalApproval(actionType, payload = {}, requestedBy = null) {
    const { data, error } = await _sb.from('approval_requests').insert({
      school_id: this.activeSchool()?.id ?? null,
      action_type: actionType, entity_type: 'term', payload,
      status: 'pending', requested_by: requestedBy
    }).select('id').single();
    if (error) throw new Error(error.message);
    return data;
  },
  // ── Admin fee management ─────────────────────────────────────
  async fetchFeeStructures() {
    const { data, error } = await _sb.from('fee_structures')
      .select('id,label,level,class_id,amount,is_termly,is_active')
      .order('label');
    if (error) throw new Error(error.message);
    return data || [];
  },
  async saveFeeStructure({ id, label, level, classId, amount, isTermly }) {
    const school = this.activeSchool();
    if (!school) throw new Error('Select an active school first.');
    const row = {
      school_id: school.id, label: String(label).trim(),
      level: level || null, class_id: classId ? Number(classId) : null,
      amount: Number(amount), is_termly: !!isTermly, is_active: true
    };
    if (id) {
      const { error } = await _sb.from('fee_structures').update(row).eq('id', Number(id));
      if (error) throw new Error(error.message);
    } else {
      const { error } = await _sb.from('fee_structures').insert(row);
      if (error) throw new Error(error.message);
    }
  },
  async deleteFeeStructure(id) {
    const { error } = await _sb.from('fee_structures').delete().eq('id', Number(id));
    if (error) throw new Error(error.message);
  },
  async billClassFees(classId, termId, feeStructureIds) {
    // Insert student_fees rows for every student in the class for the chosen fees.
    // Existing (student, fee, term) rows are skipped so re-running is safe even
    // though student_fees has no unique constraint for an upsert to target.
    const school = this.activeSchool();
    if (!school) throw new Error('Select an active school first.');
    const students = this.students().filter(s => String(s.classId) === String(classId));
    if (!students.length) throw new Error('No active students found in that class.');
    const feeIds = [...new Set(feeStructureIds.map(Number).filter(Number.isFinite))];
    if (!feeIds.length) return 0;
    const structures = await _sb.from('fee_structures').select('id,amount').in('id', feeIds);
    if (structures.error) throw new Error(structures.error.message);
    const amounts = new Map((structures.data || []).map(row => [Number(row.id), row.amount || 0]));
    if (feeIds.some(id => !amounts.has(id))) throw new Error('A selected fee structure could not be found.');
    const existing = await _sb.from('student_fees')
      .select('student_id,fee_structure_id,term_id')
      .in('student_id', students.map(s => Number(s.id)))
      .in('fee_structure_id', feeIds);
    if (existing.error) throw new Error(existing.error.message);
    const key = r => `${r.student_id}|${r.fee_structure_id}|${r.term_id ?? 'null'}`;
    const have = new Set((existing.data || []).map(key));
    const wantTerm = termId ? Number(termId) : null;
    const feeRows = [];
    for (const s of students) {
      for (const fid of feeIds) {
        const row = {
          school_id: school.id, student_id: Number(s.id),
          fee_structure_id: fid, term_id: wantTerm,
          amount_due: amounts.get(fid) || 0, amount_paid: 0, status: 'unpaid'
        };
        if (!have.has(key(row))) feeRows.push(row);
      }
    }
    if (feeRows.length) {
      const { error } = await _sb.from('student_fees').insert(feeRows);
      if (error) throw new Error(error.message);
    }
    return feeRows.length;
  },
  async childFees(studentId) {
    const sid = Number(studentId);
    const [feesRes, plansRes] = await Promise.all([
      _sb.from('student_fees').select('id,fee_structure_id,term_id,amount_due,amount_paid,status,created_at')
        .eq('student_id', sid).order('created_at'),
      _sb.from('fee_structures').select('id,label,level,is_termly,amount')
    ]);
    if (feesRes.error) throw new Error(feesRes.error.message);
    const planById = new Map((plansRes.data || []).map(p => [String(p.id), p]));
    return (feesRes.data || []).map(f => {
      const due = Number(f.amount_due) || 0, paid = Number(f.amount_paid) || 0;
      const plan = planById.get(String(f.fee_structure_id));
      return {
        id: String(f.id), termId: f.term_id ? String(f.term_id) : null,
        label: plan?.label || 'Fee', level: plan?.level || null,
        amountDue: due, amountPaid: paid,
        outstanding: Math.max(0, due - paid), status: f.status
      };
    });
  },
  async childPayments(studentId) {
    const { data, error } = await _sb.from('payment_transactions')
      .select('id,amount,gateway,reference,status,created_at')
      .eq('student_id', Number(studentId)).order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map(p => ({
      id: String(p.id), amount: Number(p.amount) || 0, gateway: p.gateway,
      reference: p.reference, status: p.status, date: (p.created_at || '').slice(0, 10)
    }));
  },
  async feesCheckout({ studentId, feeId = null, gateway = 'paystack', amount = null, callbackUrl = null } = {}) {
    const { data, error } = await _sb.functions.invoke('payment-checkout', {
      body: {
        student_id: Number(studentId),
        fee_id: feeId ? Number(feeId) : null,
        gateway,
        amount: amount == null ? null : Number(amount),
        callback_url: callbackUrl || (typeof location !== 'undefined' ? location.href : '')
      }
    });
    if (error) throw new Error(error.message || 'Could not start payment.');
    return data;
  },
  // ── Fee ledger & manual receipts ────────────────────────────
  async recordManualFeePayment({ studentId, amount, gateway, reference, feeId = null, paidAt = null, note = '' }) {
    const school = this.activeSchool();
    if (!school) throw new Error('Select an active school first.');
    const { data, error } = await _sb.rpc('record_manual_fee_payment', {
      p_school_id: school.id,
      p_student_id: Number(studentId),
      p_amount: Number(amount),
      p_gateway: gateway,
      p_reference: String(reference || '').trim(),
      p_fee_id: feeId ? Number(feeId) : null,
      p_paid_at: paidAt || null,
      p_note: note || null
    });
    if (error) {
      if (/duplicate key|already exists/i.test(error.message)) {
        throw new Error('That receipt number already exists. Use a unique number.');
      }
      throw new Error(error.message);
    }
    return data;
  },
  async voidManualFeePayment({ paymentId, reason = '' }) {
    const school = this.activeSchool();
    if (!school) throw new Error('Select an active school first.');
    const { data, error } = await _sb.rpc('void_manual_fee_payment', {
      p_school_id: school.id,
      p_payment_id: Number(paymentId),
      p_reason: reason ? String(reason).trim().slice(0, 200) : null
    });
    if (error) throw new Error(error.message);
    return data;
  },
  async feeLedger() {
    const school = this.activeSchool();
    if (!school) throw new Error('Select an active school first.');
    const [feesRes, plansRes, paymentsRes] = await Promise.all([
      _sb.from('student_fees')
        .select('id,student_id,fee_structure_id,term_id,amount_due,amount_paid,status,created_at')
        .eq('school_id', school.id).order('created_at'),
      _sb.from('fee_structures')
        .select('id,label,level,amount')
        .eq('school_id', school.id).order('label'),
      _sb.from('payment_transactions')
        .select('id,student_id,amount,gateway,reference,status,created_at,metadata')
        .eq('school_id', school.id).order('created_at', { ascending: false })
    ]);
    for (const res of [feesRes, plansRes, paymentsRes]) {
      if (res.error) throw new Error(res.error.message);
    }
    const planById = new Map((plansRes.data || []).map(p => [String(p.id), p]));
    const fees = (feesRes.data || []).map(f => {
      const due = Number(f.amount_due) || 0, paid = Number(f.amount_paid) || 0;
      return {
        id: String(f.id), studentId: String(f.student_id),
        feeStructureId: String(f.fee_structure_id),
        termId: f.term_id ? String(f.term_id) : null,
        label: planById.get(String(f.fee_structure_id))?.label || 'Fee',
        amountDue: due, amountPaid: paid,
        outstanding: Math.max(0, due - paid),
        status: f.status, createdAt: f.created_at
      };
    });
    const payments = (paymentsRes.data || []).map(p => ({
      id: String(p.id), studentId: p.student_id ? String(p.student_id) : null,
      amount: Number(p.amount) || 0, gateway: p.gateway,
      reference: p.reference, status: p.status, createdAt: p.created_at,
      feeId: p.metadata?.fee_id ? String(p.metadata.fee_id) : null,
      appliedFeeId: p.metadata?.applied_fee_id ? String(p.metadata.applied_fee_id) : null,
      receivedBy: p.metadata?.received_by ? String(p.metadata.received_by) : null,
      note: p.metadata?.note || '',
      source: p.metadata?.source || null,
      voidedAt: p.metadata?.voided_at || null,
      voidReason: p.metadata?.void_reason || ''
    }));
    return { fees, payments, feeStructures: plansRes.data || [] };
  },
  // ── Mobile push device tokens ────────────────────────────────
  async deviceTokens(userId) {
    const { data, error } = await _sb.from('user_device_tokens')
      .select('id,device_token,platform,is_active,created_at,updated_at')
      .eq('user_id', Number(userId)).order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map(d => ({
      id: String(d.id), deviceToken: d.device_token, platform: d.platform,
      isActive: !!d.is_active, createdAt: (d.created_at || '').slice(0, 10)
    }));
  },
  async registerDeviceToken(userId, token, platform) {
    const { data, error } = await _sb.from('user_device_tokens').upsert({
      user_id: Number(userId), device_token: String(token), platform, is_active: true
    }, { onConflict: 'user_id,device_token' }).select('id').single();
    if (error) throw new Error(error.message);
    return data;
  },
  async removeDeviceToken(id) {
    const { error } = await _sb.from('user_device_tokens').delete().eq('id', Number(id));
    if (error) throw new Error(error.message);
    return true;
  },
  // ── Push subscription (Web Push / VAPID) ────────────────────
  async pushSubscriptions(userId) {
    if (!userId || _demoMode) return [];
    const { data, error } = await _sb.from('push_subscriptions')
      .select('id,endpoint,subscription,created_at,updated_at')
      .eq('user_id', Number(userId)).order('updated_at', { ascending: false });
    if (error) throw new Error(error.message);
    return (data || []).map(row => ({
      id: String(row.id),
      endpoint: row.endpoint,
      subscription: row.subscription,
      createdAt: row.created_at || '',
      updatedAt: row.updated_at || row.created_at || ''
    }));
  },
  async savePushSubscription(subscriptionJson, userId = currentUserActiveId()) {
    if (!userId) throw new Error('Sign in again before enabling alerts.');
    const { data, error } = await _sb.from('push_subscriptions').upsert({
      user_id: Number(userId),
      endpoint: subscriptionJson.endpoint,
      subscription: subscriptionJson,
      updated_at: new Date().toISOString()
    }, { onConflict: 'endpoint' }).select('id').maybeSingle();
    if (error) return null;
    return data;
  },
  // ── In-app notifications (birthday digest, etc.) ────────────
  async unreadSchoolNotifications(userId) {
    if (!userId || _demoMode) return [];
    const { data, error } = await _sb.from('school_notifications')
      .select('id,kind,title,body,created_at')
      .or(`user_id.eq.${Number(userId)},user_id.is.null`)
      .is('read_at', null)
      .order('created_at', { ascending: false })
      .limit(20);
    if (error) return [];
    return (data || []).map(n => ({
      id: 'sn:' + n.id, title: n.title || 'Notification',
      detail: n.body || '', page: ''
    }));
  },
  async markSchoolNotificationsRead(notificationIds, userId = currentUserActiveId()) {
    const ids = [...new Set((notificationIds || []).map(id => String(id).replace(/^sn:/, '')).filter(id => /^\d+$/.test(id)))];
    if (!ids.length || !userId || _demoMode) return;
    // School-wide notices are hidden locally but left untouched in the
    // database: only the account's own rows are safe for them to update.
    const { error } = await _sb.from('school_notifications')
      .update({ read_at: new Date().toISOString() })
      .in('id', ids)
      .eq('user_id', Number(userId));
    if (error) console.warn('[HMA] notification read state not saved:', error.message);
  },
  transfers()         { return _cache.transfers || []; },
  scoreUploads()      { return _cache.scoreUploads || []; },
  weeklyTopics()      { return _cache.weeklyTopics || []; },
  promotionOverrides() { return _cache.promotionOverrides || []; },
  artifacts()          { return _cache.artifacts || []; },
  commendations()      { return _cache.commendations || []; },
  parentEngagements()  { return _cache.parentEngagements || []; },
  teacherRecognitions(){ return _cache.teacherRecognitions || []; },
  ttSettings()        { return _cache.ttSettings || null; },
  published(term)     { return !!(_cache.published || {})[term || this.currentTerm()]; },

  // The school day. Admin-editable via the single-row timetable_settings.
  // Changing it invalidates any saved timetable, so callers must warn first.
  async saveTimetableSettings(s, userId) {
    const cfg = {
      periods: Number(s.periods)  || 7,
      start:   (s.start || '08:00').slice(0, 5),
      minutes: Number(s.minutes)  || 45,
      breaks:  Array.isArray(s.breaks) ? s.breaks : []
    };
    _cache.ttSettings = cfg;
    try {
      await _sb.from('timetable_settings').upsert({
        id: 1,
        periods_per_day: cfg.periods,
        start_time:      cfg.start,
        period_minutes:  cfg.minutes,
        breaks:          cfg.breaks,
        updated_by:      userId ? Number(userId) : null
      }, { onConflict: 'id' });

      // Mirror the breaks into time_slots as is_break rows so reports can
      // reference them and the school day survives a regenerate. Period rows
      // are repopulated whenever a timetable is generated and saved.
      const fmt = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      const brkRows = [];
      [1, 2, 3, 4, 5].forEach(day => {
        let cursor = _mins(cfg.start);
        for (let p = 1; p <= cfg.periods; p++) {
          cursor += cfg.minutes;
          cfg.breaks.forEach(b => {
            if (Number(b.after) !== p) return;
            const len = Number(b.minutes) || 15;
            brkRows.push({
              day_of_week: day,
              start_time:  fmt(cursor),
              end_time:    fmt(cursor + len),
              is_break:    true,
              label:       b.label || 'Break'
            });
            cursor += len;
          });
        }
      });
      await _sb.from('time_slots').upsert(brkRows, { onConflict: 'day_of_week,start_time,is_break' });
    } catch (err) {
      console.warn('[HMA] day structure not saved:', err?.message || err);
    }
  },

  // Replace the timetable for a term with the generated schedules
  async saveTimetable(schedules, term) {
    const t      = term || this.currentTerm();
    const termId = _termIdFromNum(t);
    if (!termId) { console.warn('[HMA] no term id — timetable not saved'); return 0; }
    if (!schedules.length) return 0;

    // 1. make sure the time slots exist for every school day. The generated
    // day already carries the real start/end of each period (breaks included),
    // so expand that shape across the week rather than rebuilding a uniform
    // grid — rebuilding would drop periods that follow a break.
    const sample   = schedules[0].days[0].periods;
    const daySlots = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']
      .flatMap(day => sample.map(slot => ({ ...slot, day })));
    const slotIds   = await this._ensureTimeSlots(daySlots);

    // 2. clear the old rows for this term. A denied DELETE is filtered to zero
    // rows without an error, so ask for the deleted ids back. If the cache knew
    // about rows for this term but nothing was deleted, the DELETE policy is
    // missing; writing now would only duplicate the old timetable.
    const { data: removed, error: deleteError } = await _sb
      .from('timetables').delete().eq('term_id', termId).select('id');
    if (deleteError) throw deleteError;
    const hadCachedRows = (_cache.timetables || [])
      .some(row => String(row.term) === String(t));
    if (hadCachedRows && !(removed || []).length) {
      throw new Error('The timetable could not be cleared before saving (permission denied). Nothing was written.');
    }
    // The old rows are gone in the database; drop them from the cache now so a
    // later insert failure cannot leave the UI showing a timetable that no
    // longer exists.
    _cache.timetables = (_cache.timetables || [])
      .filter(row => String(row.term) !== String(t));

    // 3. write the new rows
    const rows = [];
    schedules.forEach(schedule => {
      schedule.days.forEach(day => {
        day.periods.forEach(period => {
          const slotId = slotIds[`${day.day}|${period.start}|${period.end}`];
          if (!slotId) return;
          // A free period is the absence of a lesson, so there is nothing to
          // store. Writing it as subject_id 0 would break the foreign key and
          // fail the whole save.
          if (period.free || !period.subjectId) return;
          rows.push({
            term_id: termId, class_id: Number(schedule.classId),
            subject_id: Number(period.subjectId),
            teacher_id: period.teacherId ? Number(period.teacherId) : null,
            time_slot_id: Number(slotId)
          });
        });
      });
    });
    if (rows.length) {
      const { data, error } = await _sb.from('timetables').insert(rows).select();
      if (error) throw error;
      _cache.timetables = data.map(row => ({
        id: String(row.id), classId: String(row.class_id), subjectId: String(row.subject_id),
        teacherId: row.teacher_id ? String(row.teacher_id) : null,
        timeSlotId: String(row.time_slot_id), term: t
      }));
    }
    return rows.length;
  },

  async _ensureTimeSlots(slots) {
    const map = {};
    _cache.timeSlots.forEach(s => { map[`${s.day}|${_hm(s.start)}|${_hm(s.end)}`] = s.id; });
    // Snapshot only the numbered periods: breaks already live in time_slots
    // as is_break rows written by saveTimetableSettings.
    const missing = slots
      .filter(s => !s.isBreak)
      .filter(s => !map[`${s.day}|${s.start}|${s.end}`]);
    if (missing.length) {
      const schoolId = _activeSchoolId || Data.activeSchool?.()?.id || null;
      const { data, error } = await _sb.from('time_slots').insert(
        missing.map(s => ({
          day_of_week: s.day, start_time: s.start, end_time: s.end,
          ...(schoolId ? { school_id: schoolId } : {})
        }))
      ).select();
      if (error) console.warn('[HMA] time slots not saved:', error.message || error);
      if (!error && data) {
        data.forEach(row => {
          const key = `${row.day_of_week}|${_hm(row.start_time)}|${_hm(row.end_time)}`;
          map[key] = row.id;
          _cache.timeSlots.push({ id: row.id, day: row.day_of_week, start: _hm(row.start_time), end: _hm(row.end_time) });
        });
      }
    }
    return map;
  },

  // ── Learning management — lessons, quizzes, discussions ─────
  lmsLessons()     { return _cache.lmsLessons || []; },
  lmsQuizzes()     { return _cache.lmsQuizzes || []; },
  lmsQuestions()   { return _cache.lmsQuestions || []; },
  lmsAttempts()    { return _cache.lmsAttempts || []; },
  lmsDiscussions() { return _cache.lmsDiscussions || []; },
  lmsPosts()       { return _cache.lmsPosts || []; },

  lessonsFor(classId, subjectId) {
    return this.lmsLessons().filter(l =>
      (!classId || l.classId === String(classId)) &&
      (!subjectId || l.subjectId === String(subjectId))
    ).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  },
  quizzesFor(classId, subjectId) {
    return this.lmsQuizzes().filter(q =>
      (!classId || q.classId === String(classId)) &&
      (!subjectId || q.subjectId === String(subjectId))
    );
  },
  questionsForQuiz(quizId) {
    return this.lmsQuestions().filter(q => q.quizId === String(quizId))
      .sort((a, b) => (a.position || 0) - (b.position || 0));
  },
  attemptFor(quizId, studentId) {
    return this.lmsAttempts().find(a => a.quizId === String(quizId)
      && a.studentId === String(studentId)) || null;
  },
  discussionsFor(classId, subjectId) {
    return this.lmsDiscussions().filter(d =>
      (!classId || d.classId === String(classId)) &&
      (!subjectId || d.subjectId === String(subjectId))
    ).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  },
  postsFor(discussionId) {
    return this.lmsPosts().filter(p => p.discussionId === String(discussionId))
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  },
  // Nested posts — each node gains a `replies` array, deepest last. An
  // orphaned reply (parent removed) is promoted to the top level so it is
  // never silently dropped.
  threadFor(discussionId) {
    const posts = this.postsFor(discussionId);
    const byId  = new Map(posts.map(p => [p.id, { ...p, replies: [] }]));
    const roots = [];
    byId.forEach(node => {
      const parent = node.parentId ? byId.get(node.parentId) : null;
      if (parent) parent.replies.push(node);
      else roots.push(node);
    });
    return roots;
  },

  async addLesson({ subjectId, classId, title, content }, userId) {
    const sessionId = Data.session()._id;
    const local = () => ({
      id: uid('les_'), sessionId: sessionId ? String(sessionId) : null,
      subjectId: String(subjectId), classId: String(classId),
      teacherId: userId ? String(userId) : null, title, content,
      createdAt: new Date().toISOString()
    });
    let record;
    if (_demoMode) {
      record = local();
    } else {
      const { data, error } = await _sb.from('lms_lessons').insert({
        session_id: sessionId ? Number(sessionId) : null,
        term_id:    _termIdFromNum(Data.currentTerm()),
        subject_id: Number(subjectId), class_id: Number(classId),
        teacher_id: userId ? Number(userId) : null, title, content
      }).select().single();
      if (error) throw new Error(error.message || 'Could not save this lesson.');
      record = { ...local(), id: String(data.id), createdAt: data.created_at };
    }
    _cache.lmsLessons = [record, ...(_cache.lmsLessons || [])];
    DB.set('lmsLessons', _cache.lmsLessons);
    return record;
  },
  async deleteLesson(id, userId) {
    if (!_demoMode) {
      const { error } = await _sb.from('lms_lessons').delete().eq('id', Number(id));
      if (error) throw new Error(error.message || 'Could not delete this lesson.');
    }
    _cache.lmsLessons = (_cache.lmsLessons || []).filter(l => l.id !== String(id));
    DB.set('lmsLessons', _cache.lmsLessons);
  },
  async createQuiz({ subjectId, classId, title, description }, userId) {
    const sessionId = Data.session()._id;
    const local = () => ({
      id: uid('qz_'), sessionId: sessionId ? String(sessionId) : null,
      subjectId: String(subjectId), classId: String(classId),
      teacherId: userId ? String(userId) : null, title, description: description || '',
      isPublished: false, createdAt: new Date().toISOString()
    });
    let record;
    if (_demoMode) {
      record = local();
    } else {
      const { data, error } = await _sb.from('lms_quizzes').insert({
        session_id: sessionId ? Number(sessionId) : null,
        term_id:    _termIdFromNum(Data.currentTerm()),
        subject_id: Number(subjectId), class_id: Number(classId),
        teacher_id: userId ? Number(userId) : null, title, description: description || '',
        is_published: false
      }).select().single();
      if (error) throw new Error(error.message || 'Could not save this quiz.');
      record = { ...local(), id: String(data.id), createdAt: data.created_at };
    }
    _cache.lmsQuizzes = [record, ...(_cache.lmsQuizzes || [])];
    DB.set('lmsQuizzes', _cache.lmsQuizzes);
    return record;
  },
  async saveQuizQuestions(quizId, questions) {
    const clean = questions
      .filter(q => q.questionText && String(q.questionText).trim())
      .map(q => {
        const questionType = q.questionType === 'tf' ? 'tf' : 'mc';
        const options = {
          A: questionType === 'tf' ? 'True' : (q.options?.A || ''),
          B: questionType === 'tf' ? 'False' : (q.options?.B || ''),
          C: questionType === 'tf' ? '' : (q.options?.C || ''),
          D: questionType === 'tf' ? '' : (q.options?.D || '')
        };
        // Teachers enter either a letter (A–D) or the option text. Students
        // submit the option text, so store the text the taker will send.
        const answer = String(q.correctAnswer || '').trim();
        const letter = /^([abcd])$/i.exec(answer)?.[1]?.toUpperCase();
        return {
          id: String(q.id || uid('qq_')), quizId: String(quizId),
          questionText: String(q.questionText).trim(),
          questionType,
          options,
          correctAnswer: (questionType === 'mc' && letter && options[letter]) ? options[letter] : answer,
          points: Number(q.points) || 1
        };
      });
    const seen = new Set();
    for (const q of clean) {
      const key = q.questionText.toLowerCase();
      if (seen.has(key)) throw new Error('Duplicate question text. Remove or reword the repeated question.');
      seen.add(key);
    }
    if (!_demoMode) {
      const { error: deleteError } = await _sb.from('lms_questions').delete().eq('quiz_id', Number(quizId));
      if (deleteError) throw new Error(deleteError.message || 'Could not replace the quiz questions.');
      if (clean.length) {
        const { data, error } = await _sb.from('lms_questions').insert(clean.map((q, i) => ({
          quiz_id: Number(quizId), question_text: q.questionText,
          question_type: q.questionType,
          option_a: q.options.A || null, option_b: q.options.B || null,
          option_c: q.options.C || null, option_d: q.options.D || null,
          correct_answer: q.correctAnswer, points: q.points, position: i
        }))).select();
        if (error) throw new Error(error.message || 'Could not save the quiz questions.');
        clean.forEach((q, i) => { if (data?.[i]?.id) q.id = String(data[i].id); });
      }
    }
    _cache.lmsQuestions = [
      ...(_cache.lmsQuestions || []).filter(q => q.quizId !== String(quizId)),
      ...clean
    ];
    DB.set('lmsQuestions', _cache.lmsQuestions);
    return clean;
  },
  async setQuizPublished(quizId, isPublished) {
    const quiz = this.lmsQuizzes().find(q => q.id === String(quizId));
    if (!quiz) return;
    if (!_demoMode) {
      const { error } = await _sb.from('lms_quizzes').update({ is_published: !!isPublished }).eq('id', Number(quizId));
      if (error) throw new Error(error.message || 'Could not update this quiz.');
    }
    quiz.isPublished = !!isPublished;
    DB.set('lmsQuizzes', _cache.lmsQuizzes);
  },
  async deleteQuiz(quizId) {
    if (!_demoMode) {
      const { error } = await _sb.from('lms_quizzes').delete().eq('id', Number(quizId));
      if (error) throw new Error(error.message || 'Could not delete this quiz.');
    }
    _cache.lmsQuizzes   = (_cache.lmsQuizzes || []).filter(q => q.id !== String(quizId));
    _cache.lmsQuestions = (_cache.lmsQuestions || []).filter(q => q.quizId !== String(quizId));
    _cache.lmsAttempts  = (_cache.lmsAttempts || []).filter(a => a.quizId !== String(quizId));
    DB.set('lmsQuizzes', _cache.lmsQuizzes);
    DB.set('lmsQuestions', _cache.lmsQuestions);
    DB.set('lmsAttempts', _cache.lmsAttempts);
  },
  async submitQuizAttempt(quizId, studentId, answers) {
    const map = answers || {};
    if (_demoMode) {
      const questions = this.questionsForQuiz(quizId);
      if (!questions.length) return null;
      let score = 0, total = 0;
      questions.forEach(question => {
        const points = Number(question.points) || 1;
        total += points;
        const got = String(map[question.id] ?? '').trim().toLowerCase();
        const expected = String(question.correctAnswer ?? '').trim();
        const letter = /^([abcd])$/i.exec(expected)?.[1]?.toUpperCase();
        const accepted = [expected, letter ? question.options?.[letter] : '']
          .filter(Boolean).map(value => String(value).trim().toLowerCase());
        if (accepted.includes(got)) score += points;
      });
      const record = {
        id: uid('att_'), quizId: String(quizId), studentId: String(studentId),
        score, total, answers: map, submittedAt: new Date().toISOString()
      };
      _cache.lmsAttempts = [...(_cache.lmsAttempts || []).filter(a => !(a.quizId === record.quizId && a.studentId === record.studentId)), record];
      DB.set('lmsAttempts', _cache.lmsAttempts);
      return { score, total };
    }
    const { data, error } = await _sb.rpc('submit_lms_quiz', { p_quiz_id: Number(quizId), p_answers: map });
    if (error) throw new Error(error.message || 'Quiz submission failed.');
    const result = Array.isArray(data) ? data[0] : data;
    if (!result) return null;
    const record = { id: uid('att_'), quizId: String(quizId), studentId: String(studentId), score: Number(result.score), total: Number(result.total), answers: map, submittedAt: result.submitted_at };
    _cache.lmsAttempts = [...(_cache.lmsAttempts || []).filter(a => !(a.quizId === record.quizId && a.studentId === record.studentId)), record];
    DB.set('lmsAttempts', _cache.lmsAttempts);
    return { score: record.score, total: record.total };
  },
  async openDiscussion({ subjectId, classId, title, body }, userId) {
    const sessionId = Data.session()._id;
    const local = () => ({
      id: uid('thr_'), sessionId: sessionId ? String(sessionId) : null,
      subjectId: String(subjectId), classId: String(classId),
      teacherId: userId ? String(userId) : null, title, body: body || '',
      createdAt: new Date().toISOString()
    });
    let record;
    if (_demoMode) {
      record = local();
    } else {
      const { data, error } = await _sb.from('lms_discussions').insert({
        session_id: sessionId ? Number(sessionId) : null,
        term_id:    _termIdFromNum(Data.currentTerm()),
        subject_id: Number(subjectId), class_id: Number(classId),
        teacher_id: userId ? Number(userId) : null, title, body: body || ''
      }).select().single();
      if (error) throw new Error(error.message || 'Could not open this discussion.');
      record = { ...local(), id: String(data.id), createdAt: data.created_at };
    }
    _cache.lmsDiscussions = [record, ...(_cache.lmsDiscussions || [])];
    DB.set('lmsDiscussions', _cache.lmsDiscussions);
    return record;
  },
  async deleteDiscussion(id, userId) {
    if (!_demoMode) {
      const { error } = await _sb.from('lms_discussions').delete().eq('id', Number(id));
      if (error) throw new Error(error.message || 'Could not delete this discussion.');
    }
    _cache.lmsDiscussions = (_cache.lmsDiscussions || []).filter(d => d.id !== String(id));
    _cache.lmsPosts       = (_cache.lmsPosts || []).filter(p => p.discussionId !== String(id));
    DB.set('lmsDiscussions', _cache.lmsDiscussions);
    DB.set('lmsPosts', _cache.lmsPosts);
  },
  async addDiscussionPost(discussionId, userId, body, parentId = null) {
    const local = () => ({
      id: uid('pst_'), discussionId: String(discussionId),
      userId: userId ? String(userId) : null, body,
      parentId: parentId ? String(parentId) : null, createdAt: new Date().toISOString()
    });
    let record;
    if (_demoMode) {
      record = local();
    } else {
      const { data, error } = await _sb.from('lms_posts').insert({
        discussion_id: Number(discussionId), user_id: userId ? Number(userId) : null, body,
        parent_id: parentId ? Number(parentId) : null
      }).select().single();
      if (error) throw new Error(error.message || 'Could not post this reply.');
      record = { ...local(), id: String(data.id), createdAt: data.created_at };
    }
    _cache.lmsPosts = [...(_cache.lmsPosts || []), record];
    DB.set('lmsPosts', _cache.lmsPosts);
    return record;
  },

  async startDemoMode(email) {
    _lazyState = null;
    const cleanEmail = String(email || '').trim().toLowerCase();
    try { await _sb.auth.signOut(); } catch {}
    if (typeof window !== 'undefined' && window._hmaRealtime) {
      try { await _sb.removeChannel(window._hmaRealtime); } catch {}
      window._hmaRealtime = null;
    }
    _demoMode = true;
    _usingSeedFallback = true;
    _cache.failed = [];
    _loadDemoSchool();
    const user = this.userByEmail(cleanEmail);
    if (!user) {
      _demoMode = false;
      _usingSeedFallback = false;
      return null;
    }
    localStorage.setItem(DEMO_SESSION_KEY, cleanEmail);
    return user;
  },
  isDemoMode() { return _demoMode; },
  clearDemoSession() {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(DEMO_SESSION_KEY);
    _demoMode = false;
    _usingSeedFallback = false;
  },
  async requestPasswordReset(email) {
    const redirectTo = new URL('/?auth=password-recovery', window.location.origin).toString();
    const { error } = await _sb.auth.resetPasswordForEmail(String(email || '').trim().toLowerCase(), { redirectTo });
    return { error: error?.message || null };
  },
  async updateOwnPassword(password) {
    const { error } = await _sb.auth.updateUser({ password });
    return { error: error?.message || null };
  },
  onAuthStateChange(callback) {
    return _sb.auth.onAuthStateChange(callback);
  },
  async signIn({ email, password }) {
    _demoMode = false;
    localStorage.removeItem(DEMO_SESSION_KEY);
    const { data, error } = await _sb.auth.signInWithPassword({ email, password });
    if (error || !data?.session) return { session: null, error: error?.message || 'Sign-in failed.' };

    const loaded = await loadFromSupabase();
    if (loaded?.ready && loaded.platformOwner && this.platformUser(data.user)) {
      return { session: data.session, error: null, platformOwner: true };
    }
    const user = this.userForAuthUser(data.user || { email });
    if (!loaded?.ready || !user) {
      await _sb.auth.signOut();
      return {
        session: null,
        error: 'Your school profile or required school data could not be loaded. Please contact the school administrator.'
      };
    }
    return { session: data.session, error: null };
  },
  async signOut() {
    _lazyState = null;
    if (_demoMode || localStorage.getItem(DEMO_SESSION_KEY)) {
      _demoMode = false;
      _usingSeedFallback = false;
      localStorage.removeItem(DEMO_SESSION_KEY);
      return;
    }
    await _sb.auth.signOut();
    _cache.platformAccount = null;
    _cache.platformSchools = [];
  },
  async getSession() {
    try {
      const { data } = await _sb.auth.getSession();
      if (data?.session) {
        this.clearDemoSession();
        return data.session;
      }
    } catch {}
    const demoEmail = localStorage.getItem(DEMO_SESSION_KEY);
    if (demoEmail) {
      if (!_demoMode) {
        _demoMode = true;
        _usingSeedFallback = true;
        _loadDemoSchool();
      }
      return { user: { email: demoEmail }, localDemo: true };
    }
    return null;
  }
};

// 'HH:MM:SS' → 'HH:MM'
function _hm(t) { return String(t || '').slice(0, 5); }
function _mins(t) {
  const [h, m] = _hm(t).split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

// ── Role name mapping ────────────────────────────────────────
const STAFF_ROLES = ['Class Teacher', 'Subject Teacher', 'HOD'];

function _mapRole(dbRole, staffRole) {
  if (dbRole === 'teacher') return staffRole || 'Subject Teacher';
  return { admin: 'Administrator', teacher: 'Subject Teacher', student: 'Student', parent: 'Parent', security_guard: 'Security Guard', hostel_staff: 'Hostel Supervisor', custom_staff: 'Custom staff' }[dbRole] || dbRole;
}
function _unmapRole(appRole) {
  return {
    'Administrator': 'admin', 'Class Teacher': 'teacher', 'Subject Teacher': 'teacher',
    'HOD': 'teacher', 'Student': 'student', 'Parent': 'parent',
    'Security Guard': 'security_guard', 'Hostel Supervisor': 'hostel_staff', 'Custom staff': 'custom_staff'
  }[appRole] || 'teacher';
}

// ============================================================
//  ACADEMIC LOGIC
// ============================================================
// ── Grading engine ────────────────────────────────────────────
// Reads the active grading_structures for the student's school level and
// applies the configured rule:
//   totalMax == 100 → direct sum of scores
//   totalMax >  100 → average over active component count
// Falls back to the legacy midterm+CA+exam model when no structure is loaded.
function _computeScore(entry, schoolLevel) {
  if (!entry) return null;
  const level  = !schoolLevel ? 'JSS' : schoolLevel === 'SS' ? 'SSS' : schoolLevel;
  const struct = _cache.gradingStructuresCache?.[level]
    || _cache.gradingStructuresCache?.['JSS'];
  if (!struct?.components?.length) {
    // Legacy fixed model: midterm(20) + CA(20) + exam(60)
    if (!Number.isFinite(Number(entry.test)) || !Number.isFinite(Number(entry.exam))) return null;
    return (entry.midterm == null ? Number(entry.test) : Number(entry.midterm) + Number(entry.test))
      + Number(entry.exam);
  }
  const components = struct.components;
  const totalMax = components.reduce((s, c) => s + (Number(c.max) || 0), 0);
  if (totalMax === 0) return null;

  // Every configured component is included, including Mid-term. A component
  // that was pointed at Mid-term via "Store score in" therefore participates
  // in the >100 average rule just like a second CA component does.
  const scores = components.map(c => {
    const field = Data.scoreFieldForComponent(c);
    let raw = field ? entry[field] : null;
    // Older or imported rows may have the test breakdown without the summed
    // midterm_score; fall back to the sum so the result is never lost.
    if (field === 'midterm' && (raw == null || raw === '') && entry.parts) {
      raw = Data.midtermTotalFromParts(entry.parts);
    }
    if (raw == null || raw === '') return null;
    return Number.isFinite(Number(raw)) ? Number(raw) : null;
  });
  if (scores.some(s => s === null)) return null;
  const sum = scores.reduce((a, b) => a + b, 0);
  return totalMax === 100 ? sum
    : totalMax > 100 ? Math.round((sum / components.length) * 10) / 10
    : Math.round((sum * 100 / totalMax) * 10) / 10;
}

const Academic = {
  MAX_MIDTERM: 20,
  MAX_CA:   20,   // second-half continuous assessment
  MAX_EXAM: 60,   // examination
  PASS_MARK: 50,  // promotion threshold — a mark must be AT LEAST this to pass

  subjectScore(studentId, subjectId, term) {
    const entry = Data.studentScores(studentId)[String(subjectId)]?.[term];
    const student = Data.student(studentId);
    const level = student ? Data.cls(student.classId)?.level : null;
    return _computeScore(entry, level);
  },

  // Subjects a student sits — filtered by the level and stream of their class
  classSubjects(classId) { return Data.subjectsForClass(classId); },

  termScores(studentId, term) {
    const student = Data.student(studentId);
    const subs    = student ? this.classSubjects(student.classId) : Data.subjects();
    const sc      = Data.studentScores(studentId);
    const level   = student ? Data.cls(student.classId)?.level : null;
    return subs.map(sub => {
      const entry = sc[sub.id]?.[term];
      const score = _computeScore(entry, level);
      return {
        subjectId: sub.id,
        name:      sub.name,
        code:      sub.code,
        color:     sub.color,
        type:      sub.type,
        group:     sub.group,
        midterm:   entry ? entry.midterm : null,
        ca:        entry ? entry.test : null,
        exam:      entry ? entry.exam : null,
        parts:     entry ? entry.parts || null : null,
        score
      };
    });
  },

  termAverage(studentId, term) {
    const scores = this.termScores(studentId, term).map(s => s.score).filter(s => s !== null);
    if (!scores.length) return 0;
    return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  },

  // Promotion rule (live badge, shown per-term in dashboards):
  //   overall score per subject = avg of all terms that have data
  //   session average = sum of subject overalls / number of subjects ≥ 50%
  //   English overall ≥ 50 AND Maths overall ≥ 50
  promotionCheck(studentId, term) {
    const student = Data.student(studentId);
    const subs    = student ? this.classSubjects(student.classId) : Data.subjects();
    const sc      = Data.studentScores(studentId);
    const level   = student ? Data.cls(student.classId)?.level : null;

    // Build per-subject session overall (avg across all terms with data, up to the given term)
    const termsToCheck = [1, 2, 3].filter(t => t <= term);
    const subjectOveralls = subs.map(sub => {
      const vals = termsToCheck
        .map(t => { const e = sc[sub.id]?.[t]; return _computeScore(e, level); })
        .filter(v => v !== null);
      return { sub, overall: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null };
    });

    const validOveralls = subjectOveralls.filter(s => s.overall !== null);
    const avg = validOveralls.length
      ? Math.round(validOveralls.reduce((a, b) => a + b.overall, 0) / validOveralls.length)
      : 0;

    const findSubject = needle => subjectOveralls.find(s => s.sub.name.toLowerCase().includes(needle));
    const enEntry = findSubject('english');
    const maEntry = findSubject('math');
    const enScore = enEntry?.overall ?? null;
    const maScore = maEntry?.overall ?? null;
    // Missing score = no data yet; don't penalise
    const enPass  = enScore === null || enScore >= this.PASS_MARK;
    const maPass  = maScore === null || maScore >= this.PASS_MARK;

    return {
      avg,
      english:  enScore !== null ? Math.round(enScore) : 0,
      maths:    maScore !== null ? Math.round(maScore) : 0,
      enPass,
      maPass,
      avgPass:  avg >= this.PASS_MARK,
      pass:     enPass && maPass && avg >= this.PASS_MARK
    };
  },

  canPromote(studentId, term) { return this.promotionCheck(studentId, term).pass; },

  promotionStatus(studentId, term) {
    const check = this.promotionCheck(studentId, term);
    if (check.pass) return 'Promoted';
    // Review: avg is close but English or Maths is borderline
    if (check.avg >= 45) return 'Review';
    return 'Repeat';
  },

  attendancePct(studentId, term) {
    const weeks = Data.studentAttendance(studentId, term);
    const daily = Data.dailyAttendance(term);
    const dates = Data.dailyAttendanceDates(term);
    let total = 0, present = 0;
    for (const [week, weeklyPresent] of Object.entries(weeks)) {
      const sid = String(studentId);
      const statuses = daily[week]?.[sid] || [];
      const stamps = dates[week]?.[sid] || [];
      const hasDatedMarks = stamps.some(Boolean);
      if (!hasDatedMarks) {
        total += 5;
        present += Number(weeklyPresent) || 0;
        continue;
      }
      statuses.forEach((status, index) => {
        if (!stamps[index] || !['present', 'late', 'absent'].includes(status)) return;
        total++;
        if (status === 'present' || status === 'late') present++;
      });
    }
    return total ? Math.round((present / total) * 100) + '%' : '0%';
  },

  // Monthly attendance — the term's recorded weeks grouped into 4-week
  // blocks (HMA's register works in weekly blocks). When the term has
  // real dates each block is labelled with the calendar span it covers,
  // otherwise Month 1, Month 2, ….
  monthlyAttendance(studentId, term) {
    const weeks = Data.studentAttendance(studentId, term) || {};
    const entries = Object.entries(weeks)
      .map(([w, d]) => ({ week: parseInt(String(w).replace('W', ''), 10) || 0, present: Number(d) || 0 }))
      .filter(e => e.week > 0)
      .sort((a, b) => a.week - b.week);
    if (!entries.length) return [];

    const termRow = (Data.session()?.terms || []).find(t => t.term === Number(term));
    const start   = termRow?.start ? new Date(termRow.start) : null;

    const blocks = new Map();
    entries.forEach(e => {
      const idx = Math.floor((e.week - 1) / 4);          // 0-based month block
      const b   = blocks.get(idx) || { index: idx, weeks: [], present: 0, possible: 0, from: null, to: null };
      const exempted = (Data.dailyAttendance(term)[`W${e.week}`]?.[String(studentId)] || [])
        .filter(status => status === 'exempted').length;
      b.weeks.push(e.week);
      b.present  += e.present;
      b.possible += 5 - exempted;
      const wkStart = start ? new Date(start.getTime() + (e.week - 1) * 7 * 86400000) : null;
      const wkEnd   = wkStart ? new Date(wkStart.getTime() + 4 * 86400000) : null;
      if (wkStart && (!b.from || wkStart < b.from)) b.from = wkStart;
      if (wkEnd   && (!b.to   || wkEnd   > b.to))   b.to   = wkEnd;
      blocks.set(idx, b);
    });

    return [...blocks.values()].sort((a, b) => a.index - b.index).map(b => ({
      label:    b.from
        ? `${b.from.toLocaleString('en', { month: 'short' })} ${b.from.getDate()} – ${b.to.toLocaleString('en', { month: 'short' })} ${b.to.getDate()}`
        : `Month ${b.index + 1}`,
      weeks:    b.weeks,
      first:    Math.min(...b.weeks),
      last:     Math.max(...b.weeks),
      present:  b.present,
      possible: b.possible,
      pct:      b.possible ? Math.round(b.present / b.possible * 100) : 0
    }));
  },

  monthRating(pct) {
    pct = Number(pct) || 0;
    return pct >= 90 ? 'Excellent' : pct >= 75 ? 'Good' : pct >= 60 ? 'Fair' : 'At risk';
  },

  subjectAnalytics(classId, subjectId, term) {
    const students = Data.studentsByClass(classId);
    const scores   = students
      .map(s => this.subjectScore(s.id, subjectId, term))
      .filter(s => s !== null);
    if (!scores.length) return { max: 0, min: 0, avg: 0, stddev: 0, count: 0 };
    const avg      = scores.reduce((a, b) => a + b, 0) / scores.length;
    const variance = scores.reduce((a, b) => a + Math.pow(b - avg, 2), 0) / scores.length;
    return {
      max:    Math.max(...scores),
      min:    Math.min(...scores),
      avg:    Math.round(avg),
      stddev: Math.round(Math.sqrt(variance) * 10) / 10,
      count:  scores.length
    };
  },

  classAverage(classId, term) {
    const avgs = Data.studentsByClass(classId)
      .map(s => this.termAverage(s.id, term)).filter(a => a > 0);
    if (!avgs.length) return 0;
    return Math.round(avgs.reduce((a, b) => a + b, 0) / avgs.length);
  },

  // Whole-class report: every student against every subject of the class
  classReport(classId, term) {
    const subjects = this.classSubjects(classId);
    const students = Data.studentsByClass(classId);
    return {
      classId,
      term,
      subjects,
      students: students.map(s => {
        const scores = this.termScores(s.id, term);
        const byId   = Object.fromEntries(scores.map(r => [r.subjectId, r]));
        return {
          student:   s,
          rows:      subjects.map(sub => byId[sub.id] || {
            subjectId: sub.id, name: sub.name, code: sub.code, color: sub.color,
            midterm: null, ca: null, exam: null, score: null
          }),
          average:   this.termAverage(s.id, term),
          status:    this.promotionStatus(s.id, term),
          attendance: this.attendancePct(s.id, term),
          remark:    Data.approvedRemark(s.id, term)
        };
      })
    };
  }
};

// ============================================================
//  PROGRESSION
//  Promotion, the Grade 9 checkpoint pool, subject registration,
//  approvals, positions and the school day. Pure decision logic in
//  here; the admin/student views in app.js orchestrate and present.
// ============================================================
const Progression = {

  RULES: {
    threshold: 50,   // a mark must be AT LEAST this to pass
    core: ['English Studies', 'Mathematics'],
    // 9 is a national-exam checkpoint year (two terms, no path choice
    // until next session); 12 leaves the school without a decision
    yearPolicy: { 7: 'gated', 8: 'gated', 9: 'checkpoint', 10: 'gated', 11: 'gated', 12: 'exit' }
  },

  yearOf(studentId) {
    const st = Data.student(studentId);
    if (!st) return null;
    return Data.cls(st.classId)?.year ?? null;
  },
  policy(year)  { return this.RULES.yearPolicy[Number(year)] || 'gated'; },
  isCheckpoint(year) { return this.policy(year) === 'checkpoint'; },   // grade 9
  exits(year)        { return this.policy(year) === 'exit'; },         // grade 12

  // Terms the student actually has marks for. A student who joined in
  // Term 2 attends (2, 3): that is what keeps their promotion average fair.
  attendedTerms(studentId) {
    return Data.session().terms
      .map(t => t.term)
      .filter(t => Academic.termScores(studentId, t).some(s => s.score !== null));
  },

  // Session average uses the correct promotion formula:
  //   1. Per subject: overall_score = (term1_score + term2_score + term3_score) / 3
  //      (only terms that have a score are included in the average)
  //   2. Session average = sum of all subject overall_scores / number of subjects
  // This is the end-of-session figure used for the promotion gate.
  sessionAverage(studentId) {
    const student = Data.student(studentId);
    if (!student) return null;
    const subs  = Academic.classSubjects(student.classId);
    const sc    = Data.studentScores(studentId);
    const level = Data.cls(student.classId)?.level;
    const allTerms = [1, 2, 3];
    const subjectOveralls = subs.map(sub => {
      const scores = allTerms
        .map(t => _computeScore(sc[sub.id]?.[t], level))
        .filter(v => v !== null);
      if (!scores.length) return null;
      return scores.reduce((a, b) => a + b, 0) / scores.length;
    }).filter(v => v !== null);
    if (!subjectOveralls.length) return null;
    return Math.round(subjectOveralls.reduce((a, b) => a + b, 0) / subjectOveralls.length);
  },

  subjectSessionScore(studentId, needle) {
    const student = Data.student(studentId);
    if (!student) return null;
    const subs  = Academic.classSubjects(student.classId);
    const sc    = Data.studentScores(studentId);
    const level = Data.cls(student.classId)?.level;
    const sub   = subs.find(s => s.name.toLowerCase().includes(needle));
    if (!sub) return null;
    const scores = [1, 2, 3]
      .map(t => _computeScore(sc[sub.id]?.[t], level))
      .filter(v => v !== null);
    if (!scores.length) return null;
    return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  },

  // The end-of-session gate: English AT LEAST 50, Maths AT LEAST 50, session
// avg AT LEAST 50. Exactly 50 passes. Avg here is the whole-session average,
// unlike Academic.promotionCheck which only looks at one term for the live
// badges.
  promotionCheckFor(studentId) {
    const en  = this.subjectSessionScore(studentId, 'english');
    const ma  = this.subjectSessionScore(studentId, 'math');
    const avg = this.sessionAverage(studentId);
    if (en === null || ma === null || avg === null) {
      return { ready: false, pass: false, english: en, maths: ma, avg };
    }
    const t = this.RULES.threshold;
    return {
      ready: true,
      pass:  en >= t && ma >= t && avg >= t,
      english: en, maths: ma, avg
    };
  },

  // What happens to this student at the end of the session. An
  // administrator's manual decision (promotion_overrides) wins over the
  // rule — the "admin can still promote a student who scored below 50"
  // path. Overrides are looked up for the CURRENT session only, so a past
  // year's manual decisions never leak into a new one.
  decision(studentId) {
    const st = Data.student(studentId);
    if (!st) return null;
    const year   = this.yearOf(studentId);
    const policy = this.policy(year);
    const ov     = this.overrideOf(studentId);
    if (ov) {
      return {
        outcome: ov.decision,
        reason:  'admin_override',
        note:    ov.reason || 'Administrator manual decision',
        year, policy, check: this.promotionCheckFor(studentId),
        override: true
      };
    }
    if (this.exits(year)) {
      return { outcome: 'graduated', reason: 'ss3_completed', year, policy, check: null };
    }
    // Grade 9 (JSS 3) is a checkpoint year in Nigeria - all students go to the pool
    // to choose their senior secondary path (Science, Commercial, or Arts) before
    // being assigned to Grade 10 classes by the admin.
    if (this.isCheckpoint(year)) {
      return { outcome: 'pooled', reason: 'jss3_checkpoint', year, policy, check: null };
    }
    const check = this.promotionCheckFor(studentId);
    return {
      outcome: check.pass ? 'promoted' : 'repeat',
      reason:  check.pass ? 'rule' : (check.ready ? 'rule_failed' : 'no_marks'),
      year, policy, check
    };
  },

  // ── Manual (admin-only) promotion decisions ─────────────────
  // An administrator may promote a student who fell below the rule, or
  // force any other outcome. Only an Administrator may write these, and
  // the app re-checks the admin password before committing.
  overrideOf(studentId) {
    const sessId = Data.session()._id;
    const sid    = String(studentId);
    const ovs    = Data.promotionOverrides().filter(o => o.studentId === sid);
    if (!sessId) return ovs[0] || null;
    return ovs.find(o => String(o.sessionId) === String(sessId)) || null;
  },
  // Manual promotion is an Administrator-only, password-confirmed action.
  // Resolve the actor from the authenticated Supabase session instead of
  // trusting the caller-supplied user id.
  async _requireAdminActor() {
    if (_demoMode) return null;
    const { data, error } = await _sb.auth.getUser();
    const email = data?.user?.email?.toLowerCase();
    const actor = email
      ? _cache.users.find(u => String(u.email || '').toLowerCase() === email)
      : null;
    if (error || !actor) throw new Error('Sign in again to continue.');
    if (actor.role !== 'Administrator') {
      throw new Error('Only an administrator can change promotion decisions.');
    }
    return actor;
  },

  async setOverride(studentId, decision, reason, userId) {
    const sid      = String(studentId);
    const sessId   = Data.session()._id;
    if (!sessId) throw new Error('Select an active session before making a manual decision.');
    if (!['promoted', 'repeat', 'pooled'].includes(decision)) {
      throw new Error('Unsupported manual promotion decision.');
    }
    const actor = await this._requireAdminActor();
    const actorId = actor?.id ?? (userId ? String(userId) : null);
    const existing = this.overrideOf(sid);
    const previous = _cache.promotionOverrides || [];
    const record = {
      id: existing?.id || uid('ovr_'), studentId: sid, sessionId: String(sessId),
      decision, reason: reason || '', setBy: actorId ? String(actorId) : null,
      setAt: new Date().toISOString()
    };
    _cache.promotionOverrides = [
      ...previous.filter(o => !(o.studentId === sid && String(o.sessionId) === String(sessId))),
      record
    ];
    if (_demoMode) return record;
    const { error } = await _sb.from('promotion_overrides').upsert({
      student_id: Number(sid), session_id: Number(sessId),
      decision, reason: reason || '',
      set_by: actorId ? Number(actorId) : null, set_at: record.setAt
    }, { onConflict: 'student_id,session_id' });
    if (error) {
      _cache.promotionOverrides = previous;
      throw new Error(error.message || 'Could not save the manual promotion decision.');
    }
    return record;
  },
  async clearOverride(studentId) {
    const sid    = String(studentId);
    const sessId = Data.session()._id;
    if (!sessId) throw new Error('Select an active session before clearing a manual decision.');
    await this._requireAdminActor();
    const previous = _cache.promotionOverrides || [];
    _cache.promotionOverrides = previous
      .filter(o => !(o.studentId === sid && String(o.sessionId) === String(sessId)));
    if (_demoMode) return;
    const { error } = await _sb.from('promotion_overrides')
      .delete().eq('student_id', Number(sid)).eq('session_id', Number(sessId));
    if (error) {
      _cache.promotionOverrides = previous;
      throw new Error(error.message || 'Could not clear the manual promotion decision.');
    }
  },

  nextClass(classId) { return Data.cls(classId)?.nextClassId || null; },
  nextClassName(classId) {
    const n = this.nextClass(classId);
    return n ? Data.classNameOf(n) : null;
  },
  classAfter(classId) {
    // First choice is the explicit chain; otherwise move one year up
    const chain = this.nextClass(classId);
    if (chain) return chain;
    const c = Data.cls(classId);
    return Data.classes().find(x =>
      x.year == Number(c?.year) + 1 && x.level === c?.level && x.stream === c?.stream)?.id || null;
  },

  // ── Grade 10 Pool ────────────────────────────────────────
  // The holding class is identified by its role, not by whichever class
  // happens to be marked `pool`. Grade 9 is a checkpoint and the Grade 10
  // tracks are placement targets; neither is a pool.
  isPoolClass(c) {
    if (!c || c.level !== 'SS' || Number(c.year) !== 10 || !!c.stream) return false;
    const name = String(c.name || '').trim().toLowerCase();
    return name === 'grade 10 pool' || c.selectionMode === 'pool';
  },
  poolClass() {
    const classes = Data.classes() || [];
    return classes.find(c => this.isPoolClass(c) &&
             String(c.name || '').trim().toLowerCase() === 'grade 10 pool')
        || classes.find(c => this.isPoolClass(c))
        || null;
  },
  poolClassName() { return this.poolClass()?.name || 'Grade 10 Pool'; },
  isPoolEntrant(studentId) {
    const st = Data.student(studentId);
    return !!st && !!st.classId && this.poolClass()?.id === st.classId;
  },
  poolEntrants() {
    const pool = this.poolClass();
    if (!pool) return [];
    return Data.studentsByClass(pool.id).filter(s => s.status === 'active');
  },

  // A student's preferred stream for the senior path (pool placement).
  pathRequest(studentId) {
    const sid    = String(studentId);
    const sessId = Data.session()._id ? String(Data.session()._id) : null;
    const mine   = (Data.pathRequests() || []).filter(r => r.studentId === sid);
    if (!mine.length) return null;
    return (sessId && mine.find(r => r.sessionId === sessId)) || mine[mine.length - 1];
  },
  async requestPathway(studentId, stream, note, userId) {
    const sid       = String(studentId);
    const sessionId = Data.session()._id;
    const existing  = this.pathRequest(sid);
    const adminStream = existing?.adminStream || null;
    const record = {
      id: existing?.id || uid('pth_'), studentId: sid,
      sessionId: sessionId ? String(sessionId) : null,
      studentStream: stream || null,
      stream: stream || null,
      adminStream,
      effectiveStream: adminStream || stream || null,
      decisionSource: adminStream ? 'admin' : 'student',
      targetClassId: existing?.targetClassId || null,
      status: adminStream ? (existing?.status || 'approved') : 'pending',
      requestedBy: userId ? String(userId) : null,
      decidedBy: existing?.decidedBy || null,
      decidedAt: existing?.decidedAt || null,
      note: note || '', at: existing?.at || new Date().toISOString()
    };
    _cache.pathRequests = [
      ...(_cache.pathRequests || []).filter(r => r.studentId !== sid),
      record
    ];
    if (!sessionId) return record;
    try {
      // The RPC writes only the preference fields. An existing admin decision
      // (admin_stream / decided_by / status) is left untouched by design.
      const { data: saved, error } = await _sb.rpc('submit_path_preference', {
        p_stream: stream || null,
        p_note: note || ''
      });
      if (error) throw error;
      if (saved) {
        const savedAdmin = saved.admin_stream || null;
        Object.assign(record, {
          id: String(saved.id),
          sessionId: String(saved.session_id),
          studentStream: saved.requested_stream || null,
          stream: saved.requested_stream || null,
          adminStream: savedAdmin,
          effectiveStream: savedAdmin || saved.requested_stream || null,
          decisionSource: saved.decision_source || (savedAdmin ? 'admin' : 'student'),
          status: saved.status || 'pending',
          requestedBy: saved.requested_by ? String(saved.requested_by) : null,
          decidedBy: saved.decided_by ? String(saved.decided_by) : null,
          decidedAt: saved.decided_at || null,
          note: saved.note || '',
          at: saved.created_at || record.at
        });
      }
    } catch (err) {
      console.warn('[HMA] path preference not saved:', err?.message || err);
    }
    return record;
  },

  // End the Grade 10 Pool: any entrant still unplaced is marked inactive in
  // the roll (status_reason = pool_unplaced). Returns how many were closed.
  async closePool(userId) {
    const pool = this.poolClass();
    const entrants = this.poolEntrants();
    if (!pool || !entrants.length) return 0;
    const ids = entrants.map(s => Number(s.id));
    _cache.students = _cache.students.map(s =>
      entrants.some(e => e.id === s.id) ? { ...s, status: 'inactive' } : s);
    try {
      await _sb.from('students')
        .update({ status: 'inactive', status_reason: 'pool_unplaced' })
        .in('id', ids);
    } catch (err) {
      console.warn('[HMA] pool close not saved:', err?.message || err);
    }
    return entrants.length;
  },

  // ── Positions ────────────────────────────────────────────
  async positions(term) {
    const termId    = term || Data.currentTerm();
    const sessionId = Data.session()._id;
    const key = `pos:${sessionId}:${termId}`;
    if (this._pos && this._pos.key === key) return this._pos.rows;
    if (!sessionId) return [];
    try {
      const { data, error } = await _sb.rpc('student_positions', {
        p_session_id: Number(sessionId),
        p_term_id:    Number(_termIdFromNum(termId))
      });
      if (error) throw error;
      const positionRows = Array.isArray(data) ? data : [];
      if (data != null && !Array.isArray(data)) console.warn('[HMA] student_positions returned a non-list response; showing no rankings.');
      this._pos = { key, rows: positionRows.map(r => ({
        studentId:  String(r.student_id),
        classId:    String(r.class_id),
        year:       r.year,
        classPosition: r.class_position,
        yearPosition:  r.year_position,
        termAvg:    Number(r.term_avg)  ?? null,
        sessionAvg: Number(r.session_avg) ?? null,
        termsCounted: r.terms_counted
      })) };
    } catch (err) {
      console.warn('[HMA] positions unavailable:', err?.message || err);
      this._pos = { key, rows: [] };
    }
    return this._pos.rows;
  },

  // ── Results publication ──────────────────────────────────

  // ── Records (applied live, mirrored to cache) ────────────
  async snapshotPromotions(promotions) {
    const sessionId = Data.session()._id;
    const additions = [];
    promotions.forEach(p => {
      const rec = {
        studentId:   p.studentId,
        sessionId:   String(sessionId),
        termId:      p.termId || _termIdFromNum(Data.currentTerm()),
        fromClassId: p.fromClassId || null,
        toClassId:   p.toClassId   || null,
        outcome:     p.outcome,
        avg:         p.avg ?? null,
        en:          p.en  ?? null,
        ma:          p.ma  ?? null,
        classPosition: p.classPosition ?? null,
        yearPosition:  p.yearPosition  ?? null
      };
      _cache.promotions = _cache.promotions.filter(x => x.studentId !== rec.studentId);
      _cache.promotions.push(rec);
      additions.push(rec);
    });
    if (!sessionId) return;
    try {
      await _sb.from('promotions')
        .upsert(additions.map(r => ({
          student_id:   Number(r.studentId),
          session_id:   Number(r.sessionId),
          term_id:      Number(r.termId),
          from_class_id: r.fromClassId ? Number(r.fromClassId) : null,
          to_class_id:   r.toClassId   ? Number(r.toClassId)   : null,
          outcome:       r.outcome,
          avg:           r.avg,
          en_score:      r.en,
          ma_score:      r.ma,
          class_position: r.classPosition,
          year_position:  r.yearPosition,
          decided_by:     currentUserActiveId() || null
        })), { onConflict: 'student_id,session_id' });
    } catch (err) {
      console.warn('[HMA] promotions not saved:', err?.message || err);
    }
  },

  async setTermPublished(termNum, published, userId) {
    _cache.published = _cache.published || {};
    _cache.published[termNum] = published;
    const term = Data.session().terms.find(t => t.term === Number(termNum));
    if (!term?._id) return;
    try {
      await _sb.from('terms').update({
        results_published: published,
        published_by:      published ? (Number(userId) || null) : null,
        published_at:      published ? new Date().toISOString() : null
      }).eq('id', term._id);
    } catch (err) {
      console.warn('[HMA] publish flag not saved:', err?.message || err);
    }
  },

  // ── Mid-term (20) score publish flag ──────────────────────
  // Returns true when the admin has published midterm scores for this term.
  midtermPublished(term) {
    return !!(_cache.midtermPublished || {})[term || this.currentTerm()];
  },

  async setMidtermPublished(termNum, published, userId) {
    _cache.midtermPublished = _cache.midtermPublished || {};
    _cache.midtermPublished[termNum] = published;
    const term = Data.session().terms.find(t => t.term === Number(termNum));
    if (!term?._id) return;
    try {
      await _sb.from('terms').update({
        midterm_published:    published,
        midterm_published_by: published ? (Number(userId) || null) : null,
        midterm_published_at: published ? new Date().toISOString() : null
      }).eq('id', term._id);
    } catch (err) {
      console.warn('[HMA] midterm publish flag not saved:', err?.message || err);
    }
  },

  // ── CA (20) score publish flag ────────────────────────────
  // Returns true when the admin has published CA scores for this term.
  caPublished(term) {
    return !!(_cache.caPublished || {})[term || this.currentTerm()];
  },

  async setCaPublished(termNum, published, userId) {
    _cache.caPublished = _cache.caPublished || {};
    _cache.caPublished[termNum] = published;
    const term = Data.session().terms.find(t => t.term === Number(termNum));
    if (!term?._id) return;
    try {
      await _sb.from('terms').update({
        ca_published:    published,
        ca_published_by: published ? (Number(userId) || null) : null,
        ca_published_at: published ? new Date().toISOString() : null
      }).eq('id', term._id);
    } catch (err) {
      console.warn('[HMA] CA publish flag not saved:', err?.message || err);
    }
  },

  // ── Assign a student to another class (pool placement, stream
  // placement, reclassification). Writes a transfer and moves the student.
  async assignClass(studentId, toClassId, { reason = 'stream_change', note = '', userId } = {}) {
    const st = Data.student(studentId);
    if (!st || String(st.classId) === String(toClassId)) return false;
    const fromClassId = st.classId;
    const fromCls = Data.cls(fromClassId);
    const toCls   = Data.cls(toClassId);
    // The transfers table only accepts the five legacy reasons. Promotion and
    // pool placement are recorded in the note, so map them to a valid value
    // instead of letting the whole assignment fail the check constraint.
    const transferReasons = ['academic_performance', 'stream_change', 'section_change', 'admin_correction', 'appeal'];
    const transferReason  = transferReasons.includes(reason) ? reason : 'academic_performance';
    const movedStream = (fromCls?.stream || null) !== (toCls?.stream || null);

    _cache.students = _cache.students.map(s => s.id === String(studentId)
      ? { ...s, classId: String(toClassId), className: toCls?.name || s.className } : s);

    const sessionId = Data.session()._id;
    const termId    = _termIdFromNum(Data.currentTerm());
    try {
      await _sb.from('students').update({ class_id: Number(toClassId) }).eq('id', Number(studentId));
      if (sessionId && termId) {
        const { data, error } = await _sb.from('student_transfers').insert({
          student_id:    Number(studentId),
          session_id:    Number(sessionId),
          term_id:       Number(termId),
          from_class_id: fromClassId ? Number(fromClassId) : null,
          to_class_id:   Number(toClassId),
          reason:        transferReason,
          reason_note:   note,
          status:        'approved',
          requested_by:  userId ? Number(userId) : null,
          approved_by:   userId ? Number(userId) : null
        }).select();
        if (!error && data?.[0]) {
          _cache.transfers.push({
            id: String(data[0].id), studentId: String(studentId), sessionId: String(sessionId),
            termId: String(termId), fromClassId, toClassId: String(toClassId),
            reason: transferReason, note, status: 'approved'
          });
        }
      }
    } catch (err) {
      console.warn('[HMA] class assignment not saved:', err?.message || err);
    }

    // A path/stream change moves the student to a different subject bundle:
    // keep the new path's core subjects, drop old-stream electives, and make
    // any recorded path request show as decided.
    if (movedStream) {
      await this.syncPathSubjects(studentId, toClassId, userId);
      await this.approvePathRequest(studentId, toCls?.stream || null, toClassId, userId);
    }
    return true;
  },

  // Rebuild a student's subject list after a stream change. Core/general
  // subjects follow the new class; stream electives are cleared so they can
  // be chosen again for the new path.
  async syncPathSubjects(studentId, classId, userId) {
    const cl = Data.cls(classId);
    if (!cl || Number(cl.year) < 10) {
      delete _cache.subjectSelections[String(studentId)];
      try { await _sb.from('subject_selections').delete().eq('student_id', Number(studentId)); }
      catch (err) { console.warn('[HMA] selections not cleared:', err?.message || err); }
      return;
    }

    let groupedIds = new Set();
    try {
      groupedIds = new Set((await this.subjectChoiceGroups()).flatMap(g => g.subjectIds.map(String)));
    } catch (err) {
      console.warn('[HMA] elective groups not loaded for path sync:', err?.message || err);
    }

    const offered = Data.subjectsForClass(classId);
    const offeredIds = new Set(offered.map(s => String(s.id)));
    const coreIds = Data.coreSubjectsForClass(classId)
      .map(s => String(s.id))
      .filter(id => !groupedIds.has(id));
    const previous = (this.selectionFor(studentId)?.subjectIds || []).map(String);
    const kept = previous.filter(id => offeredIds.has(id) && !groupedIds.has(id));
    const ids = [...new Set([...coreIds, ...kept])];
    await this.chooseSubjects(studentId, ids, { status: 'effective', userId });
  },

  // Admin placement is the school's decision: close the loop on the student's
  // saved path request and record the class that was actually assigned.
  async approvePathRequest(studentId, stream, classId, userId) {
    if (!stream) return;
    const sid = String(studentId);
    const sessionId = Data.session()._id;
    const decidedAt = new Date().toISOString();
    const existing = (_cache.pathRequests || []).find(r =>
      String(r.studentId) === sid && (!sessionId || String(r.sessionId) === String(sessionId)));
    // Keep the student's saved preference; the admin choice is a separate field.
    const studentStream = existing?.studentStream ?? existing?.stream ?? null;
    const record = {
      ...(existing || {}),
      id: existing?.id || uid('pth_'),
      studentId: sid,
      sessionId: sessionId ? String(sessionId) : null,
      stream: studentStream,
      studentStream,
      adminStream: stream,
      effectiveStream: stream,
      decisionSource: 'admin',
      status: 'approved',
      targetClassId: String(classId),
      decidedBy: userId ? String(userId) : null,
      decidedAt
    };
    _cache.pathRequests = [
      ...(_cache.pathRequests || []).filter(r =>
        !(String(r.studentId) === sid && (!sessionId || String(r.sessionId) === String(sessionId)))),
      record
    ];
    if (!sessionId) return record;
    try {
      await _sb.from('path_requests').upsert({
        school_id: Data.activeSchool()?.id || null,
        student_id: Number(studentId),
        session_id: Number(sessionId),
        requested_stream: studentStream,
        admin_stream: stream,
        decision_source: 'admin',
        target_class_id: Number(classId),
        status: 'approved',
        requested_by: existing?.requestedBy ? Number(existing.requestedBy) : null,
        decided_by: userId ? Number(userId) : null,
        decided_at: decidedAt,
        note: existing?.note || `Admin confirmed placement into ${stream} stream`
      }, { onConflict: 'student_id,session_id' });
    } catch (err) {
      console.warn('[HMA] path decision not saved:', err?.message || err);
    }
    return record;
  },

  // ── Subject registration ─────────────────────────────────
  selectionFor(studentId)  { return _cache.subjectSelections?.[String(studentId)] || null; },
  effectiveSubjects(studentId) {
    const sel = this.selectionFor(studentId);
    return sel && sel.status === 'effective' ? sel.subjectIds : null;
  },
  canChoose(year) {
    // Grade 10 pool entrants choose during placement; 11/12 may adjust.
    return Number(year) >= 10;
  },
  async chooseSubjects(studentId, subjectIds, { status = 'effective', userId } = {}) {
    const st = Data.student(studentId);
    _cache.subjectSelections = _cache.subjectSelections || {};
    _cache.subjectSelections[String(studentId)] = {
      id: _cache.subjectSelections[String(studentId)]?.id || null,
      term: Data.currentTerm(),
      subjectIds: subjectIds.map(String),
      status,
      decidedBy: status === 'effective' ? (userId ? String(userId) : null) : null
    };
    const sessionId = Data.session()._id;
    if (!sessionId || !st) return;
    try {
      const rows = subjectIds.map(sid => ({
        student_id: Number(studentId),
        session_id: Number(sessionId),
        term_id:    _termIdFromNum(Data.currentTerm()),
        subject_id: Number(sid),
        status,
        requested_by: userId ? Number(userId) : null,
        decided_by:   status === 'effective' ? (userId ? Number(userId) : null) : null
      }));
      if (rows.length) {
        const { error: upsertError } = await _sb.from('subject_selections').upsert(rows, {
          onConflict: 'student_id,session_id,subject_id'
        });
        if (upsertError) throw upsertError;
      }
      // Remove selections dropped by the new path. RLS used to block this,
      // which made the next insert collide with the existing row.
      const { data: existing, error: selectError } = await _sb.from('subject_selections')
        .select('id,subject_id')
        .eq('student_id', Number(studentId))
        .eq('session_id', Number(sessionId));
      if (selectError) throw selectError;
      const wanted = new Set(rows.map(r => Number(r.subject_id)));
      const staleIds = (existing || [])
        .filter(r => !wanted.has(Number(r.subject_id)))
        .map(r => r.id);
      if (staleIds.length) {
        const { error: deleteError } = await _sb.from('subject_selections').delete().in('id', staleIds);
        if (deleteError) throw deleteError;
      }
    } catch (err) {
      console.warn('[HMA] subject selection not saved:', err?.message || err);
    }
  },

  // Rule counts are the soft constraints the subject screen enforces.
  selectionCounts() {
    const r = Data.selectionRules();
    return r ? {
      minTotal: Number(r.min_total) ?? 8,
      general:  Number(r.general_count) ?? 1,
      stream:   Number(r.stream_count) ?? 5
    } : { minTotal: 8, general: 1, stream: 5 };
  },

  // ── Elective choice groups ────────────────────────────────
  async subjectChoiceGroups() {
    if (_demoMode) return [];
    const { data: groups, error } = await _sb.from('subject_choice_groups')
      .select('id,name,min_picks,max_picks').order('name');
    if (error || !groups?.length) return [];
    const { data: items } = await _sb.from('subject_choice_group_items')
      .select('group_id,subject_id').in('group_id', groups.map(g => g.id));
    return groups.map(g => ({
      id: String(g.id),
      name: g.name,
      minPicks: Number(g.min_picks),
      maxPicks: Number(g.max_picks),
      subjectIds: (items || []).filter(i => String(i.group_id) === String(g.id))
        .map(i => String(i.subject_id))
    }));
  },
  async saveSubjectChoiceGroup({ id, name, minPicks, maxPicks, subjectIds }) {
    if (_demoMode) throw new Error('Local demo mode cannot save elective groups.');
    const { data: group, error } = await _sb.from('subject_choice_groups')
      .upsert({
        ...(id ? { id: Number(id) } : {}),
        name: String(name || '').trim(),
        min_picks: Number(minPicks),
        max_picks: Number(maxPicks)
      }, { onConflict: 'id' }).select().single();
    if (error) throw new Error(error.message);
    await _sb.from('subject_choice_group_items').delete().eq('group_id', group.id);
    if (subjectIds?.length) {
      const { error: itemError } = await _sb.from('subject_choice_group_items').insert(
        subjectIds.map(sid => ({ group_id: group.id, subject_id: Number(sid) }))
      );
      if (itemError) throw new Error(itemError.message);
    }
    return { id: String(group.id) };
  },
  async deleteSubjectChoiceGroup(id) {
    if (_demoMode) throw new Error('Local demo mode cannot delete elective groups.');
    const { error } = await _sb.from('subject_choice_groups').delete().eq('id', Number(id));
    if (error) throw new Error(error.message);
    return true;
  },

  // ── Approvals (VP proposes, principal disposes) ───────────
  approvals()   { return _cache.approvalRequests || []; },
  pendingApprovals() { return this.approvals().filter(a => a.status === 'pending'); },
  approvalsFor(userId) {
    return this.pendingApprovals()
      .filter(a => !userId || String(a.requestedBy) !== String(userId));
  },
  async requestApproval({ actionType, entityType, entityId, payload, summary = '' }, userId) {
    _cache.approvalRequests = _cache.approvalRequests || [];
    const record = {
      id: uid('apr_'), actionType, entityType, entityId: entityId ? String(entityId) : null,
      payload, status: 'pending', requestedBy: userId ? String(userId) : null,
      note: summary, at: new Date().toISOString()
    };
    _cache.approvalRequests.unshift(record);
    try {
      await _sb.from('approval_requests').insert({
        action_type:  actionType,
        entity_type:  entityType,
        entity_id:    entityId ? Number(entityId) : null,
        payload:      payload || {},
        requested_by: userId ? Number(userId) : null,
        decision_note: summary
      });
    } catch (err) {
      console.warn('[HMA] approval request not saved:', err?.message || err);
    }
  },
  async decideApproval(id, approved, userId, note = '') {
    // Use the same tenant-checked RPC as Data.decideApproval. The decision
    // actor is derived from auth.uid() by the database, never from this arg.
    const result = await _supabaseRpc('principal_decide_request', {
      p_request_id: Number(id), p_approve: !!approved, p_note: note || null
    });
    if (result.error) throw new Error(result.error.message || 'Could not save this decision.');
    const row = Array.isArray(result.data) ? result.data[0] : result.data;
    _cache.approvalRequests = (_cache.approvalRequests || []).map(a => a.id === String(id)
      ? { ...a, status: approved ? 'approved' : 'rejected',
          decidedBy: row?.decided_by ? String(row.decided_by) : null, note }
      : a);
    return row;
  },

  // ── Score entry coverage ─────────────────────────────────
  // entered/total per subject per class — what publish waits for.
  coverage(term) {
    term = term || Data.currentTerm();
    const out = {};
    Data.classes().forEach(cl => {
      const students = Data.studentsByClass(cl.id).filter(s => s.status === 'active');
      const perSubject = Academic.classSubjects(cl.id).map(sub => {
        const entered = students.filter(s => {
          const sc = Data.studentScores(s.id)[sub.id];
          return sc && sc[term] && (sc[term].test || sc[term].exam);
        }).length;
        return { subjectId: sub.id, code: sub.code, name: sub.name, entered, total: students.length };
      });
      out[cl.id] = { classId: cl.id, class: cl.name, students: students.length, subjects: perSubject };
    });
    return out;
  },

  // ── Weekly topics ────────────────────────────────────────
  topicsFor(classId, subjectId) {
    return (_cache.weeklyTopics || [])
      .filter(t => t.classId === String(classId) && (!subjectId || t.subjectId === String(subjectId)))
      .sort((a, b) => b.week - a.week);
  },
  async addWeeklyTopic({ classId, subjectId, week, topic, summary }, userId) {
    const sessionId = Data.session()._id;
    const topicRow = {
      id: uid('wtop_'), sessionId: sessionId ? String(sessionId) : null,
      classId: String(classId), subjectId: String(subjectId), week: Number(week),
      topic, summary: summary || '',
      teacherId: userId ? String(userId) : null
    };
    _cache.weeklyTopics = _cache.weeklyTopics || [];
    _cache.weeklyTopics = [
      ..._cache.weeklyTopics.filter(t =>
        !(t.classId === topicRow.classId && t.subjectId === topicRow.subjectId && t.week === topicRow.week)),
      topicRow
    ];
    if (!sessionId) return;
    try {
      await _sb.from('weekly_topics').upsert({
        session_id: Number(sessionId),
        term_id:    Number(_termIdFromNum(Data.currentTerm())),
        class_id:   Number(classId),
        subject_id: Number(subjectId),
        week_no:    Number(week),
        topic,
        summary:    summary || '',
        teacher_id: userId ? Number(userId) : null
      }, { onConflict: 'session_id,term_id,class_id,subject_id,week_no' });
    } catch (err) {
      console.warn('[HMA] weekly topic not saved:', err?.message || err);
    }
  },

  // Mark a score sheet as uploaded (drove publish coverage).
  async markUploaded({ classId, subjectId, kind, rowCount = 0 }, userId) {
    const sessionId = Data.session()._id;
    if (!sessionId) return;
    const kinds = kind === 'both' ? ['ca', 'exam'] : [kind];
    if (kinds.some(uploadKind => !['ca', 'exam'].includes(uploadKind))) {
      console.warn('[HMA] score upload marker not saved: unsupported kind.');
      return false;
    }
    try {
      const uploads = kinds.map(uploadKind => ({
        session_id:   Number(sessionId),
        term_id:      Number(_termIdFromNum(Data.currentTerm())),
        class_id:     Number(classId),
        subject_id:   Number(subjectId),
        kind:         uploadKind,
        status:       'submitted',
        row_count:    Number(rowCount) || 0,
        teacher_id:   userId ? Number(userId) : null,
        submitted_by: userId ? Number(userId) : null
      }));
      const { data, error } = await _sb.from('score_uploads').upsert(uploads,
        { onConflict: 'session_id,term_id,class_id,subject_id,kind' }).select();
      if (error) throw error;
      if (!data || data.length !== kinds.length) throw new Error('Score upload markers were not returned after saving.');

      const markers = data.map(upload => ({
        id: String(upload.id), sessionId: String(upload.session_id), termId: String(upload.term_id),
        classId: String(upload.class_id), subjectId: String(upload.subject_id), kind: upload.kind, status: upload.status,
        rowCount: Number(upload.row_count) || 0, teacherId: upload.teacher_id ? String(upload.teacher_id) : null
      }));
      const markerKeys = new Set(markers.map(marker => `${marker.sessionId}:${marker.termId}:${marker.classId}:${marker.subjectId}:${marker.kind}`));
      _cache.scoreUploads = [
        ...(_cache.scoreUploads || []).filter(item =>
          !markerKeys.has(`${item.sessionId}:${item.termId}:${item.classId}:${item.subjectId}:${item.kind}`)),
        ...markers
      ];
      return true;
    } catch (err) {
      console.warn('[HMA] score upload marker not saved:', err?.message || err);
      return false;
    }
  }
};

// ── Current signed-in user for live writes (set by app.js) ──
let _activeUserId = null;
function currentUserActiveId() {
  const signedIn = getCurrentUser?.();
  const id = signedIn?.id ?? _activeUserId;
  return id ? Number(id) : null;
}
function setActiveUserForData(user) { _activeUserId = user ? String(user.id || user) : null; }

// ============================================================
//  TIMETABLE GENERATOR
//  Builds a schedule for every class in the school while making
//  sure no teacher is booked into two classes at the same time.
// ============================================================
const Timetable = {
  DAYS: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],

  DAY_DEFAULTS: {
    periods: 7,
    start:   '08:00',
    minutes: 40,
    breaks:  [
      { after: 3, minutes: 20, label: 'Short Break' },
      { after: 7, minutes: 45, label: 'After School' }
    ]
  },

  // The school day from timetable_settings, or the agreed defaults:
  // 7 periods · 3 + Short Break(20) + 4 · After School(45).
  dayStructure() {
    const s = Data.ttSettings();
    if (!s) return this.DAY_DEFAULTS;
    return {
      periods: Number(s.periods) || this.DAY_DEFAULTS.periods,
      start:   (s.start || this.DAY_DEFAULTS.start).slice(0, 5),
      minutes: Number(s.minutes) || this.DAY_DEFAULTS.minutes,
      breaks:  Array.isArray(s.breaks) && s.breaks.length ? s.breaks : this.DAY_DEFAULTS.breaks
    };
  },

  // Time slots for one day. Accepts a structure object or the legacy
  // positional (periods, startHour, minutes) used by saveTimetable.
  slotTimes(...args) {
    let s;
    if (args.length === 1 && args[0] && typeof args[0] === 'object' && 'periods' in args[0]) {
      s = args[0];
    } else if (args.length === 1 && args[0] && typeof args[0] === 'object') {
      const o = args[0];
      s = {
        periods: +o.periodsPerDay || 6,
        start:   String(o.startHour ?? 8).padStart(2, '0') + ':00',
        minutes: +o.periodMinutes || 45,
        breaks:  o.breaks || []
      };
    } else {
      const [periods, startHour, periodMinutes, breaks = []] = args;
      s = { periods, start: String(startHour ?? 8).padStart(2, '0') + ':00', minutes: periodMinutes, breaks };
    }

    const fmt = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const out = [];
    let cursor = _mins(s.start);
    for (let p = 1; p <= Number(s.periods); p++) {
      const startMin = cursor;
      const endMin   = cursor + Number(s.minutes);
      out.push({
        period:  p,
        start:   fmt(startMin),
        end:     fmt(endMin),
        time:    `${fmt(startMin)} – ${fmt(endMin)}`,
        isBreak: false,
        label:   ''
      });
      cursor = endMin;
      (s.breaks || []).forEach(b => {
        if (Number(b.after) !== p) return;
        const len = Number(b.minutes) || 15;
        out.push({
          period:  null,
          start:   fmt(cursor),
          end:     fmt(cursor + len),
          time:    `${fmt(cursor)} – ${fmt(cursor + len)}`,
          isBreak: true,
          label:   b.label || 'Break'
        });
        cursor += len;
      });
    }
    return out;
  },

  // The whole school at once. Returns one schedule per class.
  // A teacher is never scheduled in two places at once, and a subject with
  // no teacher allocated is reported instead of being timetabled. Breaks
  // from the day structure appear as labeled rows across every day.
  // Each class also gets its own dedicated room, so no two classes occupy
  // the same room at the same time.
  generateAll(opts = {}) {
    const explicit = opts.periodsPerDay !== undefined;
    const cfg = explicit
      ? { periods: +opts.periodsPerDay || 6, start: String(+opts.startHour || 8).padStart(2, '0') + ':00', minutes: +opts.periodMinutes || 45, breaks: opts.breaks || [] }
      : this.dayStructure();
    const slots  = this.slotTimes(cfg);
    const busy   = new Map();          // "day-period-teacher" → true
    const absent = [];                 // classes without any staffed subject
    const unstaffed = {};              // class name → [subject, ...]
    const schedules = [];
    let freePeriods = 0;
    // Assign each class its own room (classrooms are numbered sequentially)
    let roomIndex = 1;
    const classRooms = new Map();      // classId → room label

    Data.classes().forEach(cl => {
      classRooms.set(cl.id, `Room ${roomIndex++}`);
      const curriculum = Academic.classSubjects(cl.id);
      const subjects = curriculum.filter(s => Data.teacherFor(s.id, cl.id));
      const missing  = curriculum.filter(s => !Data.teacherFor(s.id, cl.id));
      if (missing.length) unstaffed[cl.name] = missing.map(s => s.name);
      if (!subjects.length) { absent.push(cl.name); return; }

      // Weekly lesson quota. When the administrator supplies per-subject
      // frequencies, each subject appears exactly that many times (subject to
      // teacher availability). Without frequencies the original core-weighted
      // pool is used so existing generated timetables stay familiar.
      const frequencies = opts.frequencies && Object.keys(opts.frequencies).length ? opts.frequencies : null;
      const capacity = slots.filter(slot => !slot.isBreak).length * this.DAYS.length;
      const freqSignature = frequencies
        ? subjects.map(s => `${s.id}:${Math.max(0, Math.round(Number(frequencies[s.id]) || 0))}`).join(',')
        : 'default';
      const quota = new Map();
      if (frequencies) {
        subjects.forEach(s => {
          const raw = Number(frequencies[s.id]);
          const fallback = s.type === 'core' ? 4 : 2;
          quota.set(s.id, Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : fallback);
        });
        let totalQuota = [...quota.values()].reduce((a, b) => a + b, 0);
        // Never book more lessons than the week can hold.
        while (totalQuota > capacity) {
          const [id] = [...quota.entries()].sort((a, b) => b[1] - a[1])[0] || [];
          if (!id || quota.get(id) <= 0) break;
          quota.set(id, quota.get(id) - 1);
          totalQuota--;
        }
      }
      const dayUse = new Map(); // subjectId → lessons already placed today

      const days = this.DAYS.map((day, dayIdx) => {
        const queue = frequencies
          ? null
          : shuffle(subjects.flatMap(s => s.type === 'core' ? [s, s] : [s]), `${cl.id}:${dayIdx}`);
        dayUse.clear();
        const periods = slots.map((slot, slotIdx) => {
          // Breaks are school-wide pauses: no lesson, no teacher booking.
          if (slot.isBreak) {
            return {
              ...slot,
              free: true,
              subjectId: null,
              subject: slot.label || 'Break',
              code: '',
              color: 'break',
              teacherId: null,
              teacher: ''
            };
          }

          const key = `${dayIdx}-${slotIdx}`;
          const teacherFree = s => {
            const tid = Data.teacherFor(s.id, cl.id);
            return !tid || !busy.get(`${key}-${tid}`);
          };
          let chosen = null;

          if (frequencies) {
            const eligible = subjects.filter(s => (quota.get(s.id) || 0) > 0 && teacherFree(s));
            if (eligible.length) {
              const ordered = shuffle(eligible, `${cl.id}:${dayIdx}:${slotIdx}:${freqSignature}`);
              ordered.sort((a, b) =>
                (dayUse.get(a.id) || 0) - (dayUse.get(b.id) || 0) ||
                (quota.get(b.id) || 0) - (quota.get(a.id) || 0));
              chosen = ordered[0];
              quota.set(chosen.id, quota.get(chosen.id) - 1);
            }
          } else {
            // first subject in the queue whose teacher is free in this slot
            const pick = queue.findIndex(teacherFree);
            if (pick >= 0) {
              chosen = queue[pick];
              queue.splice(pick, 1);
              if (!queue.length) {
                queue.push(...shuffle(
                  subjects.flatMap(s => s.type === 'core' ? [s, s] : [s]),
                  `${cl.id}:${dayIdx}:${slotIdx}`
                ));
              }
            }
          }

          if (!chosen) {
            freePeriods++;
            return { ...slot, free: true, subjectId: null, subject: 'Free period',
                     code: '', color: 'free', teacherId: null, teacher: '' };
          }

          const teacherId = Data.teacherFor(chosen.id, cl.id);
          if (teacherId) busy.set(`${key}-${teacherId}`, true);
          dayUse.set(chosen.id, (dayUse.get(chosen.id) || 0) + 1);

          return {
            ...slot,
            free: false,
            subjectId:  chosen.id,
            subject:    chosen.name,
            code:       chosen.code,
            color:      chosen.color,
            teacherId,
            teacher:    teacherId ? (Data.user(teacherId)?.name || '—') : 'Unassigned',
            room:       classRooms.get(cl.id) || '—'
          };
        });
        return { day, periods };
      });

      schedules.push({ classId: cl.id, name: cl.name, level: cl.level, stream: cl.stream, room: classRooms.get(cl.id), days });
    });

    return { schedules, slots, absent, unstaffed, freePeriods };
  },

  // Single class (reuses the same rules)
  generate(classId, optsOrPeriods = {}, startHour, periodMinutes) {
    const opts = typeof optsOrPeriods === 'object'
      ? optsOrPeriods
      : { periodsPerDay: optsOrPeriods, startHour, periodMinutes };
    const all = this.generateAll(opts);
    return all.schedules.find(s => s.classId === String(classId)) || null;
  }
};

// Deterministic shuffle so the same class always gets the same timetable
function shuffle(list, seed) {
  const out = list.slice();
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  const rand = () => {
    h += 0x6D2B79F5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ── Unique ID helper ─────────────────────────────────────────
function uid(prefix) {
  return prefix + Date.now().toString(36).toUpperCase();
}

function generateTempPassword(len = 8) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  const random = new Uint32Array(len);
  crypto.getRandomValues(random);
  for (let i = 0; i < len; i++) s += chars[random[i] % chars.length];
  return s;
}

// ============================================================
//  GROWTH & MASTERY
//  Student XP, skill ranks, dynamic badges, the portfolio
//  artifact pipeline, parent guardian-tier and the educator
//  recognition engine. XP and badges are DERIVED on read from
//  attendance, score-history, verified artifacts and
//  commendations, so a badge can never go stale, but awarded
//  records (artifacts, commendations, engagements) are stored.
// ============================================================
const Growth = {

  // Points per behaviour (per spec).
  XP: { consistency: 50, attendance: 100, coCurricular: 150, leadership: 75 },

  // Cumulative XP -> level -> rank. 250 XP per level, so five levels of
  // Scholar (1-5), Explorer (6-10), Innovator (11-15) and Vanguard/Master
  // (16+). Exact spacing is a school policy knob (see README).
  levelOf(xp)   { return xp <= 0 ? 0 : 1 + Math.floor((xp || 0) / 250); },
  rankOf(level) { return level >= 16 ? 'Vanguard / Master'
                : level >= 11 ? 'Innovator'
                : level >= 6  ? 'Explorer'
                : level >= 1  ? 'Scholar'
                : '—'; },

  artifactsOf(sid) {
    return (Data.artifacts() || [])
      .filter(a => String(a.studentId) === String(sid))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  },
  commendationsOf(sid) {
    return (Data.commendations() || []).filter(c => String(c.studentId) === String(sid));
  },

  // Weeks (across all session terms) with a perfect 5/5 attendance.
  attendanceStreakWeeks(sid) {
    let weeks = 0;
    (Data.session().terms || []).forEach(t => {
      const byWeek = Data.studentAttendance(sid, t.term) || {};
      Object.values(byWeek).forEach(d => { if (Number(d) === 5) weeks++; });
    });
    return weeks;
  },

  // Consecutive term pairs with recorded scores; used for the +50
  // consistency points and the Phoenix (>= +15%) badge.
  improvements(sid) {
    const terms = (Data.session().terms || []).map(t => t.term)
      .filter(t => Academic.termScores(sid, t).some(s => s.score !== null))
      .sort((a, b) => a - b);
    const pairs = [];
    for (let i = 1; i < terms.length; i++) {
      const prev = Academic.termAverage(sid, terms[i - 1]);
      const curr = Academic.termAverage(sid, terms[i]);
      if (prev > 0) pairs.push({
        from: terms[i - 1], to: terms[i], prev, curr,
        delta: curr - prev, pct: Math.round(((curr - prev) / prev) * 1000) / 10
      });
    }
    return pairs;
  },

  // Terms where every recorded week was a perfect 5/5 (Iron Clad).
  ironCladTerms(sid) {
    const out = [];
    (Data.session().terms || []).forEach(t => {
      const byWeek = Data.studentAttendance(sid, t.term) || {};
      const days   = Object.values(byWeek);
      if (days.length && days.every(d => Number(d) === 5)) out.push(t.term);
    });
    return out;
  },

  studentXp(sid) {
    const consistency  = this.improvements(sid).filter(p => p.curr > p.prev).length * this.XP.consistency;
    const attendance   = this.attendanceStreakWeeks(sid) * this.XP.attendance;
    const coCurricular = this.artifactsOf(sid).filter(a => a.status === 'verified').length * this.XP.coCurricular;
    const leadership   = this.commendationsOf(sid).length * this.XP.leadership;
    const total = consistency + attendance + coCurricular + leadership;
    const level = this.levelOf(total);
    return {
      total, level, rank: this.rankOf(level), nextAt: level === 0 ? 250 : (level * 250),
      categories: { consistency, attendance, coCurricular, leadership },
      streakWeeks: this.attendanceStreakWeeks(sid),
      improvements: this.improvements(sid),
      ironCladTerms: this.ironCladTerms(sid)
    };
  },

  // Dynamic badges — unlocked when their recorded source exists.
  badges(sid) {
    const xp   = this.studentXp(sid);
    const arts = this.artifactsOf(sid).filter(a => a.status === 'verified');
    const out  = [];
    if (arts.some(a => a.kind === 'code'))     out.push({ key: 'code_crafter',  icon: '🛡️', label: 'Code Crafter',  note: 'Uploaded a verified software/STEM project.' });
    if (arts.some(a => a.kind === 'debate'))   out.push({ key: 'debate_orator', icon: '📜', label: 'Debate Orator', note: 'Represented the school in a debate.' });
    if (arts.some(a => a.kind === 'sport'))    out.push({ key: 'sportsperson',  icon: '🏃', label: 'Sportsperson', note: 'Represented the school in a sporting activity.' });
    if (xp.ironCladTerms.length)               out.push({ key: 'iron_clad',    icon: '⚡', label: 'Iron Clad',    note: `100% attendance across an entire term (Term ${xp.ironCladTerms.join(', ')}).` });
    if (xp.improvements.some(p => p.pct >= 15)) out.push({ key: 'phoenix',     icon: '📈', label: 'Phoenix Award', note: 'Most improved average — a +15% or higher term-on-term jump.' });
    return out;
  },

  // ── Parent · Engaged Guardian Tier ─────────────────────────
  parentProfile(parentUserId) {
    const pid = String(parentUserId);
    const parent = Data.user(pid);
    const eng  = (Data.parentEngagements() || []).filter(e => String(e.parentId) === pid);
    const sessId = Data.session()._id;
    const loginCount = eng.filter(e => e.kind === 'login').length;
    const thisSessSlog = eng.filter(e =>
      (e.kind === 'ack_results' || e.kind === 'pta') &&
      e.sessionId && String(e.sessionId) === String(sessId)).length;
    const ackPta = eng.filter(e => e.kind === 'ack_results' || e.kind === 'pta');
    const earlyPayment = eng.some(e => e.kind === 'early_payment');
    const badges = [];
    if (earlyPayment) badges.push({ key: 'pacesetter', icon: '💳', label: 'Pacesetter Parent', note: 'Settled tuition within the first two weeks of a term — priority seats and a 2–5% fee discount next term.' });
    if (ackPta.length >= 3) badges.push({ key: 'active_guardian', icon: '🛡️', label: '3-Term Active Guardian', note: 'Attends PTA meetings and acknowledges terminal results within 48 hours, term after term.' });
    return {
      parentId: pid, name: parent?.name, childIds: parent?.childIds || [],
      loginCount, thisSessSlog, ackPta: ackPta.length,
      earlyPayment, badges, engagementTotal: eng.length
    };
  },

  // ── Educator Recognition Engine ────────────────────────────
  // Points: every mentor note (+10), every verified portfolio artifact
  // (+25), plus +50 for a Master Register. Honors are stored records;
  // the points are derived so the leaderboard stays honest.
  teacherRecognition(teacherId) {
    const tid = String(teacherId);
    const mentorNotes  = (Data.commendations() || []).filter(c => String(c.teacherId) === tid).length;
    const verifications = (Data.artifacts() || []).filter(a => a.status === 'verified' && String(a.verifiedBy) === tid).length;
    const sessId = Data.session()._id;
    const honors = (Data.teacherRecognitions() || [])
      .filter(r => String(r.teacherId) === tid && (r.sessionId ? String(r.sessionId) === String(sessId) : true));
    const masterRegister = !!honors.find(h => h.kind === 'master_register');
    const points = mentorNotes * 10 + verifications * 25 + (masterRegister ? 50 : 0);
    return { teacherId: tid, mentorNotes, verifications, masterRegister, honors, points };
  },
  leaderboard() {
    return Data.users()
      .filter(u => ['Subject Teacher', 'Class Teacher', 'HOD'].includes(u.role))
      .map(u => ({ teacherId: u.id, name: u.name, initials: u.initials, tone: u.tone, rec: this.teacherRecognition(u.id) }))
      .sort((a, b) => b.rec.points - a.rec.points);
  },
  bestTeacher() { return this.leaderboard()[0] || null; },

  // ── Writers (stored records the derivation reads) ──────────
  async addArtifact({ studentId, kind, title, note, createdBy } = {}) {
    const record = {
      id: uid('art_'), studentId: String(studentId), kind: kind || 'other',
      title: title || '', note: note || '', status: 'pending',
      createdBy: createdBy ? String(createdBy) : null,
      verifiedBy: null, decidedAt: null, createdAt: new Date().toISOString()
    };
    _cache.artifacts = [...(_cache.artifacts || []), record];
    try {
      await _sb.from('portfolio_artifacts').insert({
        student_id: Number(record.studentId), kind: record.kind, title: record.title,
        note: record.note, status: 'pending', created_by: createdBy ? Number(createdBy) : null,
        created_at: record.createdAt
      });
    } catch (err) { console.warn('[HMA] artifact not saved:', err?.message || err); }
    return record;
  },
  async decideArtifact(artifactId, approved, userId) {
    const stale = (Data.artifacts() || []).find(a => String(a.id) === String(artifactId));
    if (!stale) return false;
    const record = { ...stale, status: approved ? 'verified' : 'rejected',
      verifiedBy: userId ? String(userId) : null, decidedAt: new Date().toISOString() };
    _cache.artifacts = (_cache.artifacts || []).map(a => String(a.id) === String(artifactId) ? record : a);
    try {
      await _sb.from('portfolio_artifacts').update({
        status: record.status, verified_by: userId ? Number(userId) : null, decided_at: record.decidedAt
      }).eq('id', Number(stale.id));
    } catch (err) { console.warn('[HMA] artifact decision not saved:', err?.message || err); }
    return record;
  },
  async addCommendation({ studentId, teacherId, note } = {}) {
    const record = {
      id: uid('cmd_'), studentId: String(studentId), teacherId: String(teacherId),
      note: note || '', createdAt: new Date().toISOString()
    };
    _cache.commendations = [...(_cache.commendations || []), record];
    try {
      await _sb.from('commendations').insert({
        student_id: Number(record.studentId), teacher_id: Number(record.teacherId),
        note: record.note, created_at: record.createdAt
      });
    } catch (err) { console.warn('[HMA] commendation not saved:', err?.message || err); }
    return record;
  },
  async recordParentEngagement(parentUserId, kind) {
    const sessId = Data.session()._id;
    const record = {
      id: uid('eng_'), parentId: String(parentUserId), kind,
      sessionId: sessId ? String(sessId) : null, at: new Date().toISOString()
    };
    _cache.parentEngagements = [...(_cache.parentEngagements || []), record];
    try {
      await _sb.from('parent_engagements').insert({
        parent_id: Number(record.parentId), kind, session_id: sessId ? Number(sessId) : null, at: record.at
      });
    } catch (err) { console.warn('[HMA] parent engagement not saved:', err?.message || err); }
    return record;
  },
  async recordTeacherRecognition({ teacherId, kind, note } = {}) {
    const sessId = Data.session()._id;
    const record = {
      id: uid('trc_'), teacherId: String(teacherId), kind: kind || 'honor',
      sessionId: sessId ? String(sessId) : null, note: note || '', awardedAt: new Date().toISOString()
    };
    _cache.teacherRecognitions = [...(_cache.teacherRecognitions || []), record];
    try {
      await _sb.from('teacher_recognitions').insert({
        teacher_id: Number(record.teacherId), kind: record.kind,
        session_id: sessId ? Number(sessId) : null, note: record.note, awarded_at: record.awardedAt
      });
    } catch (err) { console.warn('[HMA] recognition not saved:', err?.message || err); }
    return record;
  },

  // Verification code for the passport footer.
  passportCode(studentId) {
    const year = (Data.session()?.name || '2026').split('/')[0].trim();
    return `HMA-${String(studentId).padStart(4, '0')}-${year}`;
  }
};

// ── Export to global scope (app.js uses globals) ─────────────
window.Data       = Data;
window.Academic   = Academic;
window.Progression = Progression;
window.Growth     = Growth;
window.Timetable  = Timetable;
window.uid        = uid;
window.DB         = DB;
window.setActiveUserForData = setActiveUserForData;
window.loadFromSupabase = loadFromSupabase;
