---
version: 1
slug: "landing-index"
primary_target: "landing-index"
related_targets: ["login-homepage"]
---

# Happy Campus product index (pre-sign-in)

MODE Persuade

## Purpose and scope

The public page served before the sign-in sheet: a product index that explains what Happy Campus contains, shows the real modules, and routes to either the sign-in form or the local demo accounts. The existing sign-in homepage and the authenticated workspace are untouched apart from the hand-off between them.

## Audience, job and proof

School staff, students and parents arriving at the app, plus the occasional school leader evaluating it. They should understand within one screen that this is a school product with role-scoped records, then sign in or open a demo role. Proof is the product itself: the real module names and roles, a real report row with its mid-term breakdown, a real weekly timetable, and the browser-local demo disclosure. No metrics, testimonials, market claims or invented school names.

## Constraints

- Keep every sign-in ID, form control, demo button and auth behavior exactly as it is.
- Demo mode is browser-local only; the page must never imply records are saved or alerts are sent.
- The page is product-branded (Happy Campus by Happy Management); school branding still applies only after sign-in.
- Stay inside the incumbent noticeboard world: board field, square paper slips, one pin per sheet, IBM Plex Sans statements, DM Sans controls, no gradients or second accent.
- Sign-in must remain reachable within the first viewport on desktop and phone.

## Direction contract

THESIS: A school corridor of pinned sheets, where each real module is one sheet on a continuous board and the sign-in is the first sheet's action; it refuses the equal icon-card feature grid and the hero-metric template.

OWN-WORLD: The board field with its faint pin-hole grid, square paper slips with hairline borders and one vermilion pin each, graphite ink, IBM Plex Sans page statements, DM Sans labels and controls, ruled tables, downward soft shadows, and aligned sheet edges that make the world recognisable with all content removed.

STORY: The visitor learns what the school record contains, recognises their own role in the index, and either signs in or opens the demo accounts to walk the workspace.

FIRST VIEWPORT: At 1440×900 the board fills the screen. A masthead sheet sits upper-left with the H mark, “Happy Campus” and “by Happy Management”, the statement “One record. Every role.”, one subcopy line, and the two actions (Sign in, View demo) inside the sheet. To its right, a pinned ruled index lists the real modules with role labels. The next module sheet is visible at the fold edge. Sign in is the primary action.

FORM: Corridor of pinned sheets; surface roll position 1 (lead, index 7); seed:a82899cc4fc79572.

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"

## Open decisions

None.

## Build and finish record

- Build path: code-led, inside the incumbent noticeboard world. No image generation or comp was produced.
- Build: `npm run build` succeeded (exit 0); Vite emitted only the project's existing dynamic-import notices.
- Structure: `#landing-screen` precedes `#login-screen`; the login screen is hidden by default and restored by both landing actions, by password recovery, by invite links and by session restore. `login()` and `logout()` hide the index. The sign-in markup, IDs, form semantics and demo wiring are unchanged; the only addition is `#login-back`, “About Happy Campus”.
- Interaction: both Sign in actions reveal the sign-in sheet and focus the email field; both View demo actions reveal it, scroll the demo section into view and focus the first demo chip; About Happy Campus returns to the index and focuses its Sign in action; a demo chip still enters the workspace and hides both public screens. A focus-visible ring is present on every control, and there is a skip link to the index.
- Captures: `.impeccable/review/landing/desktop.png` at 1440×900 and `.impeccable/review/landing/mobile.png` at 390×844, produced by `first-viewport` with thesis `#landing-statement` and action `.landing-hero [data-landing-signin]`. Both viewports passed: thesis wholly visible, action wholly inside the viewport and answering a click, and every figure in the first viewport carrying its sample mark. These are review artifacts, not shipping rasters.
- Structure review: measured at 1440, 1180, 1024, 900, 820, 768, 700, 560, 480, 390 and 360 px. No page-level horizontal overflow, no sheet overlap, no clipped text and no interactive element outside the board. Below 900px the corridor becomes one column; the report table fits from 481px up and stacks into subject / grade / labelled marks below that; the timetable scrolls with a sticky period column and one plain sentence saying it scrolls, below 760px.
- Contrast: every text node on the index was measured against its actual paper background; no AA failure. Small labels use `#67665f`, and pin-coloured hover text uses `#96422f`, both recorded in DESIGN.md.
- Detector: `impeccable detect --json --changed` reports no warning in the index markup or its CSS block. Remaining findings belong to the incumbent sign-in line (one 11px demo note) and the authenticated workspace (dynamic `<img>` slots, sidebar stripe, kicker headings).
- Documentation: DESIGN.md now records the corridor, the index sheet components, the data type role and the two index ink tokens.
- Finish review: ship. No material fix outstanding. The review in this session was structural and measured rather than eyeballed: the screenshots were captured for the record, but the reviewing model could not display raster images, so the pass relied on geometry, contrast measurement, the detector and exercised interactions. Show the captures to confirm the intended look before treating the surface as signed off by eye.
- QA re-check (collapsible corridor): the five module sheets now live in `<details class="landing-section">` with numbered summary bars, each pinned once, separated by a 16px board gap. Re-measured at 1440, 1024, 760, 480, 390 and 360 px in both collapsed and all-open states: 0 page overflow, no clipped slips, single-line titles from 390 px up, responsive report stacking and timetable horizontal scroll intact, zero console errors. Summary toggle, Sign in, About Happy Campus back to index, and View demo all exercised. `impeccable detect --json --changed` reports no landing-scope warnings. New captures: `.impeccable/review/landing/qa-{1440x900,390x844}-{collapsed,open}.png` (review artifacts, gitignored).
