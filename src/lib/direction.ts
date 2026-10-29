/**
 * Direction/bidi rules — PLAN-frontend.md §2.4 and §7.
 * Only pure helpers live here; the `<Bdi>` renderer is a component.
 */

/** Latin or digit run that must be isolated inside Arabic text (FE-2). */
export function needsIsolation(text: string): boolean {
  return /[A-Za-z0-9]/.test(text)
}

/** Direction-affine icons mirror under RTL; everything else (logo, qr, clock) never does. */
const FLIPPABLE_ICONS: readonly string[] = ['arrow-left', 'arrow-right', 'chevron-left', 'chevron-right']

export function flipsInRtl(iconName: string): boolean {
  return FLIPPABLE_ICONS.includes(iconName)
}

/** Attribute object for a direction-affine icon so CSS can mirror it under `[dir=rtl]`. */
export function iconDirectionProps(iconName: string): { 'data-flip'?: 'true' } {
  return flipsInRtl(iconName) ? { 'data-flip': 'true' } : {}
}
