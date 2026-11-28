---
version: 1
slug: "login-homepage"
primary_target: "login-homepage"
related_targets: []
---

# Happy Campus sign-in homepage

MODE Persuade

## Purpose and scope

The first screen of the web app: sign in with Supabase Auth or enter local demo mode by choosing a role. Replace the incumbent navy-gradient side panel with a minimalist educational noticeboard world. Remove the 3-part grading and 16-week statistics entirely. Keep every form control, demo button, brand name and working behavior intact.

## Audience, job and proof

School staff, students and parents arriving on a laptop or phone. They need to reach their role-scoped workspace quickly and understand that this is a school product. Proof comes from the product's own language: Happy Campus by Happy Management, role demo chips, the local-demo disclosure, and three attributed educational quotations. No metrics, testimonials or product claims.

## Constraints

- Quotes sit on the side of the page at desktop widths and are hidden below 860px, per the user's answer.
- The parent brand name and the initial letter logo slot must remain; JavaScript replaces the letter with the school initial.
- Keep the existing IDs and form semantics used by auth.js and main.js.
- Demo mode is browser-local only; never imply records are saved or alerts are sent.

## Direction contract

THESIS: A quiet school noticeboard where the sign-in is one pinned sheet and the quotations are pinned beside it; it refuses the gradient hero and the statistic-as-proof template.

OWN-WORLD: A cork-coloured field with a faint pin-hole grid; warm paper slips, graphite ink, one red drawing pin per slip, IBM Plex Sans for the brand and quotations, DM Sans for fields and chips, flat borders and restrained offsets. Pin alignment and ruled slip edges make the world recognisable with all content removed.

STORY: The visitor sees a calm school surface, recognises the product, signs in or picks a demo role, and reads a short educational reminder while deciding.

FIRST VIEWPORT: At 1440×900 the board fills the screen; upper left carries the H mark, Happy Campus and by Happy Management; below sit “Welcome back.”, one short subcopy line, the sign-in sheet with email, password, forgot link and Sign in, then the local demo role chips. The right side holds three aligned quote slips with attributions and no statistics. The primary action is the Sign in button inside the left sheet.

FORM: Noticeboard Slips, the assigned fifth of the grounded directions; seed:2651c0ba97108b0d. Its signature is the aligned pin-and-slip grid.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved decisions

None. Build path is code-led; image generation credentials were unavailable, so no comp was produced.

## Build and finish record

- Build path: code-led. The chosen decision sketch is `.impeccable/mocks/decision/assigned-2.html`; it is a critique reference, not an approved comp.
- Build: `npm run build` succeeded; Vite emitted only the project's existing dynamic-import warnings.
- Captures: `.impeccable/review/desktop.png` at 1440x900 and `.impeccable/review/mobile.png` at 390x844, produced by `first-viewport` with thesis `.login-screen` and action `#login-btn`. Both viewports passed with the action wholly inside the first viewport and clickable. These are review artifacts, not shipping rasters.
- Detector: `impeccable detect --json --no-advisory index.html src/styles.css` reports only seven pre-existing warnings (three dynamic `<img>` slots, one incumbent sidebar stripe, three incumbent workspace font choices). No warning targets the sign-in markup or the new login CSS block.
- Interaction: password reveal/hide, inline forgot-password hint, and a demo role entry were exercised; the browser-local demo key was cleared afterward.
- Finish review: ship. No material fixes.
- Documentation: `DESIGN.md` was refreshed per the user's choice, and `.impeccable/design.json` was regenerated alongside it.
