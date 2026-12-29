import { createApp, jsonBody } from './express-compat.ts';
import { csvFromRows, zipStore, type ZipPart } from './export-zip.ts';
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2.46.2';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Buffer } from 'node:buffer';

const process = { env: new Proxy({} as Record<string, string | undefined>, { get: (_target, key) => Deno.env.get(String(key)) }) };

const app = createApp();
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
app.use(jsonBody({ limit: '64kb' }));

const timezone = process.env.SCHOOL_TIMEZONE || 'Africa/Lagos';
const publicUrl = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!publicUrl || !serviceKey) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required by the private API.');
const db = createClient(publicUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const rawFrom = db.from.bind(db);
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
function scopeCampusQuery(builder: any, schoolId: string): any {
  return new Proxy(builder, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop === 'then') return value.bind(target);
      return (...args: any[]) => {
        let next;
        if (prop === 'insert' || prop === 'upsert') {
          const stamp = (row: any) => ({ ...row, school_id: schoolId });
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
function createSchoolDb(schoolId: string) {
  if (!schoolId) throw new Error('Refusing to create a database client without an active school.');
  return {
    from(table: string, ...args: any[]) {
      if (!SCHOOL_SCOPED_TABLES.has(table)) throw new Error(`Refusing an unclassified service-role query on ${table}.`);
      const builder = rawFrom(table, ...args);
      return scopeCampusQuery(builder, schoolId);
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
} catch (error: any) {
  // A bad push key must never take down the whole campus API (including SMS).
  console.warn('[push] VAPID configuration is invalid; push is disabled:', error?.message || error);
}

const roleMap = { admin: 'admin', school_admin: 'admin', teacher: 'teacher', hod: 'teacher', security_guard: 'security_guard', hostel_staff: 'hostel_staff', custom_staff: 'custom_staff' };
const membershipRoleMap = { admin: 'school_admin', school_admin: 'school_admin', teacher: 'teacher', student: 'student', parent: 'parent', custom_staff: 'teacher' };
async function createSchoolMembership(userId: number, appRole: string, schoolId: string) {
  // The membership CHECK constraint in existing databases permits the core
  // school roles only. Operational roles are stored in users.role and get a
  // teacher-level membership solely as the school-access grant; authenticate()
  // restores their narrower operational role from that same profile.
  const role = membershipRoleMap[appRole] || 'teacher';
  const { error } = await rawFrom('school_memberships').insert({
    user_id: userId, school_id: schoolId, role, is_active: true
  });
  if (error) throw error;
}
async function rollbackCreatedAccount(userId: number, authUserId: string, schoolId: string) {
  await rawFrom('students').delete().eq('user_id', userId);
  await rawFrom('school_memberships').delete().eq('user_id', userId).eq('school_id', schoolId);
  await rawFrom('users').delete().eq('id', userId).eq('school_id', schoolId);
  await db.auth.admin.deleteUser(authUserId);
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
// Published periods scheduled for a student's class on the given school date.
// Unmarked periods still count so the pickup summary reads "attended out of
// scheduled", not "attended out of marked".
async function scheduledClassesForStudentDay(schoolDb, classId: number, eventDate: Date): Promise<number> {
  try {
    const termId = await currentTermId(schoolDb);
    if (!termId) return 0;
    const { data: slots, error: slotError } = await schoolDb.from('time_slots').select('id').eq('day_of_week', localParts(eventDate).weekday);
    if (slotError || !(slots || []).length) return 0;
    const { data: periods, error } = await schoolDb.from('timetables').select('id')
      .eq('term_id', termId).eq('class_id', classId).in('time_slot_id', slots.map((s: any) => s.id));
    return error ? 0 : (periods || []).length;
  } catch (err) {
    console.warn('[campus-api] scheduled class count unavailable:', (err as Error)?.message || err);
    return 0;
  }
}
// Service-role writes bypass RLS, so attendance checks use the same definer
// helper as the browser. It returns student IDs only, never gate-event details.
async function gateCheckedInStudents(schoolId: string, date: string): Promise<Set<number>> {
  const { data, error } = await db.rpc('gate_checkins_for_school_date', {
    p_school_id: schoolId,
    p_date: date,
  });
  if (error) throw error;
  return new Set((data || []).map((row: any) => Number(row?.student_id ?? row)));
}

async function authenticate(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Sign in required.' });
  const { data: authData, error: authError } = await db.auth.getUser(token);
  if (authError || !authData?.user) return res.status(401).json({ error: 'Your session is invalid or expired.' });
  const { data: user, error } = await rawFrom('users').select('id,name,email,role,staff_role,admin_tier,custom_features')
    .eq('auth_user_id', authData.user.id).maybeSingle();
  if (error || !user) return res.status(403).json({ error: 'School user account is not linked.' });
  const requestedSchoolId = String(req.headers['x-school-id'] || '').trim();
  if (!requestedSchoolId || requestedSchoolId.length > 64) return res.status(400).json({ error: 'Select an active school and try again.' });

  // Access mirrors private.has_school_access(): an active school membership,
  // or an active organisation membership for the organisation that owns the
  // school. The app's school picker uses the same rule, so checking only the
  // school membership made organisation owners see a school they could not
  // operate ("You do not have active access to this school").
  let access: { schoolId: string; role: string } | null = null;
  try {
    const { data: membership, error: membershipError } = await rawFrom('school_memberships')
      .select('school_id,role').eq('school_id', requestedSchoolId).eq('user_id', user.id)
      .eq('is_active', true).maybeSingle();
    if (membershipError) throw membershipError;
    if (membership) access = { schoolId: String(membership.school_id), role: membership.role };

    if (!access) {
      const { data: school, error: schoolError } = await rawFrom('schools')
        .select('id,organization_id').eq('id', requestedSchoolId).maybeSingle();
      if (schoolError) throw schoolError;
      if (school?.organization_id) {
        const { data: orgMembership, error: orgError } = await rawFrom('organization_memberships')
          .select('role').eq('organization_id', school.organization_id).eq('user_id', user.id)
          .eq('is_active', true).maybeSingle();
        if (orgError) throw orgError;
        // Only organisation owners/operators administer the schools in it;
        // support members stay on the read-only side of the app.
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

  const { data: school, error: schoolError } = await rawFrom('schools')
    .select('id').eq('id', access.schoolId).eq('status', 'active').maybeSingle();
  if (schoolError || !school) return res.status(403).json({ error: 'This school is not currently active.' });
  req.schoolId = access.schoolId;
  req.db = createSchoolDb(req.schoolId);
  const operationalRole = ['security_guard', 'hostel_staff', 'custom_staff'].includes(user.role) ? user.role : null;
  req.schoolUser = { ...user, role: ['school_owner', 'school_group_owner'].includes(user.admin_tier) ? 'school_owner' : operationalRole || roleMap[access.role] || access.role };
  next();
}
const requireRoles = (...roles) => (req, res, next) => roles.includes(req.schoolUser?.role)
  ? next() : res.status(403).json({ error: 'You do not have permission for this action.' });
// Principal, Vice Principal, School Owner and School Group Owner tiers all
// have the underlying 'admin' school-membership role. User, staff-password
// and branding changes are reserved for full administrators with no admin_tier.
const requireFullAdmin = (req, res, next) => (req.schoolUser?.role === 'admin' && !req.schoolUser?.admin_tier)
  ? next() : res.status(403).json({ error: 'Only a full school administrator can perform this action.' });
const requireModuleAccess = (feature: string | string[], access: 'view' | 'manage', ...roles: string[]) => (req: any, res: any, next: any) => {
  if (roles.includes(req.schoolUser?.role)) return next();
  const features = Array.isArray(feature) ? feature : [feature];
  const grants = req.schoolUser?.role === 'custom_staff' ? features.map(key => req.schoolUser.custom_features?.[key]) : [];
  const allowed = access === 'view' ? grants.some(grant => ['view', 'manage', true].includes(grant)) : grants.some(grant => ['manage', true].includes(grant));
  return allowed ? next() : res.status(403).json({ error: 'Your custom role does not have access to this module.' });
};
const auth = [authenticate];

// ── Plan / feature guard ─────────────────────────────────────
// The database view/RPC is the single source of truth. Baseline modules are
// always enabled; add-ons require an explicit entitlement. A school with no
// active subscription no longer silently receives every feature.
const PLAN_FEATURES: Record<string, string[]> = {
  basic:    ['people','classes','subjects','timetable','attendance','grades','report_cards','promotion','student_portal','parent_portal','fees'],
  pro:      ['people','classes','subjects','timetable','attendance','grades','report_cards','promotion','student_portal','parent_portal','assignments','lms','analytics','leaderboards','parent_attendance','push','fees'],
  premium:  ['people','classes','subjects','timetable','attendance','grades','report_cards','promotion','student_portal','parent_portal','assignments','lms','analytics','leaderboards','parent_attendance','push','campus_gate','gate_first_attendance','security_guard','pickup_alerts','hostel','priority_support','fees']
};

async function getSchoolPlanFeatures(schoolId: string): Promise<string[]> {
  if (!schoolId) return [];
  const { data, error } = await db.rpc('school_feature_flags', { p_school_id: schoolId });
  if (error) {
    console.warn('[features] could not load entitlements; failing closed:', error.message);
    return [];
  }
  return Object.keys(data || {}).filter(feature => (data as Record<string, boolean>)[feature] === true);
}
// Service-role attendance writes bypass RLS, so the API reads the same Premium
// entitlement as the database trigger. An RPC error fails closed by throwing.
async function schoolRequiresGateFirst(schoolId: string): Promise<boolean> {
  const { data, error } = await db.rpc('school_feature_flags', { p_school_id: schoolId });
  if (error) throw error;
  return (data as Record<string, boolean> | null)?.gate_first_attendance === true;
}

// Parent-facing alerts always identify the school. Read the name with the
// unscoped client: scheduler ticks have no request school context.
function formatAlertSchoolName(name: string): string {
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

async function schoolAlertPrefix(schoolId: string): Promise<string> {
  const { data: school, error } = await rawFrom('schools').select('name').eq('id', schoolId).maybeSingle();
  if (error) console.warn('[alerts] school name lookup failed:', error.message);
  return `${formatAlertSchoolName(school?.name || '')}: `;
}

const requireFeature = (feature: string) => asyncRoute(async (req: any, res: any, next: any) => {
  // Cache on req so multiple requireFeature calls in one request hit DB once.
  if (!req._planFeatures) {
    req._planFeatures = await getSchoolPlanFeatures(req.schoolId);
  }
  const features: string[] = req._planFeatures;
  if (features.includes(feature)) return next();
  return res.status(403).json({
    error: `This feature requires a higher subscription plan. Contact your school owner to upgrade.`,
    feature,
    required_plan: Object.entries(PLAN_FEATURES).find(([, f]) => f.includes(feature))?.[0] || 'premium'
  });
});
// Shared campus stream: require at least one premium campus entitlement, and
// cache the full feature list so realtime events can be filtered per client.
const requireAnyFeature = (...required: string[]) => asyncRoute(async (req: any, res: any, next: any) => {
  if (!req._planFeatures) req._planFeatures = await getSchoolPlanFeatures(req.schoolId);
  if (required.some(feature => req._planFeatures.includes(feature))) return next();
  return res.status(403).json({ error: 'This feature requires a higher subscription plan. Contact your school owner to upgrade.' });
});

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
function parseDispatchKey(key: string, schoolId: string, parentId: number) {
  const parts = String(key || '').split(':');
  if (parts.length !== 6 || parts[0] !== 'no_checkin' || parts[1] !== schoolId
      || parts[4] !== 'parent' || Number(parts[5]) !== parentId
      || !ISO_DAY.test(parts[2]) || !/^\d+$/.test(parts[3])) return null;
  return { dispatchKey: String(key), date: parts[2], studentId: Number(parts[3]) };
}
async function linkedStudent(req: any, res: any, studentId: number) {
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
async function studentNameFor(schoolDb: any, studentId: number) {
  const { data } = await schoolDb.from('students')
    .select('id,users!students_user_id_fkey(name)').eq('id', studentId).maybeSingle();
  return data?.users?.name || 'Your child';
}
// Map an exemption range onto the weekly daily register. Week one starts on
// the current term's start date; weekends are not school days.
async function writeExemptedAttendance(schoolDb: any, exemptionId: number, studentId: number, startDate: string, endDate: string) {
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
  const daily: any[] = [], legacy: any[] = [];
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
async function clearExemptedAttendance(schoolDb: any, exemptionId: number, studentId: number, startDate: string, endDate: string) {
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

// A teacher may take the register for any class they teach, any approved
// cover, and (for HODs) periods in subjects under their department.
async function teacherPeriodScope(req, schoolDb) {
  const scope = {
    isAdmin: req.schoolUser.role === 'admin',
    teacherId: Number(req.schoolUser.id),
    classIds: new Set<number>(),
    subjectIdsByClass: new Map<number, Set<number>>(),
    departmentSubjectIds: new Set<number>()
  };
  if (scope.isAdmin) return scope;
  const { data: assignments, error: assignmentError } = await schoolDb.from('teacher_subjects')
    .select('class_id,subject_id').eq('teacher_id', scope.teacherId);
  if (assignmentError) throw assignmentError;
  for (const row of assignments || []) {
    const classId = Number(row.class_id);
    if (!scope.subjectIdsByClass.has(classId)) scope.subjectIdsByClass.set(classId, new Set());
    scope.subjectIdsByClass.get(classId)!.add(Number(row.subject_id));
  }
  const { data: classes, error: classError } = await schoolDb.from('teacher_classes')
    .select('class_id').eq('teacher_id', scope.teacherId);
  if (classError) throw classError;
  for (const row of classes || []) scope.classIds.add(Number(row.class_id));
  if (req.schoolUser.staff_role === 'HOD') {
    const { data: departments, error: deptError } = await schoolDb.from('departments')
      .select('subject_ids').eq('hod_id', scope.teacherId);
    if (deptError) throw deptError;
    for (const dept of departments || []) {
      for (const id of dept.subject_ids || []) scope.departmentSubjectIds.add(Number(id));
    }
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

// Gate check-in accepts a compressed thumbprint image as a data URL so the
// guard can attach it without a second upload round-trip.
function imageBlobFromDataUrl(value: string): { blob: Blob; extension: string } | null {
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(value || ''));
  if (!match) return null;
  let binary: string;
  try { binary = atob(match[2].replace(/\s/g, '')); } catch { return null; }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  if (!bytes.length || bytes.length > 2 * 1024 * 1024) return null;
  return {
    blob: new Blob([bytes], { type: `image/${match[1]}` }),
    extension: match[1] === 'jpeg' ? 'jpg' : match[1]
  };
}

// Private media is stored outside the public bucket and only ever exposed as
// a short-lived signed URL. Paths are validated against the authenticated
// school and the caller's relationship to the student/event.
const PRIVATE_MEDIA_TTL_SECONDS = 300;
function parsePrivateMediaPath(rawPath: unknown) {
  const value = String(rawPath || '').replace(/^\/+/, '');
  const schoolPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
  const student = new RegExp(`^schools/(${schoolPattern})/students/(\\d+)/photo-[A-Za-z0-9._-]+\\.(jpe?g|png|webp)$`, 'i').exec(value);
  if (student) return { path: value, kind: 'student' as const, schoolId: student[1], entityId: Number(student[2]) };
  const gate = new RegExp(`^schools/(${schoolPattern})/gate/(\\d+)\\.(jpe?g|png|webp)$`, 'i').exec(value);
  if (gate) return { path: value, kind: 'gate' as const, schoolId: gate[1], entityId: Number(gate[2]) };
  return null;
}

async function authorizePrivateMedia(req: any, parsed: { path: string; kind: 'student' | 'gate'; schoolId: string; entityId: number }) {
  if (parsed.schoolId !== req.schoolId) return false;
  const role = req.schoolUser?.role;
  if (parsed.kind === 'gate') {
    if (!['admin', 'security_guard'].includes(role)) return false;
    const features = await getSchoolPlanFeatures(req.schoolId);
    if (!features.includes('campus_gate')) return false;
    const { data, error } = await req.db.from('gate_events').select('id').eq('id', parsed.entityId).maybeSingle();
    return !error && !!data;
  }
  const { data: student, error } = await req.db.from('students').select('id,user_id,class_id').eq('id', parsed.entityId).maybeSingle();
  if (error || !student) return false;
  if (role === 'admin') return true;
  if (role === 'student') return Number(student.user_id) === Number(req.schoolUser.id);
  if (role === 'teacher') {
    const { data: link } = await req.db.from('teacher_classes').select('id')
      .eq('teacher_id', req.schoolUser.id).eq('class_id', student.class_id).limit(1).maybeSingle();
    return !!link;
  }
  if (role === 'parent') {
    const { data: link } = await req.db.from('parent_students').select('id')
      .eq('parent_id', req.schoolUser.id).eq('student_id', student.id).limit(1).maybeSingle();
    return !!link;
  }
  return false;
}

async function signedPrivateUrls(req: any, paths: string[]) {
  const expiresAt = new Date(Date.now() + PRIVATE_MEDIA_TTL_SECONDS * 1000).toISOString();
  const urls: Array<{ path: string; url: string; expiresAt: string }> = [];
  for (const rawPath of paths) {
    const parsed = parsePrivateMediaPath(rawPath);
    if (!parsed || !(await authorizePrivateMedia(req, parsed))) continue;
    const { data, error } = await db.storage.from('tenant-private').createSignedUrl(parsed.path, PRIVATE_MEDIA_TTL_SECONDS);
    if (error || !data?.signedUrl) continue;
    urls.push({ path: parsed.path, url: data.signedUrl, expiresAt });
  }
  return urls;
}

async function gateEventForClient(req: any, event: any) {
  if (!event) return event;
  const { id, student_id, event_type, event_at, parent_sms_status, dropoff_by_type,
    dropoff_person_name, vehicle_color, vehicle_model, vehicle_plate, notification_message,
    thumbprint_url, thumbprint_path } = event;
  let signedThumbprint = thumbprint_url || null;
  if (thumbprint_path) {
    const signed = await signedPrivateUrls(req, [thumbprint_path]);
    signedThumbprint = signed[0]?.url || null;
  }
  return { id, student_id, event_type, event_at, parent_sms_status, dropoff_by_type,
    dropoff_person_name, vehicle_color, vehicle_model, vehicle_plate, notification_message,
    thumbprint_url: signedThumbprint, thumbprint_path };
}

function toE164(value: string): string {
  const cleaned = String(value || '').replace(/[\s\-()]/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('+')) return cleaned;
  if (/^234\d{10}$/.test(cleaned)) return `+${cleaned}`;
  // Nigerian local numbers are stored as 080xxxxxxxx (11 digits).
  if (/^0\d{10}$/.test(cleaned)) return `+234${cleaned.slice(1)}`;
  if (/^\d{10}$/.test(cleaned)) return `+234${cleaned}`;
  return cleaned; // let Robase validate anything else
}

async function sendSms(to: string, message: string): Promise<{ status: string; error?: string }> {
  const apiKey = process.env.ROBASE_API_KEY;
  const phone = toE164(to);
  if (!apiKey || !phone) return { status: 'not_configured' };
  try {
    const response = await fetch('https://api.robase.dev/v1/sms/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: phone, message })
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      return { status: 'failed', error: (body as any)?.error || `Robase returned ${response.status}` };
    }
    return { status: 'sent' };
  } catch (error: any) {
    return { status: 'failed', error: error?.message || 'SMS delivery failed.' };
  }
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

app.get('/api/health', (_req, res) => res.json({ ok: true, pushEnabled: vapidReady, smsEnabled: !!process.env.ROBASE_API_KEY }));

app.get('/api/campus/events', ...auth, requireAnyFeature('campus_gate', 'hostel'), requireModuleAccess(['campus_gate','hostel'], 'view', 'admin', 'teacher', 'security_guard', 'hostel_staff'), asyncRoute(async (req, res) => {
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
  const client = { userId: Number(req.schoolUser.id), role: req.schoolUser.role, customFeatures: req.schoolUser.custom_features || {}, schoolId: req.schoolId, hostelIds, classIds, features: req._planFeatures || [], res };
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
      if (!client.features.includes('hostel')) continue;
      const allowed = String(payload.new?.school_id) === client.schoolId && (client.role === 'admin' || client.role === 'security_guard'
        || client.role === 'teacher' && client.classIds.includes(Number(payload.new?.class_id))
        || client.role === 'hostel_staff' && (client.hostelIds.includes(Number(payload.new?.hostel_id)) || client.hostelIds.includes(Number(payload.old?.hostel_id))));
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
        || client.role === 'custom_staff' && ['view', 'manage'].includes(client.customFeatures?.hostel)) client.res.write(`event: hostel-event\ndata: ${JSON.stringify(event)}\n\n`);
    }
  })
  .on('postgres_changes', { event: '*', schema: 'public', table: 'timetable_swaps' }, async payload => {
    const event = { timetableId: payload.new?.timetable_id, teacherId: payload.new?.covering_teacher_id };
    const schoolId = String(payload.new?.school_id || '');
    const { data: period } = await createSchoolDb(schoolId).from('timetables').select('teacher_id').eq('id', event.timetableId).maybeSingle();
    for (const client of campusEventClients) if (client.schoolId === schoolId && (client.role === 'admin' || client.role === 'teacher' && (Number(payload.new?.covering_teacher_id) === client.userId || Number(payload.new?.requested_by) === client.userId || Number(period?.teacher_id) === client.userId))) client.res.write(`event: swap-updated\ndata: ${JSON.stringify(event)}\n\n`);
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
  const { error } = existing
    ? await req.db.from('push_subscriptions').update({ subscription, updated_at: new Date().toISOString() }).eq('endpoint', subscription.endpoint)
    : await req.db.from('push_subscriptions').insert({
      user_id: req.schoolUser.id, endpoint: subscription.endpoint, subscription, updated_at: new Date().toISOString()
    });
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
    ? await req.db.from('gate_events').select('student_id,event_type,event_at,parent_sms_status,vehicle_color,vehicle_model,vehicle_plate,dropoff_person_name,notification_message,thumbprint_path').in('student_id', ids).order('event_at', { ascending: false })
    : { data: [], error: null };
  if (eventError) throw eventError;
  const latest = new Map();
  for (const event of events || []) if (!latest.has(String(event.student_id))) latest.set(String(event.student_id), event);
  const roster = (data || []).map(student => ({ ...student, guardians: guardiansByStudent.get(String(student.id)) || [], last_gate_event: latest.get(String(student.id)) || null }));
  const thumbPaths = [...new Set(roster.map(row => row.last_gate_event?.thumbprint_path).filter(Boolean))];
  const signed = await signedPrivateUrls(req, thumbPaths);
  const signedByPath = new Map(signed.map(item => [item.path, item]));
  for (const row of roster) {
    if (!row.last_gate_event?.thumbprint_path) continue;
    row.last_gate_event.thumbprint_url = signedByPath.get(row.last_gate_event.thumbprint_path)?.url || null;
  }
  res.json(roster);
}));

app.get('/api/hostels', ...auth, requireFeature('hostel'), requireModuleAccess('hostel', 'view', 'admin', 'hostel_staff'), asyncRoute(async (req, res) => {
  const { data, error } = await req.db.from('hostels').select('id,name,active').eq('active', true).order('name');
  if (error) throw error;
  if (req.schoolUser.role === 'admin' || req.schoolUser.role === 'custom_staff') return res.json(data || []);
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
  // Operational roles are explicit entitlements. The campus gate is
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
  const adminTier = req.body?.admin_tier || null;
  if (adminTier && !['principal','vice_principal'].includes(adminTier)) {
    return res.status(400).json({ error: 'Choose a supported administrator tier.' });
  }
  if (role === 'admin' && !adminTier) {
    return res.status(403).json({ error: 'Choose Principal or Vice Principal for this administrator account.' });
  }
  if (adminTier && (req.schoolUser?.role !== 'admin' || req.schoolUser?.admin_tier)) {
    return res.status(403).json({ error: 'A school administrator is required to assign this role.' });
  }
  let customTitle: string | null = null;
  let customFeatures: Record<string, boolean> = {};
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
    if (selected.some(([feature]) => !schoolFeatures.includes(feature))) {
      return res.status(403).json({ error: 'The selected feature is not available on this school’s plan.' });
    }
    customTitle = title;
    customFeatures = Object.fromEntries(selected.map(([feature, access]) => [feature, access === true ? 'manage' : access]));
  }

  // Student profiles are created here too. The browser used to insert them
  // directly with an admission number guessed from its local cache, which
  // collided with existing rows and silently left the student unassigned.
  let studentInput: { classId: number; gender: string; admissionNo: string | null; mentorId: number | null } | null = null;
  if (role === 'student') {
    const raw = req.body?.student || {};
    const classId = Number(raw.classId);
    if (!Number.isInteger(classId)) return res.status(400).json({ error: 'Select a class for this student.' });
    const { data: classRow, error: classError } = await req.db.from('classes').select('id').eq('id', classId).maybeSingle();
    if (classError) throw classError;
    if (!classRow) return res.status(400).json({ error: 'The selected class is not available for this school.' });
    const mentorId = raw.mentorId ? Number(raw.mentorId) : null;
    if (mentorId !== null && !Number.isInteger(mentorId)) return res.status(400).json({ error: 'Choose a valid mentor.' });
    studentInput = {
      classId,
      gender: String(raw.gender || 'M') === 'F' ? 'F' : 'M',
      admissionNo: String(raw.admissionNo || '').trim() || null,
      mentorId
    };
  }

  const { data: created, error: authError } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name, school_admin_created: true } });
  if (authError) return res.status(409).json({ error: authError.message || 'Could not create the account.' });
  const { data, error } = await req.db.from('users').insert({
    auth_user_id: created.user.id, name, email, role, staff_role: req.body?.staff_role || null,
    admin_tier: adminTier,
    phone: req.body?.phone || null, tone: req.body?.tone || 'blue', initials: req.body?.initials || name.slice(0, 2).toUpperCase(),
    is_mentor: !!req.body?.is_mentor, mentor_subject: req.body?.mentor_subject || null, mentor_bio: req.body?.mentor_bio || null,
    custom_title: customTitle, custom_features: customFeatures
  }).select('id,name,email,role,staff_role,admin_tier,phone,initials,tone,is_mentor,mentor_subject,mentor_bio,custom_title,custom_features').single();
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

  let studentRow: any = null;
  if (studentInput) {
    const baseAdmission = studentInput.admissionNo || `HMA/${new Date().getFullYear()}/${data.id}`;
    const studentValues = {
      user_id: Number(data.id), class_id: studentInput.classId, gender: studentInput.gender,
      mentor_id: studentInput.mentorId, admission_no: baseAdmission
    };
    let saved = await req.db.from('students').insert(studentValues).select().single();
    if (saved.error?.code === '23505' && !studentInput.admissionNo) {
      saved = await req.db.from('students').insert({ ...studentValues, admission_no: `${baseAdmission}-${data.id}` }).select().single();
    }
    if (saved.error) {
      await rollbackCreatedAccount(Number(data.id), created.user.id, req.schoolId).catch(() => {});
      if (saved.error.code === '23505') return res.status(409).json({ error: 'A student with this admission number already exists.' });
      throw saved.error;
    }
    studentRow = saved.data;
  }

  res.status(201).json({ ...data, student: studentRow });
}));

app.post('/api/users/:id/password', ...auth, requireRoles('admin', 'teacher'), asyncRoute(async (req, res) => {
  const userId = Number(req.params.id), password = String(req.body?.password || '');
  if (!Number.isInteger(userId) || password.length < 8) return res.status(400).json({ error: 'Use a password with at least eight characters.' });
  if (req.schoolUser.role === 'admin' && req.schoolUser.admin_tier) {
    return res.status(403).json({ error: 'Only a full school administrator can reset passwords.' });
  }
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
  // A PIN is a parent credential: never let a client (including an admin)
  // nominate whose PIN is being set. The authenticated school user is always
  // the subject, and req.db keeps the write inside that user's school.
  const userId = Number(req.schoolUser.id);
  const pin = String(req.body?.pin || '');
  if (!Number.isInteger(userId) || !/^\d{6}$/.test(pin)) return res.status(400).json({ error: 'Enter a six-digit pickup PIN.' });
  const { data: parent, error: parentError } = await req.db.from('users').select('id,role').eq('id', userId).maybeSingle();
  if (parentError) throw parentError;
  if (!parent || parent.role !== 'parent') return res.status(404).json({ error: 'Parent account not found.' });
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
  const names = new Map<number, string>();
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

// A parent who missed the advance step can confirm the noon alert afterwards;
// the school gets exactly one follow-up notice per dispatch.
app.get('/api/parent/absence-alerts', ...auth, requireRoles('parent'), asyncRoute(async (req, res) => {
  const parentId = Number(req.schoolUser.id);
  const { data: dispatches, error } = await req.db.from('notification_dispatches')
    .select('dispatch_key').eq('notification_type', 'no_checkin_by_noon')
    .eq('user_id', parentId).order('dispatch_key', { ascending: false }).limit(40);
  if (error) throw error;
  const parsed = (dispatches || []).map(row => parseDispatchKey(row.dispatch_key, String(req.schoolId), parentId))
    .filter(Boolean) as Array<{ dispatchKey: string; date: string; studentId: number }>;
  const keys = parsed.map(row => row.dispatchKey);
  const acknowledged = new Set<string>();
  const names = new Map<number, string>();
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

// Lightweight gate check-in: the guard enters the student name and admission
// number, and the school's linked parents are resolved here for the SMS.
app.post('/api/gate/checkin', ...auth, requireFeature('campus_gate'), requireModuleAccess(['campus_gate','security_guard','pickup_alerts'], 'manage', 'admin', 'security_guard'), asyncRoute(async (req, res) => {
  const studentName = String(req.body?.studentName || '').trim().slice(0, 100);
  const admissionNumber = String(req.body?.admissionNumber || '').trim().slice(0, 40);
  const idempotencyKey = String(req.body?.idempotencyKey || '');
  const thumbprintValue = String(req.body?.thumbprint || '');
  const thumbprintImage = thumbprintValue ? imageBlobFromDataUrl(thumbprintValue) : null;
  if (!studentName || !admissionNumber) return res.status(400).json({ error: 'Enter the student name and admission number.' });
  if (thumbprintValue && !thumbprintImage) return res.status(400).json({ error: 'The thumbprint image could not be read. Attach a JPEG, PNG or WebP image under 2 MB.' });
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) return res.status(400).json({ error: 'Refresh the form and try again.' });
  const { data: duplicate, error: duplicateError } = await req.db.from('gate_events').select('*').eq('idempotency_key', idempotencyKey).maybeSingle();
  if (duplicateError) throw duplicateError;
  if (duplicate) return res.status(200).json(await gateEventForClient(req, duplicate));
  const { data: matches, error: studentError } = await req.db.from('students')
    .select('id,admission_no,status,residence_status,users!students_user_id_fkey(name)')
    .eq('admission_no', admissionNumber).limit(5);
  if (studentError) throw studentError;
  const student = (matches || []).find(row => String(row.admission_no).trim() === admissionNumber);
  if (!student || student.status === 'archived') return res.status(404).json({ error: 'Active student not found for that admission number.' });
  if (student.residence_status !== 'DAY_STUDENT') return res.status(409).json({ error: 'Gate check-in is only for day students.' });
  const storedName = student.users?.name || '';
  if (storedName && !namesMatch(storedName, studentName)) return res.status(400).json({ error: 'The student name does not match that admission number.' });
  const { data: event, error } = await req.db.from('gate_events').insert({
    student_id: student.id, event_type: 'arrival', method: 'manual', recorded_by: req.schoolUser.id,
    idempotency_key: idempotencyKey
  }).select().single();
  if (error?.code === '23505') {
    const { data: existing } = await req.db.from('gate_events').select('*').eq('idempotency_key', idempotencyKey).maybeSingle();
    if (existing) return res.status(200).json(await gateEventForClient(req, existing));
  }
  if (error) throw error;

  // The thumbprint is optional: a storage hiccup must not lose the check-in.
  let thumbprintPath: string | null = null;
  if (thumbprintImage) {
    try {
      thumbprintPath = `schools/${req.schoolId}/gate/${event.id}.${thumbprintImage.extension}`;
      const { error: thumbError } = await db.storage.from('tenant-private').upload(
        thumbprintPath, thumbprintImage.blob, { upsert: true, contentType: thumbprintImage.blob.type, cacheControl: '60' }
      );
      if (thumbError) throw thumbError;
    } catch (thumbErr: any) {
      console.warn('[gate] thumbprint upload failed:', thumbErr?.message || thumbErr);
      thumbprintPath = null;
    }
  }

  const time = new Intl.DateTimeFormat('en-NG', { timeZone: timezone, hour: 'numeric', minute: '2-digit' }).format(new Date(event.event_at));
  const prefix = await schoolAlertPrefix(req.schoolId);
  const message = `${prefix}${storedName || studentName} has arrived at school by ${time}.`;
  const parents = await linkedParents(student.id, req.db);
  const sends = await Promise.all(parents.filter(parent => parent.phone).map(parent => sendSms(parent.phone, message)));
  const statuses = sends.map(result => result.status);
  const smsStatus = !statuses.length ? 'not_configured' : statuses.includes('failed') ? 'failed' : 'sent';
  const smsError = sends.find(result => result.error)?.error || null;
  const { data: updated } = await req.db.from('gate_events').update({
    notification_message: message, parent_sms_status: smsStatus, parent_sms_error: smsError,
    thumbprint_path: thumbprintPath, thumbprint_url: null
  }).eq('id', event.id).select().single();
  await notifyParents(parents, { kind: 'gate_arrival', title: 'School gate update', body: message, dedupePrefix: `gate:${event.id}:arrival` }, req.db);
  res.status(201).json(await gateEventForClient(req, updated));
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
  if (duplicate) return res.status(200).json(await gateEventForClient(req, duplicate));
  const { data: student, error: studentError } = await req.db.from('students').select('id,class_id,residence_status,status,users!students_user_id_fkey(name)').eq('id', studentId).maybeSingle();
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
    const { data: existing } = await req.db.from('gate_events').select('*').eq('idempotency_key', idempotencyKey).maybeSingle();
    if (existing) return res.status(200).json(await gateEventForClient(req, existing));
  }
  if (error) throw error;
  const time = new Intl.DateTimeFormat('en-NG', { timeZone: timezone, hour: 'numeric', minute: '2-digit' }).format(new Date(event.event_at));
  const studentName = student.users?.name || 'Student';

  const prefix = await schoolAlertPrefix(req.schoolId);
  let message: string;
  if (eventType === 'arrival') {
    message = `${prefix}${studentName} has arrived at school by ${time}.`;
  } else {
    // Pickup SMS: name, leave time, and attended / scheduled classes that day.
    const eventDate = new Date(event.event_at);
    const attendanceDate = dayKey(eventDate);
    const { data: marks } = await req.db.from('class_period_attendance').select('status').eq('student_id', studentId).eq('attendance_date', attendanceDate);
    const scheduled = await scheduledClassesForStudentDay(req.db, Number(student.class_id), eventDate);
    // Fall back to marked periods only if no timetable has been published yet.
    const totalClasses = Math.max(scheduled, (marks || []).length);
    let attendanceLine = '';
    if (totalClasses > 0) {
      const attended = (marks || []).filter((m: any) => m.status === 'present' || m.status === 'late').length;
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
  }).eq('id', event.id).select().single();
  if (updateError) throw updateError;
  await notifyParents(parents, { kind: eventType === 'arrival' ? 'gate_arrival' : 'gate_pickup', title: 'School gate update', body: message, dedupePrefix: `gate:${event.id}:${eventType}` }, req.db);
  res.status(201).json(await gateEventForClient(req, updated));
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
  if (['present', 'late'].includes(status) && await schoolRequiresGateFirst(String(req.schoolId))) {
    const checkedIn = await gateCheckedInStudents(String(req.schoolId), date);
    if (!checkedIn.has(studentId)) return res.status(409).json({ error: 'Student must sign in at the gate before attendance can be recorded.' });
  }
  const { data, error: writeError } = await req.db.from('class_period_attendance').upsert({ timetable_id: timetableId, student_id: studentId, attendance_date: date, status, recorded_by: req.schoolUser.id }, { onConflict: 'timetable_id,student_id,attendance_date' }).select().single();
  if (writeError) throw writeError;
  res.status(200).json(data);
}));

async function dispatchUpcomingClasses() {
  const { data: schools, error: schoolError } = await rawFrom('schools').select('id').eq('status', 'active');
  if (schoolError) throw schoolError;
  for (const school of schools || []) {
    const features = await getSchoolPlanFeatures(String(school.id));
    if (!features.includes('push')) continue; // attendance reminders are a push feature, not a gate feature
    await dispatchUpcomingClassesForSchool(createSchoolDb(String(school.id)));
  }
}

async function dispatchUpcomingClassesForSchool(schoolDb) {
  if (!vapidReady) return;
  const termId = await currentTermId(schoolDb);
  if (!termId) return;
  const now = new Date();
  const date = dayKey(now);

  // Pre-class 15/10/5 minute alerts are queued by preclass_push_scan() and sent
  // by push-dispatch. This handler retains the five-minute class-end reminder.
  const targetLocal = localParts(new Date(now.getTime() + 5 * 60 * 1000));
  const { data: endSlots, error: endSlotError } = await schoolDb.from('time_slots').select('id,end_time').eq('day_of_week', targetLocal.weekday);
  if (endSlotError) throw endSlotError;
  const targetMinute = Number(targetLocal.hour) * 60 + Number(targetLocal.minute);
  const dueEndSlots = (endSlots || []).filter(slot => {
    const [h, m] = String(slot.end_time).split(':').map(Number);
    return h * 60 + m === targetMinute;
  });
  if (!dueEndSlots.length) return;
  const { data: periods, error } = await schoolDb.from('timetables').select('id,teacher_id,subjects(name),classes(class_name)')
    .eq('term_id', termId).in('time_slot_id', dueEndSlots.map(s => s.id));
  if (error) throw error;
  for (const period of periods || []) {
    const { data: swap, error: swapError } = await schoolDb.from('timetable_swaps').select('covering_teacher_id').eq('timetable_id', period.id).eq('effective_date', date).eq('status', 'approved').order('decided_at', { ascending: false }).limit(1).maybeSingle();
    if (swapError) throw swapError;
    if (!swap?.covering_teacher_id && !period.teacher_id) continue;
    const teacherId = Number(swap?.covering_teacher_id || period.teacher_id);
    const dispatchKey = `attendance:${period.id}:${date}:${teacherId}`;
    const { error: insertError } = await schoolDb.from('notification_dispatches').insert({ dispatch_key: dispatchKey, user_id: teacherId, notification_type: 'period_attendance_due' });
    if (insertError?.code === '23505') continue;
    if (insertError) throw insertError;
    await deliverPush(teacherId, {
      title: 'Take attendance now',
      body: `${period.subjects?.name || 'Class'} · ${period.classes?.class_name || 'your class'} ends in 5 minutes. Record attendance now so it can be included in the parent pickup SMS.`,
      url: '/'
    }, schoolDb);
  }
}

async function autoCheckoutHostels() {
  const { data: schools, error: schoolError } = await rawFrom('schools').select('id').eq('status', 'active');
  if (schoolError) throw schoolError;
  for (const school of schools || []) {
    const features = await getSchoolPlanFeatures(String(school.id));
    if (!features.includes('hostel')) continue; // skip schools without the hostel add-on
    await autoCheckoutHostelsForSchool(createSchoolDb(String(school.id)));
  }
}

async function autoCheckoutHostelsForSchool(schoolDb) {
  const now = new Date(), local = localParts(now), date = dayKey(now);
  const closeAt = process.env.HOSTEL_CHECKOUT_LOCAL_TIME || '22:00';
  const hm = `${local.hour}:${local.minute}`;
  if (hm < closeAt) return;
  const { data: hostels, error } = await schoolDb.from('hostels').select('id').eq('active', true);
  if (error) throw error;
  for (const hostel of hostels || []) {
    const { data: students, error: studentError } = await schoolDb.from('students').select('id').eq('residence_status', 'BOARDER').eq('hostel_id', hostel.id).neq('status', 'archived');
    if (studentError) throw studentError;
    for (const student of students || []) {
      const { data: last, error: lastError } = await schoolDb.from('hostel_presence_events').select('event_type').eq('hostel_id', hostel.id).eq('student_id', student.id).eq('event_date', date).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (lastError) throw lastError;
      if (last?.event_type !== 'check_in') continue;
      const { error: checkoutError } = await schoolDb.from('hostel_presence_events').insert({ hostel_id: hostel.id, student_id: student.id, event_type: 'auto_checkout', event_date: date, note: 'Automatic day close.' });
      if (checkoutError) throw checkoutError;
    }
    const { data: todayEvents, error: summaryError } = await schoolDb.from('hostel_presence_events').select('event_type').eq('hostel_id', hostel.id).eq('event_date', date);
    if (summaryError) throw summaryError;
    const events = todayEvents || [];
    const summary = {
      hostel_id: hostel.id, summary_date: date,
      checked_in_count: events.filter(e => e.event_type === 'check_in').length,
      checked_out_count: events.filter(e => e.event_type === 'check_out').length,
      auto_checkout_count: events.filter(e => e.event_type === 'auto_checkout').length
    };
    const { error: summaryWriteError } = await schoolDb.from('hostel_daily_summaries').upsert(summary, { onConflict: 'hostel_id,summary_date' });
    if (summaryWriteError) throw summaryWriteError;
  }
}

// At 12:00 school time, tell each linked parent when a day student has no
// gate arrival recorded for the day. Weekends and public holidays are skipped,
// and notification_dispatches makes the sweep safe to re-run.
async function notifyAbsentParents() {
  const { data: schools, error: schoolError } = await rawFrom('schools').select('id').eq('status', 'active');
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
        // Release the lock so the next scheduler tick can try again.
        await schoolDb.from('notification_dispatches').delete().eq('dispatch_key', dispatchKey);
        throw error;
      }
    }
  }
}

app.post('/internal/scheduler/tick', asyncRoute(async (req, res) => {
  const expected = process.env.CAMPUS_SCHEDULER_SECRET || '';
  const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(expected), b = Buffer.from(supplied);
  if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) return res.status(401).json({ error: 'Not authorized.' });
  await Promise.all([dispatchUpcomingClasses(), autoCheckoutHostels(), notifyAbsentParents()]);
  res.status(204).end();
}));

// ── Platform: invite an onboarding account ───────────────────
// Called by the SaaS-owner onboarding page immediately after a school is
// created, once per onboarded account (school administrator, School Owner,
// School Group Owner). Sends a Supabase Auth magic-link invite to the email,
// then links the resulting Auth user to the existing public.users profile.
app.post('/api/platform/invite-admin', asyncRoute(async (req, res) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Sign in required.' });

  const { data: authData, error: authError } = await db.auth.getUser(token);
  if (authError || !authData?.user) return res.status(401).json({ error: 'Invalid session.' });
  const { data: membership } = await rawFrom('platform_memberships')
    .select('platform_role, is_active')
    .eq('auth_user_id', authData.user.id)
    .eq('platform_role', 'saas_owner')
    .eq('is_active', true)
    .maybeSingle();
  if (!membership) return res.status(403).json({ error: 'SaaS-owner access required.' });

  const email = String(req.body?.email || '').trim().toLowerCase();
  const name  = String(req.body?.name  || '').trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Valid admin email is required.' });
  }

  const { data: profile, error: profileError } = await rawFrom('users')
    .select('id, auth_user_id').eq('email', email).maybeSingle();
  if (profileError) throw profileError;
  if (!profile) return res.status(404).json({ error: 'No profile found for this email. Run onboarding first.' });

  if (profile.auth_user_id) {
    return res.json({ ok: true, status: 'already_linked', message: 'Auth account already exists and is linked.' });
  }

  const redirectTo = String(req.body?.redirectTo || process.env.FRONTEND_ORIGINS?.split(',')[0]?.trim() || '');
  const { data: invited, error: inviteError } = await db.auth.admin.inviteUserByEmail(email, {
    data: { full_name: name },
    ...(redirectTo ? { redirectTo } : {})
  });
  if (inviteError) {
    if (inviteError.message?.toLowerCase().includes('already been registered')) {
      const { data: existing } = await db.auth.admin.listUsers();
      const existingUser = existing?.users?.find((u: any) => u.email === email);
      if (existingUser) {
        const { error: linkError } = await rawFrom('users').update({ auth_user_id: existingUser.id }).eq('id', profile.id);
        if (linkError) throw new Error(`Auth account exists but could not be linked: ${linkError.message || linkError}`);
        return res.json({ ok: true, status: 'linked_existing', message: 'Existing Auth account linked to school profile.' });
      }
    }
    return res.status(400).json({ error: inviteError.message || 'Could not send the invitation.' });
  }

  if (invited?.user?.id) {
    const { error: linkError } = await rawFrom('users').update({ auth_user_id: invited.user.id }).eq('id', profile.id);
    if (linkError) throw new Error(`Invitation sent but the profile could not be linked: ${linkError.message || linkError}`);
  }

  res.json({ ok: true, status: 'invited', message: `Invitation sent to ${email}.` });
}));

// ── Platform: upload a school's onboarding logo ─────────────
// SaaS owners upload the logo after the onboarding RPC creates the school.
app.post('/api/platform/schools/:schoolId/logo', asyncRoute(async (req, res) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Sign in required.' });

  let authData;
  try {
    const authResult = await db.auth.getUser(token);
    if (authResult.error || !authResult.data?.user) return res.status(401).json({ error: 'Invalid session.' });
    authData = authResult.data;
  } catch (authError: any) {
    return res.status(500).json({ error: `Session check failed: ${authError?.message || authError}` });
  }
  let membership;
  try {
    const membershipResult = await rawFrom('platform_memberships')
      .select('platform_role, is_active')
      .eq('auth_user_id', authData.user.id)
      .eq('platform_role', 'saas_owner')
      .eq('is_active', true)
      .maybeSingle();
    if (membershipResult.error) throw membershipResult.error;
    membership = membershipResult.data;
  } catch (membershipError: any) {
    return res.status(500).json({ error: `Owner access check failed: ${membershipError?.message || membershipError}` });
  }
  if (!membership) return res.status(403).json({ error: 'SaaS-owner access required.' });

  const schoolId = String(req.params.schoolId || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(schoolId)) {
    return res.status(400).json({ error: 'Invalid school ID.' });
  }
  let school;
  try {
    const schoolResult = await rawFrom('schools').select('id').eq('id', schoolId).maybeSingle();
    if (schoolResult.error) throw schoolResult.error;
    school = schoolResult.data;
  } catch (schoolError: any) {
    return res.status(500).json({ error: `School lookup failed: ${schoolError?.message || schoolError}` });
  }
  if (!school) return res.status(404).json({ error: 'School not found.' });

  let form;
  try {
    form = await req.formData();
  } catch (formError: any) {
    return res.status(400).json({ error: `Could not read the uploaded file: ${formError?.message || formError}` });
  }
  const logoFile = form.get('logo');
  if (!logoFile || typeof logoFile.arrayBuffer !== 'function') return res.status(400).json({ error: 'Logo file is required.' });
  if (logoFile.type !== 'image/png') return res.status(400).json({ error: 'PNG format only.' });
  if (logoFile.size <= 0 || logoFile.size > 15 * 1024 * 1024) return res.status(400).json({ error: 'Logo must be between 1 byte and 15 MB.' });

  const logoPath = `schools/${schoolId}/logo.png`;
  let uploadResult;
  try {
    // Deno's fetch does not accept a Node Buffer as multipart form data for the
    // storage client. A real Blob makes storage-js build the body correctly.
    const logoBody = new Blob([await logoFile.arrayBuffer()], { type: 'image/png' });
    uploadResult = await db.storage.from('tenant-assets').upload(
      logoPath, logoBody, { upsert: true, contentType: 'image/png', cacheControl: '3600' }
    );
  } catch (uploadError: any) {
    throw new Error(`Logo upload failed: ${uploadError?.message || uploadError}`);
  }
  if (uploadResult.error) {
    throw new Error(`Logo upload failed: ${uploadResult.error.message || JSON.stringify(uploadResult.error)}`);
  }
  const { data: urlData } = db.storage.from('tenant-assets').getPublicUrl(logoPath);
  const logoUrl = urlData?.publicUrl;
  if (!logoUrl) throw new Error('Could not generate logo URL.');
  const { error: updateError } = await rawFrom('schools').update({ logo_url: logoUrl }).eq('id', schoolId);
  if (updateError) throw updateError;

  res.json({ ok: true, logo_url: logoUrl });
}));

// ── Platform: export one school's data ─────────────────────
// GET /api/platform/schools/:schoolId/export
// SaaS-owner only. Streams a ZIP of CSVs (every school-scoped table plus the
// school's organization and group labels) and the school's storage files.
// Works for active, suspended and closed schools so offboarding can be done
// after service stops. Each completed export is written to security_audit_log.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EXPORT_PAGE_SIZE = 500;
const EXPORT_MAX_BYTES = 45 * 1024 * 1024;
const EXPORT_MAX_ROWS = 200_000;
const EXPORT_MAX_FILES = 1000;

async function collectStoragePaths(bucket: string, prefix: string, paths: string[] = [], depth = 0): Promise<string[]> {
  if (depth > 6) throw new Error(`Storage folder nesting too deep in ${bucket}/${prefix}.`);
  let offset = 0;
  while (true) {
    const { data, error } = await db.storage.from(bucket).list(prefix, { limit: 100, offset });
    if (error) throw new Error(`Could not list ${bucket}/${prefix}: ${error.message}`);
    const entries = data || [];
    for (const entry of entries) {
      const fullPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.id === null) await collectStoragePaths(bucket, fullPath, paths, depth + 1);
      else paths.push(fullPath);
    }
    if (entries.length < 100) break;
    offset += 100;
  }
  return paths;
}

app.get('/api/platform/schools/:schoolId/export', asyncRoute(async (req, res) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Sign in required.' });
  const { data: authData, error: authError } = await db.auth.getUser(token);
  if (authError || !authData?.user) return res.status(401).json({ error: 'Invalid session.' });
  const { data: membership, error: membershipError } = await rawFrom('platform_memberships')
    .select('platform_role, is_active')
    .eq('auth_user_id', authData.user.id)
    .eq('platform_role', 'saas_owner')
    .eq('is_active', true)
    .maybeSingle();
  if (membershipError) return res.status(500).json({ error: `Owner access check failed: ${membershipError.message}` });
  if (!membership) return res.status(403).json({ error: 'SaaS-owner access required.' });

  const schoolId = String(req.params.schoolId || '');
  if (!UUID_RE.test(schoolId)) return res.status(400).json({ error: 'Invalid school ID.' });
  const { data: school, error: schoolError } = await rawFrom('schools')
    .select('id, name, status, slug, organization_id')
    .eq('id', schoolId).maybeSingle();
  if (schoolError) throw schoolError;
  if (!school) return res.status(404).json({ error: 'School not found.' });

  const parts: ZipPart[] = [];
  let payloadBytes = 0;
  const addPart = (name: string, data: Uint8Array) => {
    payloadBytes += data.length;
    if (payloadBytes > EXPORT_MAX_BYTES || parts.length >= EXPORT_MAX_FILES) {
      throw new Error(`Export is too large (limit ${Math.round(EXPORT_MAX_BYTES / 1024 / 1024)} MB or ${EXPORT_MAX_FILES} files). Use direct database and Storage export for this school.`);
    }
    parts.push({ name, data });
  };

  const manifest: any = {
    format: 'happy-campus-school-export-v1',
    exported_at: new Date().toISOString(),
    school: { id: school.id, name: school.name, status: school.status, slug: school.slug },
    requested_by_auth_id: authData.user.id,
    tables: {} as Record<string, number>,
    files: [] as { bucket: string; path: string; bytes: number }[],
    notes: [
      'CSV files are UTF-8 with quoted fields. Empty tables contain only a byte-order mark.',
      'Platform-internal tables (SaaS-owner memberships, invites and the audit log) are excluded.',
      'related/organization_memberships.csv includes every member of the school’s organization; it contains no other school’s records.'
    ]
  };
  let totalRows = 0;

  const { data: discoveredTables, error: tablesError } = await db.rpc('platform_school_export_tables');
  if (tablesError) throw new Error(`Could not list export tables: ${tablesError.message}`);
  const schoolTables = (discoveredTables || []).map((row: any) => typeof row === 'string' ? row : row?.table_name).filter(Boolean);

  for (const tableName of schoolTables) {
    const rows: any[] = [];
    let from = 0;
    while (true) {
      const { data, error } = await rawFrom(tableName).select('*')
        .eq('school_id', schoolId)
        .range(from, from + EXPORT_PAGE_SIZE - 1);
      if (error) throw new Error(`Could not export ${tableName}: ${error.message}`);
      const page = data || [];
      rows.push(...page);
      totalRows += page.length;
      if (totalRows > EXPORT_MAX_ROWS) throw new Error(`Export exceeds the ${EXPORT_MAX_ROWS.toLocaleString()}-row limit.`);
      if (page.length < EXPORT_PAGE_SIZE) break;
      from += EXPORT_PAGE_SIZE;
    }
    manifest.tables[`data/${tableName}.csv`] = rows.length;
    addPart(`data/${tableName}.csv`, csvFromRows(rows));
  }

  // Related tables without a school_id column.
  const related: { path: string; table: string; column: string; value: any }[] = [
    { path: 'related/school.csv', table: 'schools', column: 'id', value: school.id }
  ];
  if (school.organization_id) {
    related.push(
      { path: 'related/organization.csv', table: 'organizations', column: 'id', value: school.organization_id },
      { path: 'related/organization_memberships.csv', table: 'organization_memberships', column: 'organization_id', value: school.organization_id }
    );
  }
  for (const item of related) {
    const { data, error } = await rawFrom(item.table).select('*').eq(item.column, item.value);
    if (error) throw new Error(`Could not export ${item.table}: ${error.message}`);
    const rows = data || [];
    totalRows += rows.length;
    manifest.tables[item.path] = rows.length;
    addPart(item.path, csvFromRows(rows));
  }

  const { data: groupRows, error: groupError } = await rawFrom('school_group_memberships')
    .select('group_id').eq('school_id', schoolId);
  if (groupError) throw groupError;
  const groupIds = [...new Set((groupRows || []).map((row: any) => row.group_id))];
  if (groupIds.length) {
    const { data, error } = await rawFrom('school_groups').select('*').in('id', groupIds);
    if (error) throw new Error(`Could not export school_groups: ${error.message}`);
    const rows = data || [];
    totalRows += rows.length;
    manifest.tables['related/school_groups.csv'] = rows.length;
    addPart('related/school_groups.csv', csvFromRows(rows));
  }

  for (const bucket of ['tenant-assets', 'tenant-private']) {
    const prefix = `schools/${schoolId}`;
    const paths = await collectStoragePaths(bucket, prefix);
    for (const path of paths) {
      const { data: blob, error: downloadError } = await db.storage.from(bucket).download(path);
      if (downloadError) throw new Error(`Could not download ${bucket}/${path}: ${downloadError.message}`);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const relative = path.slice(`${prefix}/`.length);
      addPart(`files/${bucket}/${relative}`, bytes);
      manifest.files.push({ bucket, path: relative, bytes: bytes.length });
    }
  }

  addPart('manifest.json', new TextEncoder().encode(JSON.stringify(manifest, null, 2)));
  const zip = zipStore(parts);
  const exportDetail = {
    school_name: school.name,
    tables: Object.keys(manifest.tables).length,
    rows: totalRows,
    files: manifest.files.length,
    bytes: zip.length,
    exported_at: manifest.exported_at
  };
  const { error: auditError } = await db.rpc('platform_log_school_export', {
    p_school_id: school.id,
    p_actor_auth_id: authData.user.id,
    p_detail: exportDetail
  });
  if (auditError) throw new Error(`Export completed but could not be logged: ${auditError.message}`);

  const slug = String(school.slug || school.name).toLowerCase().replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 60) || 'school';
  const filename = `happy-campus-export-${slug}-${dayKey(new Date())}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Length', String(zip.length));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  res.writeBytes(zip);
  res.end();
}));

// ── School: upload logo ────────────────────────────────────
// POST /api/school/upload-logo
// Accepts multipart form-data with a 'logo' file field (PNG, max 15MB).
// Uploads to tenant-assets/schools/{school_id}/logo.png and stores the public
// URL on schools.logo_url. Must be registered before app.listen().
app.post('/api/school/upload-logo', ...auth, requireFullAdmin, asyncRoute(async (req, res) => {
  let form;
  try {
    form = await req.formData();
  } catch (formError: any) {
    return res.status(400).json({ error: `Could not read the uploaded file: ${formError?.message || formError}` });
  }
  const logoFile = form.get('logo');
  if (!logoFile || typeof logoFile.arrayBuffer !== 'function') return res.status(400).json({ error: 'Logo file is required.' });
  if (logoFile.type !== 'image/png') return res.status(400).json({ error: 'PNG format only.' });
  if (logoFile.size <= 0 || logoFile.size > 15 * 1024 * 1024) return res.status(400).json({ error: 'Logo must be between 1 byte and 15 MB.' });

  const logoPath = `schools/${req.schoolId}/logo.png`;
  // Deno's fetch does not accept a Node Buffer as multipart form data for the
  // storage client. A real Blob makes storage-js build the body correctly.
  const logoBody = new Blob([await logoFile.arrayBuffer()], { type: 'image/png' });
  const { error: uploadError } = await db.storage.from('tenant-assets').upload(
    logoPath, logoBody, { upsert: true, contentType: 'image/png', cacheControl: '3600' }
  );
  if (uploadError) throw new Error(`Logo upload failed: ${uploadError.message || JSON.stringify(uploadError)}`);

  const { data: urlData } = db.storage.from('tenant-assets').getPublicUrl(logoPath);
  const logoUrl = urlData?.publicUrl;
  if (!logoUrl) throw new Error('Could not generate logo URL.');

  const { error: updateError } = await rawFrom('schools').update({ logo_url: logoUrl }).eq('id', req.schoolId);
  if (updateError) throw updateError;

  res.json({ ok: true, logo_url: logoUrl, message: 'Logo uploaded successfully.' });
}));

// ── Students: upload a portrait ─────────────────────────────
// POST /api/students/:id/photo
// Multipart form-data with a 'photo' field (JPEG, PNG or WebP, max 5 MB).
app.post('/api/students/:id/photo', ...auth, requireFullAdmin, asyncRoute(async (req, res) => {
  const studentId = Number(req.params.id);
  if (!Number.isInteger(studentId)) return res.status(400).json({ error: 'Choose a student.' });
  const { data: student, error: studentError } = await req.db.from('students').select('id').eq('id', studentId).maybeSingle();
  if (studentError) throw studentError;
  if (!student) return res.status(404).json({ error: 'Student not found in this school.' });

  let form;
  try {
    form = await req.formData();
  } catch (formError: any) {
    return res.status(400).json({ error: `Could not read the uploaded photo: ${formError?.message || formError}` });
  }
  const photo = form.get('photo');
  if (!photo || typeof photo.arrayBuffer !== 'function') return res.status(400).json({ error: 'Photo file is required.' });
  const extension = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as Record<string, string>)[photo.type];
  if (!extension) return res.status(400).json({ error: 'Use a JPEG, PNG or WebP photo.' });
  if (photo.size <= 0 || photo.size > 5 * 1024 * 1024) return res.status(400).json({ error: 'Photo must be between 1 byte and 5 MB.' });

  // A fresh file name on every upload avoids needing UPDATE on storage.objects.
  const photoPath = `schools/${req.schoolId}/students/${studentId}/photo-${Date.now()}.${extension}`;
  const body = new Blob([await photo.arrayBuffer()], { type: photo.type });
  const { error: uploadError } = await db.storage.from('tenant-private').upload(
    photoPath, body, { upsert: false, contentType: photo.type, cacheControl: '60' }
  );
  if (uploadError) throw new Error(`Photo upload failed: ${uploadError.message || JSON.stringify(uploadError)}`);

  const { error: updateError } = await req.db.from('students').update({ photo_path: photoPath, photo_url: null }).eq('id', studentId);
  if (updateError) throw updateError;

  const signed = await signedPrivateUrls(req, [photoPath]);
  res.json({
    ok: true,
    photo_path: photoPath,
    photo_url: signed[0]?.url || null,
    expires_at: signed[0]?.expiresAt || null
  });
}));

// Resolve private student photos / gate thumbprints for the current school.
// Every path is re-authorized against the caller before a URL is minted.
app.post('/api/media/signed-urls', ...auth, asyncRoute(async (req, res) => {
  const requested = Array.isArray(req.body?.paths) ? req.body.paths : [];
  if (!requested.length || requested.length > 50) return res.status(400).json({ error: 'Provide between 1 and 50 media paths.' });
  const urls = await signedPrivateUrls(req, requested);
  if (!urls.length) return res.status(403).json({ error: 'None of those media paths is available to this account.' });
  res.json({ urls, expiresAt: urls[0]?.expiresAt || null });
}));

// ── Bulk parent messages (arrears / absences) ─────────────────
// Full administrators can preview recipients (dry run) and send SMS plus
// parent app notifications. Parent emails are included in the preview for
// mail merge; no email gateway is configured.
const bulkMessageRuns = new Map<string, number[]>();
const MAX_BULK_PARENTS = 200;

app.post('/api/parent-messages/bulk', ...auth, requireFullAdmin, asyncRoute(async (req, res) => {
  const kind = String(req.body?.kind || '').trim();
  if (!['arrears', 'absentees'].includes(kind)) {
    return res.status(400).json({ error: 'Choose arrears or absentees.' });
  }
  const dryRun = req.body?.dryRun === true;
  const classId = req.body?.classId ? Number(req.body.classId) : null;
  if (classId !== null && (!Number.isInteger(classId) || classId < 1)) {
    return res.status(400).json({ error: 'Choose a valid class.' });
  }
  const termId = req.body?.termId ? Number(req.body.termId) : null;
  if (termId !== null && (!Number.isInteger(termId) || termId < 1)) {
    return res.status(400).json({ error: 'Choose a valid term.' });
  }
  const from = String(req.body?.from || '').trim() || null;
  const to = String(req.body?.to || '').trim() || null;
  if ((from && !ISO_DAY.test(from)) || (to && !ISO_DAY.test(to))) {
    return res.status(400).json({ error: 'Use YYYY-MM-DD dates.' });
  }
  const start = kind === 'absentees' ? (from || dayKey(new Date(Date.now() - 6 * DAY_MS))) : from;
  const end = kind === 'absentees' ? (to || dayKey(new Date())) : to;
  if (start && end && start > end) return res.status(400).json({ error: 'The start date must be on or before the end date.' });

  const { data: students, error: studentError } = await req.db.from('students')
    .select('id,user_id,class_id,status').neq('status', 'archived');
  if (studentError) throw studentError;
  const studentById = new Map<number, any>((students || []).map(s => [Number(s.id), s]));
  const studentUserIds = [...studentById.values()].map(s => Number(s.user_id)).filter(Boolean);
  const { data: studentUsers, error: studentUserError } = studentUserIds.length
    ? await req.db.from('users').select('id,name').in('id', studentUserIds)
    : { data: [], error: null };
  if (studentUserError) throw studentUserError;
  const userNameById = new Map<number, string>((studentUsers || []).map(u => [Number(u.id), String(u.name || '')]));
  const studentName = (student: any) => userNameById.get(Number(student.user_id)) || `Student #${student.id}`;

  // Per-student detail: { balance } for arrears, { days } for absentees.
  const details = new Map<number, number>();
  let termLabel = '';
  if (kind === 'arrears') {
    const { data: fees, error: feeError } = await req.db.from('student_fees')
      .select('student_id,term_id,amount_due,amount_paid,created_at');
    if (feeError) throw feeError;
    (fees || []).forEach(fee => {
      const day = String(fee.created_at || '').slice(0, 10);
      if ((from && day && day < from) || (to && day && day > to)) return;
      if (termId && Number(fee.term_id) !== termId) return;
      const balance = Math.max(0, Number(fee.amount_due) - Number(fee.amount_paid));
      if (balance <= 0) return;
      const sid = Number(fee.student_id);
      details.set(sid, (details.get(sid) || 0) + balance);
    });
    if (termId) {
      const { data: term } = await req.db.from('terms').select('name,term').eq('id', termId).maybeSingle();
      termLabel = String(term?.name || `Term ${term?.term || termId}`);
    }
  } else {
    const { data: marks, error: attendanceError } = await req.db.from('attendance_daily')
      .select('student_id,attendance_date').eq('status', 'absent')
      .gte('attendance_date', start!).lte('attendance_date', end!);
    if (attendanceError) throw attendanceError;
    (marks || []).forEach(mark => details.set(Number(mark.student_id), (details.get(Number(mark.student_id)) || 0) + 1));
  }

  const relevantIds = [...details.keys()].filter(sid => {
    const student = studentById.get(sid);
    return !!student && (classId === null || Number(student.class_id) === classId);
  });
  const prefix = await schoolAlertPrefix(req.schoolId);
  const recipients: any[] = [];
  if (relevantIds.length) {
    const { data: links, error: linkError } = await req.db.from('parent_students')
      .select('parent_id,student_id').in('student_id', relevantIds);
    if (linkError) throw linkError;
    const parentIds = [...new Set((links || []).map(link => Number(link.parent_id)))].filter(Boolean);
    if (parentIds.length) {
      const { data: parentRows, error: parentError } = await req.db.from('users')
        .select('id,name,phone,email').in('id', parentIds);
      if (parentError) throw parentError;
      const short = (text: string) => text.length > 100 ? `${text.slice(0, 99)}…` : text;
      (parentRows || []).forEach(parent => {
        const children = (links || [])
          .filter(link => Number(link.parent_id) === Number(parent.id) && details.has(Number(link.student_id)))
          .map(link => {
            const student = studentById.get(Number(link.student_id));
            return { id: Number(link.student_id), name: studentName(student), value: details.get(Number(link.student_id)) || 0 };
          });
        if (!children.length) return;
        const summary = kind === 'arrears'
          ? `NGN ${Math.round(children.reduce((sum, c) => sum + c.value, 0)).toLocaleString('en-NG')} outstanding`
          : `${children.reduce((sum, c) => sum + c.value, 0)} absence day(s)`;
        const message = kind === 'arrears'
          ? `${prefix}Fee reminder: ${short(children.map(c => c.name).join(', '))} has ${summary}${termLabel ? ` (${termLabel})` : ''}. Please settle at school or contact the bursar.`
          : `${prefix}Attendance alert: ${short(children.map(c => `${c.name} (${c.value}d)`).join(', '))} was absent ${start} to ${end}. Please confirm they are safe and contact the school.`;
        recipients.push({
          id: Number(parent.id), name: parent.name, phone: parent.phone || '', email: parent.email || '',
          studentIds: children.map(c => c.id), summary, message
        });
      });
    }
  }
  recipients.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  if (recipients.length > MAX_BULK_PARENTS) {
    return res.status(400).json({ error: `${recipients.length} parents matched. Narrow the class or date range (maximum ${MAX_BULK_PARENTS} per run).` });
  }
  const smsEnabled = !!process.env.ROBASE_API_KEY;
  if (dryRun) {
    return res.json({ ok: true, dryRun: true, kind, recipients, smsEnabled, from: start, to: end, termLabel });
  }

  const recent = (bulkMessageRuns.get(req.schoolId) || []).filter(ts => Date.now() - ts < 600_000);
  if (recent.length >= 3) {
    return res.status(429).json({ error: 'Too many bulk message runs. Wait a few minutes and try again.' });
  }
  recent.push(Date.now());
  bulkMessageRuns.set(req.schoolId, recent);

  const runKey = `bulk_${kind}:${req.schoolId}:${dayKey(new Date())}:${Date.now()}`;
  const title = kind === 'arrears' ? 'Fee reminder' : 'Attendance alert';
  const counts = { notifications: 0, smsSent: 0, smsFailed: 0, smsNoPhone: 0, smsNotConfigured: 0, push: 0 };
  for (const recipient of recipients) {
    const dedupeKey = `${runKey}:parent:${recipient.id}`;
    await req.db.from('notification_dispatches').insert({
      dispatch_key: dedupeKey, user_id: recipient.id, notification_type: `bulk_${kind}`
    });
    await req.db.from('school_notifications').upsert({
      user_id: recipient.id, kind: `bulk_${kind}`, title, body: recipient.message, dedupe_key: dedupeKey
    }, { onConflict: 'dedupe_key', ignoreDuplicates: true });
    counts.notifications++;
    if (!recipient.phone) counts.smsNoPhone++;
    else if (!smsEnabled) counts.smsNotConfigured++;
    else {
      const sms = await sendSms(recipient.phone, recipient.message);
      if (sms.status === 'sent') counts.smsSent++;
      else {
        counts.smsFailed++;
        console.warn('[bulk-message] SMS failed for parent', recipient.id, sms.error);
      }
    }
    await deliverPush(recipient.id, { title, body: recipient.message, url: '/' }, req.db)
      .then(() => { counts.push++; }).catch(() => {});
  }
  let auditLogged = false;
  try {
    const { error: auditError } = await db.rpc('record_bulk_parent_message', {
      p_actor_user_id: Number(req.schoolUser.id),
      p_school_id: req.schoolId,
      p_kind: kind,
      p_detail: { recipients: recipients.length, counts, class_id: classId, term_id: termId, from: start, to: end }
    });
    if (auditError) throw auditError;
    auditLogged = true;
  } catch (auditError: any) {
    console.error('[bulk-message] audit log failed:', auditError?.message || auditError);
  }
  res.json({ ok: true, dryRun: false, kind, recipients: recipients.length, smsEnabled, counts, auditLogged });
}));

app.use((err, _req, res, _next) => {
  console.error('[school-api]', err?.message || err);
  res.status(500).json({ error: 'The request could not be completed.' });
});

app.listen();

