import dotenv from 'dotenv';
import express from 'express';
import webpush from 'web-push';
import { createClient } from '@supabase/supabase-js';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: fileURLToPath(new URL('./.env', import.meta.url)) });

const app = express();
app.disable('x-powered-by');
const allowedOrigins = new Set((process.env.FRONTEND_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean));
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-School-ID');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '64kb' }));
const port = Number(process.env.PORT || 8788);
const timezone = process.env.SCHOOL_TIMEZONE || 'Africa/Lagos';
const publicUrl = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!publicUrl || !serviceKey) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required by the private API.');
const db = createClient(publicUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

// The Node mirror is a second entry point for the same private API. It uses
// the service role, so every application query must be stamped with the school
// selected by the caller. A query on an unclassified table is refused rather
// than silently becoming cross-tenant.
class SchoolScopeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SchoolScopeError';
    this.status = 403;
  }
}
const SCHOOL_SCOPED_TABLES = new Set([
  'approval_requests', 'assignments', 'attendance', 'attendance_daily', 'attendance_weekly',
  'class_period_attendance', 'classes', 'commendations', 'departments', 'events', 'gate_events',
  'grades', 'hostel_daily_summaries', 'hostel_presence_events', 'hostel_staff_assignments',
  'hostels', 'lms_attempts', 'lms_discussions', 'lms_lessons', 'lms_posts', 'lms_questions',
  'lms_quizzes', 'notification_dispatches', 'school_notifications', 'parent_engagements', 'parent_pickup_pins',
  'parent_absence_acknowledgements', 'parent_exemptions',
  'parent_students', 'path_requests', 'portfolio_artifacts', 'promotion_overrides', 'promotions',
  'push_subscriptions', 'remarks', 'rooms', 'score_uploads', 'sessions', 'student_transfers',
  'students', 'subject_selection_rules', 'subject_selections', 'subjects', 'teacher_classes',
  'teacher_recognitions', 'teacher_subjects', 'terms', 'time_slots', 'timetable_settings',
  'timetable_swaps', 'timetables', 'users', 'weekly_topics'
]);
function scopeCampusQuery(builder, schoolId) {
  return new Proxy(builder, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop === 'then') return value.bind(target);
      return (...args) => {
        let next;
        if (prop === 'insert' || prop === 'upsert') {
          const stamp = row => ({ ...row, school_id: schoolId });
          const payload = Array.isArray(args[0]) ? args[0].map(stamp) : stamp(args[0] || {});
          next = value.call(target, payload, ...args.slice(1));
        } else {
          next = value.apply(target, args);
        }
        if (prop === 'select' || prop === 'update' || prop === 'delete') next = next.eq('school_id', schoolId);
        return scopeCampusQuery(next, schoolId);
      };
    }
  });
}
function createSchoolDb(schoolId) {
  if (!schoolId) throw new SchoolScopeError('Select an active school and try again.');
  return {
    from(table, ...args) {
      if (!SCHOOL_SCOPED_TABLES.has(table)) throw new SchoolScopeError(`Refusing an unscoped service-role query on ${table}.`);
      return scopeCampusQuery(db.from(table, ...args), schoolId);
    }
  };
}

const scryptAsync = promisify(scrypt);
const campusEventClients = new Set();
const pickupPinAttempts = new Map();
let vapidReady = false;
try {
  const subject = process.env.VAPID_SUBJECT;
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (subject && publicKey && privateKey) {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    vapidReady = true;
  }
} catch (error) {
  // A bad push key must never take down the whole campus API (including SMS).
  console.warn('[push] VAPID configuration is invalid; push is disabled:', error?.message || error);
}

const roleMap = { admin: 'admin', school_admin: 'admin', teacher: 'teacher', hod: 'teacher', security_guard: 'security_guard', hostel_staff: 'hostel_staff', custom_staff: 'custom_staff' };
const membershipRoleMap = { admin: 'school_admin', school_admin: 'school_admin', teacher: 'teacher', student: 'student', parent: 'parent', custom_staff: 'teacher' };
async function createSchoolMembership(userId, appRole, schoolId) {
  // Operational roles stay in users.role; the membership is the school access
  // grant, matching the Supabase campus-api function.
  const role = membershipRoleMap[appRole] || 'teacher';
  const { error } = await db.from('school_memberships').insert({
    user_id: userId, school_id: schoolId, role, is_active: true
  });
  if (error) throw error;
}
async function rollbackCreatedAccount(userId, authUserId, schoolId) {
  await db.from('students').delete().eq('user_id', userId).eq('school_id', schoolId);
  await db.from('school_memberships').delete().eq('user_id', userId).eq('school_id', schoolId);
  await db.from('users').delete().eq('id', userId).eq('school_id', schoolId);
  await db.auth.admin.deleteUser(authUserId);
}
const PLAN_FEATURES = {
  basic: ['people','classes','subjects','timetable','attendance','grades','report_cards','promotion','student_portal','parent_portal','fees'],
  pro: ['people','classes','subjects','timetable','attendance','grades','report_cards','promotion','student_portal','parent_portal','assignments','lms','analytics','leaderboards','parent_attendance','push','fees'],
  premium: ['people','classes','subjects','timetable','attendance','grades','report_cards','promotion','student_portal','parent_portal','assignments','lms','analytics','leaderboards','parent_attendance','push','campus_gate','gate_first_attendance','security_guard','pickup_alerts','hostel','priority_support','fees']
};
async function getSchoolPlanFeatures(schoolId) {
  if (!schoolId) return [];
  const { data, error } = await db.rpc('school_feature_flags', { p_school_id: schoolId });
  if (error) {
    console.warn('[features] could not load entitlements; failing closed:', error.message);
    return [];
  }
  return Object.keys(data || {}).filter(feature => data[feature] === true);
}
// Parent-facing alerts always identify the school. Scheduler ticks have no
// request school context, so look the name up with the unscoped client.
function formatAlertSchoolName(name) {
  return String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(word => {
      const letters = word.replace(/[^A-Za-z]/g, '');
      return letters.length === 2 ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ') || 'School';
}
async function schoolAlertPrefix(schoolId) {
  const { data: school, error } = await db.from('schools').select('name').eq('id', String(schoolId)).maybeSingle();
  if (error) console.warn('[alerts] school name lookup failed:', error.message);
  return `${formatAlertSchoolName(school?.name || '')}: `;
}
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const dayKey = date => new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
const localParts = date => Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
  timeZone: timezone, weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
}).formatToParts(date).map(p => [p.type, p.value]));
async function currentTermId(schoolDb) {
  const { data, error } = await schoolDb.from('terms').select('id').eq('is_current', true).limit(1).maybeSingle();
  if (error) throw error;
  return data?.id || null;
}
// Service-role writes bypass RLS, so attendance checks use the same definer
// helper as the browser. It returns student IDs only, never gate-event details.
async function gateCheckedInStudents(schoolId, date) {
  const { data, error } = await db.rpc('gate_checkins_for_school_date', {
    p_school_id: schoolId,
    p_date: date,
  });
  if (error) throw error;
  return new Set((data || []).map(row => Number(row?.student_id ?? row)));
}
// The service-role API bypasses RLS, so it must read the same Premium
// entitlement the database trigger uses. An RPC failure fails closed by
// throwing, so positive marks are not written with unknown entitlement state.
async function schoolRequiresGateFirst(schoolId) {
  const { data, error } = await db.rpc('school_feature_flags', { p_school_id: schoolId });
  if (error) throw error;
  return data?.gate_first_attendance === true;
}

async function authenticate(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Sign in required.' });
  const { data: authData, error: authError } = await db.auth.getUser(token);
  if (authError || !authData?.user) return res.status(401).json({ error: 'Your session is invalid or expired.' });
  const { data: user, error } = await db.from('users').select('id,name,email,role,staff_role,admin_tier,custom_features')
    .eq('auth_user_id', authData.user.id).maybeSingle();
  if (error || !user) return res.status(403).json({ error: 'School user account is not linked.' });
  const requestedSchoolId = String(req.headers['x-school-id'] || '').trim();
  if (!requestedSchoolId || requestedSchoolId.length > 64) return res.status(400).json({ error: 'Select an active school and try again.' });

  // Match the Supabase function's access rule: an active school membership, or
  // an active owner/operator membership in the organisation owning the school.
  let access = null;
  try {
    const { data: membership, error: membershipError } = await db.from('school_memberships')
      .select('school_id,role').eq('school_id', requestedSchoolId).eq('user_id', user.id)
      .eq('is_active', true).maybeSingle();
    if (membershipError) throw membershipError;
    if (membership) access = { schoolId: String(membership.school_id), role: membership.role };

    if (!access) {
      const { data: school, error: schoolError } = await db.from('schools')
        .select('id,organization_id').eq('id', requestedSchoolId).maybeSingle();
      if (schoolError) throw schoolError;
      if (school?.organization_id) {
        const { data: orgMembership, error: orgError } = await db.from('organization_memberships')
          .select('role').eq('organization_id', school.organization_id).eq('user_id', user.id)
          .eq('is_active', true).maybeSingle();
        if (orgError) throw orgError;
        if (orgMembership && ['owner', 'operator'].includes(orgMembership.role)) {
          access = { schoolId: String(school.id), role: 'school_admin' };
        }
      }
    }
  } catch (accessError) {
    console.error('[auth] school access lookup failed:', accessError?.message || accessError);
    return res.status(403).json({ error: 'You do not have active access to this school.' });
  }
  if (!access) return res.status(403).json({ error: 'You do not have active access to this school.' });
  const { data: school, error: schoolError } = await db.from('schools')
    .select('id').eq('id', access.schoolId).eq('status', 'active').maybeSingle();
  if (schoolError || !school) return res.status(403).json({ error: 'This school is not currently active.' });

  req.schoolId = access.schoolId;
  req.db = createSchoolDb(req.schoolId);
  const operationalRole = ['security_guard', 'hostel_staff', 'custom_staff'].includes(user.role) ? user.role : null;
  req.schoolUser = { ...user, role: operationalRole || roleMap[access.role] || access.role };
  next();
}
const requireRoles = (...roles) => (req, res, next) => roles.includes(req.schoolUser?.role)
  ? next() : res.status(403).json({ error: 'You do not have permission for this action.' });
const requireFullAdmin = (req, res, next) => (req.schoolUser?.role === 'admin' && !req.schoolUser?.admin_tier)
  ? next() : res.status(403).json({ error: 'Only a full school administrator can perform this action.' });
const requireFeature = feature => asyncRoute(async (req, res, next) => {
  if (!req._planFeatures) req._planFeatures = await getSchoolPlanFeatures(req.schoolId);
  if (req._planFeatures.includes(feature)) return next();
  return res.status(403).json({ error: 'This feature requires a higher subscription plan. Contact your school owner to upgrade.' });
});
const requireModuleAccess = (feature, access, ...roles) => asyncRoute(async (req, res, next) => {
  if (!req._planFeatures) req._planFeatures = await getSchoolPlanFeatures(req.schoolId);
  const features = req._planFeatures;
  const required = Array.isArray(feature) ? feature : [feature];
  if (!required.some(key => features.includes(key))) return res.status(403).json({ error: 'This module is not included in the school plan.' });
  if (roles.includes(req.schoolUser?.role)) return next();
  const grants = req.schoolUser?.role === 'custom_staff' ? required.map(key => req.schoolUser.custom_features?.[key]) : [];
  const allowed = access === 'view' ? grants.some(grant => ['view', 'manage', true].includes(grant)) : grants.some(grant => ['manage', true].includes(grant));
  return allowed ? next() : res.status(403).json({ error: 'Your custom role does not have access to this module.' });
});
const auth = [authenticate];

async function linkedParents(studentId, schoolDb) {
  const { data: links, error } = await schoolDb.from('parent_students').select('parent_id').eq('student_id', studentId);
  if (error) throw error;
  const ids = (links || []).map(row => row.parent_id);
  if (!ids.length) return [];
  const { data: parents, error: parentError } = await schoolDb.from('users').select('id,name,phone').in('id', ids);
  if (parentError) throw parentError;
  return parents || [];
}

// ── Parent exemptions (Exempted attendance) ─────────────────────────────────
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
function parseDispatchKey(key, schoolId, parentId) {
  const parts = String(key || '').split(':');
  if (parts.length !== 6 || parts[0] !== 'no_checkin' || parts[1] !== schoolId
      || parts[4] !== 'parent' || Number(parts[5]) !== parentId
      || !ISO_DAY.test(parts[2]) || !/^\d+$/.test(parts[3])) return null;
  return { dispatchKey: String(key), date: parts[2], studentId: Number(parts[3]) };
}
async function linkedStudent(req, res, studentId) {
  if (!Number.isInteger(studentId)) {
    res.status(400).json({ error: 'Select a child and valid dates.' });
    return null;
  }
  const { data: link, error } = await req.db.from('parent_students')
    .select('id').eq('parent_id', Number(req.schoolUser.id)).eq('student_id', studentId)
    .limit(1).maybeSingle();
  if (error) throw error;
  if (!link) {
    res.status(403).json({ error: 'You can only register exemptions for your own children.' });
    return null;
  }
  return studentId;
}
async function studentNameFor(schoolDb, studentId) {
  const { data } = await schoolDb.from('students')
    .select('id,users!students_user_id_fkey(name)').eq('id', studentId).maybeSingle();
  return data?.users?.name || 'Your child';
}
async function writeExemptedAttendance(schoolDb, exemptionId, studentId, startDate, endDate) {
  const { data: term, error: termError } = await schoolDb.from('terms')
    .select('id,start_date,end_date').eq('is_current', true).limit(1).maybeSingle();
  if (termError || !term?.id) return;
  if (term.start_date && endDate < term.start_date) return;
  if (term.end_date && startDate > term.end_date) return;
  // Never overwrite a teacher's existing mark or a date owned by another
  // exemption. The exemption_id lets cancellation remove only our own rows.
  const [{ data: legacyRows, error: legacyError }, { data: dailyRows, error: dailyError }] = await Promise.all([
    schoolDb.from('attendance').select('date').eq('student_id', studentId)
      .gte('date', startDate).lte('date', endDate),
    // The real conflict key is week/day. Legacy rows can have no
    // attendance_date, so filtering by date would miss an existing mark.
    schoolDb.from('attendance_daily').select('week_number,day_index').eq('student_id', studentId)
      .eq('term_id', term.id)
  ]);
  if (legacyError || dailyError) {
    console.warn('[exemptions] could not verify existing marks; skipping write:',
      legacyError?.message || dailyError?.message);
    return;
  }
  const occupiedLegacy = new Set((legacyRows || []).map(row => row.date));
  const occupiedDaily = new Set((dailyRows || []).map(row => `${row.week_number}:${row.day_index}`));
  const termStart = term.start_date ? Date.parse(`${term.start_date}T00:00:00Z`) : null;
  const daily = [], legacy = [];
  for (let time = Date.parse(`${startDate}T00:00:00Z`);
       time <= Date.parse(`${endDate}T00:00:00Z`); time += DAY_MS) {
    const day = new Date(time), weekday = day.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const date = day.toISOString().slice(0, 10);
    if (term.start_date && date < term.start_date) continue;
    if (term.end_date && date > term.end_date) continue;
    if (!occupiedLegacy.has(date)) {
      legacy.push({ student_id: studentId, term_id: term.id, date, status: 'exempted', exemption_id: exemptionId });
    }
    if (termStart === null || !Number.isFinite(termStart)) continue;
    const weekNumber = Math.floor((time - termStart) / (7 * DAY_MS)) + 1;
    if (weekNumber < 1 || weekNumber > 16) continue;
    if (occupiedDaily.has(`${weekNumber}:${weekday - 1}`)) continue;
    daily.push({
      student_id: studentId, term_id: term.id, week_number: weekNumber,
      day_index: weekday - 1, attendance_date: date, status: 'exempted', exemption_id: exemptionId
    });
  }
  if (legacy.length) {
    const { error } = await schoolDb.from('attendance').upsert(legacy, { onConflict: 'student_id,date' });
    if (error) console.warn('[exemptions] attendance write failed:', error.message);
  }
  if (daily.length) {
    const { error } = await schoolDb.from('attendance_daily').upsert(daily, {
      onConflict: 'student_id,term_id,week_number,day_index'
    });
    if (error) console.warn('[exemptions] daily register write failed:', error.message);
  }
}
async function clearExemptedAttendance(schoolDb, exemptionId, studentId, startDate, endDate) {
  await schoolDb.from('attendance_daily').delete()
    .eq('exemption_id', exemptionId).eq('student_id', studentId).eq('status', 'exempted')
    .gte('attendance_date', startDate).lte('attendance_date', endDate);
  await schoolDb.from('attendance').delete()
    .eq('exemption_id', exemptionId).eq('student_id', studentId).eq('status', 'exempted')
    .gte('date', startDate).lte('date', endDate);
}

function nameTokens(value) {
  return String(value || '').toLowerCase().normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ')
    .trim().split(/\s+/).filter(Boolean);
}

function namesMatch(a, b) {
  const left = nameTokens(a), right = nameTokens(b);
  if (!left.length || !right.length) return false;
  return left.every(token => right.includes(token)) || right.every(token => left.includes(token));
}

async function teacherPeriodScope(req, schoolDb) {
  const scope = {
    isAdmin: req.schoolUser.role === 'admin',
    teacherId: Number(req.schoolUser.id),
    classIds: new Set(),
    subjectIdsByClass: new Map(),
    departmentSubjectIds: new Set()
  };
  if (scope.isAdmin) return scope;
  const { data: assignments, error: assignmentError } = await schoolDb.from('teacher_subjects').select('class_id,subject_id').eq('teacher_id', scope.teacherId);
  if (assignmentError) throw assignmentError;
  for (const row of assignments || []) {
    const classId = Number(row.class_id);
    if (!scope.subjectIdsByClass.has(classId)) scope.subjectIdsByClass.set(classId, new Set());
    scope.subjectIdsByClass.get(classId).add(Number(row.subject_id));
  }
  const { data: classes, error: classError } = await schoolDb.from('teacher_classes').select('class_id').eq('teacher_id', scope.teacherId);
  if (classError) throw classError;
  for (const row of classes || []) scope.classIds.add(Number(row.class_id));
  if (req.schoolUser.staff_role === 'HOD') {
    const { data: departments, error: deptError } = await schoolDb.from('departments').select('subject_ids').eq('hod_id', scope.teacherId);
    if (deptError) throw deptError;
    for (const dept of departments || []) for (const id of dept.subject_ids || []) scope.departmentSubjectIds.add(Number(id));
  }
  return scope;
}

function canMarkPeriod(period, scope, effectiveTeacherId) {
  if (scope.isAdmin) return true;
  const classId = Number(period.class_id), subjectId = Number(period.subject_id);
  if (scope.teacherId === Number(period.teacher_id) || scope.teacherId === effectiveTeacherId) return true;
  if (scope.classIds.has(classId)) return true;
  if (scope.subjectIdsByClass.get(classId)?.has(subjectId)) return true;
  return scope.departmentSubjectIds.has(subjectId);
}

async function makePickupPinHash(pin) {
  const salt = randomBytes(16).toString('hex');
  const hash = await scryptAsync(pin, salt, 64);
  return `${salt}:${Buffer.from(hash).toString('hex')}`;
}

async function verifyPickupPin(parentId, pin, ip, schoolDb) {
  const key = `${parentId}:${ip || 'unknown'}`;
  const now = Date.now();
  let attempt = pickupPinAttempts.get(key);
  if (attempt?.lockedUntil > now) return { ok: false, locked: true };
  if (!attempt || now - attempt.windowStarted > 10 * 60_000 || attempt.lockedUntil) {
    attempt = { count: 0, windowStarted: now, lockedUntil: 0 };
    pickupPinAttempts.set(key, attempt);
  }
  const { data: parent, error } = await schoolDb.from('users').select('id,role').eq('id', parentId).maybeSingle();
  if (error) throw error;
  const { data: pinRecord, error: pinError } = parent?.role === 'parent'
    ? await schoolDb.from('parent_pickup_pins').select('pin_hash,failed_attempts,locked_until').eq('parent_id', parentId).maybeSingle()
    : { data: null, error: null };
  if (pinError) throw pinError;
  if (pinRecord?.locked_until && Date.parse(pinRecord.locked_until) > now) return { ok: false, locked: true };
  if (pinRecord?.locked_until && Date.parse(pinRecord.locked_until) <= now) {
    const { error: unlockError } = await schoolDb.from('parent_pickup_pins').update({ failed_attempts: 0, locked_until: null }).eq('parent_id', parentId);
    if (unlockError) throw unlockError;
    pinRecord.failed_attempts = 0;
    pinRecord.locked_until = null;
  }
  let valid = false;
  if (parent?.role === 'parent' && pinRecord?.pin_hash) {
    const [salt, storedHex] = String(pinRecord.pin_hash).split(':');
    if (/^[a-f0-9]{32}$/.test(salt || '') && /^[a-f0-9]{128}$/.test(storedHex || '')) {
      const calculated = Buffer.from(await scryptAsync(pin, salt, 64));
      valid = timingSafeEqual(calculated, Buffer.from(storedHex, 'hex'));
    }
  }
  if (valid) {
    pickupPinAttempts.delete(key);
    const { error: resetError } = await schoolDb.from('parent_pickup_pins').update({ failed_attempts: 0, locked_until: null }).eq('parent_id', parentId);
    if (resetError) throw resetError;
    return { ok: true };
  }
  attempt.count += 1;
  const failures = Math.max(attempt.count, Number(pinRecord?.failed_attempts || 0) + 1);
  if (failures >= 5) attempt.lockedUntil = now + 15 * 60_000;
  if (pinRecord) {
    const { error: failureError } = await schoolDb.from('parent_pickup_pins').update({
      failed_attempts: failures,
      locked_until: failures >= 5 ? new Date(now + 15 * 60_000).toISOString() : null
    }).eq('parent_id', parentId);
    if (failureError) throw failureError;
  }
  return { ok: false, locked: failures >= 5 };
}

function gateEventForClient(event) {
  if (!event) return event;
  const { id, student_id, event_type, event_at, parent_sms_status, dropoff_by_type,
    dropoff_person_name, vehicle_color, vehicle_model, vehicle_plate, notification_message } = event;
  return { id, student_id, event_type, event_at, parent_sms_status, dropoff_by_type,
    dropoff_person_name, vehicle_color, vehicle_model, vehicle_plate, notification_message };
}

function toE164(value) {
  const cleaned = String(value || '').replace(/[\s\-()]/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('+')) return cleaned;
  if (/^234\d{10}$/.test(cleaned)) return `+${cleaned}`;
  if (/^0\d{10}$/.test(cleaned)) return `+234${cleaned.slice(1)}`;
  if (/^\d{10}$/.test(cleaned)) return `+234${cleaned}`;
  return cleaned;
}

async function sendSms(to, message) {
  const sid = process.env.TWILIO_ACCOUNT_SID, secret = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM_NUMBER;
  const phone = toE164(to);
  if (!sid || !secret || !from || !phone) return { status: 'not_configured' };
  const form = new URLSearchParams({ To: phone, From: from, Body: message });
  try {
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${sid}:${secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form
    });
    if (!response.ok) return { status: 'failed', error: `SMS provider returned ${response.status}` };
    return { status: 'sent' };
  } catch (error) { return { status: 'failed', error: error?.message || 'SMS delivery failed.' }; }
}

async function deliverPush(userId, payload, schoolDb) {
  if (!vapidReady) return;
  const { data: subscriptions, error } = await schoolDb.from('push_subscriptions').select('id,subscription').eq('user_id', userId);
  if (error) throw error;
  await Promise.all((subscriptions || []).map(async row => {
    try { await webpush.sendNotification(row.subscription, JSON.stringify(payload)); }
    catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) await schoolDb.from('push_subscriptions').delete().eq('id', row.id);
      else console.error('[push] delivery failed', err.message);
    }
  }));
}

// One notification row per linked parent, plus a best-effort browser push.
// dedupe_key keeps retries from producing duplicate alerts in the panel.
async function notifyParents(parents, { kind, title, body, dedupePrefix }, schoolDb) {
  if (!parents?.length) return;
  const rows = parents.map(parent => ({
    user_id: parent.id,
    kind,
    title,
    body,
    dedupe_key: `${dedupePrefix}:parent:${parent.id}`
  }));
  const { error } = await schoolDb.from('school_notifications')
    .upsert(rows, { onConflict: 'dedupe_key', ignoreDuplicates: true });
  if (error) throw error;
  await Promise.all(parents.map(parent =>
    deliverPush(parent.id, { title, body, url: '/' }, schoolDb).catch(() => {})
  ));
}

app.get('/api/health', (_req, res) => res.json({ ok: true, pushEnabled: vapidReady, smsEnabled: !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER) }));

app.get('/api/campus/events', ...auth, requireModuleAccess(['campus_gate','hostel'], 'view', 'admin', 'teacher', 'security_guard', 'hostel_staff'), asyncRoute(async (req, res) => {
  let hostelIds = [];
  let classIds = [];
  if (req.schoolUser.role === 'hostel_staff') {
    const { data, error } = await req.db.from('hostel_staff_assignments').select('hostel_id').eq('user_id', req.schoolUser.id);
    if (error) throw error;
    hostelIds = (data || []).map(row => Number(row.hostel_id));
  }
  if (req.schoolUser.role === 'teacher') {
    const [subjectRows, classRows] = await Promise.all([
      req.db.from('teacher_subjects').select('class_id').eq('teacher_id', req.schoolUser.id),
      req.db.from('teacher_classes').select('class_id').eq('teacher_id', req.schoolUser.id)
    ]);
    if (subjectRows.error) throw subjectRows.error;
    if (classRows.error) throw classRows.error;
    classIds = [...new Set([...(subjectRows.data || []), ...(classRows.data || [])].map(row => Number(row.class_id)))];
  }
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  const client = { userId: Number(req.schoolUser.id), role: req.schoolUser.role, schoolId: req.schoolId, hostelIds, classIds, customFeatures: req.schoolUser.custom_features || {}, features: req._planFeatures || [], res };
  campusEventClients.add(client);
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  send('ready', { ok: true });
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 25_000);
  res.on('close', () => { clearInterval(heartbeat); campusEventClients.delete(client); });
}));

db.channel('hma-campus-api-events')
  .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'students' }, payload => {
    const event = { studentId: payload.new?.id, residenceStatus: payload.new?.residence_status, hostelId: payload.new?.hostel_id };
    if (!event.studentId) return;
    for (const client of campusEventClients) {
      if (String(payload.new?.school_id) !== client.schoolId) continue;
      if (!client.features.includes('hostel')) continue;
      const allowed = client.role === 'admin' || client.role === 'security_guard'
        || client.role === 'teacher' && client.classIds.includes(Number(payload.new?.class_id))
        || client.role === 'hostel_staff' && (client.hostelIds.includes(Number(payload.new?.hostel_id)) || client.hostelIds.includes(Number(payload.old?.hostel_id)));
      if (allowed) client.res.write(`event: residence-updated\ndata: ${JSON.stringify(event)}\n\n`);
    }
  })
  .on('postgres_changes', { event: '*', schema: 'public', table: 'gate_events' }, payload => {
    for (const client of campusEventClients) {
      if (String(payload.new?.school_id) !== client.schoolId) continue;
      if (!client.features.includes('campus_gate')) continue;
      const allowed = ['admin', 'security_guard'].includes(client.role)
        || client.role === 'custom_staff' && ['view', 'manage'].includes(client.customFeatures?.campus_gate);
      if (allowed) client.res.write(`event: gate-event\ndata: ${JSON.stringify({ studentId: payload.new?.student_id, eventType: payload.new?.event_type, eventAt: payload.new?.event_at })}\n\n`);
    }
  })
  .on('postgres_changes', { event: '*', schema: 'public', table: 'hostel_presence_events' }, payload => {
    const event = { studentId: payload.new?.student_id, hostelId: Number(payload.new?.hostel_id), eventType: payload.new?.event_type };
    for (const client of campusEventClients) {
      if (String(payload.new?.school_id) !== client.schoolId) continue;
      if (!client.features.includes('hostel')) continue;
      if (client.role === 'admin' || client.role === 'hostel_staff' && client.hostelIds.includes(event.hostelId)
        || client.role === 'custom_staff' && ['view', 'manage'].includes(client.customFeatures?.hostel)) {
        client.res.write(`event: hostel-event\ndata: ${JSON.stringify(event)}\n\n`);
      }
    }
  })
  .on('postgres_changes', { event: '*', schema: 'public', table: 'timetable_swaps' }, async payload => {
    if (!payload.new?.school_id) return;
    const event = { timetableId: payload.new?.timetable_id, teacherId: payload.new?.covering_teacher_id };
    const { data: period } = await createSchoolDb(String(payload.new?.school_id)).from('timetables').select('teacher_id').eq('id', event.timetableId).maybeSingle();
    for (const client of campusEventClients) {
      if (String(payload.new?.school_id) !== client.schoolId) continue;
      if (client.role === 'admin' || client.role === 'teacher' && (Number(payload.new?.covering_teacher_id) === client.userId || Number(payload.new?.requested_by) === client.userId || Number(period?.teacher_id) === client.userId)) {
        client.res.write(`event: swap-updated\ndata: ${JSON.stringify(event)}\n\n`);
      }
    }
  })
  .subscribe(status => { if (status === 'CHANNEL_ERROR') console.error('[realtime] campus event feed failed to subscribe'); });
app.get('/api/push/vapid-public-key', (_req, res) => vapidReady
  ? res.json({ publicKey: process.env.VAPID_PUBLIC_KEY }) : res.status(503).json({ error: 'Push notifications are not configured.' }));

app.post('/api/push/subscribe', ...auth, requireFeature('push'), asyncRoute(async (req, res) => {
  const subscription = req.body?.subscription;
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) return res.status(400).json({ error: 'Invalid push subscription.' });
  const { data: existing, error: existingError } = await req.db.from('push_subscriptions').select('user_id').eq('endpoint', subscription.endpoint).maybeSingle();
  if (existingError) throw existingError;
  if (existing && Number(existing.user_id) !== Number(req.schoolUser.id)) return res.status(409).json({ error: 'This notification endpoint is already registered to another school user.' });
  const { error } = await req.db.from('push_subscriptions').upsert({
    user_id: req.schoolUser.id, endpoint: subscription.endpoint, subscription, updated_at: new Date().toISOString()
  }, { onConflict: 'endpoint' });
  if (error) throw error;
  res.status(204).end();
}));
app.delete('/api/push/subscribe', ...auth, requireFeature('push'), asyncRoute(async (req, res) => {
  const endpoint = String(req.body?.endpoint || '');
  if (!endpoint) return res.status(400).json({ error: 'Subscription endpoint required.' });
  const { error } = await req.db.from('push_subscriptions').delete().eq('user_id', req.schoolUser.id).eq('endpoint', endpoint);
  if (error) throw error;
  res.status(204).end();
}));

app.get('/api/campus/roster', ...auth, requireFeature('campus_gate'), requireModuleAccess(['campus_gate','security_guard','pickup_alerts'], 'view', 'admin', 'security_guard'), asyncRoute(async (req, res) => {
  const { data, error } = await req.db.from('students').select('id,admission_no,class_id,residence_status,status,users!students_user_id_fkey(name),classes(class_name)')
    .eq('residence_status', 'DAY_STUDENT').neq('status', 'archived').order('admission_no');
  if (error) throw error;
  const ids = (data || []).map(row => row.id);
  const { data: links, error: linksError } = ids.length
    ? await req.db.from('parent_students').select('student_id,parent_id').in('student_id', ids)
    : { data: [], error: null };
  if (linksError) throw linksError;
  const parentIds = [...new Set((links || []).map(row => row.parent_id))];
  const { data: guardians, error: guardiansError } = parentIds.length
    ? await req.db.from('users').select('id,name,role').in('id', parentIds).eq('role', 'parent')
    : { data: [], error: null };
  if (guardiansError) throw guardiansError;
  const guardianById = new Map((guardians || []).map(parent => [String(parent.id), { id: parent.id, name: parent.name }]));
  const guardiansByStudent = new Map();
  for (const link of links || []) {
    const guardian = guardianById.get(String(link.parent_id));
    if (!guardian) continue;
    const list = guardiansByStudent.get(String(link.student_id)) || [];
    list.push(guardian);
    guardiansByStudent.set(String(link.student_id), list);
  }
  const { data: events, error: eventError } = ids.length
    ? await req.db.from('gate_events').select('student_id,event_type,event_at,parent_sms_status,vehicle_color,vehicle_model,vehicle_plate,dropoff_person_name,notification_message').in('student_id', ids).order('event_at', { ascending: false })
    : { data: [], error: null };
  if (eventError) throw eventError;
  const latest = new Map();
  for (const event of events || []) if (!latest.has(String(event.student_id))) latest.set(String(event.student_id), event);
  res.json((data || []).map(student => ({ ...student, guardians: guardiansByStudent.get(String(student.id)) || [], last_gate_event: latest.get(String(student.id)) || null })));
}));

app.get('/api/hostels', ...auth, requireFeature('hostel'), requireModuleAccess('hostel', 'view', 'admin', 'hostel_staff'), asyncRoute(async (req, res) => {
  const { data, error } = await req.db.from('hostels').select('id,name,active').eq('active', true).order('name');
  if (error) throw error;
  if (req.schoolUser.role === 'admin') return res.json(data || []);
  const { data: links, error: linkError } = await req.db.from('hostel_staff_assignments').select('hostel_id').eq('user_id', req.schoolUser.id);
  if (linkError) throw linkError;
  const ids = (links || []).map(row => row.hostel_id);
  res.json((data || []).filter(h => ids.includes(h.id)));
}));

app.post('/api/hostels', ...auth, requireFeature('hostel'), requireModuleAccess('hostel', 'manage', 'admin'), asyncRoute(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name || name.length > 80) return res.status(400).json({ error: 'Enter a hostel name up to 80 characters.' });
  const { data, error } = await req.db.from('hostels').insert({ name }).select().single();
  if (error?.code === '23505') return res.status(409).json({ error: 'A hostel with this name already exists.' });
  if (error) throw error;
  res.status(201).json(data);
}));

app.post('/api/hostels/:id/staff', ...auth, requireFeature('hostel'), requireRoles('admin'), asyncRoute(async (req, res) => {
  const hostelId = Number(req.params.id), userId = Number(req.body?.userId);
  if (![hostelId, userId].every(Number.isInteger)) return res.status(400).json({ error: 'Choose a hostel and hostel supervisor.' });
  const { data: user, error: userError } = await req.db.from('users').select('id,role').eq('id', userId).maybeSingle();
  if (userError) throw userError;
  if (!user || user.role !== 'hostel_staff') return res.status(400).json({ error: 'Assign a user with the Hostel Supervisor role.' });
  const { error } = await req.db.from('hostel_staff_assignments').upsert({ hostel_id: hostelId, user_id: userId }, { onConflict: 'hostel_id,user_id' });
  if (error) throw error;
  res.status(204).end();
}));

app.post('/api/users/campus-staff', ...auth, requireFullAdmin, asyncRoute(async (req, res) => {
  const name = String(req.body?.name || '').trim(), email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || ''), phone = String(req.body?.phone || '').trim() || null;
  const role = req.body?.role, initials = String(req.body?.initials || '').slice(0, 4);
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || !['security_guard', 'hostel_staff'].includes(role)) {
    return res.status(400).json({ error: 'Enter a name, valid email, password of at least eight characters and a campus staff role.' });
  }
  // Operational staff roles are explicit entitlements. The campus gate is
  // Premium-only, so add-on guard/pickup flags cannot substitute for it.
  const staffFeatures = await getSchoolPlanFeatures(req.schoolId);
  if (role === 'security_guard' && !staffFeatures.includes('campus_gate')) {
    return res.status(403).json({ error: 'Security Guard accounts require the Premium campus gate feature on this school’s plan.' });
  }
  if (role === 'hostel_staff' && !staffFeatures.includes('hostel')) {
    return res.status(403).json({ error: 'Hostel Supervisor accounts require the hostel feature on this school’s plan.' });
  }
  const { data: created, error: authError } = await db.auth.admin.createUser({
    email, password, email_confirm: true, user_metadata: { full_name: name, school_admin_created: true }
  });
  if (authError) return res.status(409).json({ error: authError.message || 'Could not create the account.' });
  const { data, error } = await req.db.from('users').insert({
    auth_user_id: created.user.id, name, email, role, staff_role: null, phone,
    initials, tone: 'blue', is_mentor: false
  }).select('id,name,email,role,phone,initials,tone').single();
  if (error) {
    await db.auth.admin.deleteUser(created.user.id).catch(() => {});
    if (error.code === '23505') return res.status(409).json({ error: 'A school account with this email already exists.' });
    throw error;
  }
  try {
    await createSchoolMembership(Number(data.id), role, req.schoolId);
  } catch (membershipError) {
    await rollbackCreatedAccount(Number(data.id), created.user.id, req.schoolId).catch(() => {});
    throw membershipError;
  }
  res.status(201).json(data);
}));

app.post('/api/users', ...auth, requireFullAdmin, asyncRoute(async (req, res) => {
  const name = String(req.body?.name || '').trim(), email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || ''), role = req.body?.role;
  const allowedRoles = ['admin', 'teacher', 'student', 'parent', 'custom_staff'];
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || !allowedRoles.includes(role)) {
    return res.status(400).json({ error: 'Enter a name, valid email, password of at least eight characters and a supported role.' });
  }
  let customTitle = null;
  let customFeatures = {};
  if (role === 'custom_staff') {
    const title = String(req.body?.custom_title || '').trim();
    const requested = req.body?.custom_features;
    if (!title || title.length > 60 || !requested || typeof requested !== 'object' || Array.isArray(requested)) {
      return res.status(400).json({ error: 'Add a staff title and choose at least one supported feature.' });
    }
    const staffModules = new Set(['people','classes','subjects','timetable','attendance','grades','report_cards','promotion','fees','assignments','lms','analytics','leaderboards','parent_attendance','push','campus_gate','security_guard','pickup_alerts','hostel']);
    const selected = Object.entries(requested);
    if (!selected.length || selected.some(([feature, access]) => !staffModules.has(feature) || !['view','manage',true].includes(access))) return res.status(400).json({ error: 'Choose supported school modules and set each to View or Manage.' });
    const manageableModules = new Set(['classes','subjects','timetable','attendance','grades','promotion','fees','assignments','lms','push','campus_gate','hostel']);
    if (selected.some(([feature, access]) => (access === 'manage' || access === true) && !manageableModules.has(feature))) return res.status(400).json({ error: 'Manage access is not available for one of the selected view-only modules.' });
    const schoolFeatures = await getSchoolPlanFeatures(req.schoolId);
    if (selected.some(([feature]) => !schoolFeatures.includes(feature))) return res.status(403).json({ error: 'The selected feature is not included in this school’s plan.' });
    customTitle = title;
    customFeatures = Object.fromEntries(selected.map(([feature, access]) => [feature, access === true ? 'manage' : access]));
  }
  const { data: created, error: authError } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name, school_admin_created: true } });
  if (authError) return res.status(409).json({ error: authError.message || 'Could not create the account.' });
  const { data, error } = await req.db.from('users').insert({
    auth_user_id: created.user.id, name, email, role, staff_role: req.body?.staff_role || null,
    phone: req.body?.phone || null, tone: req.body?.tone || 'blue', initials: req.body?.initials || name.slice(0, 2).toUpperCase(),
    is_mentor: !!req.body?.is_mentor, mentor_subject: req.body?.mentor_subject || null, mentor_bio: req.body?.mentor_bio || null,
    custom_title: customTitle, custom_features: customFeatures
  }).select('id,name,email,role,staff_role,phone,initials,tone,is_mentor,mentor_subject,mentor_bio,custom_title,custom_features').single();
  if (error) {
    await db.auth.admin.deleteUser(created.user.id).catch(() => {});
    if (error.code === '23505') return res.status(409).json({ error: 'A school account with this email already exists.' });
    throw error;
  }
  try {
    await createSchoolMembership(Number(data.id), role, req.schoolId);
  } catch (membershipError) {
    await rollbackCreatedAccount(Number(data.id), created.user.id, req.schoolId).catch(() => {});
    throw membershipError;
  }
  res.status(201).json(data);
}));

app.post('/api/users/:id/password', ...auth, requireRoles('admin', 'teacher'), asyncRoute(async (req, res) => {
  const userId = Number(req.params.id), password = String(req.body?.password || '');
  if (!Number.isInteger(userId) || password.length < 8) return res.status(400).json({ error: 'Use a password with at least eight characters.' });
  const { data: user, error } = await req.db.from('users').select('id,auth_user_id,role').eq('id', userId).maybeSingle();
  if (error) throw error;
  if (!user || !user.auth_user_id) return res.status(404).json({ error: 'Account is not linked to Supabase Auth.' });
  if (req.schoolUser.role !== 'admin') {
    if (req.schoolUser.role !== 'teacher' || req.schoolUser.staff_role !== 'Class Teacher') {
      return res.status(403).json({ error: 'Only an administrator or the student’s class teacher may reset this password.' });
    }
    if (user.role !== 'student') return res.status(403).json({ error: 'Teachers may reset passwords only for students in their classes.' });
    const { data: student, error: studentError } = await req.db.from('students').select('class_id').eq('user_id', user.id).maybeSingle();
    if (studentError) throw studentError;
    if (!student) return res.status(403).json({ error: 'This account is not a student in a class.' });
    const { data: assignment, error: assignmentError } = await req.db.from('teacher_classes').select('class_id').eq('teacher_id', req.schoolUser.id).eq('class_id', student?.class_id).maybeSingle();
    if (assignmentError) throw assignmentError;
    if (!assignment) return res.status(403).json({ error: 'This student is not in one of your classes.' });
  }
  const { error: updateError } = await db.auth.admin.updateUserById(user.auth_user_id, { password });
  if (updateError) return res.status(400).json({ error: updateError.message || 'Password update failed.' });
  res.status(204).end();
}));

app.post('/api/students/:id/residence', ...auth, requireFeature('hostel'), requireModuleAccess('hostel', 'manage', 'admin', 'hostel_staff'), asyncRoute(async (req, res) => {
  const studentId = Number(req.params.id), residence = req.body?.residenceStatus, hostelId = req.body?.hostelId ? Number(req.body.hostelId) : null;
  if (!Number.isInteger(studentId) || !['BOARDER', 'DAY_STUDENT'].includes(residence) || residence === 'BOARDER' && !Number.isInteger(hostelId)) return res.status(400).json({ error: 'Boarders must be assigned to a hostel.' });
  if (residence === 'BOARDER' && !['admin', 'custom_staff'].includes(req.schoolUser.role)) {
    const { data: assignment, error: assignmentError } = await req.db.from('hostel_staff_assignments').select('id').eq('hostel_id', hostelId).eq('user_id', req.schoolUser.id).maybeSingle();
    if (assignmentError) throw assignmentError;
    if (!assignment) return res.status(403).json({ error: 'You are not assigned to this hostel.' });
  }
  const { data, error } = await req.db.from('students').update({ residence_status: residence, hostel_id: residence === 'BOARDER' ? hostelId : null }).eq('id', studentId).select('id,residence_status,hostel_id').maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ error: 'Student not found.' });
  res.json(data);
}));

app.get('/api/timetable-swaps', ...auth, requireRoles('admin', 'teacher'), asyncRoute(async (req, res) => {
  let query = req.db.from('timetable_swaps').select('*,timetables(class_id,subject_id,time_slot_id,teacher_id,subjects(name),classes(class_name)),covering:users!timetable_swaps_covering_teacher_id_fkey(name),requester:users!timetable_swaps_requested_by_fkey(name)').order('created_at', { ascending: false }).limit(100);
  if (req.schoolUser.role !== 'admin') query = query.or(`requested_by.eq.${req.schoolUser.id},covering_teacher_id.eq.${req.schoolUser.id}`);
  const { data, error } = await query;
  if (error) throw error;
  res.json(data || []);
}));

app.get('/api/teacher/periods', ...auth, requireRoles('admin', 'teacher'), asyncRoute(async (req, res) => {
  const now = new Date(), weekday = localParts(now).weekday, date = dayKey(now);
  const termId = await currentTermId(req.db);
  if (!termId) return res.json([]);
  const { data: slots, error: slotError } = await req.db.from('time_slots').select('id,start_time,end_time').eq('day_of_week', weekday).order('start_time');
  if (slotError) throw slotError;
  if (!(slots || []).length) return res.json([]);
  const scope = await teacherPeriodScope(req, req.db);
  const { data: periods, error } = await req.db.from('timetables').select('id,class_id,subject_id,teacher_id,time_slot_id,subjects(name),classes(class_name)').eq('term_id', termId).in('time_slot_id', slots.map(s => s.id));
  if (error) throw error;
  const results = [];
  for (const period of periods || []) {
    const { data: swap } = await req.db.from('timetable_swaps').select('covering_teacher_id,status').eq('timetable_id', period.id).eq('effective_date', date).eq('status', 'approved').order('decided_at', { ascending: false }).limit(1).maybeSingle();
    const effectiveTeacherId = Number(swap?.covering_teacher_id || period.teacher_id);
    if (!canMarkPeriod(period, scope, effectiveTeacherId)) continue;
    const { data: students, error: studentsError } = await req.db.from('students').select('id,admission_no,users!students_user_id_fkey(name)').eq('class_id', period.class_id).neq('status', 'archived').order('admission_no');
    if (studentsError) throw studentsError;
    const { data: attendance, error: attendanceError } = await req.db.from('class_period_attendance').select('student_id,status').eq('timetable_id', period.id).eq('attendance_date', date);
    if (attendanceError) throw attendanceError;
    const marks = new Map((attendance || []).map(a => [String(a.student_id), a.status]));
    const slot = slots.find(s => Number(s.id) === Number(period.time_slot_id));
    results.push({ ...period, effectiveTeacherId, slot, students: (students || []).map(s => ({ id: s.id, name: s.users?.name, admission_no: s.admission_no, status: marks.get(String(s.id)) || null })) });
  }
  results.sort((a, b) => String(a.slot.start_time).localeCompare(String(b.slot.start_time)));
  res.json(results);
}));

app.post('/api/gate/pickup-pin', ...auth, requireFeature('campus_gate'), requireRoles('parent'), asyncRoute(async (req, res) => {
  // PIN setup is self-service only. Never accept a client-supplied parent ID,
  // including from an admin: the authenticated school user is the subject and
  // the scoped client keeps the write inside that school.
  const userId = Number(req.schoolUser.id);
  const pin = String(req.body?.pin || '');
  if (!Number.isInteger(userId) || !/^\d{6}$/.test(pin)) return res.status(400).json({ error: 'Enter a six-digit pickup PIN.' });
  const { data: parent, error: parentError } = await req.db.from('users').select('id,role').eq('id', userId).maybeSingle();
  if (parentError) throw parentError;
  if (!parent || parent.role !== 'parent') return res.status(403).json({ error: 'Only a parent account can set a pickup PIN.' });
  const pinHash = await makePickupPinHash(pin);
  const { error } = await req.db.from('parent_pickup_pins').upsert({ parent_id: userId, pin_hash: pinHash, failed_attempts: 0, locked_until: null, updated_at: new Date().toISOString() }, { onConflict: 'parent_id' });
  if (error) throw error;
  for (const key of pickupPinAttempts.keys()) if (key.startsWith(`${userId}:`)) pickupPinAttempts.delete(key);
  res.status(204).end();
}));

// Parent exemptions: advance notice marks the dates Exempted and stops the
// noon alert. Every student is re-checked against the authenticated parent.
app.get('/api/parent/exemptions', ...auth, requireRoles('parent'), asyncRoute(async (req, res) => {
  const { data, error } = await req.db.from('parent_exemptions')
    .select('id,student_id,start_date,end_date,reason,status')
    .eq('parent_id', Number(req.schoolUser.id)).eq('status', 'active')
    .order('start_date', { ascending: false }).limit(50);
  if (error) throw error;
  const ids = [...new Set((data || []).map(row => Number(row.student_id)))];
  const names = new Map();
  if (ids.length) {
    const { data: students } = await req.db.from('students')
      .select('id,users!students_user_id_fkey(name)').in('id', ids);
    for (const student of students || []) names.set(Number(student.id), student.users?.name || 'Your child');
  }
  res.json((data || []).map(row => ({
    id: row.id, studentId: row.student_id,
    studentName: names.get(Number(row.student_id)) || 'Your child',
    startDate: row.start_date, endDate: row.end_date, reason: row.reason, status: row.status
  })));
}));

app.post('/api/parent/exemptions', ...auth, requireRoles('parent'), asyncRoute(async (req, res) => {
  const studentId = Number(req.body?.studentId);
  const startDate = String(req.body?.startDate || ''), endDate = String(req.body?.endDate || '');
  const reason = String(req.body?.reason || '').trim().slice(0, 280);
  if (!ISO_DAY.test(startDate) || !ISO_DAY.test(endDate) || endDate < startDate
      || startDate < dayKey(new Date())
      || (new Date(`${endDate}T00:00:00Z`).getTime() - new Date(`${startDate}T00:00:00Z`).getTime()) / DAY_MS > 60) {
    return res.status(400).json({ error: 'Choose a date range from today, up to 60 days ahead.' });
  }
  if (!await linkedStudent(req, res, studentId)) return;
  const { data: exemption, error } = await req.db.from('parent_exemptions').insert({
    student_id: studentId, parent_id: Number(req.schoolUser.id),
    start_date: startDate, end_date: endDate, reason: reason || null
  }).select('id').single();
  if (error) throw error;
  const name = await studentNameFor(req.db, studentId);
  const body = `${name} is exempted from ${startDate} to ${endDate}.${reason ? ` Reason: ${reason}` : ''}`;
  await req.db.from('school_notifications').upsert({
    user_id: null, kind: 'exemption', title: 'Exemption registered', body,
    dedupe_key: `exemption:${req.schoolId}:${exemption.id}`
  }, { onConflict: 'dedupe_key', ignoreDuplicates: true });
  await writeExemptedAttendance(req.db, Number(exemption.id), studentId, startDate, endDate);
  res.status(201).json({ id: exemption.id });
}));

app.delete('/api/parent/exemptions/:id', ...auth, requireRoles('parent'), asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid exemption.' });
  const { data: exemption, error } = await req.db.from('parent_exemptions')
    .select('id,student_id,start_date,end_date,status')
    .eq('id', id).eq('parent_id', Number(req.schoolUser.id)).maybeSingle();
  if (error) throw error;
  if (!exemption) return res.status(404).json({ error: 'Exemption not found.' });
  if (exemption.status === 'active') {
    const { error: updateError } = await req.db.from('parent_exemptions')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', id);
    if (updateError) throw updateError;
    await clearExemptedAttendance(req.db, Number(exemption.id), Number(exemption.student_id), exemption.start_date, exemption.end_date);
  }
  res.status(204).end();
}));

app.get('/api/parent/absence-alerts', ...auth, requireRoles('parent'), asyncRoute(async (req, res) => {
  const parentId = Number(req.schoolUser.id);
  const { data: dispatches, error } = await req.db.from('notification_dispatches')
    .select('dispatch_key').eq('notification_type', 'no_checkin_by_noon')
    .eq('user_id', parentId).order('dispatch_key', { ascending: false }).limit(40);
  if (error) throw error;
  const parsed = (dispatches || []).map(row => parseDispatchKey(row.dispatch_key, String(req.schoolId), parentId)).filter(Boolean);
  const keys = parsed.map(row => row.dispatchKey);
  const acknowledged = new Set(), names = new Map();
  if (keys.length) {
    const [{ data: acks }, { data: students }] = await Promise.all([
      req.db.from('parent_absence_acknowledgements').select('dispatch_key').in('dispatch_key', keys),
      req.db.from('students').select('id,users!students_user_id_fkey(name)')
        .in('id', [...new Set(parsed.map(row => row.studentId))])
    ]);
    for (const ack of acks || []) acknowledged.add(ack.dispatch_key);
    for (const student of students || []) names.set(Number(student.id), student.users?.name || 'Your child');
  }
  res.json(parsed.slice(0, 20).map(row => ({
    dispatchKey: row.dispatchKey, studentId: row.studentId,
    studentName: names.get(row.studentId) || 'Your child',
    date: row.date, acknowledged: acknowledged.has(row.dispatchKey)
  })));
}));

app.post('/api/parent/absence-alerts/ack', ...auth, requireRoles('parent'), asyncRoute(async (req, res) => {
  const key = String(req.body?.dispatchKey || '');
  const parentId = Number(req.schoolUser.id);
  const parsed = parseDispatchKey(key, String(req.schoolId), parentId);
  if (!parsed) return res.status(400).json({ error: 'Invalid attendance alert.' });
  if (!await linkedStudent(req, res, parsed.studentId)) return;
  const { data: dispatch, error: dispatchError } = await req.db.from('notification_dispatches')
    .select('dispatch_key').eq('dispatch_key', key).eq('user_id', parentId)
    .eq('notification_type', 'no_checkin_by_noon').limit(1).maybeSingle();
  if (dispatchError) throw dispatchError;
  if (!dispatch) return res.status(404).json({ error: 'Attendance alert not found.' });
  const { error } = await req.db.from('parent_absence_acknowledgements').upsert({
    dispatch_key: key, student_id: parsed.studentId, parent_id: parentId, absence_date: parsed.date
  }, { onConflict: 'dispatch_key', ignoreDuplicates: true });
  if (error) throw error;
  await req.db.from('school_notifications').update({ read_at: new Date().toISOString() })
    .eq('dedupe_key', key).eq('user_id', parentId);
  const name = await studentNameFor(req.db, parsed.studentId);
  await req.db.from('school_notifications').upsert({
    user_id: null, kind: 'absence_alert_confirmed', title: 'Attendance alert confirmed',
    body: `${name} was absent on ${parsed.date}. The parent confirmed after the noon alert.`,
    dedupe_key: `absence_ack:${req.schoolId}:${key}`
  }, { onConflict: 'dedupe_key', ignoreDuplicates: true });
  res.status(204).end();
}));

app.post('/api/gate/checkin', ...auth, requireFeature('campus_gate'), requireModuleAccess(['campus_gate','security_guard','pickup_alerts'], 'manage', 'admin', 'security_guard'), asyncRoute(async (req, res) => {
  const studentName = String(req.body?.studentName || '').trim().slice(0, 100);
  const admissionNumber = String(req.body?.admissionNumber || '').trim().slice(0, 40);
  const idempotencyKey = String(req.body?.idempotencyKey || '');
  if (!studentName || !admissionNumber) return res.status(400).json({ error: 'Enter the student name and admission number.' });
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) return res.status(400).json({ error: 'Refresh the form and try again.' });
  const { data: duplicate, error: duplicateError } = await req.db.from('gate_events').select('*').eq('idempotency_key', idempotencyKey).eq('school_id', req.schoolId).maybeSingle();
  if (duplicateError) throw duplicateError;
  if (duplicate) return res.status(200).json(gateEventForClient(duplicate));
  const { data: matches, error: studentError } = await req.db.from('students').select('id,admission_no,status,residence_status,users!students_user_id_fkey(name)').eq('admission_no', admissionNumber).eq('school_id', req.schoolId).limit(5);
  if (studentError) throw studentError;
  const student = (matches || []).find(row => String(row.admission_no).trim() === admissionNumber);
  if (!student || student.status === 'archived') return res.status(404).json({ error: 'Active student not found for that admission number.' });
  if (student.residence_status !== 'DAY_STUDENT') return res.status(409).json({ error: 'Gate check-in is only for day students.' });
  const storedName = student.users?.name || '';
  if (storedName && !namesMatch(storedName, studentName)) return res.status(400).json({ error: 'The student name does not match that admission number.' });
  const { data: event, error } = await req.db.from('gate_events').insert({
    student_id: student.id, event_type: 'arrival', method: 'manual', recorded_by: req.schoolUser.id,
    idempotency_key: idempotencyKey, school_id: req.schoolId
  }).select().single();
  if (error?.code === '23505') {
    const { data: existing } = await req.db.from('gate_events').select('*').eq('idempotency_key', idempotencyKey).eq('school_id', req.schoolId).maybeSingle();
    if (existing) return res.status(200).json(gateEventForClient(existing));
  }
  if (error) throw error;
  const time = new Intl.DateTimeFormat('en-NG', { timeZone: timezone, hour: 'numeric', minute: '2-digit' }).format(new Date(event.event_at));
  const prefix = await schoolAlertPrefix(req.schoolId);
  const message = `${prefix}${storedName || studentName} has arrived at school by ${time}.`;
  const parents = await linkedParents(student.id, req.db);
  const sends = await Promise.all(parents.filter(parent => parent.phone).map(parent => sendSms(parent.phone, message)));
  const statuses = sends.map(result => result.status);
  const smsStatus = !statuses.length ? 'not_configured' : statuses.includes('failed') ? 'failed' : 'sent';
  const smsError = sends.find(result => result.error)?.error || null;
  const { data: updated } = await req.db.from('gate_events').update({
    notification_message: message, parent_sms_status: smsStatus, parent_sms_error: smsError
  }).eq('id', event.id).eq('school_id', req.schoolId).select().single();
  await notifyParents(parents, { kind: 'gate_arrival', title: 'School gate update', body: message, dedupePrefix: `gate:${event.id}:arrival` }, req.db);
  res.status(201).json(gateEventForClient(updated));
}));

app.post('/api/gate/events', ...auth, requireFeature('campus_gate'), requireModuleAccess(['campus_gate','security_guard','pickup_alerts'], 'manage', 'admin', 'security_guard'), asyncRoute(async (req, res) => {
  const body = req.body || {};
  const studentId = Number(body.studentId), eventType = body.eventType, method = body.method || 'manual';
  const actorType = body.dropoffByType, parentId = Number(body.parentId);
  const caregiverName = String(body.caregiverName || '').trim().slice(0, 100);
  const vehicleColor = String(body.vehicleColor || '').trim().slice(0, 40);
  const vehicleModel = String(body.vehicleModel || '').trim().slice(0, 80);
  const vehiclePlate = String(body.vehiclePlate || '').trim().toUpperCase().replace(/\s+/g, ' ').slice(0, 20);
  const pin = String(body.pickupPin || '');
  const idempotencyKey = String(body.idempotencyKey || '');
  if (!Number.isInteger(studentId) || !['arrival', 'pickup'].includes(eventType) || !['manual', 'qr', 'rfid'].includes(method)) return res.status(400).json({ error: 'Student, gate action and capture method are required.' });
  if (!['parent', 'non_parent'].includes(actorType) || !Number.isInteger(parentId)) return res.status(400).json({ error: 'Choose who brought the student and the linked parent.' });
  if (!vehicleColor || !vehicleModel || vehiclePlate.length < 2 || !/^[A-Z0-9][A-Z0-9 -]{1,19}$/.test(vehiclePlate)) return res.status(400).json({ error: 'Enter the vehicle color, model and a valid plate number.' });
  if (actorType === 'non_parent' && (!caregiverName || !/^\d{6}$/.test(pin))) return res.status(400).json({ error: 'Enter the authorized adult’s name and the parent’s six-digit pickup PIN.' });
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) return res.status(400).json({ error: 'Refresh the form and try again.' });
  const { data: duplicate, error: duplicateError } = await req.db.from('gate_events').select('*').eq('idempotency_key', idempotencyKey).maybeSingle();
  if (duplicateError) throw duplicateError;
  if (duplicate) return res.status(200).json(gateEventForClient(duplicate));
  const { data: student, error: studentError } = await req.db.from('students').select('id,residence_status,status,users!students_user_id_fkey(name)').eq('id', studentId).maybeSingle();
  if (studentError) throw studentError;
  if (!student || student.status === 'archived') return res.status(404).json({ error: 'Active student not found.' });
  if (student.residence_status !== 'DAY_STUDENT') return res.status(409).json({ error: 'Vehicle gate check-in is only for day students.' });
  const parents = await linkedParents(studentId, req.db);
  const selectedParent = parents.find(parent => Number(parent.id) === parentId);
  if (!selectedParent) return res.status(403).json({ error: 'That parent is not linked to this student.' });
  if (actorType === 'non_parent') {
    const verification = await verifyPickupPin(parentId, pin, req.ip, req.db);
    if (verification.locked) return res.status(429).json({ error: 'Too many incorrect PIN attempts. Try again in 15 minutes.' });
    if (!verification.ok) return res.status(403).json({ error: 'The pickup PIN is incorrect or has not been set by this parent.' });
  }
  const recordedPerson = actorType === 'parent' ? selectedParent.name : caregiverName;
  const { data: event, error } = await req.db.from('gate_events').insert({
    student_id: studentId, event_type: eventType, method, recorded_by: req.schoolUser.id,
    dropoff_by_type: actorType, dropoff_parent_id: parentId, dropoff_person_name: recordedPerson,
    vehicle_color: vehicleColor, vehicle_model: vehicleModel, vehicle_plate: vehiclePlate,
    idempotency_key: idempotencyKey
  }).select().single();
  if (error?.code === '23505') {
    const { data: existing } = await req.db.from('gate_events').select('*').eq('idempotency_key', idempotencyKey).eq('school_id', req.schoolId).maybeSingle();
    if (existing) return res.status(200).json(gateEventForClient(existing));
  }
  if (error) throw error;
  const time = new Intl.DateTimeFormat('en-NG', { timeZone: timezone, hour: 'numeric', minute: '2-digit' }).format(new Date(event.event_at));
  const studentName = student.users?.name || 'Student';
  const prefix = await schoolAlertPrefix(req.schoolId);
  let message;
  if (eventType === 'arrival') {
    message = `${prefix}${studentName} has arrived at school by ${time}.`;
  } else {
    // Pickup SMS: name, leave time, and attended / (attended + missed) for that day.
    const eventDate = new Date(event.event_at);
    const attendanceDate = dayKey(eventDate);
    const { data: marks } = await req.db.from('class_period_attendance').select('status').eq('student_id', studentId).eq('attendance_date', attendanceDate);
    const totalClasses = (marks || []).length;
    let attendanceLine = '';
    if (totalClasses > 0) {
      const attended = (marks || []).filter(m => m.status === 'present' || m.status === 'late').length;
      attendanceLine = ` Attended ${attended} out of ${totalClasses} classes today.`;
    }
    message = `${prefix}${studentName} has left school by ${time}.${attendanceLine}`;
  }
  const sends = await Promise.all(parents.filter(parent => parent.phone).map(parent => sendSms(parent.phone, message)));
  const statuses = sends.map(result => result.status);
  const smsStatus = !statuses.length ? 'not_configured' : statuses.includes('failed') ? 'failed' : 'sent';
  const smsError = sends.find(result => result.error)?.error || null;
  const { data: updated, error: updateError } = await req.db.from('gate_events').update({
    notification_message: message, parent_sms_status: smsStatus, parent_sms_error: smsError
  }).eq('id', event.id).eq('school_id', req.schoolId).select().single();
  if (updateError) throw updateError;
  await notifyParents(parents, { kind: eventType === 'arrival' ? 'gate_arrival' : 'gate_pickup', title: 'School gate update', body: message, dedupePrefix: `gate:${event.id}:${eventType}` }, req.db);
  res.status(201).json(gateEventForClient(updated));
}));

app.get('/api/hostel/dashboard', ...auth, requireFeature('hostel'), requireModuleAccess('hostel', 'view', 'admin', 'hostel_staff'), asyncRoute(async (req, res) => {
  const { data: hostels, error: hostelError } = await req.db.from('hostels').select('id,name,active').eq('active', true);
  if (hostelError) throw hostelError;
  let assigned = hostels || [];
  if (!['admin', 'custom_staff'].includes(req.schoolUser.role)) {
    const { data: links, error } = await req.db.from('hostel_staff_assignments').select('hostel_id').eq('user_id', req.schoolUser.id);
    if (error) throw error;
    const ids = (links || []).map(x => x.hostel_id);
    assigned = assigned.filter(h => ids.includes(h.id));
  }
  const date = dayKey(new Date());
  const result = await Promise.all(assigned.map(async hostel => {
    const { data: students, error: studentError } = await req.db.from('students').select('id,admission_no,residence_status,users!students_user_id_fkey(name),classes(class_name)')
      .eq('residence_status', 'BOARDER').eq('hostel_id', hostel.id).neq('status', 'archived');
    if (studentError) throw studentError;
    const ids = (students || []).map(s => s.id);
    const { data: events, error: eventsError } = ids.length
      ? await req.db.from('hostel_presence_events').select('*').eq('hostel_id', hostel.id).eq('event_date', date).in('student_id', ids).order('created_at')
      : { data: [], error: null };
    if (eventsError) throw eventsError;
    const lastByStudent = new Map();
    for (const event of events || []) lastByStudent.set(String(event.student_id), event);
    const roster = (students || []).map(s => ({ ...s, name: s.users?.name, class_name: s.classes?.class_name, presence: lastByStudent.get(String(s.id))?.event_type === 'check_in' ? 'present' : 'out' }));
    const { data: summary, error: summaryError } = await req.db.from('hostel_daily_summaries').select('*').eq('hostel_id', hostel.id).eq('summary_date', date).maybeSingle();
    if (summaryError) throw summaryError;
    return { ...hostel, date, roster, summary: summary || { checked_in_count: 0, checked_out_count: 0, auto_checkout_count: 0 } };
  }));
  res.json(result);
}));

app.post('/api/hostel/presence', ...auth, requireFeature('hostel'), requireModuleAccess('hostel', 'manage', 'admin', 'hostel_staff'), asyncRoute(async (req, res) => {
  const hostelId = Number(req.body?.hostelId), studentId = Number(req.body?.studentId), eventType = req.body?.eventType;
  if (![hostelId, studentId].every(Number.isInteger) || !['check_in', 'check_out'].includes(eventType)) return res.status(400).json({ error: 'Hostel, student and presence event are required.' });
  if (!['admin', 'custom_staff'].includes(req.schoolUser.role)) {
    const { data, error } = await req.db.from('hostel_staff_assignments').select('id').eq('hostel_id', hostelId).eq('user_id', req.schoolUser.id).maybeSingle();
    if (error) throw error;
    if (!data) return res.status(403).json({ error: 'You are not assigned to this hostel.' });
  }
  const { data: student, error: studentError } = await req.db.from('students').select('residence_status,hostel_id').eq('id', studentId).maybeSingle();
  if (studentError) throw studentError;
  if (!student || student.residence_status !== 'BOARDER' || Number(student.hostel_id) !== hostelId) return res.status(409).json({ error: 'This student is not assigned to the selected hostel.' });
  const { data, error } = await req.db.from('hostel_presence_events').insert({ hostel_id: hostelId, student_id: studentId, event_type: eventType, recorded_by: req.schoolUser.id, event_date: dayKey(new Date()) }).select().single();
  if (error) throw error;
  res.status(201).json(data);
}));

app.post('/api/timetable-swaps', ...auth, requireRoles('admin', 'teacher'), asyncRoute(async (req, res) => {
  const timetableId = Number(req.body?.timetableId), coveringTeacherId = Number(req.body?.coveringTeacherId), reason = String(req.body?.reason || '').trim();
  if (![timetableId, coveringTeacherId].every(Number.isInteger) || reason.length < 3) return res.status(400).json({ error: 'Choose a period, covering teacher and reason.' });
  const { data: period, error: periodError } = await req.db.from('timetables').select('id,teacher_id').eq('id', timetableId).maybeSingle();
  if (periodError) throw periodError;
  if (!period) return res.status(404).json({ error: 'Timetable period not found.' });
  if (req.schoolUser.role !== 'admin' && Number(period.teacher_id) !== Number(req.schoolUser.id)) return res.status(403).json({ error: 'Only the assigned teacher can request cover for this period.' });
  const { data: cover, error: coverError } = await req.db.from('users').select('id,role').eq('id', coveringTeacherId).maybeSingle();
  if (coverError) throw coverError;
  if (!cover || !['teacher', 'hod'].includes(cover.role)) return res.status(400).json({ error: 'Cover must be an active teacher.' });
  const { data, error } = await req.db.from('timetable_swaps').insert({ timetable_id: timetableId, covering_teacher_id: coveringTeacherId, requested_by: req.schoolUser.id, reason, effective_date: dayKey(new Date()), status: req.schoolUser.role === 'admin' ? 'approved' : 'pending', approved_by: req.schoolUser.role === 'admin' ? req.schoolUser.id : null, decided_at: req.schoolUser.role === 'admin' ? new Date().toISOString() : null }).select().single();
  if (error) throw error;
  res.status(201).json(data);
}));

app.post('/api/timetable-swaps/:id/decision', ...auth, requireRoles('admin'), asyncRoute(async (req, res) => {
  const status = req.body?.status;
  if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'Decision must be approved or rejected.' });
  const { data, error } = await req.db.from('timetable_swaps').update({ status, approved_by: req.schoolUser.id, decided_at: new Date().toISOString() }).eq('id', Number(req.params.id)).eq('status', 'pending').select().maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ error: 'Pending cover request not found.' });
  res.json(data);
}));

app.post('/api/period-attendance', ...auth, requireRoles('admin', 'teacher'), asyncRoute(async (req, res) => {
  const timetableId = Number(req.body?.timetableId), studentId = Number(req.body?.studentId), status = req.body?.status, date = req.body?.date || dayKey(new Date());
  if (![timetableId, studentId].every(Number.isInteger) || !['present', 'absent', 'late', 'excused', 'exempted'].includes(status) || date !== dayKey(new Date())) return res.status(400).json({ error: 'Valid period, student, status and current school date are required.' });
  const { data: period, error } = await req.db.from('timetables').select('id,class_id,subject_id,teacher_id').eq('id', timetableId).maybeSingle();
  if (error) throw error;
  if (!period) return res.status(404).json({ error: 'Period not found.' });
  let effectiveTeacher = Number(period.teacher_id);
  const { data: swap, error: swapError } = await req.db.from('timetable_swaps').select('covering_teacher_id').eq('timetable_id', timetableId).eq('effective_date', date).eq('status', 'approved').order('decided_at', { ascending: false }).limit(1).maybeSingle();
  if (swapError) throw swapError;
  if (swap) effectiveTeacher = Number(swap.covering_teacher_id);
  const scope = await teacherPeriodScope(req, req.db);
  if (!canMarkPeriod(period, scope, effectiveTeacher)) return res.status(403).json({ error: 'You can only mark attendance for classes and subjects you teach.' });
  const { data: student, error: studentError } = await req.db.from('students').select('id,class_id').eq('id', studentId).maybeSingle();
  if (studentError) throw studentError;
  if (!student || Number(student.class_id) !== Number(period.class_id)) return res.status(400).json({ error: 'Student is not in this period’s class.' });
  if (['present', 'late'].includes(status) && await schoolRequiresGateFirst(req.schoolId)) {
    const checkedIn = await gateCheckedInStudents(String(req.schoolId), date);
    if (!checkedIn.has(studentId)) return res.status(409).json({ error: 'Student must sign in at the gate before attendance can be recorded.' });
  }
  const { data, error: writeError } = await req.db.from('class_period_attendance').upsert({ timetable_id: timetableId, student_id: studentId, attendance_date: date, status, recorded_by: req.schoolUser.id }, { onConflict: 'timetable_id,student_id,attendance_date' }).select().single();
  if (writeError) throw writeError;
  res.status(200).json(data);
}));

async function dispatchUpcomingClasses() {
  if (!vapidReady) return;
  const termId = await currentTermId(req.db);
  if (!termId) return;
  const now = new Date(), local = localParts(now);
  const target = new Date(now.getTime() + 5 * 60 * 1000), targetLocal = localParts(target);
  if (local.weekday !== targetLocal.weekday) return;
  const { data: slots, error: slotError } = await req.db.from('time_slots').select('id,end_time').eq('day_of_week', targetLocal.weekday);
  if (slotError) throw slotError;
  const minuteOfDay = Number(targetLocal.hour) * 60 + Number(targetLocal.minute);
  const dueSlots = (slots || []).filter(slot => {
    const [h, m] = String(slot.end_time).split(':').map(Number);
    return h * 60 + m === minuteOfDay;
  });
  if (!dueSlots.length) return;
  const { data: periods, error } = await req.db.from('timetables').select('id,teacher_id,subject_id,class_id,subjects(name),classes(class_name)')
    .eq('term_id', termId).in('time_slot_id', dueSlots.map(s => s.id));
  if (error) throw error;
  for (const period of periods || []) {
    const date = dayKey(now);
    const { data: swap } = await req.db.from('timetable_swaps').select('covering_teacher_id').eq('timetable_id', period.id).eq('effective_date', date).eq('status', 'approved').order('decided_at', { ascending: false }).limit(1).maybeSingle();
    if (!swap?.covering_teacher_id && !period.teacher_id) continue;
    const teacherId = Number(swap?.covering_teacher_id || period.teacher_id);
    const dispatchKey = `attendance:${period.id}:${date}:${teacherId}`;
    const { error: insertError } = await req.db.from('notification_dispatches').insert({ dispatch_key: dispatchKey, user_id: teacherId, notification_type: 'period_attendance_due' });
    if (insertError?.code === '23505') continue;
    if (insertError) throw insertError;
    await deliverPush(teacherId, {
      title: 'Attendance due soon',
      body: `${period.subjects?.name || 'Class'} · ${period.classes?.class_name || 'your class'} ends in 5 minutes. Please submit attendance.`,
      url: '/'
    });
  }
}

async function autoCheckoutHostels() {
  const now = new Date(), local = localParts(now), date = dayKey(now);
  const closeAt = process.env.HOSTEL_CHECKOUT_LOCAL_TIME || '22:00';
  const hm = `${local.hour}:${local.minute}`;
  if (hm < closeAt) return;
  const { data: hostels, error } = await req.db.from('hostels').select('id').eq('active', true);
  if (error) throw error;
  for (const hostel of hostels || []) {
    const { data: students, error: studentError } = await req.db.from('students').select('id').eq('residence_status', 'BOARDER').eq('hostel_id', hostel.id).neq('status', 'archived');
    if (studentError) throw studentError;
    for (const student of students || []) {
      const { data: last, error: lastError } = await req.db.from('hostel_presence_events').select('event_type').eq('hostel_id', hostel.id).eq('student_id', student.id).eq('event_date', date).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (lastError) throw lastError;
      if (last?.event_type !== 'check_in') continue;
      const { error: checkoutError } = await req.db.from('hostel_presence_events').insert({ hostel_id: hostel.id, student_id: student.id, event_type: 'auto_checkout', event_date: date, note: 'Automatic day close.' });
      if (checkoutError) throw checkoutError;
    }
    const { data: todayEvents, error: summaryError } = await req.db.from('hostel_presence_events').select('event_type').eq('hostel_id', hostel.id).eq('event_date', date);
    if (summaryError) throw summaryError;
    const events = todayEvents || [];
    const summary = {
      hostel_id: hostel.id, summary_date: date,
      checked_in_count: events.filter(e => e.event_type === 'check_in').length,
      checked_out_count: events.filter(e => e.event_type === 'check_out').length,
      auto_checkout_count: events.filter(e => e.event_type === 'auto_checkout').length
    };
    const { error: summaryWriteError } = await req.db.from('hostel_daily_summaries').upsert(summary, { onConflict: 'hostel_id,summary_date' });
    if (summaryWriteError) throw summaryWriteError;
  }
}

// At 12:00 school time, tell each linked parent when a day student has no
// gate arrival recorded for the day. Weekends and public holidays are skipped,
// and notification_dispatches makes the sweep safe to re-run.
async function notifyAbsentParents() {
  const { data: schools, error: schoolError } = await db.from('schools').select('id').eq('status', 'active');
  if (schoolError) throw schoolError;
  for (const school of schools || []) {
    const features = await getSchoolPlanFeatures(String(school.id));
    if (!features.includes('campus_gate')) continue;
    await notifyAbsentParentsForSchool(createSchoolDb(String(school.id)), String(school.id));
  }
}

async function notifyAbsentParentsForSchool(schoolDb, schoolId) {
  const now = new Date(), local = localParts(now);
  if (Number(local.hour) !== 12) return;
  if (local.weekday === 'Saturday' || local.weekday === 'Sunday') return;
  const date = dayKey(now);

  const { data: holidays, error: holidayError } = await schoolDb.from('events')
    .select('id').eq('date', date).eq('type', 'holiday').limit(1);
  if (holidayError) throw holidayError;
  if (holidays?.length) return;

  // Parent-declared Exempted dates never produce a noon alert.
  const { data: exemptions, error: exemptionError } = await schoolDb.from('parent_exemptions')
    .select('student_id').eq('status', 'active')
    .lte('start_date', date).gte('end_date', date);
  if (exemptionError) throw exemptionError;
  const exemptedStudents = new Set((exemptions || []).map(row => Number(row.student_id)));

  const { data: arrivals, error: arrivalError } = await schoolDb.from('gate_events')
    .select('student_id,event_at').eq('event_type', 'arrival');
  if (arrivalError) throw arrivalError;
  const checkedIn = new Set((arrivals || [])
    .filter(event => dayKey(new Date(event.event_at)) === date)
    .map(event => Number(event.student_id)));

  const { data: students, error: studentError } = await schoolDb.from('students')
    .select('id,users!students_user_id_fkey(name)')
    .eq('residence_status', 'DAY_STUDENT').neq('status', 'archived');
  if (studentError) throw studentError;

  for (const student of students || []) {
    if (exemptedStudents.has(Number(student.id))) continue;
    if (checkedIn.has(Number(student.id))) continue;
    const parents = await linkedParents(student.id, schoolDb);
    if (!parents.length) continue;
    const studentName = student.users?.name || 'Your child';
    const prefix = await schoolAlertPrefix(schoolId);
    const message = `${prefix}${studentName} has not checked in by 12:00 today. Please confirm they are safe and let the school know if they will be late.`;
    for (const parent of parents) {
      const dispatchKey = `no_checkin:${schoolId}:${date}:${student.id}:parent:${parent.id}`;
      const { error: dispatchError } = await schoolDb.from('notification_dispatches').insert({
        dispatch_key: dispatchKey, user_id: parent.id, notification_type: 'no_checkin_by_noon'
      });
      if (dispatchError?.code === '23505') continue;
      if (dispatchError) throw dispatchError;

      try {
        const { error: notifyError } = await schoolDb.from('school_notifications').upsert({
          user_id: parent.id, kind: 'absence_alert', title: 'Attendance alert',
          body: message, dedupe_key: dispatchKey
        }, { onConflict: 'dedupe_key', ignoreDuplicates: true });
        if (notifyError) throw notifyError;

        if (parent.phone) {
          const sms = await sendSms(parent.phone, message);
          if (sms.status === 'failed') console.warn('[absence] SMS failed for parent', parent.id, sms.error);
        }
        await deliverPush(parent.id, { title: 'Attendance alert', body: message, url: '/' }, schoolDb).catch(() => {});
      } catch (error) {
        await schoolDb.from('notification_dispatches').delete().eq('dispatch_key', dispatchKey);
        throw error;
      }
    }
  }
}

app.use((err, _req, res, _next) => {
  console.error('[school-api]', err?.message || err);
  res.status(500).json({ error: 'The request could not be completed.' });
});

const httpServer = app.listen(port, () => console.log(`[school-api] listening on :${port}; timezone=${timezone}; push=${vapidReady}`));
httpServer.requestTimeout = 0;
setInterval(() => dispatchUpcomingClasses().catch(err => console.error('[scheduler] class reminders:', err.message)), 30_000);
setInterval(() => autoCheckoutHostels().catch(err => console.error('[scheduler] hostel close:', err.message)), 60_000);
setInterval(() => notifyAbsentParents().catch(err => console.error('[scheduler] absence alerts:', err.message)), 60_000);
