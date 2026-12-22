# Production capacity preparation

This checklist prepares Happy Campus for an expected peak of 700 concurrent users. A production build and a review of Supabase capacity are useful preparation. They do not demonstrate that the application can sustain 700 users. Confirm that with a controlled load test before relying on that peak.

## Cloudflare Pages build

Use these project settings in Cloudflare Pages:

- Build command: `npm run build`
- Build output directory: `dist`
- Set the production environment variables used by the app, including `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. Add `VITE_CAMPUS_API_URL` if the Campus API is enabled.
- Set the Node.js version to the version supported by the project and its dependencies. Keep the local and Cloudflare build versions consistent.

Review the deployment build log for the Vite production build completing successfully. The `VITE_` values are bundled into browser code, so only use values intended for client-side use.

## Supabase capacity review

In the Supabase project dashboard, open Reports and review Database and API activity during a representative busy period. Look at CPU, memory, disk I/O, database connections, query latency, API latency, and errors. Use Query Performance to find slow or frequently repeated queries.

Record a baseline, then compare the same metrics after representative usage grows. If CPU, memory, connections, or latency stay near their limits, review the project compute size and connection pooling with the measured workload before increasing capacity. Compute needs depend on the app’s actual queries and traffic pattern.

## Before accepting 700 concurrent users

Run a controlled load test against a staging deployment with representative student, parent, and staff actions. Increase traffic in steps and record successful requests, p95 response time, error rate, database resource use, and connection use. Include login, dashboard loading, attendance, and report activity. Agree on response-time and error targets before the run, then check that the app remains within them at the expected peak.

Useful references:

- [Cloudflare Pages build configuration](https://developers.cloudflare.com/pages/configuration/build-configuration/)
- [Supabase Reports](https://supabase.com/docs/guides/observability/reports)
- [Supabase connection management](https://supabase.com/docs/guides/database/connection-management)
- [Supabase performance guidance](https://supabase.com/docs/guides/platform/performance)
