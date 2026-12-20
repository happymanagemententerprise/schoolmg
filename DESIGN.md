---
name: Happy Campus / Happy Management
description: A pinned school noticeboard for the public product index and sign-in homepage, with a quiet paper-and-pin visual system.
colors:
  board: "#ede8dc"
  board-dot: "#c9c2b4"
  slip: "#f7f5ef"
  slip-line: "#d5cfc2"
  slip-ink: "#2c3338"
  slip-muted: "#77766e"
  slip-muted-strong: "#67665f"
  input-line: "#b9b5aa"
  pin: "#b5563e"
  pin-ink: "#96422f"
  pin-hover: "#3b444c"
  action-text: "#ffffff"
typography:
  display:
    fontFamily: "'IBM Plex Sans', sans-serif"
    fontSize: "clamp(2.5rem, 4vw, 3.5rem)"
    fontWeight: 700
    lineHeight: 1.03
    letterSpacing: "-0.045em"
  quote:
    fontFamily: "'IBM Plex Sans', sans-serif"
    fontSize: "clamp(1.3125rem, 2vw, 1.5625rem)"
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  body:
    fontFamily: "'DM Sans', sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "'DM Sans', sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 700
    lineHeight: 1.45
    letterSpacing: "0.08em"
rounded:
  none: "0"
  pin: "50%"
spacing:
  xs: "8px"
  sm: "12px"
  md: "24px"
  lg: "40px"
  xl: "72px"
components:
  button-primary:
    backgroundColor: "{colors.slip-ink}"
    textColor: "{colors.action-text}"
    typography: "700 0.875rem/1.2 'DM Sans', sans-serif"
    rounded: "{rounded.none}"
    height: "48px"
    padding: "0 28px"
  button-primary-hover:
    backgroundColor: "{colors.pin-hover}"
    textColor: "{colors.action-text}"
    typography: "700 0.875rem/1.2 'DM Sans', sans-serif"
    rounded: "{rounded.none}"
    height: "48px"
    padding: "0 28px"
  paper-slip:
    backgroundColor: "{colors.slip}"
    textColor: "{colors.slip-ink}"
    rounded: "{rounded.none}"
    padding: "26px 30px 24px"
  quote-slip:
    backgroundColor: "{colors.slip}"
    textColor: "{colors.slip-ink}"
    rounded: "{rounded.none}"
    padding: "26px 28px 24px"
  input-rule:
    backgroundColor: "transparent"
    textColor: "{colors.slip-ink}"
    rounded: "{rounded.none}"
    height: "42px"
    padding: "0 2px"
  demo-chip:
    backgroundColor: "{colors.slip}"
    textColor: "{colors.slip-ink}"
    typography: "600 0.6875rem/1.2 'DM Sans', sans-serif"
    rounded: "{rounded.none}"
    padding: "9px 10px"
  button-eye:
    backgroundColor: "{colors.slip}"
    textColor: "{colors.slip-muted}"
    typography: "400 0.875rem/1 'DM Sans', sans-serif"
    rounded: "{rounded.none}"
    height: "40px"
    width: "40px"
---

# Design System: Happy Campus / Happy Management

## Overview

**Creative North Star: "The Noticeboard Desk"**

The public surface is a quiet school noticeboard: a cork-coloured field with a faint pin-hole grid, warm paper slips, graphite ink, and one red drawing pin holding each sheet. It is institutional without being cold, and educational without becoming a worksheet. The page speaks through alignment, ruled edges and the sparse red pin rather than through gradients, stock illustration or statistic-as-proof panels.

Two public screens share the world. The product index is the corridor: a masthead, then a sequence of pinned sheets — statement, module index, office facts, a report card, a timetable, the parent view, and a closing sheet — each at its own width on a 12-column board. The sign-in homepage is the desk at the end of the corridor: one form sheet with role chips and quotation slips.

This refresh records the built public world. The authenticated, role-scoped workspace retains its practical data-workspace interface until that surface is separately refreshed; a future screen should not mix the noticeboard's paper slips into dashboards, tables and registers.

**Key Characteristics:**
- Board field and pin-hole grid carry the page ground.
- Paper slips are square, bordered and aligned to one grid.
- One red pin marks each sheet; graphite ink does the reading work.
- IBM Plex Sans carries the brand, heading and quotations; DM Sans carries fields, labels and chips.
- Quotes live on the side at desktop widths and disappear below 860px.
- The product index is a corridor of sheets at uneven widths, never an equal icon-card grid.

## Colors

The palette is deliberately small: a warm board, pale paper slips, graphite ink, and a single vermilion pin.

### Primary
- **Board Field** (#ede8dc): The full-page noticeboard ground. It is a material, not a picture of a board.
- **Pin Vermilion** (#b5563e): The only warm signal, used for drawing pins, the forgot-password link, focus rings and error text.

### Secondary
- **Slip Hover Ink** (#3b444c): The primary button's hover fill, one step lighter than the graphite rest state.
- **Pin Ink** (#96422f): The deeper pin tone for pin-coloured text on paper — link and quiet-button hovers in the product index. It holds 4.5:1 where the drawing-pin vermilion does not.

### Neutral
- **Slip Paper** (#f7f5ef): Sign-in, quotation and index sheets.
- **Slip Ink** (#2c3338): Headings, body copy and filled-action text ground.
- **Slip Muted** (#77766e): Supporting copy, labels and attributions on the sign-in sheet.
- **Slip Muted Strong** (#67665f): The product index's small labels, captions and table headers, one step darker so 11px text on paper holds AA.
- **Slip Rule** (#d5cfc2): Sheet borders, ruled lists and table rules.
- **Input Rule** (#b9b5aa): Underline beneath form fields.
- **Board Dot** (#c9c2b4): Faint pin-hole grid on the board ground.
- **Action Text** (#ffffff): Text on the graphite primary button.

### Named Rules

**The One Pin Rule.** One red pin per sheet. Never scatter the accent through body copy, borders or decoration.

**The Paper Over Panel Rule.** Hierarchy comes from sheets pinned on a continuous ground, not from nested cards or floating containers.

## Typography

**Display Font:** IBM Plex Sans (with sans-serif fallback)<br>
**Body Font:** DM Sans (with sans-serif fallback)<br>
**Label/Mono Font:** None. Labels use DM Sans with uppercase tracking; data elsewhere in the app uses tabular numerals.

**Character:** IBM Plex Sans is grounded and slightly compressed, giving the brand and quotations a considered school-register voice. DM Sans keeps controls and support copy open, practical and quiet.

### Hierarchy

- **Display** (700, clamp(40px, 4vw, 56px), 1.03, -0.045em): “Welcome back.” and equivalent page statements only; maximum 12ch.
- **Index Statement** (700, clamp(44px, 5.2vw, 68px), 1.01, -0.05em): The product index's “One record. Every role.” only; maximum 11ch.
- **Sheet Heading** (700, clamp(24px, 2.6vw, 34px), 1.08, -0.035em): Module sheet titles, maximum 20ch.
- **Quote** (500, clamp(21px, 2vw, 25px), 1.3, -0.02em): Three side-panel quotations, maximum 24ch.
- **Body** (400, 16px, 1.5): Subcopy and demo disclosure, maximum 44–52ch.
- **Data** (400–600, 12–14px, tabular numerals): Ruled tables on index sheets; their column headers stay 11px uppercase.
- **Label** (700, 11px, 0.08em, uppercase): Form labels, section labels, role labels, captions and quotation attributions.

### Named Rules

**The Ruled Voice Rule.** IBM Plex Sans belongs on the brand, page statement and quotations. DM Sans carries every control, chip and helper line.

## Layout

The desktop sign-in is a two-column grid: a 720px maximum left column and a flexible right column, separated by a 32–72px gap inside 24–72px page padding. The left column holds the brand, statement, sign-in sheet and demo roles; the right column starts 104px lower and holds three aligned quote slips. Below 1100px the columns tighten and the quote column gives ground; below 860px the quotes are hidden and the left column becomes the whole page with 40px 24px padding. Vertical rhythm uses 8px label gaps, 12px control gaps, 24px field gaps, 40px quote gaps and 72px page padding at desktop.

The product index uses a 1180px board inside 20–72px page padding and a 12-column grid with 16–32px gutters. Its compact opening pairs the 7-column statement and actions with a 5-column, two-column module index. Detailed office, report, timetable, family, and closing sheets follow as native disclosures so the real examples remain available without making visitors scroll through every example first. The disclosure summaries use a ruled paper surface and keyboard-visible focus. Below 900px the opening stacks into one column; the index remains a two-column list until the narrow phone layout.

## Elevation & Depth

Depth is physical but restrained: each paper sheet has a soft, downward shadow with a real offset. There are no hard offset shadows, glows or layered card stacks.

### Shadow Vocabulary

- **Pinned Sign-In Sheet** (`0 10px 26px rgba(44, 51, 56, .09)`): The main form sheet.
- **Pinned Quote** (`0 8px 20px rgba(44, 51, 56, .07)`): Side quotation sheets.

### Named Rules

**The Soft Pin Rule.** Shadows carry a downward offset and soft blur; a sheet may lift slightly, but never becomes a floating card system.

## Shapes

Corners are square. Sheets use 1px borders and 26–30px internal padding. The only circle is the drawing pin, 9–11px depending on sheet size. Form fields are ruled lines rather than boxes; buttons and chips are square. No gradients, glass, clip paths or one-sided accent bars.

## Components

### Buttons
- **Shape:** Square corners, 48px minimum height, 0 28px padding.
- **Primary:** Graphite fill with white text; hover shifts to #3b444c.
- **Focus:** 2px pin outline with 3px offset.
- **Disabled:** Reduced opacity with a not-allowed cursor.

### Inputs / Fields
- **Style:** Transparent on the slip, 42px high, 1px bottom rule in #b9b5aa.
- **Focus:** Bottom rule changes to pin vermilion; no glow.
- **Password Eye:** Authored SVG, 18px stroke icon in slip-muted, with a dynamic accessible label.

### Paper Slips
- **Corner Style:** 0px.
- **Background:** Slip paper with a 1px slip-rule border and soft pin shadow.
- **Internal Padding:** 26px 30px 24px for the form, 26px 28px 24px for quotes.
- **Pin:** One vermilion circle at the upper-left edge.

### Demo Chips
- **Style:** Slip-paper background, 1px slip-rule border, square corners, 9px 10px padding.
- **Hover:** Border and text shift to pin vermilion.
- **Behavior:** Browser-local role entry; no implication that records are saved to the school database.

### Product Index Sheets
- **Corridor Sheet:** The same paper slip kit on the index board — 1px slip rule, one 9–11px pin at the upper-left, upward lift of 2px on hover. Width, not decoration, varies the rhythm.
- **Compact index:** Keep the statement, sign-in/demo actions, demo disclosure, and workspace module list at the top. Detailed examples stay in native disclosure rows until requested.
- **Masthead:** H mark, “Happy Campus”, “by Happy Management” and a quiet Sign in link on the open board; it is not a card.
- **Module Index:** A ruled list of real module names with an uppercase DM Sans role label per line. No icons, no equal card grid, no counts.
- **Fact List:** Ruled `dt`/`dd` rows, 11px uppercase term and 14px text. One sheet per audience; the margin note beside it stays unboxed on the board.
- **Ruled Report and Timetable:** Real column headers with the maximum mark beside each (`Class /20`, `Mid-term /20`, `Exam /60`), ruled rows, tabular numerals and no zebra fill. Below 760px the sheet tightens and the table scrolls, keeping the period or subject column sticky, with one plain sentence saying it scrolls sideways. Below 480px report rows stack: subject, grade, then inline labelled marks.
- **Actions:** The graphite fill and quiet outline buttons of the sign-in sheet, 48px high, square. The statement sheet and the closing sheet both carry Sign in first and View demo second.

### Product Index Rules
- **Proof is the record.** Show the real modules, roles, subjects, report columns and timetable structure; never invent a statistic, testimonial, school name or market claim.
- **Sign in and demo stay in the opening view**, and the sheet always says demo roles are browser-local.
- **The corridor is uneven by design.** Alternate sheet widths and leave board visible; do not equalise sheets into a feature grid.

### Quotation Figures
- **Style:** Paper slip with a pin, IBM Plex Sans quotation and uppercase DM Sans attribution.
- **Responsive:** Hidden below 860px; never stacked onto the phone sign-in page.

## Do's and Don'ts

### Do:
- **Do** keep the board continuous and align every sheet to the same grid.
- **Do** reserve the pin vermilion for pins, focus, the forgot-password link and errors.
- **Do** hide the quotation column below 860px and keep the sign-in controls reachable on phones.
- **Do** preserve the brand name, logo slot, form IDs and demo behavior used by the app scripts.
- **Do** theme focus, caret, selection and underlines from the palette.
- **Do** show the product index before the form, and let both its actions hand off to the same sign-in sheet.
- **Do** keep the module index and tables reading from the product's real vocabulary — module names, role names, subject names, mark limits.

### Don't:
- **Don't** add grading statistics, week counts, testimonials, market claims or decorative metrics.
- **Don't** use emoji or glyph icons where an authored SVG can carry the same action.
- **Don't** use gradients, glass, hard offset shadows, one-sided accent bars or system display faces.
- **Don't** turn paper slips into nested cards or add a second accent color.
- **Don't** place a kicker or eyebrow above the “Welcome back.” heading.
- **Don't** turn the product index into an equal icon-card feature grid, a pricing table or a hero-metric panel.
- **Don't** hide the demo disclosure or imply that demo records are saved.
