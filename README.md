# Happy Campus

> A multi-school management web app for school teams and families.

Happy Campus is a multi-school management app for school teams and families. It brings school operations and student information into role-based dashboards, with support for student and parent accounts, teachers, school administrators, class attendance, academic reports, and school-specific branding.

The project is a Vite-powered web app using React and Supabase. Cloudflare Pages is configured as the static hosting target.

## Run locally

### Requirements

- Node.js 20 or newer
- npm
- Access to the Supabase project used by this installation

From the repository folder, install dependencies and start Vite:

```powershell
npm.cmd install
npm.cmd run dev -- --host 0.0.0.0 --port 8000 --strictPort
```

Open [http://localhost:8000](http://localhost:8000). Keep the terminal open while using the app. Stop the server with `Ctrl+C`.

If port 8000 is occupied, stop the existing process or choose another port by changing the `--port` value.

## Configuration

The app reads its browser-side configuration from Vite environment variables. Create a local `.env.local` file in the repository root and set the values for your installation:

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-supabase-anon-key
VITE_CAMPUS_API_URL=https://your-campus-api.example.com
VITE_TENANT_BASE_DOMAIN=campus.com
```

Use the Campus API and tenant domain variables only when those features are configured for your deployment. Vite exposes variables prefixed with `VITE_` to the browser, so do not put private server credentials in them. Restart the dev server after changing environment values.

## Build

Create the optimized production files with:

```powershell
npm.cmd run build
```

The build output is written to `dist/`. To serve that output locally:

```powershell
npm.cmd run preview -- --host 0.0.0.0 --port 8000 --strictPort
```

## Deploy to Cloudflare Pages

The repository includes `wrangler.toml` with the Pages output directory set to `dist`. Configure the Pages project to use:

- Build command: `npm run build`
- Build output directory: `dist`
- Node.js 20 or newer, matching the local build environment
- The environment values required by the target Supabase and Campus API projects

Set production and preview environment values in the Cloudflare Pages project settings, then deploy through the connected repository workflow or the Cloudflare Pages deployment process used by your team.

## School domains

The intended tenant URL pattern is `schoolname.campus.com`. Set `VITE_TENANT_BASE_DOMAIN` to the base domain used by the deployment and configure wildcard DNS and routing at the hosting provider. The exact domain setup depends on your Cloudflare zone and Pages project.

## Accounts and school roles

Happy Campus is designed around school-scoped accounts and dashboards for students, parents, teachers, and school administrators. School leadership tiers include Principal, Vice Principal, School Owner, and School Group Owner.

**School Owner** and **School Group Owner** are two distinct read-only roles, both set up during SaaS-owner school onboarding rather than from the school administrator's *Add person* form:

- **School Owner** sees one school's activity (attendance, uploaded results before publication, publish status, and events) across daily, weekly, monthly, and session periods.
- **School Group Owner** sees the same read-only overview across every school in the organization, with a school selector and an "All schools" total.

Onboarding also creates the full school administrator who manages day-to-day operations. Sign-in invitations are sent for each account created. Only full school administrators can assign Principal or Vice Principal tiers in *Add person*; owner tiers are reserved for onboarding and enforced by the database and Campus API.

Student and parent account linking, staff role management, school-specific branding, attendance, and term reporting are part of the product's ongoing work. Available screens and actions depend on the current deployment and configured school data.

## Exporting a school's data (offboarding)

When a school stops using Happy Campus, a SaaS owner exports its data from **Schools → Export data** before suspending or closing the school (suspended/closed schools can still be exported). The Campus API builds a single ZIP containing:

- `data/<table>.csv` — every school-scoped table (students, users, classes, subjects, attendance, results, fees, gate/hostel/LMS records, and configuration), filtered to that school, UTF-8 with quoted fields.
- `related/` — the school's record, its organization and organization memberships, and its school group labels (no other school's records).
- `files/tenant-assets/` and `files/tenant-private/` — the school's logo, student photos, and gate thumbprints from Storage.
- `manifest.json` — export timestamp, row counts per table, file list, and scope notes.

Platform-internal tables (SaaS-owner memberships, invitations, and the audit log) are excluded. Each completed export writes a `platform_school_data_export` event to `public.security_audit_log`. Exports are limited to 45 MB / 1,000 files / 200,000 rows; larger schools should be exported directly with `psql` and the Storage API. The ZIP contains personal data — transfer it securely and retain or delete it according to your contract and data-protection obligations.

## Fees and receipts

**Fees & billing** (administrators and custom staff with fee access) has two tabs:

- **Setup & billing** — create reusable fee items (tuition, ICT, boarding, one-off or per term) and bulk-bill a class for a term. Existing `student_fees` rows are skipped on repeated runs.
- **Ledger & receipts** — filter billed fees by class, term, status, or student; see billed, collected, outstanding, and students with a balance; record cash, bank transfer, or POS payments with a receipt number, date, and note; print a payment receipt or a full fee statement for a student; export a statement as CSV or XLSX; and void a mistaken manual receipt (reverses the fee credit and writes an audit entry).

Manual receipts go through `public.record_manual_fee_payment()` (`supabase/migrations/20261227120000_fee_ledger_receipts.sql`, updated by `20261228100000_fee_ledger_hardening.sql`), which atomically inserts a `payment_transactions` row, reconciles the chosen `student_fees` row (or the oldest outstanding fee), stores the applied fee id, and writes a `manual_fee_payment` event to `security_audit_log`. `public.void_manual_fee_payment()` reverses manual receipts only (online gateway payments require a gateway refund), marks the payment `failed` with void metadata, and logs `manual_fee_payment_void`. Both enforce active school access, administrator or fee-manage permission, read-only owner tiers, same-school student/fee ownership, and unique receipt numbers. Paystack payments and parent fee views continue to use the existing checkout and webhook flow.

## CSV import (upsert)

**People → Import school records** validates a CSV in two steps: choose a file, then run **Dry run / validate**. The dry run previews every row as **Create** or **Update**, shows counts and corrections needed, and makes no changes. Students match existing records by admission number (or email), parents and teachers by email, classes by class name, and subjects by code or name. Existing rows are updated through `public.admin_csv_update_row()` (`supabase/migrations/20261228103000_csv_import_upsert.sql`); new accounts still use the Campus API user-creation endpoint and produce a downloadable temporary-credentials CSV. Every committed import writes one `csv_import_batch` event (created / updated / failed counts and filename) to `security_audit_log` via `public.record_csv_import_batch()`. Both RPCs require active school access and full administrator or people-management permission, and block read-only owner tiers.

## Audit log

**Audit log** (SaaS Owner and full school Administrator) is a read-only, tenant-scoped feed of `public.security_audit_log`. `public.audit_log_feed()` (`supabase/migrations/20261227150000_audit_log_view.sql`, extended by `20261228110000_audit_log_depth.sql`) supports actor and action dropdowns (`audit_log_filter_options()`), full-text search over action, actor/target names, event IDs, and detail JSON, date and school filters, and pagination. `public.record_audit_log_export()` records a `audit_log_export` event when the filtered view is exported to CSV.

Database triggers append events for high-value writes that previously went unlogged: term publish/unpublish and close/reopen (`term_results_publish`, `term_results_unpublish`, `term_close`, `term_reopen`), score upload status changes (`result_upload_status`), fee structure create/update/delete, bulk fee billing (one `fee_billing` event per insert statement), class and subject create/update/delete, and class-teacher assignment/unassignment. Automated/service-role writes have no end-user actor and are skipped. Client roles have no direct table grants; only `SECURITY DEFINER` routines append to the log.

## Operational reports

**Reports** (Administrator nav) builds reports from saved school records: class broadsheet, attendance register, attendance summary, **attendance below X%**, fee defaulters, **arrears by class / term**, **collection by day / method / cashier**, student profile and results, and class list. Dated reports accept optional **From / To** date filters. Each report can be previewed, downloaded as CSV, downloaded as a branded multi-page PDF (`src/pdf/operationalReportPdf.js` using `PdfBuilder` and the school's logo/colour), or sent to the browser's print dialog (`printReportPdf`).

The same page includes **Bulk parent messages** (full Administrator). Admins can preview recipients and send arrears reminders or absence alerts (date range) as in-app notifications and SMS via the Campus API (`POST /api/parent-messages/bulk`, dry-run preview then confirmed send). Parent emails are included in the preview CSV for mail merge; no email gateway is connected. Each send is recorded as `bulk_parent_message` in `security_audit_log` (`supabase/migrations/20261228120000_bulk_parent_message_audit.sql`).

## Attendance

- **Daily attendance** is recorded by class staff in the Attendance screens and is used in school activity and attendance reporting.
- **Subject / period attendance** is recorded by teachers from *Teaching timetable → Subject attendance*. Teachers mark each student as Present, Absent, Late, Excused, or Exempted for the scheduled period. Marking requires a signed-in school account, a published timetable/time slots for the current term, and a teacher assigned to the period (including approved cover swaps). Present/Late marks require a same-day gate arrival (gate-first attendance).
- **Gate and pickup**: when a day student is checked out at the gate, the pickup notification includes the student's leave time and attendance summary for that day (`Attended X out of Y classes today`, based on scheduled periods for the class; present and late count as attended).

## Notifications

The product requirements include teacher reminders before class ends and parent drop-off and pick-up notifications. Phone notifications depend on the push service, scheduler, Campus API, and the deployment's push configuration being set up and available. Confirm each integration in the target environment before relying on notifications.

## Capacity planning

The app has not been verified for 700 concurrent users. A production build confirms that assets compile, but it does not measure how the frontend, API, or database behave under load. Use a staging deployment with representative school activity, increase simulated concurrency in steps, and monitor response times, errors, Supabase resource use, and database connections. See [`docs/production-capacity.md`](docs/production-capacity.md) for the review checklist.

## Troubleshooting

- **PowerShell blocks `npm`**: use `npm.cmd` as shown in the commands above.
- **`ENOENT` for `package.json`**: change to this repository folder before running npm commands. `package.json` is in the project root.
- **Port 8000 is busy**: stop the process already using it or choose another port.
- **The page has no styling**: use the Vite dev command above, open the matching localhost port, and hard-reload the page. Check the browser Network panel for a failed `.css` request if the issue continues.
- **Supabase-backed screens do not load**: check that the local environment values match the Supabase project configured for the app, then restart Vite.

## Project files

- `src/` contains the app source code.
- `public/` contains static public assets.
- `dist/` contains generated production assets after a build.
- `wrangler.toml` contains Cloudflare Pages configuration.
- `docs/production-capacity.md` covers the hosting and capacity review steps.
