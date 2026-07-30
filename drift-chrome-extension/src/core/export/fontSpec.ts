// Reading the canvas font shorthand back apart, and deciding which PDF base font
// stands in for a CSS stack.
//
// This is the one place the export makes a real concession, and it is worth being
// explicit about why. The deck's fonts are CSS STACKS of system faces
// (`system-ui`, `"Helvetica Neue"`, Georgia, a monospace list) — there is no font
// FILE anywhere in the extension to embed. So the PDF uses the Standard-14 base
// fonts, which every PDF consumer including Illustrator already has.
//
// What that buys: text arrives as live, editable, retypable text with no font
// embedding, no subsetting, and no "missing glyph" dialog — which is exactly the
// property the whole feature exists for. What it costs: Helvetica stands in for
// `system-ui`, so the exported page is metrically its own thing rather than a
// pixel match of the on-screen canvas. That trade is deliberate; a pixel-matched
// export with dead outlined text would be useless for editing.
//
// The consequence to respect elsewhere: layout must be MEASURED with these
// metrics, not the browser's, or the text the layouts fitted will not fit here.

/** The three Standard-14 families, and the weight axis we use. */
export type BaseFamily = 'helvetica' | 'times' | 'courier';

export interface FontSpec {
  size: number;
  weight: number;
  /** The CSS stack, verbatim, for the record. */
  stack: string;
}

/** `"700 54px system-ui, -apple-system, sans-serif"` → its parts. */
export function parseFontShorthand(font: string): FontSpec {
  const match = /^\s*(\d+)?\s*(?:(?:normal|italic|oblique)\s+)?(\d+(?:\.\d+)?)px\s+(.*)$/.exec(font);
  if (!match) {
    // Never throw on a font string: a layout that somehow set an exotic shorthand
    // should render at a sane default, not abort the export.
    return { size: 16, weight: 400, stack: font };
  }
  return {
    weight: match[1] ? Number(match[1]) : 400,
    size: Number(match[2]),
    stack: match[3].trim(),
  };
}

/**
 * Pick the Standard-14 family that best represents a CSS stack.
 *
 * Ordering matters: monospace is tested first because a mono stack also names
 * generic families, and serif is tested with a negative lookbehind for
 * `sans-serif`, which contains the substring "serif".
 */
export function baseFamilyFor(stack: string): BaseFamily {
  const s = stack.toLowerCase();
  if (/mono|menlo|consolas|courier|"sf mono"/.test(s)) return 'courier';
  if (/georgia|times|garamond|palatino|cambria|(^|[^-])\bserif\b/.test(s.replace(/sans-serif/g, 'sans'))) {
    return 'times';
  }
  return 'helvetica';
}

/** Standard-14 has one bold step, so everything at 600+ is bold. */
export function isBold(weight: number): boolean {
  return weight >= 600;
}

/**
 * Vertical metrics, per em, for the three base families — taken from the AFM
 * metrics that ship with the Standard-14 fonts.
 *
 * Needed because the layouts position text with `textBaseline`, and turning
 * `'middle'` into a PDF baseline requires knowing where the em box sits relative
 * to that baseline. Guessing here shows up as text drifting vertically out of its
 * panel, so the numbers are real rather than eyeballed.
 */
export const FAMILY_METRICS: Record<BaseFamily, { ascender: number; descender: number }> = {
  helvetica: { ascender: 0.718, descender: -0.207 },
  times: { ascender: 0.683, descender: -0.217 },
  courier: { ascender: 0.629, descender: -0.157 },
};

/**
 * How far BELOW the requested y the real baseline sits, for a given canvas
 * `textBaseline`, in ems.
 *
 * Canvas measures `'middle'` from the middle of the em box and `'top'` from its
 * top; PDF only knows baselines, so this is the conversion.
 */
export function baselineOffsetEm(baseline: CanvasTextBaseline, family: BaseFamily): number {
  const { ascender, descender } = FAMILY_METRICS[family];
  switch (baseline) {
    case 'top':
    case 'hanging':
      return ascender;
    case 'middle':
      return (ascender + descender) / 2;
    case 'bottom':
    case 'ideographic':
      return descender;
    case 'alphabetic':
    default:
      return 0;
  }
}

/** Horizontal shift to apply for a canvas `textAlign`, given a measured width. */
export function alignOffset(align: CanvasTextAlign, width: number): number {
  switch (align) {
    case 'center':
      return -width / 2;
    case 'right':
    case 'end':
      return -width;
    case 'left':
    case 'start':
    default:
      return 0;
  }
}
