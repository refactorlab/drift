// Which icon goes WHERE on a slide.
//
// `Slide.iconKeywords` is a positional array the renderer reads directly:
//   [0]     the slide's lead icon (hero, statement, section layouts)
//   [i + 1] the icon beside bullet i
// and slideRender resolves a missing entry as `iconKeywords[i + 1] ?? [0]` — an
// absent slot inherits the lead, an EMPTY one draws nothing (drawIcon returns
// early on a falsy keyword).
//
// That two-kinds-of-absent rule is exactly the sort of thing an editing UI gets
// wrong. Setting bullet 5's icon has to fill slots 3 and 4 with something, and
// the naive choice — empty strings — would silently blank two icons the user
// never touched. So the padding rule is: fill a gap with what is CURRENTLY
// DRAWN there. Editing one slot then leaves every other pixel identical, which
// is the only behaviour a direct-manipulation editor is allowed to have.
//
// Pure, so the rule is tested rather than inferred from a screenshot.

/** How many icon slots a slide with `bulletCount` points has: the lead, plus one
 *  per bullet. */
export function iconSlotCount(bulletCount: number): number {
  return bulletCount + 1;
}

/** The icon actually drawn in `slot` today — following the renderer's own
 *  inherit-the-lead rule. '' means "nothing is drawn here". */
export function effectiveIconAt(keywords: readonly string[], slot: number): string {
  const own = keywords[slot];
  if (own !== undefined) return own;
  return slot === 0 ? '' : keywords[0] ?? '';
}

/** True when `slot` has no entry of its own and is only showing the lead's icon.
 *  The editor labels these, so inheritance is visible instead of guessed at. */
export function inheritsLead(keywords: readonly string[], slot: number): boolean {
  return slot > 0 && keywords[slot] === undefined && !!keywords[0];
}

/**
 * Put `name` in `slot`, padding any gap with what that gap already draws.
 * Returns a new array; never mutates. An empty `name` means "no icon here",
 * which is a legitimate choice and distinct from leaving the slot unset.
 */
export function setIconAt(keywords: readonly string[], slot: number, name: string): string[] {
  const next = [...keywords];
  for (let i = next.length; i < slot; i++) next[i] = effectiveIconAt(keywords, i);
  next[slot] = name.trim();
  return next;
}

/** Explicitly draw nothing in `slot` (as opposed to unsetting it, which would
 *  make it inherit the lead again). */
export function clearIconAt(keywords: readonly string[], slot: number): string[] {
  return setIconAt(keywords, slot, '');
}

/** Every icon a slide will actually draw, deduped — what the resolver needs to
 *  fetch for this slide, with the empty "draw nothing" slots dropped. */
export function usedIcons(keywords: readonly string[], bulletCount: number): string[] {
  const out = new Set<string>();
  for (let slot = 0; slot < iconSlotCount(bulletCount); slot++) {
    const name = effectiveIconAt(keywords, slot);
    if (name) out.add(name);
  }
  return [...out];
}
