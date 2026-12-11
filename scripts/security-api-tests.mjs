// Direct Supabase API security regression tests.
// Requires non-production test accounts (see SECURITY-HARDENING.md).
// Never point this script at production tenant accounts.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repo = path.dirname(fileURLToPath(import.meta.url));
function envFile() {
  try {
    const text = fs.readFileSync(path.join(repo, '..', '.env.production'), 'utf8');
    return Object.fromEntries(
      text.split(/\r?\n/)
        .map(line => line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/))
        .filter(Boolean)
        .map(m => [m[1], m[2].replace(/^["']|["']$/g, '')])
    );
  } catch { return {}; }
}
const fileEnv = envFile();
const cfg = {
  url: process.env.SUPABASE_URL || fileEnv.VITE_SUPABASE_URL,
  apiUrl: process.env.SECURITY_TEST_CAMPUS_API_URL
    || 'https://erlhyrswcqpqpqzbgmgb.supabase.co/functions/v1/campus-api',
  anonKey: process.env.SUPABASE_ANON_KEY || fileEnv.VITE_SUPABASE_ANON_KEY,
  password: process.env.SECURITY_TEST_PASSWORD,
  schoolA: process.env.SECURITY_TEST_SCHOOL_A || 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58',
  schoolB: process.env.SECURITY_TEST_SCHOOL_B || '0f662569-d3de-4ed7-a4ce-97056573f320',
  classId: process.env.SECURITY_TEST_CLASS_ID || '133',
  otherSchoolUserId: process.env.SECURITY_TEST_OTHER_SCHOOL_USER_ID,
  studentA: process.env.SECURITY_TEST_STUDENT_A_ID || '78',
  otherSchoolStudentId: process.env.SECURITY_TEST_OTHER_SCHOOL_STUDENT_ID || '79',
  otherSchoolTermId: process.env.SECURITY_TEST_TERM_B_ID || '1',
  otherSchoolSessionId: process.env.SECURITY_TEST_SESSION_B_ID || '1',
  ownSchoolTermId: process.env.SECURITY_TEST_TERM_A_ID || '31',
  paymentReference: process.env.SECURITY_TEST_PAYMENT_REFERENCE || 'SEC-CONFIRM-PROBE-1',
  emails: {
    teacher: process.env.SECURITY_TEST_EMAIL_TEACHER || 'sec.teacher.jss1@test.local',
    parent: process.env.SECURITY_TEST_EMAIL_PARENT || 'sec.parent.jss1@test.local',
    student: process.env.SECURITY_TEST_EMAIL_STUDENT || 'sec.student.jss1@test.local',
    admin: process.env.SECURITY_TEST_EMAIL_ADMIN || 'sec.admin.jss1@test.local',
    studentB: process.env.SECURITY_TEST_EMAIL_STUDENT_B || 'sec.student.jss2@test.local',
    inactive: process.env.SECURITY_TEST_EMAIL_INACTIVE || 'sec.inactive.jss1@test.local',
    unmapped: process.env.SECURITY_TEST_EMAIL_UNMAPPED || 'sec.unmapped@test.local',
  },
};

for (const key of ['url', 'anonKey', 'password', 'otherSchoolUserId']) {
  if (!cfg[key]) {
    console.error(`Missing ${key}. Set it in the environment before running security tests.`);
    process.exit(1);
  }
}

async function signIn(email) {
  const res = await fetch(`${cfg.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: cfg.password }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`sign-in ${email}: ${res.status} ${text.slice(0, 160)}`);
  const body = JSON.parse(text);
  return { token: body.access_token, userId: body.user?.id };
}

async function api(session, method, path, body, extraHeaders = {}) {
  const res = await fetch(`${cfg.url}${path}`, {
    method,
    headers: {
      apikey: cfg.anonKey,
      Authorization: `Bearer ${session.token}`,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

async function campusApiFor(session, method, path, body, schoolId = cfg.schoolA) {
  const res = await fetch(`${cfg.apiUrl.replace(/\/$/, '')}${path}`, {
    method,
    headers: {
      apikey: cfg.anonKey,
      Authorization: `Bearer ${session.token}`,
      'X-School-ID': String(schoolId),
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
const deniedRpc = r => r.status >= 400;
const deniedRead = r => r.status >= 400 || (Array.isArray(r.data) && r.data.length === 0);
const allowedRead = r => r.status < 400 && Array.isArray(r.data);

const sessions = {};
for (const [key, email] of Object.entries(cfg.emails)) sessions[key] = await signIn(email);

async function publicUserId(session) {
  const res = await api(session, 'GET', `/rest/v1/users?select=id&auth_user_id=eq.${session.userId}`);
  return Array.isArray(res.data) ? res.data[0]?.id : null;
}

async function createApproval(session, actionType, entityType, entityId, payload, actorOverride) {
  const res = await fetch(`${cfg.url}/rest/v1/approval_requests`, {
    method: 'POST',
    headers: {
      apikey: cfg.anonKey,
      Authorization: `Bearer ${session.token}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify({
      action_type: actionType,
      entity_type: entityType,
      entity_id: Number(entityId),
      payload,
      status: 'pending',
      requested_by: Number(actorOverride ?? adminId),
      school_id: cfg.schoolA,
    }),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

const adminId = await publicUserId(sessions.admin);
const studentId = await publicUserId(sessions.student);
if (!adminId || !studentId) {
  console.error('Could not resolve public user IDs for the admin/student fixtures.');
  process.exit(1);
}

check('teacher A cannot read classes in school B', deniedRead(await api(sessions.teacher, 'GET', `/rest/v1/classes?select=id,school_id&school_id=eq.${cfg.schoolB}`)));
check('student A cannot read classes in school B', deniedRead(await api(sessions.student, 'GET', `/rest/v1/classes?select=id,school_id&school_id=eq.${cfg.schoolB}`)));
check('parent A cannot read students in school B', deniedRead(await api(sessions.parent, 'GET', `/rest/v1/students?select=id,school_id&school_id=eq.${cfg.schoolB}`)));
check('student B cannot read classes in school A', deniedRead(await api(sessions.studentB, 'GET', `/rest/v1/classes?select=id,school_id&school_id=eq.${cfg.schoolA}`)));
check('inactive member cannot read classes', deniedRead(await api(sessions.inactive, 'GET', `/rest/v1/classes?select=id&school_id=eq.${cfg.schoolA}`)));
check('unmapped auth user cannot read classes', deniedRead(await api(sessions.unmapped, 'GET', `/rest/v1/classes?select=id&school_id=eq.${cfg.schoolA}`)));
check('teacher A cannot read assignments in school B', deniedRead(await api(sessions.teacher, 'GET', `/rest/v1/assignments?select=id,school_id&school_id=eq.${cfg.schoolB}`)));
check('student B cannot read score uploads in school A', deniedRead(await api(sessions.studentB, 'GET', `/rest/v1/score_uploads?select=id,school_id&school_id=eq.${cfg.schoolA}`)));
check('teacher A cannot read events in school B', deniedRead(await api(sessions.teacher, 'GET', `/rest/v1/events?select=id,school_id&school_id=eq.${cfg.schoolB}`)));

const own = await api(sessions.student, 'GET', `/rest/v1/students?select=id,user_id&user_id=eq.${studentId}`);
check('student A can read own student row', allowedRead(own) && own.data.length === 1);
const studentRowId = own.data?.[0]?.id;
const assigned = await api(sessions.teacher, 'GET', `/rest/v1/students?select=id,class_id&class_id=eq.${cfg.classId}`);
check('teacher A can read assigned class students', allowedRead(assigned) && assigned.data.length > 0);

check('admin A cannot escalate user in school B', deniedRpc(await api(sessions.admin, 'POST', '/rest/v1/rpc/admin_update_user', { p_user_id: Number(cfg.otherSchoolUserId), p_patch: { role: 'admin' } })));
check('admin cannot change own role', deniedRpc(await api(sessions.admin, 'POST', '/rest/v1/rpc/admin_update_user', { p_user_id: Number(adminId), p_patch: { role: 'teacher' } })));
check('admin cannot set protected auth_user_id via RPC', deniedRpc(await api(sessions.admin, 'POST', '/rest/v1/rpc/admin_update_user', { p_user_id: Number(studentId), p_patch: { auth_user_id: '99999999-9999-4999-8999-999999999999' } })));
check('student cannot call admin_update_user', deniedRpc(await api(sessions.student, 'POST', '/rest/v1/rpc/admin_update_user', { p_user_id: Number(studentId), p_patch: { role: 'admin' } })));
check('basic school cannot assign a security guard role', deniedRpc(await api(sessions.admin, 'POST', '/rest/v1/rpc/admin_update_user', {
  p_user_id: Number(await publicUserId(sessions.teacher)), p_patch: { role: 'security_guard' },
})));
check('student A cannot record fee payment for school B student', deniedRpc(await api(sessions.student, 'POST', '/rest/v1/rpc/record_fee_payment', {
  p_school_id: cfg.schoolB, p_student_id: Number(cfg.otherSchoolStudentId), p_amount: 5000, p_gateway: 'paystack',
  p_reference: `SEC-PAY-${Date.now()}`, p_parent_id: null, p_status: 'successful', p_fee_id: null,
})));
check('teacher A cannot confirm arbitrary payment', deniedRpc(await api(sessions.teacher, 'POST', '/rest/v1/rpc/confirm_payment', { p_reference: cfg.paymentReference })));
check('authenticated user cannot run birthday_digest', deniedRpc(await api(sessions.admin, 'POST', '/rest/v1/rpc/birthday_digest', {})));
check('authenticated user cannot run preclass_push_scan', deniedRpc(await api(sessions.admin, 'POST', '/rest/v1/rpc/preclass_push_scan', {})));

const crossTerm = await createApproval(sessions.admin, 'publish_results', 'term', cfg.otherSchoolTermId, { term_id: Number(cfg.otherSchoolTermId) });
const crossTermId = crossTerm.data?.[0]?.id;
check('principal cannot publish a term from another school',
  crossTerm.status === 201 && !!crossTermId && deniedRpc(await api(sessions.admin, 'POST', '/rest/v1/rpc/principal_decide_request', {
    p_request_id: crossTermId, p_approve: true, p_note: 'security regression',
  })));

const crossSession = await createApproval(sessions.admin, 'open_exam_portal', 'session', cfg.otherSchoolSessionId, { session_id: Number(cfg.otherSchoolSessionId) });
const crossSessionId = crossSession.data?.[0]?.id;
check('principal cannot open exam portal for another school',
  crossSession.status === 201 && !!crossSessionId && deniedRpc(await api(sessions.admin, 'POST', '/rest/v1/rpc/principal_decide_request', {
    p_request_id: crossSessionId, p_approve: true, p_note: 'security regression',
  })));

const ownTerm = await createApproval(sessions.admin, 'publish_results', 'term', cfg.ownSchoolTermId, { term_id: Number(cfg.ownSchoolTermId) });
const ownTermId = ownTerm.data?.[0]?.id;
const ownDecision = ownTermId ? await api(sessions.admin, 'POST', '/rest/v1/rpc/principal_decide_request', {
  p_request_id: ownTermId, p_approve: true, p_note: 'security regression',
}) : { status: 0, data: null };
check('principal can approve an own-school term request',
  ownDecision.status < 400 && ownDecision.data?.status === 'approved');

// Actor IDs are audit metadata derived from the Auth session, not payload input.
const spoofedRequest = await createApproval(
  sessions.admin, 'publish_results', 'term', cfg.ownSchoolTermId,
  { term_id: Number(cfg.ownSchoolTermId) }, Number(studentId));
const spoofedId = spoofedRequest.data?.[0]?.id;
check('approval requested_by cannot be spoofed',
  spoofedRequest.status === 201 && Number(spoofedRequest.data?.[0]?.requested_by) === Number(adminId));
if (spoofedId) {
  const spoofDecision = await api(sessions.admin, 'PATCH', `/rest/v1/approval_requests?id=eq.${spoofedId}`, {
    status: 'rejected', decided_by: Number(studentId), decision_note: 'actor spoof probe',
    decided_at: new Date().toISOString(),
  });
  const readBack = await api(sessions.admin, 'GET', `/rest/v1/approval_requests?select=decided_by&id=eq.${spoofedId}`);
  check('approval decided_by cannot be spoofed',
    spoofDecision.status < 400 && Number(readBack.data?.[0]?.decided_by) === Number(adminId));
}

// Feature flags are server-only; clients see the merged entitlement view only.
const flagRpc = await api(sessions.admin, 'POST', '/rest/v1/rpc/school_feature_flags', { p_school_id: cfg.schoolA });
check('authenticated user cannot call raw feature-flag RPC', deniedRpc(flagRpc));
const entitlement = await api(sessions.admin, 'GET', `/rest/v1/school_entitlements?id=eq.${cfg.schoolA}&select=plan_code,tier_level,features`);
const ownEntitlement = entitlement.data?.[0] || {};
const ownFeatures = ownEntitlement.features || {};
check('basic school has no campus gate, gate-first or hostel feature',
  entitlement.status < 400 && Number(ownEntitlement.tier_level) === 1
    && ownFeatures.campus_gate !== true && ownFeatures.gate_first_attendance !== true
    && ownFeatures.hostel !== true);
const gateRowsDenied = await api(sessions.teacher, 'GET', `/rest/v1/gate_events?select=id&school_id=eq.${cfg.schoolA}`);
check('basic school cannot read gate events', deniedRead(gateRowsDenied));
const hostelsDenied = await campusApiFor(sessions.admin, 'GET', '/api/hostels');
check('basic school cannot use the hostel API', hostelsDenied.status === 403);
const gateRosterDenied = await campusApiFor(sessions.admin, 'GET', '/api/campus/roster');
check('basic school cannot use the gate roster API', gateRosterDenied.status === 403);
const gateCheckinDenied = await campusApiFor(sessions.admin, 'POST', '/api/gate/checkin', {
  student_id: Number(studentRowId), event_type: 'arrival', method: 'manual',
});
check('basic school cannot record gate check-ins', gateCheckinDenied.status === 403);
const pushDenied = await campusApiFor(sessions.admin, 'POST', '/api/push/subscribe', {
  subscription: { endpoint: 'https://example.invalid/push', keys: { p256dh: 'x', auth: 'y' } },
});
check('basic school cannot subscribe to push notifications', pushDenied.status === 403);
const addonRpcDenied = await api(sessions.admin, 'POST', '/rest/v1/rpc/platform_set_school_enabled_features', {
  p_school_id: cfg.schoolA, p_features: {},
});
check('school admin cannot call the platform add-on RPC', deniedRpc(addonRpcDenied));

// Gate-first attendance is Premium-only. Basic attendance keeps its normal
// behavior; absences never need a gate arrival on any tier.
const gateDate = '2030-01-04';
const presentWithoutGate = await api(sessions.teacher, 'POST', '/rest/v1/attendance_daily?on_conflict=student_id,term_id,week_number,day_index', {
  student_id: Number(studentRowId), term_id: Number(cfg.ownSchoolTermId), school_id: cfg.schoolA,
  week_number: 16, day_index: 4, attendance_date: gateDate, status: 'present',
}, { Prefer: 'resolution=merge-duplicates' });
check('basic school attendance is not gate-first',
  presentWithoutGate.status >= 200 && presentWithoutGate.status < 300);
const absentWithoutGate = await api(sessions.teacher, 'POST', '/rest/v1/attendance_daily?on_conflict=student_id,term_id,week_number,day_index', {
  student_id: Number(studentRowId), term_id: Number(cfg.ownSchoolTermId), school_id: cfg.schoolA,
  week_number: 15, day_index: 3, attendance_date: '2030-01-03', status: 'absent',
}, { Prefer: 'resolution=merge-duplicates' });
check('absent attendance is allowed without a gate check-in',
  absentWithoutGate.status >= 200 && absentWithoutGate.status < 300);
const gateListDeniedForTeacher = await api(sessions.teacher, 'POST', '/rest/v1/rpc/gate_checkins_for_school_date', {
  p_school_id: cfg.schoolA, p_date: gateDate,
});
check('basic school staff cannot read gate check-in IDs', deniedRpc(gateListDeniedForTeacher));
const gateListDenied = await api(sessions.student, 'POST', '/rest/v1/rpc/gate_checkins_for_school_date', {
  p_school_id: cfg.schoolA, p_date: gateDate,
});
check('students cannot read gate check-in IDs', deniedRpc(gateListDenied));

// The premium school's existing hostel access is preserved by an explicit
// entitlement, and the legacy full-access marker is not client-writable.
const premiumEntitlement = await api(sessions.studentB, 'GET', `/rest/v1/school_entitlements?id=eq.${cfg.schoolB}&select=plan_code,tier_level,features`);
const premiumRow = premiumEntitlement.data?.[0] || {};
const premiumFeatures = premiumRow.features || {};
check('premium school retains gate, gate-first and hostel entitlements',
  premiumEntitlement.status < 400 && Number(premiumRow.tier_level) === 4
    && premiumFeatures.campus_gate === true && premiumFeatures.gate_first_attendance === true
    && premiumFeatures.hostel === true);
const rawSubscription = await api(sessions.studentB, 'GET', `/rest/v1/school_subscriptions?select=id,plan_code&school_id=eq.${cfg.schoolB}`);
check('entitlement view does not expose raw subscription rows', deniedRead(rawSubscription));

const anonHelper = await fetch(`${cfg.url}/rest/v1/rpc/has_school_access`, {
  method: 'POST', headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
  body: JSON.stringify({ p_school_id: cfg.schoolA }),
});
check('anon cannot call has_school_access', anonHelper.status >= 400, `${anonHelper.status}`);
check('student A cannot update own role directly', deniedRpc(await api(sessions.student, 'PATCH', `/rest/v1/users?id=eq.${studentId}`, { role: 'admin' })));
check('teacher A cannot insert membership directly', deniedRpc(await api(sessions.teacher, 'POST', '/rest/v1/school_memberships', {
  user_id: Number(await publicUserId(sessions.teacher)), school_id: cfg.schoolB, role: 'admin', is_active: true,
})));

const legitUpdate = await api(sessions.admin, 'POST', '/rest/v1/rpc/admin_update_user', {
  p_user_id: Number(studentId), p_patch: { name: 'Security Test Student' },
});
check('admin A can update an own-school profile', legitUpdate.status === 200 || legitUpdate.status === 204);

async function listStorage(session, prefix, bucket = 'tenant-assets') {
  const res = await fetch(`${cfg.url}/storage/v1/object/list/${bucket}`, {
    method: 'POST',
    headers: {
      apikey: cfg.anonKey, Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prefix, limit: 100, offset: 0 }),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}
const ownStorage = await listStorage(sessions.teacher, `schools/${cfg.schoolA}`);
const otherStorage = await listStorage(sessions.teacher, `schools/${cfg.schoolB}`);
check('teacher A can list own school storage prefix', ownStorage.status === 200 && Array.isArray(ownStorage.data));
check('teacher A cannot list other school storage prefix', otherStorage.status === 200 && Array.isArray(otherStorage.data) && otherStorage.data.length === 0);

const privateOwn = await listStorage(sessions.teacher, `schools/${cfg.schoolA}`, 'tenant-private');
const privateOther = await listStorage(sessions.teacher, `schools/${cfg.schoolB}`, 'tenant-private');
check('teacher A can list own school private media prefix', privateOwn.status === 200 && Array.isArray(privateOwn.data));
check('teacher A cannot list other school private media',
  privateOther.status === 200 && Array.isArray(privateOther.data) && privateOther.data.length === 0);

const firstPrivateName = privateOwn.data?.find(item => item?.name)?.name;
if (firstPrivateName) {
  const publicProbe = await fetch(`${cfg.url}/storage/v1/object/public/tenant-assets/${firstPrivateName.split('/').map(encodeURIComponent).join('/')}`);
  check('moved private media is no longer served from the public bucket', publicProbe.status >= 400);
}
const publicUploadProbe = await fetch(`${cfg.url}/storage/v1/object/tenant-assets/schools/${cfg.schoolA}/gate/security-probe.png`, {
  method: 'POST',
  headers: { apikey: cfg.anonKey, Authorization: `Bearer ${sessions.teacher.token}`, 'Content-Type': 'image/png' },
  body: new Uint8Array([137, 80, 78, 71]),
});
check('private media cannot be uploaded into the public bucket', publicUploadProbe.status >= 400);

const photoRow = await api(sessions.admin, 'GET', '/rest/v1/students?select=photo_path&photo_path=not.is.null&limit=1');
const photoPath = photoRow.data?.[0]?.photo_path;
if (photoPath) {
  const signed = await campusApiFor(sessions.admin, 'POST', '/api/media/signed-urls', { paths: [photoPath] });
  check('admin can mint a signed URL for an own-school private photo',
    signed.status === 200 && String(signed.data?.urls?.[0]?.url || '').includes('/object/sign/tenant-private/'));
}
const forgedMedia = await campusApiFor(sessions.admin, 'POST', '/api/media/signed-urls', {
  paths: [`schools/${cfg.schoolB}/gate/999999.jpg`],
});
check('admin cannot mint a signed URL for another school', forgedMedia.status === 403);

// ── Exempted attendance and parent exemption notices ──────────────────────
const isoDay = date => date.toISOString().slice(0, 10);
const addDays = (date, days) => new Date(date.getTime() + days * 86_400_000);
const nextWeekday = date => {
  while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
  return date;
};
const now = new Date();
const baseDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
const probeStartDay = nextWeekday(addDays(new Date(baseDay), 1));
const probeEndDay = nextWeekday(addDays(new Date(probeStartDay), 1));
const probeStart = isoDay(probeStartDay), probeEnd = isoDay(probeEndDay);

const directExemptions = await api(sessions.parent, 'GET', '/rest/v1/parent_exemptions?select=id');
check('parent cannot read exemption rows directly through REST', deniedRead(directExemptions));
const directAcks = await api(sessions.parent, 'GET', '/rest/v1/parent_absence_acknowledgements?select=id');
check('parent cannot read alert acknowledgements directly through REST', deniedRead(directAcks));
const forgedAck = await campusApiFor(sessions.parent, 'POST', '/api/parent/absence-alerts/ack', {
  dispatchKey: `no_checkin:${cfg.schoolB}:${probeStart}:${cfg.studentA}:parent:1`
});
check('forged absence alert acknowledgement is rejected', forgedAck.status === 400);
const parentPublicId = await publicUserId(sessions.parent);
const unknownAck = await campusApiFor(sessions.parent, 'POST', '/api/parent/absence-alerts/ack', {
  dispatchKey: `no_checkin:${cfg.schoolA}:2026-01-01:${cfg.studentA}:parent:${parentPublicId}`
});
check('acknowledgement requires a real noon dispatch',
  parentPublicId ? unknownAck.status === 404 : unknownAck.status >= 400);
// The non-production fixture already has a real noon dispatch for this child.
const realAckKey = `no_checkin:${cfg.schoolA}:2026-11-27:${cfg.studentA}:parent:${parentPublicId}`;
const ackOnce = await campusApiFor(sessions.parent, 'POST', '/api/parent/absence-alerts/ack', {
  dispatchKey: realAckKey
});
check('parent can acknowledge a sent noon alert', ackOnce.status === 204);
const ackTwice = await campusApiFor(sessions.parent, 'POST', '/api/parent/absence-alerts/ack', {
  dispatchKey: realAckKey
});
check('alert acknowledgement is idempotent', ackTwice.status === 204);
const alertList = await campusApiFor(sessions.parent, 'GET', '/api/parent/absence-alerts');
check('acknowledged alert no longer appears as pending',
  alertList.status === 200 && !(alertList.data || []).some(row => row.dispatchKey === realAckKey && !row.acknowledged));

const ownExemptions = await campusApiFor(sessions.parent, 'GET', '/api/parent/exemptions');
check('parent can list own exemptions through the campus API',
  ownExemptions.status === 200 && Array.isArray(ownExemptions.data));
const foreignExemption = await campusApiFor(sessions.parent, 'POST', '/api/parent/exemptions', {
  studentId: Number(cfg.otherSchoolStudentId), startDate: probeStart, endDate: probeEnd, reason: 'probe'
});
check('parent cannot exempt a child from another school', foreignExemption.status === 403 || foreignExemption.status === 400);
const badRange = await campusApiFor(sessions.parent, 'POST', '/api/parent/exemptions', {
  studentId: Number(cfg.studentA), startDate: isoDay(addDays(probeStartDay, 1)), endDate: probeStart
});
check('reversed exemption dates are rejected', badRange.status === 400);
const yesterday = isoDay(addDays(baseDay, -1));
const pastRange = await campusApiFor(sessions.parent, 'POST', '/api/parent/exemptions', {
  studentId: Number(cfg.studentA), startDate: yesterday, endDate: yesterday
});
check('past-dated exemptions cannot rewrite attendance history', pastRange.status === 400);

// A teacher's existing mark must survive both the exemption and its removal.
// The current fixture term has no start date, so temporarily set one to make
// the API exercise the weekly grid as well; both are restored below.
const termQuery = await api(sessions.admin, 'GET', '/rest/v1/terms?select=id,start_date&is_current=eq.true&limit=1');
const currentTerm = termQuery.data?.[0] || null;
const originalStart = currentTerm?.start_date ?? null;
const termPatch = currentTerm
  ? await api(sessions.admin, 'PATCH', `/rest/v1/terms?id=eq.${currentTerm.id}`, { start_date: probeStart })
  : { status: 0 };
check('probe can set a term start date for weekly-mark checks',
  currentTerm && termPatch.status >= 200 && termPatch.status < 400);
const dayIndex = probeStartDay.getUTCDay() - 1;
const weeklyKey = `/rest/v1/attendance_daily?select=status,attendance_date&student_id=eq.${cfg.studentA}&term_id=eq.${currentTerm?.id}&week_number=eq.1&day_index=eq.${dayIndex}`;
const keptMark = await api(sessions.admin, 'POST', '/rest/v1/attendance?on_conflict=student_id,date', {
  student_id: Number(cfg.studentA), school_id: cfg.schoolA, term_id: Number(cfg.ownSchoolTermId),
  date: probeStart, status: 'absent'
}, { Prefer: 'resolution=merge-duplicates' });
check('probe can seed an existing teacher attendance mark', keptMark.status >= 200 && keptMark.status < 400);
const keptWeekly = await api(sessions.admin, 'POST', '/rest/v1/attendance_daily?on_conflict=student_id,term_id,week_number,day_index', {
  student_id: Number(cfg.studentA), school_id: cfg.schoolA, term_id: Number(currentTerm?.id),
  week_number: 1, day_index: dayIndex, status: 'absent'
}, { Prefer: 'resolution=merge-duplicates' });
check('probe can seed a legacy weekly mark without a date',
  currentTerm && keptWeekly.status >= 200 && keptWeekly.status < 400);
const createdExemption = await campusApiFor(sessions.parent, 'POST', '/api/parent/exemptions', {
  studentId: Number(cfg.studentA), startDate: probeStart, endDate: probeEnd, reason: 'security probe'
});
check('parent can register an Exempted date range for an own child',
  createdExemption.status === 201 && Number(createdExemption.data?.id) > 0);
if (createdExemption.status === 201) {
  const listed = await campusApiFor(sessions.parent, 'GET', '/api/parent/exemptions');
  check('registered Exempted range appears in the parent list',
    listed.status === 200 && (listed.data || []).some(row => Number(row.id) === Number(createdExemption.data.id)));
  const noticeKey = encodeURIComponent(`exemption:${cfg.schoolA}:${createdExemption.data.id}`);
  const notice = await api(sessions.admin, 'GET', `/rest/v1/school_notifications?select=id&dedupe_key=eq.${noticeKey}`);
  check('school receives one exemption notice',
    notice.status === 200 && Array.isArray(notice.data) && notice.data.length === 1);
  const marksQuery = `/rest/v1/attendance?select=date,status&student_id=eq.${cfg.studentA}&date=gte.${probeStart}&date=lte.${probeEnd}`;
  const marks = await api(sessions.admin, 'GET', marksQuery);
  check('exemption writes Exempted marks to unmarked dates only',
    marks.status === 200 && (marks.data || []).some(row => row.status === 'exempted')
      && (marks.data || []).some(row => row.date === probeStart && row.status === 'absent'));
  const weeklyMarks = await api(sessions.admin, 'GET', weeklyKey);
  check('exemption does not overwrite a legacy weekly mark',
    weeklyMarks.status === 200 && (weeklyMarks.data || []).some(row => row.status === 'absent' && !row.attendance_date));
  const deleted = await campusApiFor(sessions.parent, 'DELETE', `/api/parent/exemptions/${createdExemption.data.id}`);
  check('parent can cancel the probe exemption', deleted.status === 204);
  const cleared = await api(sessions.admin, 'GET', marksQuery);
  check('cancelling removes only Exempted marks created by that notice',
    cleared.status === 200 && !(cleared.data || []).some(row => row.status === 'exempted')
      && (cleared.data || []).some(row => row.date === probeStart && row.status === 'absent'));
  const weeklyCleared = await api(sessions.admin, 'GET', weeklyKey);
  check('cancelling does not remove a legacy weekly mark',
    weeklyCleared.status === 200 && (weeklyCleared.data || []).some(row => row.status === 'absent' && !row.attendance_date));
}
const markCleanup = await api(sessions.admin, 'DELETE',
  `/rest/v1/attendance?student_id=eq.${cfg.studentA}&date=eq.${probeStart}`);
check('probe attendance row was removed', markCleanup.status >= 200 && markCleanup.status < 400);
// Reset the seeded row to unmarked as well; the DELETE-policy probe below
// proves an admin can remove attendance rows after this fix ships.
const weeklyCleanup = await api(sessions.admin, 'PATCH',
  `/rest/v1/attendance_daily?student_id=eq.${cfg.studentA}&term_id=eq.${currentTerm?.id}&week_number=eq.1&day_index=eq.${dayIndex}`,
  { status: 'unmarked' });
const weeklyReset = await api(sessions.admin, 'GET', weeklyKey);
check('probe weekly row was reset to unmarked',
  weeklyCleanup.status >= 200 && weeklyCleanup.status < 400
    && !(weeklyReset.data || []).some(row => row.status === 'absent' || row.status === 'exempted'));
const termRevert = currentTerm
  ? await api(sessions.admin, 'PATCH', `/rest/v1/terms?id=eq.${currentTerm.id}`, { start_date: originalStart })
  : { status: 0 };
check('probe term start date was restored', termRevert.status >= 200 && termRevert.status < 400);

// ── DELETE policies for replace-style assignment writes ───────────────────
// Migration 20261207120000_teacher_assignment_delete_policies.sql adds DELETE
// policies to teacher_classes, teacher_subjects, attendance_daily and
// parent_students. RLS silently filters a denied DELETE to zero rows, so each
// probe creates a disposable row, asks a role that must be denied to remove it,
// then lets an allowed role clean up. Everything uses the test.local fixtures.
const probeDelete = (session, table, filters) =>
  api(session, 'DELETE', `/rest/v1/${table}?${filters}`, undefined, {
    Prefer: 'return=representation',
  });
const deletedRows = response => Array.isArray(response.data) ? response.data : [];
const rowExists = async (session, table, filters) => {
  const res = await api(session, 'GET', `/rest/v1/${table}?select=id&${filters}&limit=1`);
  return Array.isArray(res.data) && res.data.length > 0;
};
const teacherPublicId = await publicUserId(sessions.teacher);
const ownClassRows = await api(sessions.admin, 'GET', `/rest/v1/classes?select=id&school_id=eq.${cfg.schoolA}&order=id`);
const ownSubjects = await api(sessions.admin, 'GET', `/rest/v1/subjects?select=id&school_id=eq.${cfg.schoolA}&order=id`);

// Class-teacher assignment: admin-only DELETE.
const classTeacherRows = await api(sessions.admin, 'GET', `/rest/v1/teacher_classes?select=class_id&school_id=eq.${cfg.schoolA}`);
const assignedClasses = new Set((classTeacherRows.data || []).map(r => String(r.class_id)));
const freeClass = (ownClassRows.data || []).find(r => !assignedClasses.has(String(r.id)))?.id;
if (teacherPublicId && freeClass) {
  const inserted = await api(sessions.admin, 'POST', '/rest/v1/teacher_classes', {
    teacher_id: Number(teacherPublicId), class_id: Number(freeClass), school_id: cfg.schoolA,
  }, { Prefer: 'return=representation' });
  const probeId = inserted.data?.[0]?.id;
  check('probe can create a disposable class-teacher row', inserted.status === 201 && !!probeId);
  if (probeId) {
    const denied = await probeDelete(sessions.teacher, 'teacher_classes', `id=eq.${probeId}`);
    check('a teacher cannot delete a class-teacher assignment',
      deletedRows(denied).length === 0
        && await rowExists(sessions.admin, 'teacher_classes', `id=eq.${probeId}`));
    const allowed = await probeDelete(sessions.admin, 'teacher_classes', `id=eq.${probeId}`);
    check('an admin can delete a class-teacher assignment',
      deletedRows(allowed).length === 1
        && !(await rowExists(sessions.admin, 'teacher_classes', `id=eq.${probeId}`)));
  }
}

// Subject-teacher assignment: admin-only DELETE.
const teacherSubRows = await api(sessions.admin, 'GET',
  `/rest/v1/teacher_subjects?select=subject_id,class_id&teacher_id=eq.${teacherPublicId}&school_id=eq.${cfg.schoolA}`);
const takenSubjectPairs = new Set((teacherSubRows.data || []).map(r => `${r.subject_id}|${r.class_id}`));
let freeSubjectPair = null;
for (const subject of ownSubjects.data || []) {
  for (const cls of ownClassRows.data || []) {
    if (!takenSubjectPairs.has(`${subject.id}|${cls.id}`)) {
      freeSubjectPair = { subjectId: subject.id, classId: cls.id };
      break;
    }
  }
  if (freeSubjectPair) break;
}
if (teacherPublicId && freeSubjectPair) {
  const inserted = await api(sessions.admin, 'POST', '/rest/v1/teacher_subjects', {
    teacher_id: Number(teacherPublicId),
    subject_id: Number(freeSubjectPair.subjectId),
    class_id: Number(freeSubjectPair.classId),
    school_id: cfg.schoolA,
  }, { Prefer: 'return=representation' });
  const probeId = inserted.data?.[0]?.id;
  check('probe can create a disposable subject-teacher row', inserted.status === 201 && !!probeId);
  if (probeId) {
    const denied = await probeDelete(sessions.teacher, 'teacher_subjects', `id=eq.${probeId}`);
    check('a teacher cannot delete a subject-teacher assignment',
      deletedRows(denied).length === 0
        && await rowExists(sessions.admin, 'teacher_subjects', `id=eq.${probeId}`));
    const allowed = await probeDelete(sessions.admin, 'teacher_subjects', `id=eq.${probeId}`);
    check('an admin can delete a subject-teacher assignment',
      deletedRows(allowed).length === 1
        && !(await rowExists(sessions.admin, 'teacher_subjects', `id=eq.${probeId}`)));
  }
}

// Parent-child link: admin-only DELETE. A parent must never be able to unlink
// a child directly, and an admin must be able to remove a stale link.
if (parentPublicId) {
  const parentLinks = await api(sessions.admin, 'GET',
    `/rest/v1/parent_students?select=student_id&parent_id=eq.${parentPublicId}`);
  const linkedStudents = new Set((parentLinks.data || []).map(r => String(r.student_id)));
  const ownStudents = await api(sessions.admin, 'GET',
    `/rest/v1/students?select=id&school_id=eq.${cfg.schoolA}&order=id&limit=200`);
  const freeStudent = (ownStudents.data || []).find(r => !linkedStudents.has(String(r.id)))?.id;
  if (freeStudent) {
    const inserted = await api(sessions.admin, 'POST', '/rest/v1/parent_students', {
      parent_id: Number(parentPublicId), student_id: Number(freeStudent), school_id: cfg.schoolA,
    }, { Prefer: 'return=representation' });
    const probeId = inserted.data?.[0]?.id;
    check('probe can create a disposable parent-child link', inserted.status === 201 && !!probeId);
    if (probeId) {
      const denied = await probeDelete(sessions.parent, 'parent_students', `id=eq.${probeId}`);
      check('a parent cannot delete a parent-child link',
        deletedRows(denied).length === 0
          && await rowExists(sessions.admin, 'parent_students', `id=eq.${probeId}`));
      const allowed = await probeDelete(sessions.admin, 'parent_students', `id=eq.${probeId}`);
      check('an admin can delete a parent-child link',
        deletedRows(allowed).length === 1
          && !(await rowExists(sessions.admin, 'parent_students', `id=eq.${probeId}`)));
    }
  }
}

// Attendance replacement: students cannot delete a daily mark; an admin or the
// class teacher can. Pick an unused week/day slot so no fixture row is touched.
const studentClassRow = await api(sessions.admin, 'GET',
  `/rest/v1/students?select=class_id&id=eq.${cfg.studentA}&limit=1`);
const studentClassId = studentClassRow.data?.[0]?.class_id;
if (studentClassId) {
  const dailyRows = await api(sessions.admin, 'GET',
    `/rest/v1/attendance_daily?select=week_number,day_index&student_id=eq.${cfg.studentA}` +
    `&term_id=eq.${cfg.ownSchoolTermId}&school_id=eq.${cfg.schoolA}`);
  const usedSlots = new Set((dailyRows.data || []).map(r => `${r.week_number}-${r.day_index}`));
  let freeSlot = null;
  for (let week = 1; week <= 16 && !freeSlot; week++) {
    for (let day = 0; day <= 4; day++) {
      if (!usedSlots.has(`${week}-${day}`)) { freeSlot = { week, day }; break; }
    }
  }
  if (freeSlot) {
    const inserted = await api(sessions.admin, 'POST', '/rest/v1/attendance_daily', {
      student_id: Number(cfg.studentA), term_id: Number(cfg.ownSchoolTermId),
      week_number: freeSlot.week, day_index: freeSlot.day, status: 'present',
      school_id: cfg.schoolA,
    }, { Prefer: 'return=representation' });
    const probeId = inserted.data?.[0]?.id;
    check('probe can create a disposable daily attendance row', inserted.status === 201 && !!probeId);
    if (probeId) {
      const denied = await probeDelete(sessions.student, 'attendance_daily', `id=eq.${probeId}`);
      check('a student cannot delete a daily attendance mark',
        deletedRows(denied).length === 0
          && await rowExists(sessions.admin, 'attendance_daily', `id=eq.${probeId}`));
      const teacherClassRows = await api(sessions.admin, 'GET',
        `/rest/v1/teacher_classes?select=class_id&teacher_id=eq.${teacherPublicId}&school_id=eq.${cfg.schoolA}`);
      const teachesClass = (teacherClassRows.data || [])
        .some(r => String(r.class_id) === String(studentClassId));
      const allowed = teachesClass
        ? await probeDelete(sessions.teacher, 'attendance_daily', `id=eq.${probeId}`)
        : await probeDelete(sessions.admin, 'attendance_daily', `id=eq.${probeId}`);
      check(`the ${teachesClass ? 'class teacher' : 'admin'} can delete a daily attendance mark`,
        deletedRows(allowed).length === 1
          && !(await rowExists(sessions.admin, 'attendance_daily', `id=eq.${probeId}`)));
    }
  }
}

const passed = results.filter(r => r.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
if (passed !== results.length) process.exitCode = 1;
