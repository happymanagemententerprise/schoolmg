---
name: Happy Campus / Happy Management
description: One connected school record, expressed through role-scoped web tools and print-ready brochures.
colors:
  navy: "#252b38"
  navy-deep: "#1c212b"
  ink: "#20242b"
  muted: "#5f6b73"
  line: "#e2e1db"
  paper: "#f7f7f4"
  white: "#ffffff"
  coral: "#ee715e"
  coral-deep: "#b84a38"
  coral-text: "#a9483b"
  coral-soft: "#fff0ed"
  green: "#48a879"
  green-soft: "#e9f7f0"
  brass: "#c5a35c"
  brass-bright: "#d9b968"
  brass-dark: "#7a5d1f"
  brass-soft: "#fbf4e6"
  academy: "#254c46"
  academy-soft: "#eaf2ef"
typography:
  display:
    fontFamily: "'IBM Plex Sans', system-ui, sans-serif"
    fontSize: "clamp(2.5rem, 5.4vw, 5.1rem)"
    fontWeight: 700
    lineHeight: 1.03
    letterSpacing: "-0.038em"
  headline:
    fontFamily: "'IBM Plex Sans', system-ui, sans-serif"
    fontSize: "clamp(1.9rem, 3.5vw, 3.15rem)"
    fontWeight: 700
    lineHeight: 1.08
    letterSpacing: "-0.032em"
  title:
    fontFamily: "'IBM Plex Sans', system-ui, sans-serif"
    fontSize: "1.18rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.015em"
  body:
    fontFamily: "'DM Sans', system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "'DM Sans', system-ui, sans-serif"
    fontSize: "0.78rem"
    fontWeight: 600
    letterSpacing: "0.01em"
rounded:
  sm: "8px"
  md: "10px"
  lg: "12px"
  pill: "999px"
spacing:
  xs: "6px"
  sm: "10px"
  md: "18px"
  lg: "32px"
  xl: "56px"
components:
  button-primary:
    backgroundColor: "{colors.coral-deep}"
    textColor: "{colors.white}"
    typography: "700 0.88rem/1.2 'DM Sans', sans-serif"
    rounded: "{rounded.sm}"
    padding: "10px 20px"
  button-primary-hover:
    backgroundColor: "#a94132"
    textColor: "{colors.white}"
    typography: "700 0.88rem/1.2 'DM Sans', sans-serif"
    rounded: "{rounded.sm}"
    padding: "10px 20px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.paper}"
    typography: "700 0.88rem/1.2 'DM Sans', sans-serif"
    rounded: "{rounded.sm}"
    padding: "10px 20px"
  print-action:
    backgroundColor: "{colors.brass-bright}"
    textColor: "{colors.navy}"
    typography: "700 0.78rem/1.2 'DM Sans', sans-serif"
    rounded: "{rounded.pill}"
    padding: "7px 16px"
  paper-panel:
    backgroundColor: "{colors.white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "clamp(22px, 3vw, 36px)"
  state-built:
    backgroundColor: "{colors.green-soft}"
    textColor: "#2e7d52"
    typography: "700 0.78rem/1.2 'DM Sans', sans-serif"
    rounded: "{rounded.pill}"
    padding: "4px 12px"
  state-review:
    backgroundColor: "{colors.brass-soft}"
    textColor: "{colors.brass-dark}"
    typography: "700 0.78rem/1.2 'DM Sans', sans-serif"
    rounded: "{rounded.pill}"
    padding: "4px 12px"
  state-open:
    backgroundColor: "{colors.coral-soft}"
    textColor: "{colors.coral-text}"
    typography: "700 0.78rem/1.2 'DM Sans', sans-serif"
    rounded: "{rounded.pill}"
    padding: "4px 12px"
---

# Design System: Happy Campus / Happy Management

## Overview

**Creative North Star: "The Connected School Record"**

This is an incumbent visual world, extended rather than replaced. The app and its brochures share a navy-and-paper field, coral action marks, green boundary/state marks, brass focus and note accents, and a strict separation between display type and working type. The feeling is institutional without being cold: precise enough for school administration, warm enough for families, and restrained enough that a role boundary or data state reads immediately.

The brochures are screen-first reading surfaces that keep the same identity. They use drawn diagrams, tabular numerals, ruled containers and generous reading measures instead of stock imagery or startup-metric theatre. Print proof mode previews A4 pages on screen; the print stylesheet removes app chrome and keeps the content readable on paper.

**Key Characteristics:**
- Navy mastheads and dark navigation fields give way to paper-white reading grounds.
- Coral marks actions and rules; darker coral carries text and action fills where contrast matters.
- Green marks protected boundaries and confirmed state; brass marks focus, notes and navigation emphasis.
- IBM Plex Sans carries headings; DM Sans carries body, labels and data.
- Drawn diagrams and tabular numerals do the explanatory work; no stock photography.

## Colors

The palette is a small, functional set: deep navy for authority, paper for reading, coral for action, green for protected state, and brass for attention without alarm.

### Primary
- **Navy Field** (#252b38): Mastheads, toolbars, dark role rails and closing bands. It is the system's authority color, not a default text color.
- **Deep Navy** (#1c212b): Reserved for the darkest layering beneath the navy field.
- **Coral Action** (#ee715e): Rules, dots and structural accents on dark or light surfaces; never used as body text on white.
- **Action Coral Deep** (#b84a38): Filled primary buttons and selected toggles where white text must reach AA contrast.
- **Coral Ink** (#a9483b): Coral text on paper, including hover links and numbered sequence labels.

### Secondary
- **Protected Green** (#48a879): Role boundaries, built-state marks and green-tinted panels.
- **Soft Green** (#e9f7f0): Tinted background for boundary notes and top portal layers.
- **Academy Deep Teal** (#254c46): The app's established primary action color; retained for app UI and owner/admin surfaces.
- **Academy Mist** (#eaf2ef): Soft teal wash used beside the app's deep teal.

### Tertiary
- **Brass** (#c5a35c): Focus rings, scrollbar accent, brand separators and note marks.
- **Bright Brass** (#d9b968): Numbers and labels on dark navy where brass needs extra lift.
- **Brass Dark** (#7a5d1f): Text inside brass-tinted state chips.
- **Brass Cream** (#fbf4e6): Review-state background.

### Neutral
- **Paper** (#f7f7f4): Default page ground.
- **White** (#ffffff): Cards, panels and print ground.
- **Ink** (#20242b): Primary body and heading text on paper.
- **Muted Slate** (#5f6b73): Secondary copy; on colored surfaces, tint from the surface hue instead of defaulting to gray.
- **Hairline** (#e2e1db): Borders, dividers and table rules.

### Named Rules

**The One Coral Rule.** Coral is a signal, not a wash. One rule, one action fill or one state mark per view; body copy never uses the bright coral on paper.

**The Green Boundary Rule.** Green means a role boundary is intact or a state is built. Do not use it for general success decoration.

**The Brass Attention Rule.** Brass marks focus, notes and navigation emphasis. It never replaces ink for sustained reading.

## Typography

**Display Font:** IBM Plex Sans (with system-ui, sans-serif fallback)  
**Body Font:** DM Sans (with system-ui, sans-serif fallback)  
**Label/Mono Font:** None. Code and data use DM Sans with tabular numerals; monospace is reserved for actual code paths in content.

**Character:** IBM Plex Sans gives headings a grounded, institutional voice with firm terminals and controlled compression. DM Sans keeps body copy, labels and data open and neutral. The pairing is deliberately quiet so color and rules can carry meaning.

### Hierarchy

- **Display** (700, clamp(2.5rem, 5.4vw, 5.1rem), 1.03, -0.038em): Masthead statements only; balanced, maximum 17ch.
- **Headline** (700, clamp(1.9rem, 3.5vw, 3.15rem), 1.08, -0.032em): Section openings with a 52×4px coral rule beneath; maximum 22ch.
- **Title** (600–700, 1.18–1.75rem, 1.08–1.25, -0.015em to -0.02em): Card, role and diagram labels.
- **Body** (400, 1rem, 1.6): Reading copy, maximum 52–62ch with `text-wrap: pretty`; 15px on small screens.
- **Label** (600–700, 0.72–0.82rem, 0.01–0.09em tracking): Buttons, eyebrows only when they are true brand lines, table headers and sequence numbers; tabular numerals for data.

### Named Rules

**The Quiet Display Rule.** IBM Plex Sans belongs on headings and brand lines only. DM Sans carries everything else, including controls and tables.

**The Measured Copy Rule.** Long copy stops at 52–62ch on screen and never relies on a straggler to create rhythm.

## Layout

Content sits in a 1180px masthead/diagram frame and a 1120px section frame, with 20–88px responsive side gutters. Mastheads use a 1.3fr / 0.7fr two-column grid that collapses to one column at 900px; the action card moves into the reading flow on smaller screens and becomes a compact inline CTA at 640px. Sections use 64–112px vertical padding and a single ruled section opening.

Diagrams are drawn as CSS grids: six role lanes around a central record spine, an operator band positioned behind/below the desks, and the platform stack with the operator feeding the portal and API layers from the left. At 640px these diagrams become single-column sequences. Print proof mode renders major blocks as 210mm sheets on a gray ground; print removes that frame, hides controls, and lets each major block break after its own A4 page.

## Elevation & Depth

Depth is restrained and structural. The app uses a low, soft shadow for cards and drawers; brochures use the same language only on paper panels and print-proof sheets. Most hierarchy comes from background value, rules and spacing rather than lift.

### Shadow Vocabulary

- **Ambient Card** (`0 14px 35px rgba(37, 43, 56, .09)`): Paper panels and elevated cards at rest.
- **Print-Proof Sheet** (`0 14px 35px rgba(37, 43, 56, .13)`): Screen-only preview of an A4 sheet.
- **Header Lift** (`0 8px 24px rgba(23, 38, 34, .055)`): Light app-chrome elevation; never used on brochure sections.

### Named Rules

**The Flat Reading Rule.** Reading surfaces are flat. Shadows are allowed only where a panel is genuinely separated from its ground.

## Shapes

Corners are small and practical: 8px for buttons and controls, 10px for notes and layered stack rows, 12px for cards and paper panels, and a pill radius for state chips and the view toggle. Rules are thin (1px) or structural (2–5px), never decorative gradients. Borders use the hairline color on paper and translucent white on navy. No hard offset shadows, no gradient text, and no one-sided accent bars.

## Components

### Buttons
- **Shape:** 8px radius, 44px minimum height, 10px 20px padding.
- **Primary:** Coral-deep fill with white text; hover darkens to #a94132.
- **Ghost:** Transparent with a translucent white border on navy; hover adds a faint white wash.
- **Focus:** 3px brass outline with 3px offset.

### Print Action
- **Shape:** Pill radius, 7px 16px padding, 0.78rem bold label.
- **Color:** Bright brass fill with navy text; darkens on hover.
- **Behavior:** Calls the browser print dialog; hidden in the printed output.

### View Toggle
- **Shape:** Pill group with 3px inner padding and pill buttons.
- **Selected state:** Coral-deep fill with white text; unselected labels are soft white on navy.
- **Behavior:** Per page load only; no persisted preference.

### Paper Panels
- **Corner Style:** 12px radius.
- **Background:** White with a hairline border and ambient card shadow.
- **Internal Padding:** clamp(22px, 3vw, 36px).
- **Print:** Shadow and border removed; content kept intact.

### State Chips
- **Style:** Pill radius, 4px 12px padding, 0.78rem bold label.
- **Built:** Soft green with deep green text.
- **Review:** Brass cream with brass-dark text.
- **Open:** Coral soft with coral ink text.

### Role Buttons
- **Style:** Full-width rows in the dark role rail, translucent white separators, brass-bright index numbers.
- **Selected state:** Green-tinted background with a 1px inset green outline; brass-bright index numbers.
- **Behavior:** Updates one shared record panel; keyboard focus uses the global brass ring.

### Drawn Diagrams
- **Style:** CSS grid and 1px rules, never stock imagery or icon tiles.
- **Numerals:** Tabular, coral-ink or brass-bright depending on ground.
- **Motion:** One authored line-draw/lift moment on first load; reduced-motion users receive the settled state.

### Navigation Shelf
- **Style:** Ruled list of three reading paths with large IBM Plex Sans titles and a brass arrow.
- **Hover:** White-to-green-soft wash; link text shifts to coral ink.
- **Print:** Kept as a simple list with controls hidden.

## Do's and Don'ts

### Do:
- **Do** keep the six school desks separate from the SaaS operator; the operator is the back end, not a seventh school desk.
- **Do** use the app's own language and label illustrative values as local demo data.
- **Do** keep body copy between 52 and 62ch with `text-wrap: pretty`.
- **Do** use AA-safe colors for text and actions: coral ink on paper, coral-deep for filled actions, brass-bright on navy.
- **Do** preserve the A4 print path: hide controls, flatten surfaces, avoid breaking rows and diagrams, and end major blocks with a page break.
- **Do** theme focus, selection, scrollbars, underlines and tabular numerals from the palette.

### Don't:
- **Don't** invent customer metrics, testimonials, pricing, market comparisons, deployment claims or production readiness.
- **Don't** use stock photography, icon tiles, gradient text, hard offset shadows, one-sided accent bars or system display faces.
- **Don't** put bright coral text on paper or use green for unrelated decoration.
- **Don't** let print mode inherit screen chrome, full-bleed color blocks or broken diagram rows.
- **Don't** persist the Web/Print-proof choice across page loads; it is a reviewing mode, not a user preference.
