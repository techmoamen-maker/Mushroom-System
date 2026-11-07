---
name: Mushroom System
description: Arabic-RTL cloud ERP for a white-button mushroom farm — the Greenhouse Ledger
colors:
  greenhouse-leaf: "#2f8a52"
  greenhouse-leaf-deep: "#1f6f40"
  greenhouse-leaf-ink: "#1d3f28"
  brand-soft: "#d6ecdc"
  brand-tint: "#eef7f0"
  seed-green-ink: "#0f2417"
  green-slate-ink: "#3d5a48"
  cool-slate-ink: "#64748b"
  mist-greenhouse: "#f4f9f5"
  paper: "#ffffff"
  leaf-line: "#d6ecdc"
  harvest-gold: "#c9a227"
  harvest-gold-light: "#e6c65a"
  success: "#16a34a"
  success-soft: "#dcfce7"
  warning: "#f59e0b"
  warning-soft: "#fef3c7"
  danger: "#dc2626"
  danger-soft: "#fee2e2"
  info: "#0ea5e9"
  info-soft: "#e0f2fe"
  chamber-idle: "#94a3b8"
  chamber-sanitation: "#38bdf8"
  chamber-incubation: "#a78bfa"
  chamber-casing: "#f59e0b"
  chamber-cropping: "#22c55e"
  chamber-steam-out: "#fb923c"
  chamber-maintenance: "#64748b"
  grade-a: "#16a34a"
  grade-b: "#ca8a04"
  grade-c: "#dc2626"
  chart-1: "#2f8a52"
  chart-2: "#c9a227"
  chart-3: "#0ea5e9"
  chart-4: "#a855f7"
typography:
  display:
    fontFamily: "Cairo, 'Noto Sans Arabic', 'Segoe UI', sans-serif"
    fontSize: "2.25rem"
    fontWeight: 700
    lineHeight: 1.22
  headline:
    fontFamily: "Cairo, 'Noto Sans Arabic', 'Segoe UI', sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.33
  title:
    fontFamily: "Cairo, 'Noto Sans Arabic', 'Segoe UI', sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.4
  body:
    fontFamily: "Cairo, 'Noto Sans Arabic', 'Segoe UI', sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Cairo, 'Noto Sans Arabic', 'Segoe UI', sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.43
  caption:
    fontFamily: "Cairo, 'Noto Sans Arabic', 'Segoe UI', sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.33
rounded:
  card: "0.75rem"
  field: "0.5rem"
  chip: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "{colors.greenhouse-leaf-deep}"
    textColor: "#ffffff"
    rounded: "{rounded.field}"
    padding: "12px 16px"
    height: "44px"
  button-secondary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.greenhouse-leaf-ink}"
    rounded: "{rounded.field}"
    padding: "12px 16px"
    height: "44px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.green-slate-ink}"
    rounded: "{rounded.field}"
    padding: "12px 16px"
    height: "44px"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "#ffffff"
    rounded: "{rounded.field}"
    padding: "12px 16px"
    height: "44px"
  card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.seed-green-ink}"
    rounded: "{rounded.card}"
    padding: "16px"
  chip-neutral:
    backgroundColor: "{colors.brand-tint}"
    textColor: "{colors.green-slate-ink}"
    rounded: "{rounded.chip}"
    padding: "4px 12px"
  statcard-value:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.seed-green-ink}"
    typography: "{typography.headline}"
    rounded: "{rounded.card}"
    padding: "16px"
---

# Design System: Mushroom System

## Overview

**Creative North Star: "The Greenhouse Ledger"**

Mushroom System looks like a farm ledger that earns its keep: a working document written
inside a real greenhouse. Density is functional, files-between-fingers legible; warmth comes
only from the brand greens and the Cairo voice, never from decoration that competes with
numbers. Ink is seed-green, not black; paper is near-white with a green mist behind it, so
screens read as one continuous crop sheet rather than white pages stapled together.

Every visual decision defers to operational truth: money, weights, sensor readings, and
status words are the loudest things on any screen. Color carries orientation, and the
Arabic word always carries the status — hue is corroborating evidence, never the only
carrier. The system is bilingual by structure: Arabic-first with Latin/number runs isolated
(`bdi`) so mixed text renders predictably.

**Key Characteristics:**
- Green-between-whites: misted surface `#f4f9f5` under white cards — never raw gray backgrounds
- Whisper lift: flat cards, 1px borders, faint shadow; motion is CSS-only and brief
- Glove-sized: 44px floor on every interactive element, 56px for key pads and bars
- Status = dot + Arabic word, color alone never used
- One digit voice: Western digits, tabular alignment for money
- RTL-native: logical properties only, physical directions forbidden

## Colors

A working-green palette on a misted paper base: the brand green is the only "voice" color;
semantic and chamber-status hues are a shared chromatic vocabulary used exactly as named.

### Primary
- **Greenhouse Leaf** (#2f8a52): the brand voice — focus rings, links, active nav, chart-1.
  Used sparingly so it signals "the product acting".
- **Greenhouse Leaf Deep** (#1f6f40): primary button fill, pressed states.
- **Greenhouse Leaf Ink** (#1d3f28): screen titles (`text-lg`, weight 600) and secondary
  button text — the readable end of the brand ramp.

### Secondary
- **Harvest Gold** (#c9a227): monetary flourish — positives in charts, grade-B, chart-2.
  Paired with **Harvest Gold Light** (#e6c65a) for fills. Its rarity is the point: gold on a
  screen means money or grade, nothing else.

### Tertiary (status chromatics)
- **Semantic set**: Success (#16a34a)/soft (#dcfce7), Warning (#f59e0b)/soft (#fef3c7),
  Danger (#dc2626)/soft (#fee2e2), Info (#0ea5e9)/soft (#e0f2fe). Chips use the soft tint
  with the strong hue as text.
- **Chamber states** (always a dot + Arabic word): idle #94a3b8, sanitation #38bdf8
  ("sanitation-morning"), incubation #a78bfa, casing #f59e0b, cropping #22c55e,
  steam-out #fb923c, maintenance #64748b. Chip fills are the hue at 20% over paper.
- **Harvest grades**: A #16a34a, B #ca8a04, C #dc2626.
- **Chart palette** (recharts, one library): #2f8a52, #c9a227, #0ea5e9, #a855f7; allowed-band
  fill drawn at 18% alpha, manual-reading markers #f59e0b.

### Neutral
- **Seed-Green Ink** (#0f2417): primary text and the brand ramp's darkest end.
- **Green-Slate Ink** (#3d5a48): secondary text, labels' supporting copy.
- **Cool-Slate Ink** (#64748b): hints, captions, disabled-state text.
- **Mist Greenhouse** (#f4f9f5): page background — soft green, never gray.
- **Paper** (#ffffff): card surfaces, secondary buttons.
- **Leaf Line** (#d6ecdc): 1px card borders and dividers — the page grid reads as one tissue.

### Named Rules
**The Arabic-Word-Is-the-Status Rule.** A status color is always accompanied by its dot and
the Arabic word; hue corroborates, text carries. Chamber chips set the hue only as a 20%
tint and a dot.

**The Gold-Means-Money Rule.** Harvest Gold (#c9a227) appears only on monetary or grade
content. No decorative gold anywhere.

## Typography

**Display/Body Font:** Cairo (self-hosted variable font, weights 200–1000) with
'Noto Sans Arabic', 'Segoe UI', sans-serif fallbacks — one face carries Arabic and Latin.

**Character:** Cairo's rounded, contemporary strokes give the ledger warmth without
sentiment; a single family across all roles keeps mixed Arabic/numeric runs metrically sane.

### Hierarchy
- **Display** (700, 2.25rem/2.75rem): reserved for the Lock screen identity.
- **Headline** (700, 1.5rem/2rem): StatCard values — the money and numbers voice.
- **Title** (600, 1.25rem/1.75rem): section titles; brand-700 readable green.
- **Body** (400, 1rem/1.5rem): general copy; line-height relaxed for Arabic ascenders.
- **Label** (600, 0.875rem/1.25rem): field labels, button text, card titles.
- **Caption** (600, 0.75rem/1rem): chips, hints, timestamps.

### Named Rules
**The One-Digit-Voice Rule.** Western digits (0-9) everywhere, always `tabular-nums` for
money; Arabic-Indic digits are forbidden. Money comes only through `src/lib/money.ts`.

**The Cairo-Only Rule.** No second display face exists. Weight, size, and spacing do the
differentiating.

## Layout

RTL-first. The document is `lang="ar" dir="rtl"`; every layout utility is logical
(`ps-/pe-/ms-/me-/text-start/text-end`) — `ml-/mr-/pl-/pr-/left-/right` are forbidden in
layout (enforced by `src/test/ui/rtl-gate.test.ts`). Icons that imply direction either flip
in RTL (`data-flip='true'` rotates 180°) or never flip.

- **Phone**: 5-slot bottom bar, 56px tall; primary destinations home/chambers/harvest/reports;
  everything else in a "more" sheet, the code-a-farmer-holds entries (scan, AI) heading it.
- **Tablet/desktop** (`md` and up): a right-side sidebar (RTL inline-start = right edge),
  content capped at `--size-content: 1200px`.
- **Rhythm**: 16px card padding, 4/8/16/24 steps, 8px inter-card gaps in grids; floating
  sync pill offset 12px, toast stack offset 56px above the bar.
- Density stays calm over dense: one task per screen, generous breathing room for Arabic
  line shapes and gloved taps.

## Elevation & Depth

Whisper lift. Depth exists to separate the page tissue from task surfaces and to mark
transient layers — it never creates drama.

### Shadow Vocabulary
- **Card** (`--shadow-card`: `0 1px 2px 0 rgb(15 36 23 / 0.08), 0 1px 3px 0 rgb(15 36 23 / 0.06)`):
  every resting Card, paired with a 1px Leaf-Line border. The border does the defining;
  the shadow promises lift.
- **Modal** (`--shadow-modal`: `0 8px 24px 0 rgb(15 36 23 / 0.16)`): sheets, dialogs,
  the "more" sheet on entry (`sheet-in`, 180ms ease-out).

### Named Rules
**The Resting-Surface Rule.** White cards on Mist Greenhouse with a 1px border are the
default height. Shadows deepen only when a layer floats above the page (toasts, dialogs,
sync pill).

## Shapes

Double-radius logic: containers curve 12px (`--radius-card`), controls curve 8px
(`--radius-field`), status pills are fully round (999px, `--radius-chip`). Chips lead with a
2px dot (`.size-2`) before the label. Focus is a 2px Greenhouse Leaf outline, offset 2px,
`focus-visible` only (never on pointer clicks).

## Components

### Buttons
- **Shape:** 8px radius, 44px min height (56px "key" size for lock pads), semibold Cairo.
- **Primary:** Greenhouse-Leaf-Deep fill, white text; hover deepens to brand-700;
  disabled collapses to brand-200 tint.
- **Secondary:** Paper fill, 1px Leaf-Line border, brand-700 text; hover washes to brand-50.
- **Danger:** #dc2626 fill white text; disabled uses danger-soft.
- **Ghost:** transparent, green-slate-ink text; hover washes brand-50.
- **States:** 150ms color transition; loading swaps icon for an 18px spinner
  (`animate-spin-slow`); `IconButton` is exactly 44×44.

### Chips
- **Style:** 999px radius, 12×4 padding, caption weight 600; soft semantic fill + strong text.
- **ChamberChip:** hue-20% fill, 2px dot in the hue, Arabic word as text; `data-chamber-state`
  hooks tests. Idle and maintenance sit on neutral tints with standard ink.

### Cards / Containers
- **Corner Style:** 12px radius.
- **Background:** Paper on Mist Greenhouse.
- **Shadow Strategy:** Card whisper + 1px Leaf-Line border (see Elevation).
- **Internal Padding:** 16px (`p-4`); view is `as='div'/'section'/'li'` polymorphic.

### Inputs / Fields
- **Style:** 8px radius, Paper fill, Leaf-Line border, 44px min height; label is 600-weight
  ink with a red "(مطلوب)" suffix for required.
- **Focus:** 2px Greenhouse-Leaf outline offset 2px (`focus-visible` global rule).
- **Error:** caption 600 in #dc2626, `role='alert'`, below the field; hints in cool-slate.
- **Select:** ≤8 options → native select; >8 → search-filtered listbox (FE-7) so 40-item
  item lists stay usable in gloves.

### Navigation
- **Phone:** 5-slot bottom bar with 20px icons + caption labels; deviations dot on
  chambers. **Desktop:** right-edge sidebar; entries permission-gated per role; active state
  uses brand voice, inactive uses green-slate-ink.

### StatCard (signature)
White Card, 16px padding: label above (`text-sm` 600, green-slate), value below (headline
weight, `tabular-nums`, isolated in `Bdi`), optional hint caption. The value renders from an
already-formatted string — components never do arithmetic. Tone only recolors the value
(neutral ink / success / danger).

### Skeleton
Shimmering brand-100 block (`shimmer` 1.4s, 0.45→0.9 opacity) as placeholder — always
shape-matched to its target, never a spinner for content cards.

## Do's and Don'ts

### Do:
- **Do** use logical utilities only (ps-/pe-/ms-/me-/start/end); test names like
  `rtl-gate.test.ts` keep this enforceable.
- **Do** pair every status color with a dot + Arabic word (`ChamberChip` is the pattern).
- **Do** render money via `formatEgp` from `src/lib/money.ts`, Western digits,
  `tabular-nums`, inside `Bdi` when interpolated.
- **Do** wrap screens in the Card/Chip/Button/Field primitives; full literal class strings
  so Tailwind emits them.
- **Do** respect `prefers-reduced-motion` and keep animations CSS-only (shimmer, spin, sheet,
  toast, shake — no animation library).
- **Do** keep interactive elements ≥44px (`--size-touch`); "key" actions 56px.

### Don't:
- **Don't** use physical direction properties (`ml/mr/pl/pr/left/right`) for layout —
  physical directions break RTL.
- **Don't** show status by color alone.
- **Don't** `parseFloat` money in components or invent arithmetic in views.
- **Don't** introduce Arabic-Indic digits or a second typeface.
- **Don't** use raw grays (#xxx gray backgrounds) — the neutrality is green-misted.
- **Don't** let shadows exceed the whisper/modal pair, or animate anything on entry other
  than sheets, toasts, and their kin.
