# Backend/API security hardening

Scope: direct Supabase/PostgREST bypasses, privilege escalation, cross-school
data leakage, Storage access, service-role reach, and the authorization
assumptions behind the client cache.

No Auth accounts, passwords, or `auth_user_id` mappings were deleted, reset,
or rewritten. Work is on `security/backend-hardening`; nothing was merged or
committed to `main` as part of this hardening pass.

## Final status

| Area | Status |
| --- | --- |
| Critical RPC bypasses | Fixed; verified by direct API tests |
| Cross-tenant reads/writes | Restrictive DB overlay; verified by direct API tests |
| Inactive/unmapped users | Verified denied by direct API tests |
| Self/cross-school privilege changes | Fixed; verified by direct API tests |
| Scheduled-job RPC abuse | Fixed; verified by direct API tests |
| Principal approval authority | Fixed; verified with principal fixtures |
| Storage tenant isolation | Fixed; verified for public and private buckets |
| Private photos / gate thumbprints | Moved to private bucket; signed URLs verified |
| Plan/add-on gating | Fail-closed DB authority; verified, premium entitlement preserved |
| Client-supplied audit actor IDs | DB-derived with auth session; spoofing denied |
| `service_role` privileges | Narrowed to used relations/RPCs; verified by SQL audit |
| Fresh `school_memberships.is_active` | Targeted fresh-path simulation passed |
| Browser visual/expiry behaviour | Code wired; not covered by automated browser tests |
| Realtime publication | Intentionally retained; RLS remains the boundary |
| Exempted attendance / parent notices | Migration applied and re-ran live; campus-api deployed; API probes passed |

## Migrations and deployment

Apply these in order to the linked Supabase project:

1. `supabase/migrations/20261126140000_rpc_authority_hardening.sql`
2. `supabase/migrations/20261126141000_tenant_scope_and_storage_hardening.sql`
3. `supabase/migrations/20261126150000_private_tenant_media.sql`
4. `supabase/migrations/20261126151000_fail_closed_feature_gating.sql`
5. `supabase/migrations/20261126152000_actor_id_integrity.sql`
6. `supabase/migrations/20261126153000_service_role_least_privilege.sql`
7. `supabase/migrations/20261126154000_entitlement_authority_and_marker_guard.sql`
8. `supabase/migrations/20261127000000_platform_onboarding_addon_features.sql`
9. `supabase/migrations/20261127010000_gate_first_attendance.sql`
10. `supabase/migrations/20261127120000_premium_gate_tiering.sql`
11. `supabase/migrations/20261128010000_exempted_attendance.sql`
12. `supabase/migrations/20261207120000_teacher_assignment_delete_policies.sql`
13. `supabase/migrations/20261208120000_timetables_delete_policy.sql`

Migration 12 adds the four non-timetable DELETE policies found during the live
two-session run (see “Silent DELETE no-ops” below); those four were applied and
verified live. Migration 13 is intentionally split out and must not be applied
to production until the fixed frontend bundle that expands every day into its
own time-slot rows is deployed.

All are wrapped in transactions and are safe to rerun. They were applied
sequentially to the linked project during this review; no account, password,
`auth_user_id` mapping, or attendance history is deleted or rewritten. Avoid
parallel `--linked` CLI calls; that previously produced a temporary login-role
race.
After migrations 8, 9 and 10, reload PostgREST with
`NOTIFY pgrst, 'reload schema';` so the new RPCs and view columns are visible.

One-time data step: `node scripts/migrate-private-media.mjs` copies legacy
private-style objects from `tenant-assets` to `tenant-private`. It uses an
admin Auth session and temporary path-scoped Storage policies because the
configured service key is a hex value that PostgREST will not accept as a JWT.
The temporary policies were dropped after use. Final live state: 5 objects in
`tenant-private`, 0 matching private-style objects in `tenant-assets`.

Deploy the updated Edge Function after migrations:

```powershell
npx supabase functions deploy campus-api --project-ref <project-ref>
```

Cloudflare Pages serves `origin/main` from `dist`; it does not run SQL. Do not
merge to `main` without review.

Branch state at the time of this record: the report/timetable/promotion fixes
are committed on `security/backend-hardening`; the remote tip was `2b92b68`
when this follow-up began, and `origin/main` remains `66f49e9`. Nothing was
merged or deployed as part of this follow-up, and the held-back timetable
DELETE migration has not been applied to production.

## What changed

### Authority and tenant isolation

- `record_fee_payment`, `confirm_payment`, `birthday_digest`, and
  `preclass_push_scan` are no longer executable by `authenticated`. Payment
  RPCs validate amount, gateway, reference, student school, and fee school;
  confirmation only moves `pending → successful`.
- `admin_update_user` requires an active admin/owner relationship to the target
  user's school, denies self privilege changes, restricts protected fields,
  validates values, and writes to `security_audit_log`.
- `principal_decide_request` verifies that the referenced term/session belongs
  to the approval request's school before applying a decision.
- A restrictive `hma_active_school_scope` policy was added to every RLS-enabled
  public table with a `school_id`, except intentional global tables
  (`platform_memberships`, `platform_owner_invites`, `subscription_plans`,
  subject-choice group defaults). `private.has_school_access()` requires an
  active school and active membership.
- `school_memberships.is_active` is now a defaulted, non-null column on fresh
  databases. `class_subjects` uses `security_invoker`, and stale `anon`/legacy
  helper grants were revoked.
- `Progression.decideApproval()` now uses the same tenant-checked RPC as the
  rest of the approval flow instead of a direct client UPDATE.

### Silent DELETE no-ops

Several school tables had SELECT/INSERT/UPDATE policies but no DELETE policy.
With RLS enabled PostgREST turns a denied DELETE into a successful zero-row
response, so “replace the set” writes silently kept the old rows. Migration
`20261207120000_teacher_assignment_delete_policies.sql` adds the missing
policies:

- `teacher_classes` / `teacher_subjects` — admin-only DELETE; a failed reassign
  previously left the old assignment in place while the UI showed the new one.
- `attendance_daily` — the class teacher, an admin, or the owning student’s
  parent may delete only within their own scope; re-saving a week now actually
  replaces the prior snapshot.
- `parent_students` — admin-only DELETE; a parent can never unlink a child.
- `timetables` - admin/class-teacher DELETE **held back on purpose** in its own
  migration (`20261208120000_timetables_delete_policy.sql`). Production must
  not receive it until the frontend bundle that expands generated slots across
  Monday-Friday is deployed. Applying it to the old bundle would let a single-day
  regenerate delete the other days.

The four teacher/attendance/parent policies were applied live on the
non-production fixture and probe-verified (denied role leaves the row, allowed
role removes it). The application layer was hardened at the same time:
`saveTimetable`, `_ensureTimeSlots`, `saveTeacherSubjects`, `assignClassTeacher`
and `billClassFees` now surface write failures and roll the optimistic cache
back instead of reporting a false success.

### Report, timetable, and promotion follow-ups

These were reported during the live two-session run and fixed on the branch.
They are client-side/product fixes; no new authorization surface was added.

- Report cards download as a real `.pdf` file. The staff/student report drawer
  writes the PDF directly in the browser (`src/pdf/reportPdf.js`, no print
  dialog, no XLSX/CSV), and every file starts at page 1. The dashboard
  “Download report” opens the drawer and auto-downloads only when the term is
  published; a locked or mid-term sheet is shown but not exported. Browser
  printing of the drawer (and of previous sessions) now removes the hidden app
  shell from layout too, so a report can no longer begin on page 11.
- The current-term print contains only that term. “Print all previous results”
  appends earlier **published** terms, and the T2/T1 columns are now gated on
  each term's own `results_published` flag. Previously, releasing Term 3 could
  expose unpublished Term 2 marks through the comparison columns.
- The achievement block (staff, or a published term for consumers) derives
  prefect posts from verified `portfolio_artifacts` of kind `leadership` and
  adds term class position, session class position, and session subject
  position (top 5 / top 5 / top 3 respectively).
- Timetable generation accepts optional per-subject weekly frequencies
  (`opts.frequencies`), caps the requested total to the actual weekly capacity,
  and keeps the legacy core-weighted generator when the option is off.
  `saveTimetable` now expands the generated day shape — including periods
  after a break — across Monday–Friday instead of rebuilding a uniform grid,
  which previously mis-keyed those slots and dropped rows.
- Manual promotion is Administrator-only and DB-authoritative:
  `Progression.setOverride`/`clearOverride` resolve the actor from
  `auth.getUser()` and throw on write failure, rolling the cache back. The
  approval and remark-approval panels use a two-step pick-then-Confirm flow
  with `aria-pressed`, a busy state, and error toasts; the sensitive-confirm
  modal stays open and shows the actual write error.
- The School Setup logo panel is no longer sticky, so it does not appear to
  move while the page scrolls.
- React-owned progression dialogs now carry the `modal-open` class. The CSS
  only lays out `.modal-overlay.modal-open`, so the manual-promotion and pool
  placement dialogs were previously rendered but invisible.
- Revisiting Progression now tears down the previous React root before showing
  the loading placeholder; otherwise the panel stayed on “Loading progression
  workspace…” because the container was wiped while React still owned it.

Status: all of the above build and pass `node verify-data.js` (202 checks). The
report and timetable downloads now produce standalone PDF files through
`src/pdf/pdfBuilder.js` (a dependency-free A4 writer), so page numbering always
starts at 1 and the operating-system print dialog is no longer involved. The
existing browser probe covered the report drawer for staff/student/parent,
locked and mid-term-only states, previous-published-term columns, timetable
frequency generation, the manual-promotion password gate, and the approval
pick-then-Confirm selection.

Live verification of the manual-promotion path (11 Dec 2026, this branch served
from the working tree against the live Basic fixture): the administrator
`setOverride` wrote a `promotion_overrides` row with `set_by` set to the
authenticated administrator (238); `decision` then resolved to the override;
`clearOverride` deleted the row and the automatic `repeat` decision returned.
An existing override for another student was untouched. A Subject Teacher
session was rejected on both set and clear with “Only an administrator can
change promotion decisions.” and wrote nothing, client- or DB-side (26/26
checks).

### Storage and private media

- `tenant-assets` remains public but accepts only `logo.*` names in a school
  prefix. `tenant-private` is private and accepts reads only in the caller's
  active-school prefix; uploads/removals remain server-side.
- Student photos and gate thumbprints are written to `tenant-private`. New
  database columns `photo_path` / `thumbprint_path` hold object paths; the
  legacy URL columns remain only for rollback.
- `POST /api/media/signed-urls` mints 5-minute signed URLs after re-checking
  the caller's school and relationship to the student/event. Guessed paths
  from another school are never signed.
- `campus-api` signs thumbprints in gate responses/roster data, and the client
  refreshes an expired photo or thumbprint URL on error/click. Failed media
  resolution never blocks the rest of the app.

### Feature gating

- `public.school_feature_flags(uuid)` and `private.school_has_feature()` are the
  server-side authority. Baseline modules are on for every active school;
  add-ons require an active/trialing entitlement, an explicit add-on toggle,
  or the reviewed legacy marker. `campus_gate` and `gate_first_attendance`
  are not baseline: only Premium (`tier_level = 4`) or legacy full access
  unlocks them.
- `subscription_plans.tier_level` is a DB-backed rank (basic 1, standard 2,
  pro 3, premium 4) maintained by trigger. `platform_available_plans()` and
  `school_entitlements` expose it, so onboarding no longer guesses “Standard”
  from catalog position.
- `public.school_entitlements` is a definer view filtered by
  `private.has_school_access()`. This keeps premium plan data visible to the
  premium school without exposing raw `school_subscriptions` rows to clients.
- `legacy_full_access` and `enabled_features` are server-managed: a browser
  write that changes either is rejected by a trigger. Service-role maintenance
  (`auth.uid()` NULL) remains possible.
- Standard-tier onboarding can attach up to two premium add-ons through the
  SaaS-owner-only `platform_set_school_enabled_features(uuid, jsonb)` RPC. The
  RPC now checks `tier_level = 2` (or the legacy marker), validates an object
  with at most two allowed keys (`security_guard`, `pickup_alerts`, `hostel`,
  `priority_support`), and uses a private, transaction-scoped marker table so
  this definer RPC can pass the marker trigger without giving clients any way
  to bypass it. Add-ons cannot grant the campus gate itself.
- Client `Data.hasFeature()` and both server backends fail closed for unknown
  schools or RPC errors. The premium school's existing hostel and gate access
  is preserved by its active premium subscription; basic schools no longer see
  gate UI, gate APIs, pickup PINs, guard roles, or hostel controls.

### Gate-first attendance (Premium only)

- On schools with the `gate_first_attendance` entitlement, `present` and `late`
  marks on `attendance`, `attendance_daily`, and `class_period_attendance` are
  rejected unless the student has an `arrival` gate event on the same
  Africa/Lagos school date. Basic/Standard/Pro schools keep their normal
  attendance behavior. Existing rows are untouched.
- `absent`, `unmarked`, and `excused` remain recordable without a gate event,
  so a missed check-in is not silently converted into a missing register.
- Browser writes are enforced by database triggers. Service-role campus API
  writes are checked in both `campus-api` and `server/index.js` because service
  role bypasses RLS; entitlement lookup failures fail closed. Service-role
  maintenance/imports remain possible.
- `gate_checkins_for_school_date(uuid, date)` returns only checked-in student
  IDs to Premium school staff and the campus API. Students, parents, and basic
  school staff cannot call it, and gate-event details are never returned.
- Offline daily-register saves verify gate check-ins only on Premium-entitled
  schools; if verification is unavailable there, positive marks are refused.
  Absence-only saves still queue normally on every tier.

### Exempted attendance and parent notices

- `attendance`, `attendance_daily`, and `class_period_attendance` now accept an
  explicit `exempted` status alongside the existing marks. `Exempted` is not an
  attended mark: gate-first checks still only require an arrival for `present`
  and `late`, and no existing attendance row is rewritten by the migration.
- Parents can register a date range through `/api/parent/exemptions`. The campus
  API re-checks the `parent_students` link, rejects past, reversed or >60-day
  ranges, writes an `Exempted` mark to unmarked weekdays in the date-based
  register (and the weekly grid when the term has a configured start date),
  records one school notice, and makes the 12:00 no-check-in sweep skip those
  dates. Existing teacher marks and overlapping notices are never overwritten;
  `exemption_id` lets cancellation remove only the rows that notice created.
  Exempted days are excluded from the displayed attendance denominator.
- `/api/parent/absence-alerts` lists noon alerts with their dispatch key and
  acknowledgement state. `/api/parent/absence-alerts/ack` accepts only a key
  matching the authenticated parent and school, an existing `no_checkin_by_noon`
  dispatch, and a verified parent-child link. It marks the parent notice read
  and upserts exactly one school follow-up notice per dispatch (idempotent).
- Both new tables are RLS-enabled and revoked from `anon`/`authenticated`;
  only the service-role campus API accesses them. The Node mirror keeps the
  same endpoints and authorization. Exemptions are part of the baseline Parent
  portal, not a Premium add-on; only parent-child verification is required.
- Noon suppression intentionally reads active parent exemption rows, so a
  teacher-issued `exempted` mark does not silence an alert the parent never
  declared. A parent who missed the advance step uses the confirmation route.
- The local demo presents every module, including the full admin nav and
  Approvals, as a Premium showcase. This is browser-only (`Data.isDemoMode()`);
  no demo action changes a real subscription, entitlement, or attendance row.

### Audit actor IDs and service role

- Database triggers derive approval, path, selection, portfolio, promotion,
  remark, transfer, term, and session actor IDs from the mapped `auth.uid()`.
  Service-role/backend writes with no Auth session keep their explicit IDs, so
  gate, hostel, payment, and timetable-swap actor data is unchanged.
- `service_role` privileges were narrowed to the relations actually used by
  checked-in code. `TRUNCATE`, `TRIGGER`, and `REFERENCES` were removed; unused
  relations, `platform_owner_invites`, and broad future defaults were revoked.
  Migration 11 restores the narrowly needed `attendance`/`attendance_daily`
  grants and grants the two exemption tables plus `REFERENCES` on
  `parent_exemptions` to the campus API only.
- Remaining service-role RPC EXECUTE grants: `confirm_payment(text)`,
  `school_feature_flags(uuid)`, `birthday_digest()`, `preclass_push_scan()`,
  and `gate_checkins_for_school_date(uuid, date)`. `hma_initials(text)` was
  inherited via `PUBLIC` and is now revoked.

### Realtime

`students`, `gate_events`, `hostel_presence_events`, and `timetable_swaps`
remain in `supabase_realtime` because the live UI and both SSE backends rely on
them. RLS restricts the rows each authenticated session can receive. Both SSE
backends also cache each subscriber's plan features at connection time and
filter gate/hostel events by that entitlement, so an add-on role cannot receive
Premium gate streams. Removing those tables would break live direct-browser
Realtime, so this is an accepted architectural choice rather than an unfixed
bypass.

## Verification

Direct API suite: `npm run test:security`
(`scripts/security-api-tests.mjs`). It uses only non-production
`test.local` fixtures in the linked project and never stores a password in the
repo. Configure with `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
`SECURITY_TEST_PASSWORD`, and `SECURITY_TEST_OTHER_SCHOOL_USER_ID`; optional
IDs/API URL can also be overridden.

Latest recorded live result: **76/76 checks passed**. The suite has since gained
four DELETE-policy probes (create a disposable row, attempt the delete as a
denied role, confirm the row survives, then delete as the allowed role). Those
probes are **fixed but not yet run live**: this shell has no
`SECURITY_TEST_PASSWORD` or related fixture credentials, so the suite cannot be
re-run here. The earlier 76 checks included:

- cross-school reads for classes, students, assignments, score uploads, and
  events; inactive/unmapped users
- admin escalation, self role change, direct role update, and direct membership
  insertion denied; legitimate own-school admin edit succeeds
- fee payment insertion, payment confirmation, and cron RPC calls denied
- principal cross-school term publish and exam-portal approval denied; own-school
  approval succeeds
- `requested_by` / `decided_by` actor spoofing denied
- raw feature-flag RPC denied; basic tier is rank 1 with no gate, gate-first or
  hostel features; gate-event reads, gate roster/check-in APIs, hostel API,
  push subscribe and security-guard role assignment denied; premium tier is
  rank 4 with gate, gate-first and hostel; raw subscription rows stay hidden;
  school admins cannot call the SaaS-owner add-on RPC
- basic attendance is not gate-first; absence is allowed; basic staff and
  students cannot read gate check-in IDs
- public and private Storage prefixes scoped; private media no longer served
  from the public bucket or uploadable there; cross-school signed URLs denied
- parent exemption rows are REST-invisible; forged/no-dispatch alert
  acknowledgements are rejected; a real noon alert is acknowledged idempotently
  and leaves the pending list; own-child date ranges create one school notice
  and `Exempted` marks; existing date-based and legacy weekly teacher marks
  survive creation and cancellation, and cancelling removes only the rows that
  notice created

Other checks:

- `npm run build` — passed
- `node verify-data.js` — **202 passed, 0 failed** (adds per-subject timetable
  frequency quotas, capacity capping, and the admin-only manual-promotion
  checks; the harness auth stub now reads `globalThis.__TEST_AUTH_EMAIL__`, so
  the same code path as a real signed-in account is exercised without storing a
  password)
- `school_memberships.is_active` migration — targeted fresh-table simulation
  passed; the live column is `NOT NULL DEFAULT true`
- entitlement marker guard — transaction-local probe confirmed browser writes
  are denied and service/maintenance writes still succeed
- Premium gate-first probe — with the non-production Basic fixture temporarily
  entitled, a `present` mark was rejected without an arrival and accepted after
  a same-day arrival; the entitlement flags, gate event and probe attendance
  rows were reverted/removed afterwards
- Edge period-attendance gate probe — with a temporary timetable and Premium
  entitlement on the non-production Basic fixture, the API returned `409`
  without a same-day gate arrival and `200` after one; the timetable, gate
  event, period-attendance row and feature flags were reverted/removed
- SaaS-owner add-on success probe — with a temporary SaaS-owner membership and
  Standard-tier subscription on the non-production Basic fixture, the RPC
  returned `200` and the entitlement view showed `hostel` and `pickup_alerts`
  enabled while `campus_gate` and `gate_first_attendance` stayed disabled; the
  membership, subscription plan and feature flags were reverted
- service-role grants — live SQL audit confirmed only the intended relations
  and five RPCs remain callable
- private media counts — live Storage audit confirmed the migration result
- Exempted migration — applied against the linked database and re-ran
  idempotently; live SQL audit confirmed the three status checks include
  `exempted`, both new tables are RLS-enabled, `exemption_id` columns/indexes
  exist, and only the campus API's service role can write them or reference
  parent exemptions
- campus-api — redeployed with the exemption endpoints, non-destructive mark
  writes, noon-SMS suppression and dispatch-confirmation checks; the Cloudflare
  frontend was **not** deployed
- probe cleanup — after the final run, live SQL removed the probe exemption and
  notice, the acknowledgement/follow-up notice, and the residual weekly fixture
  row; the temporary term start date was restored and 0 `exempted` attendance
  rows remained

### Not directly tested

- Full replay of every migration against an empty database was not performed;
  only the `is_active` fresh-path simulation was run.
- Browser visual regression for signed URL expiry/refresh, gate thumbprint
  clicks, the new onboarding selector, the fixed logo frame, the demo Premium
  nav, and the parent Exemptions page was not automated in this suite; the
  code path builds successfully.
- Report states (staff/student/parent; locked, mid-term, published and
  previous-term columns), timetable frequency generation, and the PDF print
  hand-off were exercised by a demo-mode browser probe. The probe stubs
  `window.print`, so OS print-dialog rendering, actual PDF pagination, and
  signed-URL expiry/refresh visuals remain unautomated.
- The four DELETE-policy probes added to `npm run test:security` were not run
  live because the fixture credentials were unavailable in this shell.
- The 12:00 SMS sweep was verified by code and by the exemption API state it
  reads, but a real noon dispatch was not waited on. An existing non-production
  dispatch confirmed the parent acknowledgement endpoint end to end; that fixed
  fixture means the acknowledgement success check still depends on the fixture
  remaining present, unlike the dynamic exemption-date probes.
- `TODO.md` still contains older production-drift notes. The live snapshots for
  this review showed those specific items already hardened, so they were not
  re-fixed.

No confirmed active authorization bypass remains from this review.
