# Happy Campus

**Happy Campus** is a school management web application by Happy Management. It brings school operations, teaching, learning, family access, and campus safety into one role-based workspace.

## What the app includes

- **School administration:** school setup, people and roles, classes, subjects, timetables, grading, fees, reports, analytics, progression, and session management.
- **Teaching and learning:** class and subject workflows, attendance, assignments, lessons, quizzes, discussions, feedback, and student progress.
- **Student and parent portals:** role-scoped results, attendance, fees, assignments, timetables, and school updates.
- **Campus operations:** gate check-in, pickup alerts, hostels, and related staff registers when enabled for the school.
- **Platform management:** SaaS owners can onboard schools and manage plan features. School administrators can create custom staff accounts and grant available modules with either **view** or **manage** access.
- **Offline-friendly experience:** the app includes a local demo school for exploring the interface. Demo changes stay in the browser and are not written to a school database.

## Technology

- Vite and JavaScript modules for the web app, with React components and Alpine.js.
- Supabase Auth and PostgreSQL for identity and school data; row-level security and school-scoped authorization protect records.
- Supabase Edge Functions for the hosted campus API and scheduled workflows.
- An optional private Express API in `server/` for local or separately hosted API workflows.
- Cloudflare Pages build output in `dist/`.

## Requirements

- Node.js **20 or newer** (the private API declares `node >=20`).
- npm, included with Node.js.
- Docker Desktop and the Supabase CLI if you want a local Supabase database.

## Quick start: web app

From the repository root:

```sh
npm ci
```

Create a local environment file from the example:

```powershell
Copy-Item .env.example .env.local
```

Set the public Supabase values in `.env.local`:

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-publishable-anon-key
```

Start Vite:

```sh
npm run dev
```

Open [http://localhost:8000](http://localhost:8000). Use the configured Supabase project for real school accounts. The bundled demo school can be used to explore the interface without saving changes to a database.

## Optional local campus API

Some administration and campus workflows require the campus API. To run the private Express API locally, install its dependencies and create its environment file:

```sh
npm --prefix server install
Copy-Item server/.env.example server/.env
```

Set the required Supabase URL and **server-only** service-role key in `server/.env`. Configure `FRONTEND_ORIGINS` to include `http://localhost:8000`. Do not expose or commit the service-role key.

Set this in the web app's `.env.local` when using the local Express API:

```dotenv
VITE_CAMPUS_API_URL=http://localhost:8788
```

Run the API in a second terminal:

```sh
npm --prefix server run dev
```

It listens on port `8788` by default. For hosted deployments, `VITE_CAMPUS_API_URL` should point to the configured Supabase `campus-api` Edge Function or the API deployment selected for that environment.

Push notifications, SMS, and scheduled jobs need their respective server-side provider settings. See `server/.env.example` and the Supabase function configuration; leave optional integrations unset during basic development.

## Local Supabase database

The Supabase CLI is included in the root development dependencies. With Docker Desktop running:

```sh
npx supabase start
npx supabase status
npx supabase db reset
```

`db reset` rebuilds the **local** database, applies migrations from `supabase/migrations/` in filename order, and loads `supabase/seed.sql`. It deletes local database data. Never run it against a hosted project.

For an existing hosted database, review its migration history and schema first. Do not blindly replay all migrations or apply the demo seed to a hosted school. Use a staging environment and a reviewed migration plan before any hosted schema change.

## Available commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the web app on port `8000`. |
| `npm run dev:staging` | Start Vite with the staging mode. |
| `npm run build` | Build the production web app into `dist/`. |
| `npm run build:staging` | Build using the staging mode. |
| `npm run preview` | Preview the latest production build locally. |
| `npm --prefix server run dev` | Start the private API with Node watch mode. |
| `npm --prefix server start` | Start the private API. |
| `npx supabase test db` | Run database tests against the local Supabase stack. |
| `npx playwright test` | Run browser tests; start the web app and required test services first. |

There is no root `npm test` script. Browser tests use Chromium and the local app at `http://localhost:8000`; use test accounts and disposable data. Some UI flows can write data, so do not run them against a production school.

## Project structure

```text
index.html                         Web app shell
src/                               App entry, authentication, routing, views and React components
src/styles.css                     Shared application styles
data.js                             Supabase client, data access and academic logic
server/index.js                     Optional private Express API
supabase/functions/                 Supabase Edge Functions
supabase/migrations/                Ordered PostgreSQL schema and policy changes
supabase/seed.sql                   Local demo database seed
supabase/tests/                     Database policy and behavior tests
public/                              Static assets, manifest and service worker resources
vite.config.js                      Vite development and build configuration
wrangler.toml                       Cloudflare Pages build configuration
```

## Security and configuration

- Only public browser configuration belongs in `VITE_*` variables. Never put a Supabase service-role key, database password, VAPID private key, or provider token in a `VITE_*` variable.
- Keep local secrets in ignored `.env.local` or `server/.env` files. Do not commit populated environment files.
- Use separate Supabase projects and credentials for development, staging, and production.
- Keep database migrations, RLS policies, and API authorization checks aligned when adding or changing a feature.

## School and curriculum model

The curriculum supports junior grades 7–9 and senior grades 10–12. Senior classes can use Science, Commercial, or Arts tracks. Class subjects and reports follow the class level and track.

Scores use continuous assessment and exam components. Promotion and placement are managed through the school’s progression workflow; apply the configured rules and review any administrator override before publishing decisions.

## Contributing

1. Create a branch for your change.
2. Install dependencies with `npm ci`.
3. Use a local or staging Supabase project with disposable data for database or account changes.
4. Update the related tests and documentation when behavior changes.
5. Run the relevant build, database, or browser checks before opening a pull request.
